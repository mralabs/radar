/**
 * Git transport — reading GitHub over the git protocol when the API refuses.
 *
 * Some environments allow `git` to reach github.com but answer 403 for
 * api.github.com (a sandbox proxy scoped to the session's own repos), and an
 * anonymous run hits the same wall at 60 req/h. Tags and files are still
 * readable with git there.
 *
 * A sibling of radar.ts, like auth.ts and for the same reason: shelling out is
 * an environment concern, and core/ stays subprocess-free. Core sees only the
 * GitTransport interface.
 */

import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GitTransport } from './core/index.ts'

/** ls-remote is one round trip; a repo with tens of thousands of tags still answers fast */
export const GIT_LS_REMOTE_TIMEOUT_MS = 15000
/** A blobless depth-1 clone downloads one commit and its trees — no file contents */
export const GIT_CLONE_TIMEOUT_MS = 30000
/** `git show` on that clone fetches exactly one blob */
export const GIT_SHOW_TIMEOUT_MS = 15000

export interface GitExecResult {
  ok: boolean
  stdout: string
}

/** Injectable seam — tests pass a fake instead of spawning a real git */
export type GitExec = (args: string[], timeoutMs: number) => Promise<GitExecResult>

/**
 * Run git with an argument ARRAY — nothing here goes through a shell.
 *
 * The two env vars are what keep a wrong or private repo from hanging the
 * run: GitHub answers an unknown repo with an auth challenge, and git would
 * otherwise ask for a password — on the terminal (GIT_TERMINAL_PROMPT), in
 * a desktop dialog (GIT_ASKPASS, which a credential helper still precedes,
 * so a configured login keeps working; GCM_INTERACTIVE for Git Credential
 * Manager) or through ssh (BatchMode).
 */
export const execGit: GitExec = (args, timeoutMs) =>
  new Promise(resolve => {
    execFile(
      'git',
      args,
      {
        timeout: timeoutMs,
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
        windowsHide: true,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GIT_ASKPASS: 'true',
          GCM_INTERACTIVE: 'never',
          // Only matters where a config rewrites https://github.com/ to ssh;
          // a user's own ssh command is left alone
          GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -oBatchMode=yes'
        }
      },
      // Missing git, a timeout and a non-zero exit all arrive as `error`
      (error, stdout) => resolve({ ok: !error, stdout: stdout ?? '' })
    )
  })

/** A treeless clone cut off at a tag downloads only the commits after it */
export const GIT_LOG_CLONE_TIMEOUT_MS = 45000

/** A tag name safe to hand to git as a value: no leading dash, no odd characters */
const REF = /^[A-Za-z0-9][\w./@+-]*$/

/** "owner/repo" and nothing else — the value is interpolated into a URL */
const REPO = /^[A-Za-z0-9][\w.-]*\/[\w.-]+$/

function repoUrl(repo: string): string | null {
  return REPO.test(repo) ? `https://github.com/${repo}.git` : null
}

/**
 * The real GitTransport. Every failure is null: the fallback is
 * best-effort, and the caller already holds the API error to report.
 */
export function createGitTransport(exec: GitExec = execGit): GitTransport {
  return {
    async listRefs(repo, what) {
      const url = repoUrl(repo)
      if (!url) return null
      const args =
        what === 'tags' ? ['ls-remote', '--tags', '--refs', url] : ['ls-remote', url, 'HEAD']
      const result = await exec(args, GIT_LS_REMOTE_TIMEOUT_MS)
      return result.ok ? result.stdout : null
    },

    async readFirstFile(repo, paths) {
      const url = repoUrl(repo)
      if (!url) return null

      // Declared outside so a failed mkdtemp (read-only tmp) is a null too
      let dir: string | null = null
      try {
        dir = await mkdtemp(join(tmpdir(), 'radar-git-'))
        // --filter=blob:none + --no-checkout: the clone carries no file
        // contents, so its cost does not grow with the repo's size the way
        // a plain shallow clone's does
        const clone = await exec(
          ['clone', '--depth', '1', '--filter=blob:none', '--no-checkout', '--quiet', url, dir],
          GIT_CLONE_TIMEOUT_MS
        )
        if (!clone.ok) return null

        for (const path of paths) {
          const shown = await exec(['-C', dir, 'show', `HEAD:${path}`], GIT_SHOW_TIMEOUT_MS)
          if (shown.ok && shown.stdout) return { path, text: shown.stdout }
        }
        return null
      } catch {
        return null
      } finally {
        if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {})
      }
    },

    async listCommits(repo, since, limit) {
      const url = repoUrl(repo)
      if (!url || !Number.isInteger(limit) || limit < 1) return null

      // --filter=tree:0 --bare: commit objects only, no trees, no files.
      // A tag anchor cuts history at the tag (--shallow-exclude), so the
      // clone holds exactly the range. A commit anchor cannot be named to
      // the server, so the newest `limit` are fetched and git works out
      // `<commit>..HEAD` — which fails, correctly, when the commit is not
      // among them.
      const base = ['clone', '--bare', '--quiet', '--filter=tree:0', '--no-tags', '--single-branch']
      let cut: string[]
      let range = 'HEAD'
      if (since === null) {
        cut = ['--depth', String(limit)]
      } else if ('tag' in since) {
        if (!REF.test(since.tag)) return null
        cut = [`--shallow-exclude=${since.tag}`]
      } else {
        if (!/^[0-9a-f]{7,64}$/.test(since.commit)) return null
        cut = ['--depth', String(limit)]
        range = `${since.commit}..HEAD`
      }

      let dir: string | null = null
      try {
        dir = await mkdtemp(join(tmpdir(), 'radar-git-'))
        const clone = await exec([...base, ...cut, url, dir], GIT_LOG_CLONE_TIMEOUT_MS)
        if (!clone.ok) return null
        const log = await exec(
          ['-C', dir, 'log', `--max-count=${limit}`, '--format=%H%x09%cI%x09%s', range],
          GIT_SHOW_TIMEOUT_MS
        )
        return log.ok ? log.stdout : null
      } catch {
        return null
      } finally {
        if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {})
      }
    }
  }
}
