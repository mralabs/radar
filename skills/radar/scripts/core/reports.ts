/**
 * Research Reports
 *
 * Check updates, list tools, get changelog, suggest features.
 */

import { HttpError, getGitHubVersion, getGitHubReleasesSince, getGitHubCommits, getGitHubCommitsSince, getGitHubFileText, getRepoFileWithoutApi, getCommitsWithoutApi, describeApiError, extractGitHubRepo, getNPMRepoUrl, getPyPIRepoUrl, getNuGetRepoUrl } from './api/index.ts'
import { getPyPIVersion } from './api/index.ts'
import { getNPMVersion } from './api/index.ts'
import { getNuGetVersion } from './api/index.ts'
import { getWebVersion } from './api/index.ts'
import type {
  Tool,
  Registry,
  Versions,
  VersionResult,
  CheckOptions,
  ListOptions,
  CheckResult,
  UpdateInfo,
  UpToDateInfo,
  BaselineInfo,
  ErrorInfo,
  VersionData,
  WarningInfo,
  GitHubRelease,
  GitHubCommit
} from './types.ts'
import { appendVersionHistory, getVersionChangeType, classifyChange, getPendingSince, parseTaggedVersion, versionForm, sameForm, compareForms } from './history.ts'

// ─────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────

/** 6 months in milliseconds */
const STALE_THRESHOLD = 180 * 24 * 60 * 60 * 1000
export const MIN_STARS_THRESHOLD = 500

// ─────────────────────────────────────────────────────────────
// Version Fetching
// ─────────────────────────────────────────────────────────────

/**
 * Get package name from tool source
 */
function getPackageName(tool: Tool): string | null {
  if (typeof tool.source === 'string') {
    return tool.source
  }

  if (typeof tool.source === 'object' && tool.source.package) {
    return tool.source.package
  }

  return null
}

/**
 * Page URL (+ optional version pattern) for a web tool. A bare string
 * source is the URL; the object form carries the pattern override.
 *
 * A `pattern` written as a sibling of `source` rather than inside it is
 * refused, not dropped. It reads as correct, nothing here can see it, and
 * the resulting "no match" names the default pattern — so the user debugs
 * a regex that was never run. Only the dropped case is refused: a stray
 * sibling next to a `source.pattern` that IS in effect changes nothing,
 * and failing there would break a working entry every week.
 */
function webSource(tool: Tool): { url: string | null; pattern?: string; error?: string } {
  const pattern = typeof tool.source === 'object' ? tool.source.pattern : undefined
  const dropped = 'pattern' in tool && !pattern

  if (typeof tool.source === 'string') {
    return { url: tool.source, error: misplacedPatternError(tool, dropped) }
  }
  return { url: tool.source.url ?? null, pattern, error: misplacedPatternError(tool, dropped) }
}

function misplacedPatternError(tool: Tool, dropped: boolean): string | undefined {
  if (!dropped) {
    return undefined
  }
  // Refusing, not falling back to the default heuristic: a silent default
  // here reports a version the user never asked for, every week.
  return (
    `${tool.id}: "pattern" belongs inside "source" — "source": { "url": …, "pattern": … }. ` +
    'Where it is, nothing reads it, so this tool was not checked.'
  )
}

/**
 * Fetch version for a tool based on its type
 */
async function fetchVersion(tool: Tool, recorded: string | null = null): Promise<VersionResult> {
  const pkg = getPackageName(tool)

  switch (tool.type) {
    case 'github': {
      // github tools may declare { repo } instead of { package }
      const repo =
        typeof tool.source === 'object' ? tool.source.repo ?? pkg : pkg
      return repo ? getGitHubVersion(repo, recorded) : { version: null, publishedAt: null, error: 'no source' }
    }

    case 'pypi':
      return pkg ? getPyPIVersion(pkg) : { version: null, publishedAt: null, error: 'no source' }

    case 'npm':
      return pkg ? getNPMVersion(pkg) : { version: null, publishedAt: null, error: 'no source' }

    case 'nuget':
      return pkg ? getNuGetVersion(pkg) : { version: null, publishedAt: null, error: 'no source' }

    case 'web': {
      const { url, pattern, error } = webSource(tool)
      if (error) {
        return { version: null, publishedAt: null, error }
      }
      return url
        ? getWebVersion(url, pattern)
        : { version: null, publishedAt: null, error: 'no source' }
    }

    default:
      return { version: null, publishedAt: null, error: `unknown type: ${tool.type}` }
  }
}

