/**
 * Version History Module
 *
 * Track version changes over time with semantic versioning analysis.
 */

import type { VersionData, VersionHistoryEntry, VersionChangeType, PendingSince } from './types.ts'

// ─────────────────────────────────────────────────────────────
// SemVer Parsing
// ─────────────────────────────────────────────────────────────

interface ParsedVersion {
  major: number
  minor: number
  patch: number
  prerelease: string | null
  raw: string
}

/**
 * Parse a version string into components
 *
 * Supports formats: 1.2.3, v1.2.3, 1.2.3-beta.1
 */
export function parseVersion(version: string): ParsedVersion | null {
  if (!version) return null

  // Remove 'v' prefix
  const clean = version.replace(/^v/, '').trim()

  // Match semver pattern
  const match = clean.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-(.+))?$/)

  if (!match) return null

  return {
    major: parseInt(match[1], 10) || 0,
    minor: parseInt(match[2], 10) || 0,
    patch: parseInt(match[3], 10) || 0,
    prerelease: match[4] || null,
    raw: version
  }
}

/**
 * A version as people read it: `v1.2.3` for a bare dotted version, and every
 * other shape exactly as stored. Tag-style ids (`bun-v1.4.5`), commit anchors
 * (`commit-83021e2`) and already-prefixed versions would only be mangled by a
 * blind `v`, and a dotless number (a date-like `2026-11-01`) is not one.
 */
export function formatVersion(version: string): string {
  return /^\d+\.\d+(?:\.\d+)?(?:[-+].+)?$/.test(version) ? `v${version}` : version
}

/**
 * Determine the type of version change
 */
export function getVersionChangeType(
  oldVersion: string | null,
  newVersion: string | null
): VersionChangeType {
  if (!oldVersion || !newVersion) return 'unknown'

  const oldParsed = parseVersion(oldVersion)
  const newParsed = parseVersion(newVersion)

  if (!oldParsed || !newParsed) return 'unknown'

  // Major bump first: 2.0.0-beta.1 after 1.x is a breaking jump, not a
  // cosmetic prerelease
  if (newParsed.major > oldParsed.major) {
    return 'major'
  }

  // Check prerelease
  if (newParsed.prerelease && !oldParsed.prerelease) {
    return 'prerelease'
  }

  // Minor bump
  if (newParsed.major === oldParsed.major && newParsed.minor > oldParsed.minor) {
    return 'minor'
  }

  // Patch bump
  if (
    newParsed.major === oldParsed.major &&
    newParsed.minor === oldParsed.minor &&
    newParsed.patch > oldParsed.patch
  ) {
    return 'patch'
  }

  return 'unknown'
}

/**
 * Check if a version change is likely breaking
 */
export function isBreakingChange(changeType: VersionChangeType): boolean {
  return changeType === 'major'
}

// ─────────────────────────────────────────────────────────────
// History Management
// ─────────────────────────────────────────────────────────────

/** Maximum history entries to keep */
const MAX_HISTORY_ENTRIES = 50

/**
 * Append a version to history if it's new
 *
 * Modifies versionData in place.
 */
export function appendVersionHistory(
  versionData: VersionData,
  newVersion: string,
  releaseDate: string | null
): VersionHistoryEntry | null {
  // Initialize history if needed
  if (!versionData.history) {
    versionData.history = []
  }

  // Check if this version is already in history
  const exists = versionData.history.some(h => h.version === newVersion)
  if (exists) return null

  // Get the previous version for comparison
  const lastEntry = versionData.history[0]
  const lastVersion = lastEntry?.version ?? versionData.lastAnalyzedVersion ?? null

  // Determine change type
  const changeType = getVersionChangeType(lastVersion, newVersion)

  // Create history entry
  const entry: VersionHistoryEntry = {
    version: newVersion,
    date: releaseDate ?? new Date().toISOString(),
    type: changeType,
    breaking: isBreakingChange(changeType)
  }

  // Prepend to history (newest first)
  versionData.history.unshift(entry)

  // Trim history if too long
  if (versionData.history.length > MAX_HISTORY_ENTRIES) {
    versionData.history = versionData.history.slice(0, MAX_HISTORY_ENTRIES)
  }

  return entry
}

/**
 * Get version history for a tool
 */
export function getVersionHistory(versionData: VersionData): VersionHistoryEntry[] {
  return versionData.history ?? []
}

/**
 * Get breaking changes from history
 */
export function getBreakingChanges(versionData: VersionData): VersionHistoryEntry[] {
  return (versionData.history ?? []).filter(h => h.breaking)
}

/**
 * Get major version changes from history
 */
export function getMajorChanges(versionData: VersionData): VersionHistoryEntry[] {
  return (versionData.history ?? []).filter(h => h.type === 'major')
}

// ─────────────────────────────────────────────────────────────
// Pending-change classification (weekly digest)
// ─────────────────────────────────────────────────────────────

interface TaggedVersion {
  prefix: string
  major: number
  minor: number
  patch: number
  prerelease: string | null
}

/**
 * Split a release id into a non-digit prefix and a dotted `N.N[.N]` core.
 *
 * Stricter than parseVersion on purpose: a date (`2026-11-01`) or a bare
 * integer would parse there as a huge major and fire a false alert.
 */
