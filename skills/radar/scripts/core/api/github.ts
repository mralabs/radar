/**
 * GitHub API Client
 *
 * Fetch releases, tags, and commits from GitHub.
 */

import { fetchJson, fetchText, HttpError, type FetchOptions } from './client.ts'
import type { VersionResult, GitHubRelease, GitHubTag, GitHubCommit } from '../types.ts'
import { versionForm, sameForm, compareForms, parseTaggedVersion, type VersionForm } from '../history.ts'

export const GITHUB_API = 'https://api.github.com'

/** Shared GitHub token (set via setGitHubToken) */
let githubToken: string | null = null

/**
 * Set the GitHub API token for authenticated requests
 * Increases rate limit from 60 to 5000 requests/hour
 */
export function setGitHubToken(token: string | null): void {
  githubToken = token
}

/**
 * Get fetch options with authorization header if token is set
 */
export function getAuthOptions(): FetchOptions {
  if (!githubToken) return {}
  return {
    headers: {
      Authorization: `Bearer ${githubToken}`
    }
  }
}

// ─────────────────────────────────────────────────────────────
// Git transport — the fallback for when api.github.com refuses
// ─────────────────────────────────────────────────────────────

/**
 * What core needs from git, as an injected seam: core never spawns a
 * process itself (see git.ts for the real one). Both methods answer null
 * on ANY failure — git missing, timeout, repo not found, network down.
 */
export interface GitTransport {
  /** Raw `git ls-remote` output: every tag ref, or the HEAD line */
  listRefs(repo: string, what: 'tags' | 'head'): Promise<string | null>
  /** The first of `paths` that exists at the default branch's HEAD */
  readFirstFile(repo: string, paths: string[]): Promise<{ path: string; text: string } | null>
  /**
   * Commits on the default branch, newest first, one per line as
   * `<sha>\t<ISO date>\t<subject>`, at most `limit`. `since` narrows it
   * to the commits not reachable from that tag or commit (`A..HEAD`, what
   * the compare API returns — NOT "the lines above A in the log", which
   * loses commits merged in after A but written before it). Null when the
   * anchor cannot be resolved or git fails; `since: null` is simply the
   * newest `limit`.
   */
  listCommits(repo: string, since: GitAnchor | null, limit: number): Promise<string | null>
}

export type GitAnchor = { tag: string } | { commit: string }

let gitTransport: GitTransport | null = null
/** Set once git could not reach GitHub at all — stop paying its timeout per tool */
let gitUnreachable = false
/** Failed git reads so far, counted only while git has never answered */
let gitFailuresBeforeAnyAnswer = 0
let gitHasAnswered = false
/** One dead repo must not switch git off for the live ones after it */
const GIT_UNREACHABLE_AFTER = 3

/**
 * Install (or with null, remove) the git fallback. Unset, a failed API
 * call is simply a failed call — the default, and what tests get.
 */
export function setGitTransport(transport: GitTransport | null): void {
  gitTransport = transport
  gitUnreachable = false
  gitFailuresBeforeAnyAnswer = 0
  gitHasAnswered = false
}

/**
 * An API failure as one short line, for the warnings that quote it. Error
 * bodies arrive as pretty-printed JSON or a proxy's HTML page; quoted raw
 * they bury the sentence they are part of.
 */
export function describeApiError(err: unknown): string {
  const text = (err instanceof Error ? err.message : 'Unknown error').replace(/\s+/g, ' ').trim()
  return text.length > 200 ? `${text.slice(0, 200)}…` : text
}

const STABLE_TAG = /^v?(\d+)\.(\d+)\.(\d+)$/
const PRERELEASE_TAG = /^v?(\d+)\.(\d+)\.(\d+)-([0-9A-Za-z.-]+)$/

export interface TagPick {
  /** Newest version, leading `v` stripped — null when the tags cannot be ordered */
  version: string | null
  /** How many tag refs the remote has at all */
  tagCount: number
}