// ─────────────────────────────────────────────────────────────
// Check Updates
// ─────────────────────────────────────────────────────────────

export interface CheckUpdatesCallbacks {
  onToolStart?: (tool: Tool) => void
  onToolResult?: (tool: Tool, result: VersionResult, hasUpdate: boolean, isNew?: boolean) => void
}

/**
 * May a git-fallback version replace the recorded one?
 *
 * Only when it is provably the same or newer: equal, a newer dotted
 * version under the same prefix, the same non-dotted form with higher
 * numbers, or commit pin → commit pin (HEAD is what the API's commit
 * fallback reports too). Everything else — `pkg@1.2.3`
 * recorded but a bare tag or a commit seen, a lower version — means git
 * and the API disagree about what "latest" is, and the API's answer on
 * record is the better one.
 */
export function fallbackAdvances(recorded: string, seen: string): boolean {
  if (recorded === seen) return true
  if (recorded.startsWith('commit-') || seen.startsWith('commit-')) {
    return recorded.startsWith('commit-') && seen.startsWith('commit-')
  }

  const from = parseTaggedVersion(recorded)
  const to = parseTaggedVersion(seen)
  if (!from || !to) {
    // Not dotted versions (`release/2026-12-09`): the same form with higher
    // numbers is the one other thing that is provably newer
    const [was, now] = [versionForm(recorded), versionForm(seen)]
    return was !== null && now !== null && sameForm(was, now) && compareForms(was, now) > 0
  }
  if (from.prefix !== to.prefix) return false

  const core =
    to.major - from.major || to.minor - from.minor || to.patch - from.patch
  if (core !== 0) return core > 0
  // Same core: a stable release follows its own pre-release, never the reverse
  if (from.prerelease === null) return false
  if (to.prerelease === null) return true
  return to.prerelease.localeCompare(from.prerelease, 'en', { numeric: true }) > 0
}

/**
 * Injectable for tests — production callers use the default fetchVersion.
 * `recorded` is the version on record, for sources that need to know its form.
 */
export type VersionFetcher = (tool: Tool, recorded: string | null) => Promise<VersionResult>

/**
 * The range a failed check leaves waiting: what an earlier check recorded
 * beyond the last analyzed version. The record is untouched by the failure,
 * so this is exactly what the last successful check reported as an update.
 */
function stillPending(data: VersionData | undefined): Pick<ErrorInfo, 'pending'> {
  const from = data?.lastAnalyzedVersion
  const to = data?.currentVersion
  return from && to && from !== to ? { pending: { from, to } } : {}
}

/**
 * Check for updates across tracked tools
 *
 * Updates registry and versions data in place.
 */
