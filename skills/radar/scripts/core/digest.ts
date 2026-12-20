/**
 * Weekly Digest
 *
 * Turns a CheckResult into the digest issue the weekly action maintains:
 * the body is the current state (edits notify nobody), the alerts are the
 * only things worth a comment (comments notify). Pure — `now` is injected.
 */

import { parseTaggedVersion } from './history.ts'
import type { CheckResult, Digest, DigestAlert, PendingSince, UpdateInfo, WarningInfo } from './types.ts'

const WEEK_MS = 7 * 24 * 60 * 60 * 1000

export type WarningGroup =
  | WarningInfo
  | { cause: string; tools: Array<{ name: string; version: string }> }

/**
 * Check warnings, with the "version read from git tags" ones that share an
 * API error folded into one entry: a refused API produces that warning for
 * every GitHub tool, and the same long cause on each line buries the
 * warnings that are different. Nothing is dropped — every tool and its
 * version is still named — and a cause with a single tool stays as it was.
 */
export function groupWarnings(warnings: WarningInfo[]): WarningGroup[] {
  const byCause = new Map<string, WarningInfo[]>()
  for (const w of warnings) {
    if (!w.viaGit) continue
    byCause.set(w.viaGit.apiError, [...(byCause.get(w.viaGit.apiError) ?? []), w])
  }

  const out: WarningGroup[] = []
  const done = new Set<string>()
  for (const w of warnings) {
    const group = w.viaGit ? byCause.get(w.viaGit.apiError) ?? [] : []
    if (!w.viaGit || group.length < 2) {
      out.push(w)
    } else if (!done.has(w.viaGit.apiError)) {
      done.add(w.viaGit.apiError)
      out.push({
        cause:
          `GitHub API unavailable (${w.viaGit.apiError}) — ${group.length} versions were read from git tags ` +
          'instead. Release dates unknown; a tag is not always a published release.',
        tools: group.map(g => ({ name: g.tool.name, version: g.viaGit?.version ?? '' }))
      })
    }
  }
  return out
}

function weeksSince(date: string, now: Date): number | null {
  const then = Date.parse(date)
  if (Number.isNaN(then)) return null
  return Math.max(0, Math.floor((now.getTime() - then) / WEEK_MS))
}

/**
 * An age in weeks. A lower bound reads "≥ N weeks" — except under a week,
 * where "≥ under a week" bounds nothing and reads wrong: what is known
 * there is only that the date on record is under a week old.
 */
function formatAge(age: { weeks: number; exact: boolean }): string {
  const span = age.weeks === 0 ? 'under a week' : age.weeks === 1 ? '1 week' : `${age.weeks} weeks`
  if (age.exact) return span
  return age.weeks === 0 ? 'known for under a week' : `≥ ${span}`
}

/** Dated pending entries only; a date that does not parse counts as unknown */
function datedAge(p: PendingSince | null, now: Date): { weeks: number; exact: boolean } | null {
  if (!p) return null
  const weeks = weeksSince(p.date, now)
  return weeks === null ? null : { weeks, exact: p.exact }
}

function buildSummary(updates: UpdateInfo[], now: Date): string {
  if (updates.length === 0) return 'Nothing pending'

  const count = `${updates.length} ${updates.length === 1 ? 'tool' : 'tools'} pending`
  const ages = updates.map(u => datedAge(u.pendingSince, now))
  const dated = ages.filter(a => a !== null)
  const unknown = ages.length - dated.length

  if (dated.length === 0) return `${count}, age unknown`

  // Oldest by weeks; a lower bound there means "at least that old"
  const oldest = dated.reduce((a, b) => (b.weeks > a.weeks || (b.weeks === a.weeks && !b.exact) ? b : a))
  const age = oldest.weeks === 0 && !oldest.exact ? `oldest ${formatAge(oldest)}` : `oldest for ${formatAge(oldest)}`
  return unknown > 0 ? `${count}, ${age}, age unknown for ${unknown}` : `${count}, ${age}`
}

function pendingLine(u: UpdateInfo, now: Date): string {
  const age = datedAge(u.pendingSince, now)
  const since = u.pendingSince && age
    // A lower-bound date: the wait began then or earlier ("≥ <date>" read as "on or after")
    ? `pending since ${u.pendingSince.date.slice(0, 10)}${u.pendingSince.exact ? '' : ' or earlier'} (${formatAge(age)})`
    : 'pending since: unknown'
  return `- **${u.tool.name}**: ${u.lastVersion} → ${u.currentVersion} · ${u.change} · ${since}`
}

function buildAlerts(result: CheckResult): DigestAlert[] {
  const alerts: DigestAlert[] = []

  for (const u of result.updates) {
    if (u.change !== 'major') continue
    // classifyChange said major, so the current version parses
    const major = parseTaggedVersion(u.currentVersion)?.major
    alerts.push({
      key: `major:${u.tool.id}@${major}`,
      text: `**${u.tool.name}**: major update ${u.lastVersion} → ${u.currentVersion}`
    })
  }
  // Keyed on the tool, not the message: a changing error text is the same alert
  for (const e of result.errors) {
    alerts.push({
      key: `error:${e.tool.id}`,
      text: `**${e.tool.name}**: check failing — ${e.error}`
    })
  }
  for (const b of result.baselined) {
    alerts.push({
      key: `unbaselined:${b.tool.id}`,
      text: `**${b.tool.name}**: not baselined in the committed \`.radar/\` — updates cannot be reported until it is`
    })
  }
  return alerts
}

/**
 * Build the digest from a check result. Every update, error and baselined
 * tool appears in the body — it is never shorter than the result.
 */
export function buildDigest(result: CheckResult, now: Date): Digest {
  const summary = buildSummary(result.updates, now)
  const lines: string[] = [`**${summary}** (as of ${now.toISOString().slice(0, 10)})`]

  if (result.updates.length > 0) {
    lines.push('', '### Pending analysis', ...result.updates.map(u => pendingLine(u, now)))
  }
  if (result.errors.length > 0) {
    lines.push(
      '',
      '### ⚠ Check errors — these tools are not being tracked',
      ...result.errors.map(
        e =>
          `- **${e.tool.name}**: ${e.error}` +
          (e.pending ? ` — still waiting for analysis from an earlier check: ${e.pending.from} → ${e.pending.to}` : '')
      )
    )
  }
  if (result.warnings.length > 0) {
    lines.push('', '### ⚠ Versions that involve git tags, not only the GitHub API')
    for (const entry of groupWarnings(result.warnings)) {
      if ('tools' in entry) {
        lines.push(`- ${entry.cause}`, ...entry.tools.map(t => `  - **${t.name}**: ${t.version}`))
      } else {
        lines.push(`- **${entry.tool.name}**: ${entry.warning}`)
      }
    }
  }
  if (result.baselined.length > 0) {
    lines.push(
      '',
      '### Not baselined — missing from the committed `.radar/` state',
      ...result.baselined.map(b => `- **${b.tool.name}** (now at ${b.version}): run \`/radar\` locally and commit \`.radar/\``)
    )
  }
  lines.push('', 'Run `/radar` locally for analysis and recommendations, then commit `.radar/` — CI never commits.')

  return { summary, body: lines.join('\n'), alerts: buildAlerts(result) }
}
