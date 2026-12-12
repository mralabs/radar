/**
 * Research Module Types
 */

// ─────────────────────────────────────────────────────────────
// Tool Types
// ─────────────────────────────────────────────────────────────

export const TOOL_TYPES = ['github', 'pypi', 'npm', 'nuget', 'web'] as const
export type ToolType = (typeof TOOL_TYPES)[number]
export type ToolStatus = 'active' | 'inactive' | 'archived'

export interface ToolSource {
  package?: string
  repo?: string
  /** type: web — changelog / release notes page */
  url?: string
  /** type: web — regex overriding the default version match on that page */
  pattern?: string
  /**
   * Where else this tool's changelog lives: a file path inside its repo
   * (`docs/changelog.md`, `packages/core/CHANGELOG.md`) or an https page.
   * Used when release notes are not available — not instead of them.
   */
  changelog?: string
}

export interface Tool {
  id: string
  name: string
  category: string
  type: ToolType
  source: string | ToolSource
  url: string | null
  description?: string
  status: ToolStatus
  stars?: number
  features?: string[]
  tags?: string[]
  /** Curated analysis context — the agent reads and enriches this */
  notes?: string
}

export interface AddToolOptions {
  name?: string
  category?: string
  description?: string
  tags?: string[]
}

// ─────────────────────────────────────────────────────────────
// Registry Types
// ─────────────────────────────────────────────────────────────

export interface CategoryInfo {
  name: string
  description?: string
}

export interface Registry {
  version: string
  lastUpdated?: string
  categories: Record<string, CategoryInfo>
  tools: Tool[]
}

// ─────────────────────────────────────────────────────────────
// Version Types
// ─────────────────────────────────────────────────────────────

export type VersionChangeType = 'major' | 'minor' | 'patch' | 'prerelease' | 'unknown'

export interface VersionHistoryEntry {
  version: string
  date: string
  type: VersionChangeType
  breaking?: boolean
  highlights?: string[]
  /** 'git' = seen in git tags only; its date is when radar saw it, not a release date */
  source?: 'git'
}

export interface VersionData {
  currentVersion?: string | null
  /**
   * 'git' = currentVersion came from git tags because the API refused, and
   * the API has not confirmed it since. Absent for anything an API reported.
   */
  currentVersionSource?: 'git'
  lastAnalyzedVersion?: string | null
  latestReleaseDate?: string | null
  lastChecked?: string
  lastAnalyzedDate?: string
  lastError?: string
  /** Version history (append-only) */
  history?: VersionHistoryEntry[]
}

export interface Versions {
  lastChecked: string | null
  tools: Record<string, VersionData>
}

// ─────────────────────────────────────────────────────────────
// API Response Types
// ─────────────────────────────────────────────────────────────

export interface VersionResult {
  version: string | null
  publishedAt: string | null
  error: string | null
  /**
   * Set when the version did NOT come from the source's API: the GitHub
   * API failed with `apiError` and git tags answered instead. Such a
   * version has no release date and may be a tag without a release.
   */
  fallback?: { source: 'git'; apiError: string }
}

export interface GitHubRelease {
  tag_name: string
  name?: string
  body?: string
  published_at?: string
}

export interface GitHubTag {
  name: string
}

export interface GitHubCommit {
  sha: string
  commit: {
    author: {
      date?: string
    }
    message: string
  }
}

export interface PyPIResponse {
  info?: {
    version?: string
  }
  releases?: Record<string, Array<{ upload_time?: string }>>
}

export interface NPMResponse {
  'dist-tags'?: {
    latest?: string
  }
  time?: Record<string, string>
}

export interface NuGetResponse {
  versions?: string[]
  // Catalog entry for detailed info
  catalogEntry?: {
    version?: string
    published?: string
  }
}

// ─────────────────────────────────────────────────────────────
// Operation Options
// ─────────────────────────────────────────────────────────────

export interface CheckOptions {
  tool?: string | null
  category?: string | null
}

export interface ListOptions {
  category?: string
  hasUpdates?: boolean
  minStars?: number
}

// ─────────────────────────────────────────────────────────────
// Result Types
// ─────────────────────────────────────────────────────────────

export interface UpdateInfo {
  tool: Tool
  lastVersion: string
  currentVersion: string
  /** Size of the change from the analyzed anchor (lastVersion) */
  change: VersionChangeType
  /** Waiting since — null when no date is known at all */
  pendingSince: PendingSince | null
}

/** Since when a change has waited; `exact: false` = lower bound */
export interface PendingSince {
  date: string
  exact: boolean
}

export interface UpToDateInfo {
  tool: Tool
  version: string
}

export interface ErrorInfo {
  tool: Tool
  error: string
  /**
   * The check failed, but an earlier check had already recorded a version
   * newer than the last analyzed one: that range is still waiting. Without
   * this an errored tool looks like it has nothing to analyze.
   */
  pending?: { from: string; to: string }
}

/** Tool seen for the first time: baseline recorded, tracking starts now */
export interface BaselineInfo {
  tool: Tool
  version: string
}

/** A tool that WAS checked, but by a weaker route than usual */
export interface WarningInfo {
  tool: Tool
  /** The whole warning, readable on its own */
  warning: string
  /**
   * Set on the plain "version read from git tags" warning: the version and
   * the API error behind it. One refused API produces this warning for
   * every GitHub tool, so output groups them by cause instead of repeating
   * the cause on every line.
   */
  viaGit?: { version: string; apiError: string }
}

export interface CheckResult {
  updates: UpdateInfo[]
  upToDate: UpToDateInfo[]
  baselined: BaselineInfo[]
  errors: ErrorInfo[]
  warnings: WarningInfo[]
}

/** One threshold crossing worth a notification, keyed for dedup */
export interface DigestAlert {
  /** `major:<id>@<major>`, `error:<id>` or `unbaselined:<id>` */
  key: string
  text: string
}

/** The weekly digest issue, built from a CheckResult */
export interface Digest {
  summary: string
  body: string
  alerts: DigestAlert[]
}