export async function checkUpdates(
  registry: Registry,
  versions: Versions,
  options: CheckOptions = {},
  callbacks?: CheckUpdatesCallbacks,
  fetcher: VersionFetcher = fetchVersion
): Promise<CheckResult> {
  const { tool: specificTool, category: specificCategory } = options

  // Retired tools stay in the registry for reference but are not checked
  let tools = registry.tools.filter(t => t.status === 'active')

  // Filter by specific tool
  if (specificTool) {
    tools = tools.filter(
      t => t.id === specificTool || t.name.toLowerCase().includes(specificTool.toLowerCase())
    )
  }

  // Filter by category
  if (specificCategory) {
    tools = tools.filter(t => t.category === specificCategory)
  }

  const updates: UpdateInfo[] = []
  const upToDate: UpToDateInfo[] = []
  const baselined: BaselineInfo[] = []
  const errors: ErrorInfo[] = []
  const warnings: WarningInfo[] = []

  const checkOne = async (tool: Tool): Promise<void> => {
    callbacks?.onToolStart?.(tool)

    try {
      const result = await fetcher(tool, versions.tools[tool.id]?.currentVersion ?? null)
      const { error: apiError } = result
      let { version: currentVersion, publishedAt } = result

      // Update versions tracking
      if (!versions.tools[tool.id]) {
        versions.tools[tool.id] = {}
      }

      versions.tools[tool.id].lastChecked = new Date().toISOString()

      // A failed fetch (rate limit, network) must not wipe last-known state
      if (currentVersion === null) {
        versions.tools[tool.id].lastError = apiError ?? 'No version returned'
        errors.push({ tool, error: apiError ?? 'No version returned', ...stillPending(versions.tools[tool.id]) })
        callbacks?.onToolResult?.(tool, result, false)
        return
      }

      const data = versions.tools[tool.id]
      const recorded = data.currentVersion ?? null
      const recordedViaGit = data.currentVersionSource === 'git'
      // The record stays as it is (version, date, git mark) — see below
      let keepRecord = false

      if (!result.fallback && recordedViaGit && recorded && currentVersion !== recorded) {
        if (fallbackAdvances(currentVersion, recorded)) {
          // git ran ahead of the API: a tag that is not (yet) the published
          // latest release. Going back to the API's version would report a
          // downgrade as an update, so the record stands until the API
          // catches up or passes it.
          warnings.push({
            tool,
            warning:
              `the GitHub API's latest release is ${currentVersion}, but ${recorded} was recorded from git ` +
              'tags while the API was unavailable — keeping it; that tag is not the published latest release (yet).'
          })
          currentVersion = recorded
          publishedAt = null
          keepRecord = true
        } else if (!fallbackAdvances(recorded, currentVersion)) {
          // Not comparable at all: git guessed a version in a form the API
          // never uses for this repo. The API wins, and an anchor that was
          // only ever that guess moves with it.
          data.history = data.history?.filter(h => !(h.source === 'git' && h.version === recorded))
          const reanchored = data.lastAnalyzedVersion === recorded
          if (reanchored) data.lastAnalyzedVersion = currentVersion
          warnings.push({
            tool,
            warning:
              `${recorded} had been recorded from git tags; the GitHub API reports ${currentVersion}, which is ` +
              `not comparable — record replaced${reanchored ? ', tracking re-anchored at it; changes in between were not analyzed' : ''}.`
          })
        }
      }

      if (result.fallback) {
        // A fallback that disagrees with the record is not an update — it
        // is two sources defining "latest" differently. Keep the record.
        if (recorded && !fallbackAdvances(recorded, currentVersion)) {
          const error =
            `GitHub API unavailable (${result.fallback.apiError}); git tags show ${currentVersion}, ` +
            `which is not a newer form of the recorded ${recorded} — state kept, not verified`
          versions.tools[tool.id].lastError = error
          errors.push({ tool, error, ...stillPending(versions.tools[tool.id]) })
          callbacks?.onToolResult?.(tool, { version: null, publishedAt: null, error }, false)
          return
        }
        warnings.push({
          tool,
          warning:
            `version ${currentVersion} read from git tags — GitHub API unavailable ` +
            `(${result.fallback.apiError}). Release date unknown; a tag is not always a published release.`,
          viaGit: { version: currentVersion, apiError: result.fallback.apiError }
        })
      }

      // From the state as loaded: this run's history append and
      // latestReleaseDate overwrite would hide when the change first landed
      const pendingSince = getPendingSince(versions.tools[tool.id], currentVersion, publishedAt)

      versions.tools[tool.id].currentVersion = currentVersion
      // The fallback knows no dates: for an unchanged version, keep the one
      // the API recorded rather than wiping it with null
      if (!keepRecord && !(result.fallback && recorded === currentVersion)) {
        versions.tools[tool.id].latestReleaseDate = publishedAt
      }

      // Remember where the version came from, so a later API answer can be
      // told apart from a downgrade. A git read that merely repeats what an
      // API recorded leaves the record an API record.
      const viaGit = keepRecord || (result.fallback !== undefined && (recordedViaGit || recorded !== currentVersion))
      if (viaGit) {
        data.currentVersionSource = 'git'
      } else {
        delete data.currentVersionSource
        // The API now vouches for a version git saw first: its history
        // entry gets the real release date instead of the sighting time
        const seen = data.history?.find(h => h.source === 'git' && h.version === currentVersion)
        if (seen) {
          if (publishedAt) seen.date = publishedAt
          delete seen.source
        }
      }

      if (apiError) {
        versions.tools[tool.id].lastError = apiError
      } else {
        delete versions.tools[tool.id].lastError
      }

      // Append to version history if this is a new version
      if (currentVersion) {
        const entry = appendVersionHistory(versions.tools[tool.id], currentVersion, publishedAt)
        if (entry && viaGit) entry.source = 'git'
      }

      const versionData = versions.tools[tool.id]
      const lastVersion = versionData.lastAnalyzedVersion ?? null

      // First sighting: record a baseline so future diffs have an anchor.
      // Without this, a tool that is never analyzed reports "up to date"
      // forever (updates only fire against lastAnalyzedVersion).
      // What was decided, which in the keep-the-record case is not what
      // the source said
      const reported: VersionResult = { ...result, version: currentVersion, publishedAt }

      if (!lastVersion) {
        versionData.lastAnalyzedVersion = currentVersion
        baselined.push({ tool, version: currentVersion })
        callbacks?.onToolResult?.(tool, reported, false, true)
        return
      }

      const hasUpdate = currentVersion !== lastVersion

      callbacks?.onToolResult?.(tool, reported, hasUpdate)

      if (hasUpdate) {
        updates.push({
          tool,
          lastVersion,
          currentVersion,
          change: classifyChange(lastVersion, currentVersion),
          pendingSince
        })
      } else {
        upToDate.push({ tool, version: currentVersion })
      }
    } catch (err) {
      const error = err instanceof Error ? err.message : 'Unknown error'
      errors.push({ tool, error, ...stillPending(versions.tools[tool.id]) })
    }
  }

  // Worker pool: sequential checks take minutes on large registries.
  // Concurrency 8 stays polite to the APIs while cutting wall-clock ~8x.
  const CONCURRENCY = 8
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < tools.length) {
      await checkOne(tools[next++])
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, tools.length) }, worker)
  )

  return { updates, upToDate, baselined, errors, warnings }
}