export function parseTaggedVersion(version: string): TaggedVersion | null {
  const match = version
    .trim()
    .match(/^(\D*?)(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/)
  if (!match) return null
  return {
    prefix: match[1],
    major: parseInt(match[2], 10),
    minor: parseInt(match[3], 10),
    patch: match[4] ? parseInt(match[4], 10) : 0,
    prerelease: match[5] ?? null
  }
}

export interface VersionForm {
  /** Everything before the trailing number group, taken literally */
  head: string
  /** The separator joining the trailing numbers, '' for a single number */
  separator: string
  /** The trailing numbers as digit strings, most significant first */
  numbers: string[]
}

/**
 * Split a release id into a literal head and its trailing number group:
 * `release/2026-12-09` → head `release/`, numbers 2026, 12, 09.
 *
 * Only the TRAILING group counts, joined by one and the same separator.
 * Digits further left belong to the name — `x64-v1.5.0` and `x86-v1.5.0`
 * are different products, not two points on one line — so they stay in
 * the head. Null when the id cannot be ordered this way: no trailing
 * number, a commit pin (a hash is not a counter), or a date written
 * least-significant-first (`11-30-2026`), whose numbers do not sort.
 */
export function versionForm(version: string): VersionForm | null {
  if (version.startsWith('commit-')) return null
  const match = version.match(/(\d+)(?:([._/-])(\d+(?:\2\d+)*))?$/)
  if (!match) return null

  const separator = match[2] ?? ''
  const numbers = separator ? [match[1], ...match[3].split(separator)] : [match[1]]
  const last = numbers[numbers.length - 1]
  const yearLast =
    numbers.length === 3 && last.length === 4 && numbers.slice(0, 2).every(n => Number(n) <= 31)
  if (yearLast) return null

  return { head: version.slice(0, match.index), separator, numbers }
}

/** Same line of releases: same head, same separator, same count of numbers */
export function sameForm(a: VersionForm, b: VersionForm): boolean {
  return a.head === b.head && a.separator === b.separator && a.numbers.length === b.numbers.length
}

/**
 * Order two ids of the same form: positive when `b` is the later one.
 * Compares digit strings, not Numbers — a timestamp tag can be longer than
 * a double holds exactly.
 */
export function compareForms(a: VersionForm, b: VersionForm): number {
  for (let i = 0; i < a.numbers.length; i++) {
    const [x, y] = [a.numbers[i].replace(/^0+(?=\d)/, ''), b.numbers[i].replace(/^0+(?=\d)/, '')]
    if (x.length !== y.length) return y.length - x.length
    if (x !== y) return y > x ? 1 : -1
  }
  return 0
}

/**
 * Size of the change from the analyzed anchor to the current version.
 *
 * A prefix (`v`, `bun-v`, `release-`) is ignored only when both sides carry
 * the very same one; anything else that is not a dotted version on both
 * sides — commit pins, mismatched prefixes, dates — is `unknown`, never
 * dropped. Major means a higher major number than the anchor, so a major
 * that landed between two checks still counts.
 */
export function classifyChange(anchor: string, current: string): VersionChangeType {
  const from = parseTaggedVersion(anchor)
  const to = parseTaggedVersion(current)
  if (!from || !to || from.prefix !== to.prefix) return 'unknown'

  if (to.major > from.major) return 'major'
  if (to.major < from.major) return 'unknown'

  const core = to.minor !== from.minor ? to.minor - from.minor : to.patch - from.patch
  // Ordering first: a move back is a downgrade even onto a prerelease
  if (core < 0) return 'unknown'
  if (core > 0) {
    if (to.prerelease) return 'prerelease'
    return to.minor > from.minor ? 'minor' : 'patch'
  }
  // Same core: the final release after its prerelease is the smallest real
  // step; another prerelease of it stays prerelease. A release followed by
  // a prerelease of itself, or the same version, is no step forward.
  if (from.prerelease && !to.prerelease) return 'patch'
  if (from.prerelease && to.prerelease && from.prerelease !== to.prerelease) return 'prerelease'
  return 'unknown'
}

/**
 * Compute pending-since from the tool's state AS LOADED — before this run
 * appends the current version to history.
 *
 * History entries carry the release date only when the source returned one
 * and the observation time otherwise; nothing in an entry says which, so the
 * committed `latestReleaseDate` decides: null means the source gives no
 * dates, and every history date is a lower bound.
 */
export function getPendingSince(
  versionData: VersionData,
  currentVersion: string,
  publishedAt: string | null
): PendingSince | null {
  const history = versionData.history ?? []
  const anchor = versionData.lastAnalyzedVersion
  const anchorIndex = anchor ? history.findIndex(h => h.version === anchor) : -1

  // Newest-first: the entry just before the anchor is the first one ahead of it
  if (anchorIndex > 0) {
    return { date: history[anchorIndex - 1].date, exact: versionData.latestReleaseDate != null }
  }

  const currentDate = publishedAt ?? history.find(h => h.version === currentVersion)?.date ?? null
  return currentDate ? { date: currentDate, exact: false } : null
}