/**
 * Pick the newest version out of `git ls-remote --tags --refs` output.
 *
 * A tag list has no order and no notion of "released", so this only ever
 * answers when the form of the version is known:
 *
 * - `recorded` given (what the API reported for this repo before): the
 *   tags of that same line. A dotted version → every tag under its prefix
 *   (`desktop-v2.0.16` → `desktop-v…`, never `cli-v…`); anything else →
 *   the same literal head and kind of trailing numbers
 *   (`release/2026-12-09` → `release/N-N-N`). A repo that tags several
 *   products, pre-releases or dates keeps answering for the one line
 *   being tracked.
 * - otherwise, or when no tag has that form: stable `X.Y.Z` tags, because
 *   `releases/latest` never returns a pre-release; pre-release tags only
 *   when nothing stable exists.
 * - a single tag is the latest tag whatever it is called.
 *
 * Anything else is not ordered — guessing among unknown forms would report
 * a version nobody released.
 */
export function pickLatestTag(lsRemoteOutput: string, recorded: string | null = null): TagPick {
  const names = lsRemoteOutput
    .split('\n')
    .map(line => line.trim().split(/\s+/)[1] ?? '')
    .filter(ref => ref.startsWith('refs/tags/'))
    .map(ref => ref.slice('refs/tags/'.length))
  // The API path reports tag names with a leading `v` stripped; same here
  const versions = names.map(name => name.replace(/^v/, ''))
  const tagCount = names.length

  const tracked = recorded ? parseTaggedVersion(recorded) : null
  if (tracked) {
    // A dotted version on record: its line is every tag under the same
    // prefix — X.Y and X.Y.Z alike. A recorded pre-release continues with
    // later pre-releases AND the stable release; a stable one only with
    // stable releases, as releases/latest would.
    const line = versions
      .map(v => ({ v, p: parseTaggedVersion(v) }))
      .filter((t): t is { v: string; p: NonNullable<typeof tracked> } => t.p?.prefix === tracked.prefix)
      .filter(t => tracked.prerelease !== null || t.p.prerelease === null)
    if (line.length > 0) {
      line.sort(
        (a, b) =>
          b.p.major - a.p.major ||
          b.p.minor - a.p.minor ||
          b.p.patch - a.p.patch ||
          // same core: stable first, then the later pre-release
          Number(a.p.prerelease !== null) - Number(b.p.prerelease !== null) ||
          (b.p.prerelease ?? '').localeCompare(a.p.prerelease ?? '', 'en', { numeric: true })
      )
      return { version: line[0].v, tagCount }
    }
  } else if (recorded) {
    // Not dotted (`release/2026-12-09`, `x64-v1.5.0`): same literal head,
    // same kind of trailing numbers
    const form = versionForm(recorded)
    if (form) {
      const line = versions
        .map(v => ({ v, f: versionForm(v) }))
        .filter((t): t is { v: string; f: VersionForm } => t.f !== null && sameForm(form, t.f))
      if (line.length > 0) {
        line.sort((a, b) => compareForms(a.f, b.f))
        return { version: line[0].v, tagCount }
      }
    }
  }

  const newest = (pattern: RegExp): string | null => {
    const matches = names
      .map(name => ({ name, m: name.match(pattern) }))
      .filter((t): t is { name: string; m: RegExpMatchArray } => t.m !== null)
    if (matches.length === 0) return null
    matches.sort(
      (a, b) =>
        Number(b.m[1]) - Number(a.m[1]) ||
        Number(b.m[2]) - Number(a.m[2]) ||
        Number(b.m[3]) - Number(a.m[3]) ||
        (b.m[4] ?? '').localeCompare(a.m[4] ?? '', 'en', { numeric: true })
    )
    return matches[0].name.replace(/^v/, '')
  }

  const plain = newest(STABLE_TAG) ?? newest(PRERELEASE_TAG)
  if (plain) return { version: plain, tagCount }
  return { version: tagCount === 1 ? versions[0] || null : null, tagCount }
}

/**
 * Version via git, for a repo whose API call just failed with `apiError`.
 * Returns null when git is not available or could not answer either — the
 * caller then reports the API error unchanged.
 */