// ─────────────────────────────────────────────────────────────
// List Tools
// ─────────────────────────────────────────────────────────────

export interface ToolListItem {
  tool: Tool
  currentVersion: string | null
  lastAnalyzedVersion: string | null
  releaseDate: string | null
  hasUpdate: boolean
  isStale: boolean
  isLowStar: boolean
}

export interface GroupedTools {
  category: string
  categoryName: string
  tools: ToolListItem[]
}

export interface ListResult {
  groups: GroupedTools[]
  totalTools: number
  staleCount: number
  lowStarCount: number
}

/**
 * Get a grouped list of tools with their status
 */
export function listTools(
  registry: Registry,
  versions: Versions,
  options: ListOptions = {}
): ListResult {
  const { category, hasUpdates, minStars } = options
  const starThreshold = minStars ?? MIN_STARS_THRESHOLD

  let tools = [...registry.tools]

  if (category) {
    tools = tools.filter(t => t.category === category)
  }

  if (hasUpdates) {
    tools = tools.filter(t => {
      const vd = versions.tools[t.id]
      return vd?.currentVersion && vd?.lastAnalyzedVersion && vd.currentVersion !== vd.lastAnalyzedVersion
    })
  }

  // Build tool items
  const items: ToolListItem[] = tools.map(tool => {
    const vd = versions.tools[tool.id] ?? {}
    const currentVersion = vd.currentVersion ?? null
    const lastAnalyzedVersion = vd.lastAnalyzedVersion ?? null
    const releaseDate = vd.latestReleaseDate ?? null

    const hasUpdate = Boolean(
      currentVersion && lastAnalyzedVersion && currentVersion !== lastAnalyzedVersion
    )

    const isStale = Boolean(
      releaseDate && (Date.now() - new Date(releaseDate).getTime()) > STALE_THRESHOLD
    )

    const isLowStar = typeof tool.stars === 'number' && tool.stars < starThreshold

    return { tool, currentVersion, lastAnalyzedVersion, releaseDate, hasUpdate, isStale, isLowStar }
  })

  // Group by category
  const grouped: Record<string, ToolListItem[]> = {}
  for (const item of items) {
    const cat = item.tool.category
    if (!grouped[cat]) {
      grouped[cat] = []
    }
    grouped[cat].push(item)
  }

  // Build result
  const groups: GroupedTools[] = Object.entries(grouped).map(([cat, catTools]) => ({
    category: cat,
    categoryName: registry.categories[cat]?.name ?? cat,
    tools: catTools
  }))

  const staleCount = items.filter(i => i.isStale).length
  const lowStarCount = items.filter(i => i.isLowStar).length

  return { groups, totalTools: tools.length, staleCount, lowStarCount }
}

// ─────────────────────────────────────────────────────────────
// Changelog
// ─────────────────────────────────────────────────────────────

export interface ChangelogRelease {
  tag: string
  name?: string
  date?: string
  body: string[]
}

export interface ChangelogCommit {
  sha: string
  date?: string
  message: string
}

