/**
 * Weekly Digest
 *
 * Turns a CheckResult into the digest issue the weekly action maintains:
 * the body is the current state (edits notify nobody), the alerts are the
 * only things worth a comment (comments notify). Pure — `now` is injected.
 */

import { parseTaggedVersion } from './history.ts'
import type { CheckResult, Digest, DigestAlert, PendingSince, UpdateInfo } from './types.ts'

const WEEK_MS = 7 * 24 * 60 * 60 * 1000

function weeksSince(date: string, now: Date): number | null {
  const then = Date.parse(date)
  if (Number.isNaN(then)) return null
  return Math.max(0, Math.floor((now.getTime() - then) / WEEK_MS))
}

function formatAge(weeks: number): string {
  if (weeks === 0) return 'under a week'
  return weeks === 1 ? '1 week' : `${weeks} weeks`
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
  const age = `oldest for ${oldest.exact ? '' : '≥ '}${formatAge(oldest.weeks)}`
  return unknown > 0 ? `${count}, ${age}, age unknown for ${unknown}` : `${count}, ${age}`
}

function pendingLine(u: UpdateInfo, now: Date): string {
  const age = datedAge(u.pendingSince, now)
  const since = u.pendingSince && age
    ? `pending since ${u.pendingSince.exact ? '' : '≥ '}${u.pendingSince.date.slice(0, 10)} (${age.exact ? '' : '≥ '}${formatAge(age.weeks)})`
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
      ...result.errors.map(e => `- **${e.tool.name}**: ${e.error}`)
    )
  }
  const warnings = result.warnings
  if (warnings.length > 0) {
    lines.push(
      '',
      '### Checked without the GitHub API — versions from git tags, release dates unknown',
      ...warnings.map(w => `- **${w.tool.name}**: ${w.warning}`)
    )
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