async function getVersionViaGit(
  repo: string,
  apiError: unknown,
  recorded: string | null
): Promise<VersionResult | null> {
  if (!gitTransport || gitUnreachable) return null

  const reason = describeApiError(apiError)
  const fallback = { source: 'git' as const, apiError: reason }

  const tags = await gitTransport.listRefs(repo, 'tags')
  if (tags === null) {
    // The API answered (403, 5xx) so the network is up: this repo is the
    // problem. No answer from either side, repeatedly and before git ever
    // worked, means no network — stop trying.
    if (!(apiError instanceof HttpError) && !gitHasAnswered) {
      gitFailuresBeforeAnyAnswer++
      if (gitFailuresBeforeAnyAnswer >= GIT_UNREACHABLE_AFTER) gitUnreachable = true
    }
    return null
  }
  gitHasAnswered = true

  const { version, tagCount } = pickLatestTag(tags, recorded)
  if (version) {
    return { version, publishedAt: null, error: null, fallback }
  }
  if (tagCount > 0) {
    return {
      version: null,
      publishedAt: null,
      error:
        `${reason} — and the git fallback found ${tagCount} tags on ${repo}, none ` +
        (recorded && (parseTaggedVersion(recorded) || versionForm(recorded))
          ? `in the form of the recorded ${recorded} or `
          : '') +
        'a plain X.Y.Z version, so it cannot tell which is the latest'
    }
  }

  // No tags at all → same commit-<sha> form as the API's commit fallback
  const head = await gitTransport.listRefs(repo, 'head')
  const sha = head?.trim().split(/\s+/)[0] ?? ''
  if (!/^[0-9a-f]{40,64}$/.test(sha)) return null
  return { version: `commit-${sha.slice(0, 7)}`, publishedAt: null, error: null, fallback }
}

/**
 * Get latest version from GitHub releases or tags.
 *
 * The API is always asked first: only it knows the release date and which
 * tag the maintainers published as a release. When it fails and a git
 * transport is installed, the tags are read with `git ls-remote` instead
 * and the result is marked with `fallback` so callers can say so.
 * `recorded` is the version on record for this repo, if any: it tells the
 * fallback which form of tag to look for. The API path never reads it.
 */
export async function getGitHubVersion(
  repo: string,
  recorded: string | null = null
): Promise<VersionResult> {
  const options = getAuthOptions()

  try {
    // Try releases first
    const release = await fetchJson<GitHubRelease>(
      `${GITHUB_API}/repos/${repo}/releases/latest`,
      options
    )

    if (release?.tag_name) {
      return {
        version: release.tag_name.replace(/^v/, ''),
        publishedAt: release.published_at ?? null,
        error: null
      }
    }

    // Fall back to tags (no date available)
    const tags = await fetchJson<GitHubTag[]>(
      `${GITHUB_API}/repos/${repo}/tags`,
      options
    )

    if (tags && tags.length > 0) {
      return {
        version: tags[0].name.replace(/^v/, ''),
        publishedAt: null,
        error: null
      }
    }

    // Fall back to commits (for repos without releases/tags)
    const commits = await fetchJson<GitHubCommit[]>(
      `${GITHUB_API}/repos/${repo}/commits?per_page=1`,
      options
    )

    if (commits && commits.length > 0) {
      const commit = commits[0]
      const shortSha = commit.sha.slice(0, 7)
      const commitDate = commit.commit?.author?.date ?? null

      return {
        version: `commit-${shortSha}`,
        publishedAt: commitDate,
        error: null
      }
    }

    return { version: null, publishedAt: null, error: 'no releases, tags, or commits' }
  } catch (err) {
    const viaGit = await getVersionViaGit(repo, err, recorded)
    if (viaGit) return viaGit

    return {
      version: null,
      publishedAt: null,
      error: err instanceof Error ? err.message : 'Unknown error'
    }
  }
}

/**
 * Get recent releases from GitHub
 */
export async function getGitHubReleases(repo: string, count = 5): Promise<GitHubRelease[]> {
  const releases = await fetchJson<GitHubRelease[]>(
    `${GITHUB_API}/repos/${repo}/releases?per_page=${count}`,
    getAuthOptions()
  )

  return releases ?? []
}