export interface ChangelogResult {
  tool: Tool
  type: 'releases' | 'changelog-file' | 'commits' | 'web'
  releases?: ChangelogRelease[]
  commits?: ChangelogCommit[]
  /** The page to read (type: web) — radar fetches the version, not the notes */
  url?: string
  /** Raw markdown slice of the repo's changelog file (type: changelog-file) */
  markdown?: string
  /** Which file the markdown came from, e.g. CHANGELOG.md */
  path?: string
  /** Set when the result may be incomplete — surface this, never hide it */
  warning?: string
  error?: string
}

/**
 * Resolve the GitHub repo to read release notes from. github tools use
 * their source directly; npm/pypi packages bridge via registry metadata —
 * bridgedPackage is set only then, and scopes monorepo tag matching to the
 * tracked package.
 */
async function resolveChangelogRepo(
  tool: Tool
): Promise<{ repo: string | null; bridgedPackage: string | null }> {
  if (tool.type === 'github') {
    const repo = typeof tool.source === 'string' ? tool.source : tool.source.repo ?? null
    return { repo, bridgedPackage: null }
  }

  const pkg = typeof tool.source === 'string' ? tool.source : tool.source.package
  if (!pkg) return { repo: null, bridgedPackage: null }

  if (tool.type === 'npm') {
    return { repo: extractGitHubRepo(await getNPMRepoUrl(pkg)), bridgedPackage: pkg }
  }
  if (tool.type === 'pypi') {
    return { repo: extractGitHubRepo(await getPyPIRepoUrl(pkg)), bridgedPackage: pkg }
  }
  if (tool.type === 'nuget') {
    return { repo: extractGitHubRepo(await getNuGetRepoUrl(pkg)), bridgedPackage: pkg }
  }
  return { repo: null, bridgedPackage: null }
}

/**
 * A path inside a repo, normalized — or null when it is not one. The value
 * comes from registry.json and ends up in a URL and in
 * `git show HEAD:<path>`, so nothing but plain path segments gets through.
 */
function repoPath(value: string | null | undefined): string | null {
  if (!value) return null
  const path = value.replace(/^\.?\//, '').replace(/\/$/, '')
  const ok = /^[\w@.+-]+(?:\/[\w@.+ -]+)*$/.test(path) && !path.split('/').includes('..')
  return ok ? path : null
}

/**
 * The tool's `source.changelog`: a file in its repo, or a page. A value
 * written beside `source` instead of inside it is read by nothing — said
 * out loud rather than dropped, like a misplaced `pattern`.
 */
function changelogHint(tool: Tool): { path?: string; url?: string; warning?: string } {
  // unknown: registry.json is hand-edited, and a list or a number here
  // must be refused, not crash the command
  const raw: unknown = typeof tool.source === 'object' ? tool.source.changelog : undefined
  if (raw === undefined || raw === null || raw === '') {
    return 'changelog' in tool
      ? { warning: `"changelog" belongs inside "source" for ${tool.id} — where it is, nothing reads it.` }
      : {}
  }
  if (typeof raw !== 'string') {
    return { warning: `source.changelog for ${tool.id} must be one string (a file path or an https URL) — ignored.` }
  }
  if (/^https:\/\/\S+$/.test(raw)) return { url: raw }
  const path = repoPath(raw)
  return path
    ? { path }
    : { warning: `source.changelog "${raw}" is neither an https URL nor a file path inside the repo — ignored.` }
}

// ─────────────────────────────────────────────────────────────
// Changelog file parsing
// ─────────────────────────────────────────────────────────────

/** A markdown heading that names a release version, e.g. "## [1.2.3] - 2026-01-01" */
const VERSION_HEADING = /^#{1,4}\s.*?\bv?(\d+(?:\.\d+){1,3}(?:-[\w.]+)?)\b/

export interface ChangelogFileSlice {
  markdown: string
  /** version sections included in the slice */
  sections: number
  anchorFound: boolean
  /** true = older sections exist beyond the cap (no-anchor case only) */
  truncated: boolean
}

/**
 * Slice a changelog file down to the sections newer than sinceVersion.
 * Returns null when the file has no recognizable version headings.
 * Mirrors getGitHubReleasesSince semantics: an unfound anchor caps the
 * slice at maxSections and the caller must surface incompleteness.
 */
export function sliceChangelogSince(
  content: string,
  sinceVersion: string | null,
  maxSections = 10
): ChangelogFileSlice | null {
  const lines = content.split(/\r?\n/)
  const headings: Array<{ line: number; version: string }> = []
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(VERSION_HEADING)
    if (match) headings.push({ line: i, version: match[1] })
  }
  if (headings.length === 0) return null

  // One section per heading. Changelogs are usually newest-first, but
  // appended (oldest-first) files exist — taking "before the anchor" in
  // such a file would silently return the OLDEST sections, so detect the
  // order via first/last version and normalize to newest-first.
  const sections = headings.map((h, i) => ({
    version: h.version,
    text: lines.slice(h.line, headings[i + 1]?.line ?? lines.length).join('\n')
  }))
  const num = (v: string): number[] => v.split('.').map(n => parseInt(n, 10))
  const cmpVer = (a: string, b: string): number => {
    const [pa, pb] = [num(a), num(b)]
    return pa[0] - pb[0] || (pa[1] ?? 0) - (pb[1] ?? 0) || (pa[2] ?? 0) - (pb[2] ?? 0)
  }
  if (sections.length > 1 && cmpVer(sections[0].version, sections[sections.length - 1].version) < 0) {
    sections.reverse()
  }

  const target = sinceVersion?.replace(/^v/, '') ?? null
  const anchor = target === null ? -1 : sections.findIndex(s => s.version === target)
  const end = anchor >= 0 ? anchor : Math.min(maxSections, sections.length)

  return {
    markdown: sections.slice(0, end).map(s => s.text).join('\n').trim(),
    sections: end,
    anchorFound: target === null || anchor >= 0,
    truncated: target === null && sections.length > maxSections
  }
}

