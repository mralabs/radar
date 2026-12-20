#!/usr/bin/env node
/**
 * radar CLI
 *
 * Thin CLI wrapper for the radar core module. Data lives in the CONSUMING
 * repo under .radar/ (cwd-relative) so one skill install serves any repo.
 */

import { join, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync, readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs'
import {
  TOOL_TYPES,
  loadRegistry,
  saveRegistry,
  loadVersions,
  saveVersions,
  checkUpdates,
  listTools,
  getChangelog,
  addTool,
  removeTool,
  getToolDetails,
  markAnalyzed,
  setGitHubToken,
  setGitTransport,
  getGitHubRateLimit,
  getGitHubFileText,
  getLatestTagSha,
  getVersionHistory,
  getBreakingChanges,
  formatVersion,
  buildDigest,
  groupWarnings
} from './core/index.ts'
import type { ToolType } from './core/index.ts'
import { resolveGitHubToken } from './auth.ts'
import { createGitTransport } from './git.ts'

// ─────────────────────────────────────────────────────────────
// Paths — all data lives in the consuming repo's .radar/ dir
// ─────────────────────────────────────────────────────────────

const __dirname = dirname(fileURLToPath(import.meta.url))

/**
 * How this process was actually launched, for usage strings.
 *
 * Both halves are read from argv rather than hardcoded, because both vary: the
 * CLI runs under node and bun, and it is reached either through the radar.js
 * launcher or by pointing a runtime straight at radar.ts. Printing a command
 * the reader cannot paste back is the whole failure this avoids.
 */
const RUNTIME = basename(process.argv[0] ?? 'node')
const ENTRY = basename(process.argv[1] ?? 'radar.js')
const TEMPLATES_DIR = join(__dirname, '..', 'templates')
const RADAR_DIR = join(process.cwd(), '.radar')
const REGISTRY_PATH = join(RADAR_DIR, 'registry.json')
const VERSIONS_PATH = join(RADAR_DIR, 'versions.json')
const CONFIG_PATH = join(RADAR_DIR, 'config.json')

// ─────────────────────────────────────────────────────────────
// Colors
// ─────────────────────────────────────────────────────────────

const GREEN = '\x1b[32m'
const YELLOW = '\x1b[33m'
const BLUE = '\x1b[34m'
const RED = '\x1b[31m'
const NC = '\x1b[0m'

function log(color: string, message: string): void {
  console.log(`${color}${message}${NC}`)
}

/**
 * Report that a command could not do what was asked.
 *
 * Sets the exit code instead of calling process.exit, so pending stdout is
 * flushed rather than truncated — and callers stop reading "tool not found"
 * as a success. `--json` output is NOT routed through here: like `check
 * --json`, emitting a valid payload that describes the problem IS the
 * requested output, so it stays exit 0.
 */
function fail(message: string): void {
  log(RED, message)
  process.exitCode = 1
}

/**
 * Load .env file if exists (zero-dependency implementation)
 */
function loadEnvFile(): void {
  // Check project root for .env
  const envPath = join(process.cwd(), '.env')
  if (!existsSync(envPath)) return

  try {
    const content = readFileSync(envPath, 'utf8')
    const lines = content.split('\n')

    for (const line of lines) {
      // Skip comments and empty lines
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue

      // Parse KEY=VALUE
      const match = trimmed.match(/^([^=]+)=(.*)$/)
      if (match) {
        const key = match[1].trim()
        let value = match[2].trim()

        // Remove quotes if present
        if ((value.startsWith('"') && value.endsWith('"')) ||
            (value.startsWith("'") && value.endsWith("'"))) {
          value = value.slice(1, -1)
        }

        // Only set if not already in environment
        if (!process.env[key]) {
          process.env[key] = value
        }
      }
    }
  } catch {
    // Silently ignore errors
  }
}

/**
 * Initialize the GitHub token for this run.
 *
 * Resolution order and its rationale live in auth.ts.
 */
function initGitHubToken(): void {
  const token = resolveGitHubToken()
  if (token) {
    setGitHubToken(token)
  }
}

// ─────────────────────────────────────────────────────────────
// CLI Commands
// ─────────────────────────────────────────────────────────────

function getArg(args: string[], flag: string): string | null {
  const idx = args.indexOf(flag)
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : null
}

/** How to start tracking, for every command that meets an empty registry */
function printAddHint(): void {
  console.log(`  Add one with \`${RUNTIME} ${ENTRY} add <type> <source> --category <category>\`.`)
}

/** Marks a result line whose version came from git tags, not the API */
function viaGit(res: { fallback?: unknown }): string {
  return res.fallback ? ` ${YELLOW}(via git — API unavailable)${NC}` : ''
}

async function cmdCheckUpdates(args: string[]): Promise<void> {
  const registry = loadRegistry(REGISTRY_PATH)
  const versions = loadVersions(VERSIONS_PATH)
  const asJson = args.includes('--json')

  const options = {
    tool: getArg(args, '--tool') ?? undefined,
    category: getArg(args, '--category') ?? undefined
  }

  if (asJson) {
    const result = await checkUpdates(registry, versions, options)
    saveVersions(VERSIONS_PATH, versions)
    // The weekly action builds its issue from .digest; the rest of the
    // payload keeps its pre-0.8 shape for older actions
    console.log(JSON.stringify({ ...result, digest: buildDigest(result, new Date()) }, null, 2))
    return
  }

  if (registry.tools.length === 0) {
    log(YELLOW, 'No tools tracked yet — nothing to check.')
    printAddHint()
    console.log('')
    await printSelfPinNotice()
    return
  }

  console.log('')
  log(BLUE, 'Checking for updates...')
  console.log('')

  const result = await checkUpdates(registry, versions, options, {
    // Checks run concurrently — one whole line per result, no partial writes
    onToolResult: (tool, res, hasUpdate, isNew) => {
      if (isNew) {
        console.log(`  ${tool.name}... ${BLUE}NEW${NC} — tracking from ${res.version}${viaGit(res)}`)
      } else if (hasUpdate) {
        console.log(`  ${tool.name}... ${YELLOW}UPDATE${NC} ${res.version}${viaGit(res)}`)
      } else if (res.version) {
        console.log(`  ${tool.name}... ${GREEN}OK${NC} ${res.version}${viaGit(res)}`)
      } else {
        console.log(`  ${tool.name}... ${RED}ERROR${NC}${res.error ? ` ${res.error}` : ''}`)
      }
    }
  })

  saveVersions(VERSIONS_PATH, versions)

  console.log('')
  console.log('════════════════════════════════════════════════════')
  log(GREEN, `Up to date: ${result.upToDate.length}`)
  if (result.baselined.length > 0) {
    log(BLUE, `Newly tracked (baseline recorded, history not analyzed): ${result.baselined.length}`)
    for (const b of result.baselined) {
      console.log(`  • ${b.tool.name}: tracking from ${b.version}`)
    }
  }
  if (result.updates.length > 0) {
    log(YELLOW, `Updates available: ${result.updates.length}`)
    for (const u of result.updates) {
      console.log(`  • ${u.tool.name}: ${u.lastVersion} → ${u.currentVersion}`)
    }
  }
  if (result.errors.length > 0) {
    log(RED, `Errors: ${result.errors.length}`)
    const waiting = result.errors.filter(e => e.pending)
    if (waiting.length > 0) {
      log(YELLOW, `Not checked today, but still waiting for analysis from an earlier check: ${waiting.length}`)
      for (const e of waiting) {
        console.log(`  • ${e.tool.name}: ${e.pending?.from} → ${e.pending?.to} (changelog ${e.tool.id})`)
      }
    }
  }
  if (result.warnings.length > 0) {
    log(YELLOW, `Version source warnings: ${result.warnings.length}`)
    for (const entry of groupWarnings(result.warnings)) {
      if ('tools' in entry) {
        console.log(`  ⚠ ${entry.cause}`)
        for (const t of entry.tools) console.log(`      • ${t.name}: ${t.version}`)
      } else {
        console.log(`  ⚠ ${entry.tool.name}: ${entry.warning}`)
      }
    }
  }
  console.log('')
  await printSelfPinNotice()
}

/**
 * The weekly workflow is SHA-pinned by design and an old pin keeps
 * working — so never auto-advance it. When a newer radar release
 * exists, say so once per check; the agent offers, the user decides.
 * Human output only: the CI path is `check --json` and must stay JSON.
 */
async function printSelfPinNotice(): Promise<void> {
  try {
    const wfPath = join(process.cwd(), '.github', 'workflows', 'radar.yml')
    if (!existsSync(wfPath)) return
    const pinned = readFileSync(wfPath, 'utf8').match(/mralabs\/radar@([0-9a-f]{40}) # (\S+)/)
    if (!pinned) return
    const latest = await getLatestTagSha('mralabs/radar')
    if (!latest || latest.sha === pinned[1]) return
    log(YELLOW, `Weekly workflow pins radar ${pinned[2]}; ${latest.tag} is out — advance with \`init --workflow --force\` if you want it.`)
    console.log('')
  } catch {
    // Advisory only — a failed lookup must never break check.
  }
}

function cmdListTools(args: string[]): void {
  const registry = loadRegistry(REGISTRY_PATH)
  const versions = loadVersions(VERSIONS_PATH)

  const minStarsArg = getArg(args, '--min-stars')
  const options = {
    category: getArg(args, '--category') ?? undefined,
    hasUpdates: args.includes('--has-updates'),
    minStars: minStarsArg ? parseInt(minStarsArg, 10) : undefined
  }

  const result = listTools(registry, versions, options)

  console.log('')
  log(BLUE, `Tracked Tools (${result.totalTools})`)
  console.log('')
  if (registry.tools.length === 0) {
    printAddHint()
    console.log('')
    return
  }

  for (const group of result.groups) {
    log(YELLOW, `${group.categoryName}:`)
    for (const item of group.tools) {
      const starsStr = item.tool.stars ? ` (${(item.tool.stars / 1000).toFixed(1)}k★)` : ''
      const updateMark = item.hasUpdate ? ` ${YELLOW}[UPDATE]${NC}` : ''
      const staleMark = item.isStale ? ` ${RED}[STALE]${NC}` : ''
      const lowStarMark = item.isLowStar ? ` ${YELLOW}[LOW-STAR]${NC}` : ''
      console.log(`  • ${item.tool.name}${starsStr}${updateMark}${staleMark}${lowStarMark}`)
    }
    console.log('')
  }

  if (result.staleCount > 0) {
    log(YELLOW, `${result.staleCount} tools have not been updated in 6+ months`)
  }
  if (result.lowStarCount > 0) {
    log(YELLOW, `${result.lowStarCount} tools have low star count (< ${options.minStars ?? 500})`)
  }
}

function cmdAddTool(args: string[]): void {
  const type = args[1] as ToolType
  const source = args[2]

  if (!type || !source || !TOOL_TYPES.includes(type)) {
    if (type && source) log(RED, `Unknown type '${type}'`)
    fail(`Usage: ${RUNTIME} ${ENTRY} add <type> <source> [--category CAT]`)
    log(BLUE, `Types: ${TOOL_TYPES.join(', ')}`)
    log(BLUE, `Example: ${RUNTIME} ${ENTRY} add github anthropics/skills --category official`)
    log(BLUE, `Example: ${RUNTIME} ${ENTRY} add web https://conductor.build/changelog --category competitors`)
    return
  }

  const registry = loadRegistry(REGISTRY_PATH)

  const result = addTool(registry, type, source, {
    category: getArg(args, '--category') ?? undefined,
    name: getArg(args, '--name') ?? undefined
  })

  if (result.success && result.tool) {
    saveRegistry(REGISTRY_PATH, registry)
    log(GREEN, `Added: ${result.tool.name} (${result.tool.id})`)
  } else {
    fail(result.error ?? 'Failed to add tool')
  }
}

function cmdRemoveTool(args: string[]): void {
  const toolId = args[1]

  if (!toolId) {
    fail(`Usage: ${RUNTIME} ${ENTRY} remove <tool-id>`)
    return
  }

  const registry = loadRegistry(REGISTRY_PATH)
  const result = removeTool(registry, toolId)

  if (result.success) {
    saveRegistry(REGISTRY_PATH, registry)

    // Clear version state too — a re-added tool must start from a fresh
    // baseline, not inherit stale history
    const versions = loadVersions(VERSIONS_PATH)
    if (versions.tools[toolId]) {
      delete versions.tools[toolId]
      saveVersions(VERSIONS_PATH, versions)
    }

    log(GREEN, `Removed: ${toolId}`)
  } else {
    fail(result.error ?? 'Failed to remove tool')
  }
}

function cmdShowTool(args: string[]): void {
  const toolId = args[1]

  if (!toolId) {
    fail(`Usage: ${RUNTIME} ${ENTRY} show <tool-id>`)
    return
  }

  const registry = loadRegistry(REGISTRY_PATH)
  const versions = loadVersions(VERSIONS_PATH)
  const details = getToolDetails(registry, versions, toolId)

  if (!details) {
    fail(`Tool not found: ${toolId}`)
    return
  }

  const { tool, versionData } = details

  console.log('')
  log(BLUE, tool.name)
  console.log(`  ID: ${tool.id}`)
  console.log(`  Type: ${tool.type}`)
  console.log(`  Category: ${tool.category}`)
  console.log(`  Source: ${typeof tool.source === 'string' ? tool.source : JSON.stringify(tool.source)}`)
  if (tool.url) console.log(`  URL: ${tool.url}`)
  if (tool.description) console.log(`  Description: ${tool.description}`)
  console.log('')
  console.log('  Version Info:')
  console.log(`    Current: ${versionData.currentVersion ?? 'unknown'}`)
  console.log(`    Last Analyzed: ${versionData.lastAnalyzedVersion ?? 'never'}`)
  console.log(`    Last Checked: ${versionData.lastChecked ?? 'never'}`)
  if (versionData.latestReleaseDate) {
    console.log(`    Release Date: ${versionData.latestReleaseDate.slice(0, 10)}`)
  }
  console.log('')
}

async function cmdChangelog(args: string[]): Promise<void> {
  const toolId = args[1]

  if (!toolId) {
    fail(`Usage: ${RUNTIME} ${ENTRY} changelog <tool-id> [--json]`)
    log(BLUE, `Example: ${RUNTIME} ${ENTRY} changelog spec-kit`)
    return
  }

  const registry = loadRegistry(REGISTRY_PATH)
  const versions = loadVersions(VERSIONS_PATH)
  const result = await getChangelog(registry, toolId, versions)

  if (!result) {
    fail(`Tool not found: ${toolId}`)
    return
  }

  if (args.includes('--json')) {
    console.log(JSON.stringify(result, null, 2))
    return
  }

  if (result.error) {
    fail(result.error)
    return
  }

  console.log('')
  log(BLUE, `Changelog: ${result.tool.name}`)
  if (result.warning) log(YELLOW, `⚠ ${result.warning}`)
  console.log('')

  if (result.type === 'releases' && result.releases) {
    for (const release of result.releases) {
      log(YELLOW, `${release.tag}${release.date ? ` (${release.date})` : ''}`)
      if (release.name) console.log(`  ${release.name}`)
      for (const line of release.body) {
        console.log(`  ${line}`)
      }
      console.log('')
    }
  } else if (result.type === 'changelog-file' && result.markdown) {
    log(YELLOW, `From ${result.path}:`)
    console.log(result.markdown)
    console.log('')
  } else if (result.type === 'web' && result.url) {
    log(YELLOW, 'Release notes page:')
    console.log(`  ${result.url}`)
    console.log('')
  } else if (result.type === 'commits' && result.commits) {
    log(YELLOW, 'Recent Commits:')
    for (const commit of result.commits) {
      console.log(`  ${commit.sha} ${commit.date ?? ''} ${commit.message}`)
    }
    console.log('')
  }
}

function cmdMarkAnalyzed(args: string[]): void {
  const toolId = args[1]
  const version = args[2]

  if (!toolId) {
    fail(`Usage: ${RUNTIME} ${ENTRY} mark-analyzed <tool-id> [version]`)
    log(BLUE, `Example: ${RUNTIME} ${ENTRY} mark-analyzed agent-os 3.0.0`)
    log(BLUE, 'If version is omitted, uses currentVersion')
    return
  }

  const registry = loadRegistry(REGISTRY_PATH)
  const versions = loadVersions(VERSIONS_PATH)
  const result = markAnalyzed(registry, versions, toolId, version)

  if (result.success && result.tool && result.newVersion) {
    saveVersions(VERSIONS_PATH, versions)
    log(GREEN, `Marked ${result.tool.name} as analyzed at ${formatVersion(result.newVersion)}`)
    if (result.oldVersion) {
      console.log(`  Previous: ${result.oldVersion}`)
    }
  } else {
    fail(result.error ?? 'Failed to mark as analyzed')
  }
}

function cmdHistory(args: string[]): void {
  const toolId = args[1]

  if (!toolId) {
    fail(`Usage: ${RUNTIME} ${ENTRY} history <tool-id>`)
    log(BLUE, `Example: ${RUNTIME} ${ENTRY} history agent-os`)
    return
  }

  const registry = loadRegistry(REGISTRY_PATH)
  const versions = loadVersions(VERSIONS_PATH)
  const details = getToolDetails(registry, versions, toolId)

  if (!details) {
    fail(`Tool not found: ${toolId}`)
    return
  }

  const { tool, versionData } = details
  const history = getVersionHistory(versionData)
  const breaking = getBreakingChanges(versionData)

  console.log('')
  log(BLUE, `Version History: ${tool.name}`)
  console.log('')

  if (history.length === 0) {
    log(YELLOW, 'No version history yet. Run "check" to start tracking versions.')
    console.log('')
    return
  }

  // Show summary
  console.log(`  Total versions tracked: ${history.length}`)
  console.log(`  Breaking changes: ${breaking.length}`)
  console.log('')

  // Show history (newest first, limited to 10)
  log(YELLOW, 'Recent versions:')
  for (const entry of history.slice(0, 10)) {
    const typeColor = entry.type === 'major' ? RED : entry.type === 'minor' ? YELLOW : GREEN
    const breakingMark = entry.breaking ? ` ${RED}[BREAKING]${NC}` : ''
    console.log(`  ${entry.version} (${entry.date?.slice(0, 10) ?? 'unknown'}) ${typeColor}${entry.type}${NC}${breakingMark}`)
  }

  if (history.length > 10) {
    console.log(`  ... and ${history.length - 10} more`)
  }

  console.log('')
}

async function cmdRateLimit(): Promise<void> {
  const rateLimit = await getGitHubRateLimit()

  if (!rateLimit) {
    fail('Failed to get rate limit info')
    return
  }

  console.log('')
  log(BLUE, 'GitHub API Rate Limit')
  console.log('')
  console.log(`  Authenticated: ${rateLimit.authenticated ? GREEN + 'Yes' + NC : YELLOW + 'No' + NC}`)
  console.log(`  Limit: ${rateLimit.limit} requests/hour`)
  console.log(`  Remaining: ${rateLimit.remaining}`)
  console.log(`  Reset: ${rateLimit.reset.toLocaleTimeString()}`)
  console.log('')

  if (!rateLimit.authenticated) {
    log(YELLOW, 'Tip: authenticate to raise the limit to 5000/hour')
    console.log('     Set GITHUB_TOKEN (or GH_TOKEN), or run `gh auth login` — with')
    console.log('     neither var set, radar falls back to `gh auth token`.')
    console.log('')
  }
}

function showHelp(): void {
  console.log('')
  log(BLUE, 'radar — ecosystem tracking for the current repo')
  console.log('')
  console.log('Watches the tools this repo cares about (competitors, upstream')
  console.log('projects, dependencies), detects new releases, and hands their')
  console.log('changelogs to your coding agent for analysis grounded in THIS repo.')
  console.log('')
  console.log('How it works:')
  console.log('  1. init            .radar/ created; your agent proposes what to track')
  console.log('  2. check           fetches versions; first sighting = NEW baseline,')
  console.log('                     later runs report UPDATE against last analysis')
  console.log('  3. changelog       releases (or CHANGELOG.md, or commits) for the')
  console.log('                     unanalyzed range — warns when it may be incomplete')
  console.log('  4. (agent reads them, compares against this repo, recommends)')
  console.log('  5. mark-analyzed   moves the anchor so next run only shows new items')
  console.log('')
  console.log(`Usage: ${RUNTIME} ${ENTRY} <command>`)
  console.log('  init [--workflow [--force]]           Create .radar/ (+ weekly CI check; --force re-pins an existing workflow)')
  console.log('  check [--tool X] [--category X] [--json]')
  console.log('                                        Fetch latest versions, diff against state')
  console.log('  list [--category X] [--has-updates] [--min-stars N]')
  console.log('                                        Tracked tools by category')
  console.log('  add <type> <source> [--category X] [--name X]')
  console.log('                                        Track a new tool')
  console.log('  remove <tool-id>                      Untrack (clears its state too)')
  console.log('  show <tool-id>                        Tool details')
  console.log('  changelog <tool-id> [--json]          Releases/changelog/commits since last analysis; warns if incomplete')
  console.log('                                        (web tools: the page URL — your agent reads it)')
  console.log('  mark-analyzed <tool-id> [version]     Record analysis done up to a version')
  console.log('  history <tool-id>                     Version history with breaking flags')
  console.log('  rate-limit                            GitHub API quota status')
  console.log('')
  console.log(`Types: ${TOOL_TYPES.join(', ')}`)
  console.log('')
  console.log('Data lives in ./.radar/ (git-tracked JSON). To lift the anonymous')
  console.log('60 req/h GitHub limit set GITHUB_TOKEN (or GH_TOKEN) — or just stay')
  console.log('logged in to the gh CLI, which radar falls back to.')
  console.log('')
}

// ─────────────────────────────────────────────────────────────
// Init
// ─────────────────────────────────────────────────────────────

async function cmdInit(args: string[]): Promise<void> {
  // Data initialization — only when missing, never touches existing data
  if (existsSync(REGISTRY_PATH)) {
    log(YELLOW, `.radar/ already initialized at ${RADAR_DIR} — data untouched`)
  } else {
    mkdirSync(RADAR_DIR, { recursive: true })
    copyFileSync(join(TEMPLATES_DIR, 'registry.seed.json'), REGISTRY_PATH)
    writeFileSync(
      VERSIONS_PATH,
      JSON.stringify({ lastChecked: null, tools: {} }, null, 2) + '\n'
    )
    writeFileSync(CONFIG_PATH, JSON.stringify({}, null, 2) + '\n')

    log(GREEN, `Initialized ${RADAR_DIR}`)
    console.log('  registry.json  — tracked tools (starts empty — your agent proposes, you approve)')
    console.log('  versions.json  — check state')
    console.log('  config.json    — where findings get filed, and whether the report is also')
    console.log('                   written to .radar/report.md (your agent asks, then records it)')
    console.log('')
    console.log('  Commit .radar/ — it is your tracking state: what you watch, which')
    console.log('  versions you have already seen, where findings go. Every later run')
    console.log('  reads it, and your team shares it. Delete it and tracking restarts.')
  }

  // Workflow installation — the workflow runs the radar composite action
  // pinned to a commit SHA, so nothing floating ever executes in CI
  if (args.includes('--workflow')) {
    // --force overwrites an existing workflow — how you advance the SHA
    // pin after a new radar release. Local edits to the file are lost.
    const force = args.includes('--force')
    const wfDir = join(process.cwd(), '.github', 'workflows')
    const wfPath = join(wfDir, 'radar.yml')
    // Pre-0.5 workflows run the CLI vendored at .github/radar/ — that
    // dir must NOT be called deletable while such a workflow still uses it
    const wfIsLegacy =
      existsSync(wfPath) && readFileSync(wfPath, 'utf8').includes('.github/radar/')
    if (wfIsLegacy && !force) {
      log(YELLOW, `${wfPath} is the pre-0.5 workflow (runs the vendored CLI).`)
      console.log('  To switch to the SHA-pinned action: delete BOTH that file and')
      console.log('  .github/radar/, then re-run `init --workflow`.')
    } else if (existsSync(wfPath) && !force) {
      log(YELLOW, `${wfPath} exists — not overwritten (re-run with --force to regenerate)`)
    } else {
      // Fail loud: a workflow with an unresolved placeholder would just
      // break in CI later, where nobody is watching.
      const pin = await getLatestTagSha('mralabs/radar')
      if (!pin) {
        throw new Error(
          'Could not resolve the latest radar release SHA from the GitHub API — ' +
            'check the network and `rate-limit` (anonymous 60/h runs out fast), ' +
            'then re-run `init --workflow`.'
        )
      }
      // The latest tag and this skill's version are independent — a tag
      // that predates action.yml would pin a workflow that dies on Monday
      // cron. Verify the action exists at the resolved commit.
      if (!(await getGitHubFileText('mralabs/radar', 'action.yml', pin.sha))) {
        throw new Error(
          `Latest radar release ${pin.tag} has no action.yml — a workflow pinned there ` +
            'would fail in CI. Re-run `init --workflow` after the next radar release.'
        )
      }
      const workflow = readFileSync(join(TEMPLATES_DIR, 'radar.yml'), 'utf8')
        .replaceAll('__RADAR_SHA__', pin.sha)
        .replaceAll('__RADAR_TAG__', pin.tag)
      mkdirSync(wfDir, { recursive: true })
      writeFileSync(wfPath, workflow)
      log(GREEN, `Installed weekly check workflow: ${wfPath}`)
      console.log(`  Runs mralabs/radar@${pin.sha.slice(0, 7)} (${pin.tag}) — SHA-pinned.`)
    }

    // Pre-0.5 versions vendored the CLI into the consuming repo. Only
    // call it deletable once no workflow references it anymore.
    const legacyVendorDir = join(process.cwd(), '.github', 'radar')
    if (existsSync(legacyVendorDir) && (!wfIsLegacy || force)) {
      log(YELLOW, `${legacyVendorDir} is the old vendored CLI — no longer used, safe to delete.`)
    }
  }
}

// ─────────────────────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  // Load .env file if exists
  loadEnvFile()

  // Resolve the GitHub token — env vars first, then the gh CLI
  initGitHubToken()

  // When the GitHub API refuses (rate limit, a proxy that blocks it), tags
  // and changelog files are read with git instead — see git.ts
  setGitTransport(createGitTransport())

  const args = process.argv.slice(2)
  const command = args[0]

  // Commands that don't touch .radar/ data
  const NO_DATA_COMMANDS = ['init', 'rate-limit', 'ratelimit', 'help', '--help', undefined]
  if (!NO_DATA_COMMANDS.includes(command) && !existsSync(REGISTRY_PATH)) {
    log(RED, `No .radar/ found in ${process.cwd()}`)
    log(BLUE, 'Run `init` first (from the repo root you want to track).')
    process.exit(1)
  }

  switch (command) {
    case 'init':
      await cmdInit(args)
      break

    case 'check':
    case 'update':
      await cmdCheckUpdates(args)
      break

    case 'list':
      cmdListTools(args)
      break

    case 'add':
      cmdAddTool(args)
      break

    case 'remove':
      cmdRemoveTool(args)
      break

    case 'show':
      cmdShowTool(args)
      break

    case 'changelog':
      await cmdChangelog(args)
      break

    case 'mark-analyzed':
      cmdMarkAnalyzed(args)
      break

    case 'rate-limit':
    case 'ratelimit':
      await cmdRateLimit()
      break

    case 'history':
      cmdHistory(args)
      break

    default:
      showHelp()
      break
  }
}

main().catch(err => {
  log(RED, `Error: ${err.message}`)
  process.exit(1)
})