/**
 * Get recent commits from GitHub
 */
export async function getGitHubCommits(repo: string, count = 10): Promise<GitHubCommit[]> {
  const commits = await fetchJson<GitHubCommit[]>(
    `${GITHUB_API}/repos/${repo}/commits?per_page=${count}`,
    getAuthOptions()
  )

  return commits ?? []
}

/**
 * Get GitHub rate limit status
 */
export async function getGitHubRateLimit(): Promise<{
  limit: number
  remaining: number
  reset: Date
  authenticated: boolean
} | null> {
  try {
    const response = await fetchJson<{
      rate: {
        limit: number
        remaining: number
        reset: number
      }
    }>(`${GITHUB_API}/rate_limit`, getAuthOptions())

    if (!response?.rate) return null

    return {
      limit: response.rate.limit,
      remaining: response.rate.remaining,
      reset: new Date(response.rate.reset * 1000),
      authenticated: !!githubToken
    }
  } catch {
    return null
  }
}

/**
 * Latest release tag (vX.Y.Z) and its commit SHA — used by `init
 * --workflow` to pin the consumer workflow to an immutable ref.
 * Highest semver wins; the tags API's own order is not release order.
 */
export async function getLatestTagSha(
  repo: string
): Promise<{ tag: string; sha: string } | null> {
  const tags = await fetchJson<Array<{ name: string; commit: { sha: string } }>>(
    `${GITHUB_API}/repos/${repo}/tags?per_page=100`,
    getAuthOptions()
  )
  const releases = (tags ?? []).filter(t => /^v?\d+\.\d+\.\d+$/.test(t.name))
  if (releases.length === 0) return null

  const ver = (name: string): number[] => name.replace(/^v/, '').split('.').map(Number)
  releases.sort((a, b) => {
    const [x, y] = [ver(a.name), ver(b.name)]
    return y[0] - x[0] || y[1] - x[1] || y[2] - x[2]
  })
  return { tag: releases[0].name, sha: releases[0].commit.sha }
}

/**
 * Fetch a repo file's text via the contents API — same auth/rate-limit
 * path as every other GitHub call. Returns null when the file doesn't
 * exist or is too large for the API to inline (>1MB, encoding "none").
 */
export async function getGitHubFileText(
  repo: string,
  path: string,
  ref?: string
): Promise<string | null> {
  try {
    const data = await fetchJson<{ content?: string; encoding?: string }>(
      `${GITHUB_API}/repos/${repo}/contents/${path}${ref ? `?ref=${ref}` : ''}`,
      getAuthOptions()
    )
    if (!data?.content || data.encoding !== 'base64') return null
    return Buffer.from(data.content, 'base64').toString('utf8')
  } catch {
    return null
  }
}

export const GITHUB_RAW = 'https://raw.githubusercontent.com'

/**
 * Read a changelog file WITHOUT the API: raw.githubusercontent.com first
 * (no rate limit, no process), then the git transport. For when the API
 * refuses; the first path that exists wins. `via` names the channel so the
 * caller can say where the text came from.
 */
export async function getRepoFileWithoutApi(
  repo: string,
  paths: string[]
): Promise<{ path: string; text: string; via: 'raw' | 'git' } | null> {
  for (const path of paths) {
    try {
      const text = await fetchText(`${GITHUB_RAW}/${repo}/HEAD/${path}`)
      if (text) return { path, text, via: 'raw' }
    } catch {
      // Refused or unreachable for one path means the same for the rest
      break
    }
  }

  if (!gitTransport || gitUnreachable) return null
  const file = await gitTransport.readFirstFile(repo, paths)
  return file ? { ...file, via: 'git' } : null
}

/** radar's commit fetch limit — the same 300 the compare API path stops at */
const GIT_COMMIT_LIMIT = 300
/** Without a usable anchor only a small window is shown, as on the API path */
const GIT_COMMIT_WINDOW = 10