/** The files a repo's own changelog usually lives in, in lookup order */
const CHANGELOG_PATHS = ['CHANGELOG.md', 'CHANGES.md']

/**
 * Where to look for this tool's changelog file: the path the registry
 * names first, then the repo root. `own` is the named one — the user says
 * it belongs to the tracked tool, whereas a root file reached through a
 * package bridge may cover other packages.
 */
function changelogCandidates(hintPath: string | undefined): { paths: string[]; own: Set<string> } {
  const own = hintPath ? [hintPath] : []
  return { paths: [...new Set([...own, ...CHANGELOG_PATHS])], own: new Set(own) }
}

/**
 * Turn a changelog file's text into a result, or null when it has no
 * version sections to show. `leadWarning` goes first — it is how a caller
 * says the file was read by a weaker route.
 */
function changelogFromFile(
  tool: Tool,
  source: string,
  path: string,
  text: string,
  sinceVersion: string | null,
  bridgedPackage: string | null,
  leadWarning?: string
): ChangelogResult | null {
  const slice = sliceChangelogSince(text, sinceVersion)
  if (!slice || slice.sections === 0) return null

  let fileWarning: string | undefined
  if (!slice.anchorFound) {
    fileWarning =
      `Anchor version ${sinceVersion} not found in ${path} — ` +
      `showing the ${slice.sections} newest sections; the range may be incomplete.`
  } else if (slice.truncated) {
    fileWarning = `Showing only the ${slice.sections} newest sections of ${path} — older entries omitted.`
  }

  // A bridged package reads the REPO's changelog file — in a monorepo
  // that file (and its version anchors) may belong to other packages
  const bridgeWarning = bridgedPackage
    ? `${path} read from ${source} via the ${bridgedPackage} package bridge — ` +
      'if that repo is a monorepo, sections may cover other packages.'
    : undefined

  return {
    tool,
    type: 'changelog-file',
    path,
    markdown: slice.markdown,
    warning: [leadWarning, fileWarning, bridgeWarning].filter(Boolean).join(' ') || undefined
  }
}

/**
 * What is left when the GitHub API refuses (`apiError`): the repo's
 * changelog file by a route that needs no API, and failing that, the
 * releases page handed to the agent — the same deal a `web` tool gets.
 * Returns null when nothing answered, so the caller reports the error.
 */
async function changelogWithoutApi(
  tool: Tool,
  source: string,
  sinceVersion: string | null,
  currentVersion: string | null,
  bridgedPackage: string | null,
  apiError: unknown,
  candidates: { paths: string[]; own: Set<string> },
  hintUrl: string | undefined
): Promise<ChangelogResult | null> {
  const reason = describeApiError(apiError)
  // The page the registry names beats the releases page: the user put it
  // there because that is where this tool's notes are
  const url = hintUrl ?? `https://github.com/${source}/releases`

  const file = await getRepoFileWithoutApi(source, candidates.paths)
  if (file) {
    const result = changelogFromFile(
      tool,
      source,
      file.path,
      file.text,
      sinceVersion,
      candidates.own.has(file.path) ? null : bridgedPackage,
      `GitHub API unavailable (${reason}) — ${file.path} was read ${file.via === 'git' ? 'with git' : 'as a raw file'} ` +
        `instead, and GitHub release notes were NOT read. If the file looks behind, compare with ${url}.`
    )
    if (result) return result
  }

  // A file that was read but shows nothing after the anchor is not proof
  // of "no changes" — release notes can be ahead of it
  const fileState = file
    ? `${file.path} shows no section newer than ${sinceVersion ?? 'its start'}`
    : 'no changelog file reachable without it'

  // Last resort before handing over empty-handed: what was committed.
  // Subjects are no release notes, and the warning says so.
  const log = await getCommitsWithoutApi(source, sinceVersion)
  if (log && log.commits.length > 0) {
    const range = !log.anchorFound
      ? `Anchor ${sinceVersion ?? '(none)'} not resolvable — showing only the latest ${log.commits.length} commits; the range may be incomplete.`
      : log.truncated
        ? `Showing the newest ${log.commits.length} commits since ${sinceVersion} — radar's commit fetch limit reached; oldest commits omitted.`
        : ''
    const bridge = bridgedPackage
      ? `These are commits of the whole ${source} repo, reached via the ${bridgedPackage} package bridge.`
      : ''
    return {
      tool,
      type: 'commits',
      commits: log.commits,
      warning: [
        `GitHub API unavailable (${reason}) and ${fileState} — these are commit subjects read with git, ` +
          `NOT release notes. For the notes themselves fetch ${url}.`,
        range,
        bridge
      ]
        .filter(Boolean)
        .join(' ')
    }
  }

  // Hand over only when something answered: with no network at all the
  // agent could not fetch the page either, and an error is the honest result
  if (!(apiError instanceof HttpError) && !file && !log) return null

  return {
    tool,
    type: 'web',
    url,
    warning:
      `radar could not read release notes for ${source} — GitHub API unavailable (${reason}) and ` +
      `${fileState}. Fetch ${url} yourself and analyze ` +
      `${sinceVersion ?? '(no baseline)'} → ${currentVersion ?? '(unknown)'}. ` +
      'Nothing shown here does not mean nothing changed.'
  }
}

/**
 * Get changelog/release notes for a tool.
 *
 * The analysis range is lastAnalyzedVersion → newest: releases are
 * paginated back to the anchor so nothing in the range is lost, and
 * bodies are returned untruncated — the agent decides what matters.
 */
export async function getChangelog(
  registry: Registry,
  toolId: string,
  versions?: Versions
): Promise<ChangelogResult | null> {
  const result = await readChangelog(registry, toolId, versions)
  if (!result || result.tool.type === 'web') return result

  // A changelog setting that could not be used is said on every result
  const { warning } = changelogHint(result.tool)
  return warning
    ? { ...result, warning: [warning, result.warning].filter(Boolean).join(' ') }
    : result
}