export interface CommitsWithoutApi {
  commits: Array<{ sha: string; date?: string; message: string }>
  /** false = the anchor was not found; `commits` is just the newest few */
  anchorFound: boolean
  /** true = the limit was reached; older commits in the range are missing */
  truncated: boolean
}

function parseGitLog(output: string): CommitsWithoutApi['commits'] {
  return output
    .split('\n')
    .map(line => line.split('\t'))
    .filter(parts => /^[0-9a-f]{40,64}$/.test(parts[0] ?? ''))
    .map(([sha, date, ...subject]) => ({
      sha: sha.slice(0, 7),
      date: date ? date.slice(0, 10) : undefined,
      message: subject.join('\t')
    }))
}

/**
 * Commits since `sinceVersion` WITHOUT the API — the git counterpart of
 * getGitHubCommitsSince, for when neither release notes nor a changelog
 * file can be read. Commit subjects are thin material, but they are what
 * changed. Null when git is not installed as a transport or cannot answer.
 */
export async function getCommitsWithoutApi(
  repo: string,
  sinceVersion: string | null
): Promise<CommitsWithoutApi | null> {
  if (!gitTransport || gitUnreachable) return null
  const git = gitTransport

  const ranged = async (anchor: GitAnchor): Promise<CommitsWithoutApi | null> => {
    const log = await git.listCommits(repo, anchor, GIT_COMMIT_LIMIT + 1)
    if (log === null) return null
    const commits = parseGitLog(log)
    return {
      commits: commits.slice(0, GIT_COMMIT_LIMIT),
      anchorFound: true,
      truncated: commits.length > GIT_COMMIT_LIMIT
    }
  }

  // No usable anchor: only the newest few, and the caller says so
  const window = async (): Promise<CommitsWithoutApi | null> => {
    const log = await git.listCommits(repo, null, GIT_COMMIT_WINDOW)
    if (log === null) return null
    return { commits: parseGitLog(log).slice(0, GIT_COMMIT_WINDOW), anchorFound: false, truncated: false }
  }

  if (!sinceVersion) return window()

  if (sinceVersion.startsWith('commit-')) {
    const pin = sinceVersion.slice('commit-'.length)
    // A hand-written short pin would match whatever commit starts with it
    if (!/^[0-9a-f]{7,64}$/.test(pin)) return window()
    return (await ranged({ commit: pin })) ?? window()
  }

  // Which spelling of the tag exists is asked first: one ls-remote instead
  // of a failing clone per guess, and it tells "no such tag" (show the
  // window) apart from "the tag is there but the range could not be read"
  // (show nothing rather than the commits BEFORE the anchor).
  const refs = await git.listRefs(repo, 'tags')
  if (refs === null) return null
  const tags = new Set(
    refs
      .split('\n')
      .map(line => line.trim().split(/\s+/)[1] ?? '')
      .filter(ref => ref.startsWith('refs/tags/'))
      .map(ref => ref.slice('refs/tags/'.length))
  )
  // versions are stored without a leading v; the tag may carry one
  const spellings = sinceVersion.startsWith('v')
    ? [sinceVersion, sinceVersion.slice(1)]
    : [`v${sinceVersion}`, sinceVersion]
  const tag = spellings.find(name => tags.has(name))

  return tag ? ranged({ tag }) : window()
}

/**
 * Extract "owner/repo" from any GitHub URL form
 * (git+https://github.com/o/r.git, git://, https://, ssh)
 */