async function readChangelog(
  registry: Registry,
  toolId: string,
  versions?: Versions
): Promise<ChangelogResult | null> {
  const tool = registry.tools.find(
    t => t.id === toolId || t.name.toLowerCase().includes(toolId.toLowerCase())
  )

  if (!tool) {
    return null
  }

  const versionData = versions?.tools[tool.id]

  // A web tool has no repo to page through. Radar hands over the URL and
  // the range instead of scraping — rendering HTML into readable notes is
  // the agent's job, and a stripped-markup guess would look exhaustive
  // while quietly dropping half the page.
  if (tool.type === 'web') {
    const { url } = webSource(tool)
    if (!url) {
      return { tool, type: 'web', error: `No URL for ${tool.name}` }
    }
    const from = versionData?.lastAnalyzedVersion ?? '(no baseline)'
    const to = versionData?.currentVersion ?? '(unknown)'
    return {
      tool,
      type: 'web',
      url,
      warning:
        `radar does not read this page — fetch ${url} yourself and analyze ` +
        `${from} → ${to}. Only the version string is machine-checked.`
    }
  }

  const resolved = await resolveChangelogRepo(tool)
  // The value is interpolated into API and raw-file URLs: only owner/repo
  const source =
    resolved.repo && /^[A-Za-z0-9][\w.-]*\/[\w.-]+$/.test(resolved.repo) ? resolved.repo : null
  const { bridgedPackage } = resolved
  const hint = changelogHint(tool)
  const candidates = changelogCandidates(hint.path)

  if (!source) {
    return {
      tool,
      type: 'releases',
      error: `No GitHub repo resolvable for ${tool.name} (type: ${tool.type})`
    }
  }

  const sinceVersion = versionData?.lastAnalyzedVersion ?? null

  try {
    const { releases, anchorFound, truncated } = await getGitHubReleasesSince(
      source,
      sinceVersion,
      5,
      bridgedPackage
    )

    if (releases.length > 0) {
      // Release warnings describe the releases shown, so they exist only
      // here. A repo with no releases cannot "miss" its anchor among them;
      // the fallbacks below judge their own range.
      let warning: string | undefined
      if (sinceVersion && !anchorFound) {
        warning =
          `Anchor version ${sinceVersion} not found among ${source} release tags — ` +
          `showing the ${releases.length} newest releases; the range may be incomplete.`
      } else if (truncated) {
        warning = `Release list truncated at ${releases.length} — older entries not fetched.`
      }

      const changelogReleases: ChangelogRelease[] = releases.map((r: GitHubRelease) => ({
        tag: r.tag_name,
        name: r.name && r.name !== r.tag_name ? r.name : undefined,
        date: r.published_at?.slice(0, 10),
        body: r.body
          ? r.body
              .replace(/\r\n/g, '\n')
              .split('\n')
              .filter(line => line.trim())
          : []
      }))

      return { tool, type: 'releases', releases: changelogReleases, warning }
    }

    // No releases → try the repo's changelog file before bare commits:
    // many projects (npm libs especially) tag without GitHub releases but
    // keep a CHANGELOG.md, which is far better analysis material.
    for (const path of candidates.paths) {
      const text = await getGitHubFileText(source, path)
      if (!text) continue
      const fromFile = changelogFromFile(
        tool,
        source,
        path,
        text,
        sinceVersion,
        candidates.own.has(path) ? null : bridgedPackage
      )
      if (fromFile) return fromFile
    }

    // Fall back to commits. With an anchor, the compare API covers the
    // exact range; without one (or if the ref is gone) a fixed window is
    // all we have — and that is said out loud, never implied complete.
    let commits: GitHubCommit[]
    let commitWarning: string | undefined

    const sinceResult = sinceVersion ? await getGitHubCommitsSince(source, sinceVersion) : null

    if (sinceResult?.anchorFound) {
      commits = sinceResult.commits
      if (sinceResult.truncated) {
        commitWarning =
          `Showing ${commits.length} of ${sinceResult.totalCommits} commits since ` +
          `${sinceVersion} — radar's commit fetch limit reached; oldest commits omitted.`
      }
    } else {
      const COMMIT_WINDOW = 10
      commits = await getGitHubCommits(source, COMMIT_WINDOW)
      commitWarning =
        commits.length > 0
          ? `No releases found and anchor ${sinceVersion ?? '(none)'} not resolvable — ` +
            `showing only the latest ${commits.length} commits; the range may be incomplete.`
          : `No releases, changelog file or commits could be read from ${source} — ` +
            'nothing to show, which does not mean nothing changed.'
    }

    if (commits.length > 0) {
      const changelogCommits: ChangelogCommit[] = commits.map((c: GitHubCommit) => ({
        sha: c.sha.slice(0, 7),
        date: c.commit.author.date?.slice(0, 10),
        message: c.commit.message.split('\n')[0]
      }))

      return {
        tool,
        type: 'commits',
        commits: changelogCommits,
        warning: commitWarning
      }
    }

    // An empty result is complete only when the compare API resolved the
    // anchor and found nothing after it; every other path set a warning.
    return { tool, type: 'releases', releases: [], warning: commitWarning }
  } catch (err) {
    const withoutApi = await changelogWithoutApi(
      tool,
      source,
      sinceVersion,
      versionData?.currentVersion ?? null,
      bridgedPackage,
      err,
      candidates,
      hint.url
    )
    if (withoutApi) return withoutApi

    return {
      tool,
      type: 'releases',
      error: err instanceof Error ? err.message : 'Unknown error'
    }
  }
}