export function extractGitHubRepo(url: string | null | undefined): string | null {
  if (!url) return null
  const match = url.match(/github\.com[/:]([^/\s]+\/[^/\s#?]+?)(?:\.git)?(?:[/#?].*)?$/)
  return match ? match[1] : null
}

/**
 * Does a release tag refer to this version?
 *
 * Default: exact (v)1.2.3 only. Monorepo styles (pkg@1.2.3, pkg/v1.2.3,
 * pkg-v1.2.3) match ONLY when packageName is given and the tag belongs to
 * that package — a suffix-only match would stop at another package's tag
 * and silently truncate the range with anchorFound=true.
 */
export function tagMatchesVersion(
  tag: string,
  version: string,
  packageName: string | null = null
): boolean {
  const v = version.replace(/^v/, '')
  if (tag.replace(/^v/, '') === v) return true

  if (!packageName) return false
  return ['@', '@v', '/', '/v', '-v'].some(sep => tag === `${packageName}${sep}${v}`)
}

export interface ReleasesSinceResult {
  releases: GitHubRelease[]
  /** false = anchor version not found among tags; range may be incomplete */
  anchorFound: boolean
  /** true = stopped at the page cap with more releases possibly remaining */
  truncated: boolean
}

/**
 * Get all releases newer than sinceVersion (exclusive), paginating so the
 * analysis range never silently loses a release. sinceVersion null → first
 * page only (baseline case). Callers must surface anchorFound/truncated —
 * an unfound anchor means the result is NOT guaranteed complete.
 */
export async function getGitHubReleasesSince(
  repo: string,
  sinceVersion: string | null,
  maxPages = 5,
  packageName: string | null = null
): Promise<ReleasesSinceResult> {
  const collected: GitHubRelease[] = []

  for (let page = 1; page <= maxPages; page++) {
    const releases = await fetchJson<GitHubRelease[]>(
      `${GITHUB_API}/repos/${repo}/releases?per_page=100&page=${page}`,
      getAuthOptions()
    )
    if (!releases || releases.length === 0) {
      return { releases: collected, anchorFound: !sinceVersion, truncated: false }
    }

    for (const release of releases) {
      if (sinceVersion && tagMatchesVersion(release.tag_name, sinceVersion, packageName)) {
        return { releases: collected, anchorFound: true, truncated: false }
      }
      collected.push(release)
    }

    if (!sinceVersion) {
      return { releases: collected, anchorFound: true, truncated: releases.length === 100 }
    }
    if (releases.length < 100) {
      return { releases: collected, anchorFound: false, truncated: false }
    }
  }

  return { releases: collected, anchorFound: false, truncated: true }
}

export interface CommitsSinceResult {
  commits: GitHubCommit[]
  /** false = anchor ref not resolvable; caller should fall back + warn */
  anchorFound: boolean
  /** true = radar's 300-commit fetch limit reached; oldest commits missing */
  truncated: boolean
  totalCommits: number
}

/**
 * All commits after sinceRef (tag or SHA) up to HEAD via the compare API —
 * the tag-only-repo counterpart of getGitHubReleasesSince. Tries the ref
 * as-is and with a 'v' prefix (versions are stored unprefixed). Radar
 * fetches at most 300 commits (3 pages x 100); beyond that truncated=true.
 */
export async function getGitHubCommitsSince(
  repo: string,
  sinceRef: string
): Promise<CommitsSinceResult> {
  // versions store commit anchors as "commit-<shortSha>" (see getGitHubVersion)
  const base = sinceRef.replace(/^commit-/, '')
  const candidates = base.startsWith('v') ? [base, base.slice(1)] : [base, `v${base}`]

  for (const ref of candidates) {
    const collected: GitHubCommit[] = []
    let totalCommits = 0
    let resolved = true

    for (let page = 1; page <= 3; page++) {
      const cmp = await fetchJson<{ total_commits: number; commits: GitHubCommit[] }>(
        `${GITHUB_API}/repos/${repo}/compare/${encodeURIComponent(ref)}...HEAD?per_page=100&page=${page}`,
        getAuthOptions()
      )
      if (cmp === null) {
        resolved = false // 404: ref doesn't exist under this spelling
        break
      }

      totalCommits = cmp.total_commits
      collected.push(...cmp.commits)
      if (collected.length >= totalCommits || cmp.commits.length === 0) break
    }

    if (resolved) {
      // compare returns oldest→newest; newest-first matches release output
      collected.reverse()
      return {
        commits: collected,
        anchorFound: true,
        truncated: collected.length < totalCommits,
        totalCommits
      }
    }
  }

  return { commits: [], anchorFound: false, truncated: false, totalCommits: 0 }
}
