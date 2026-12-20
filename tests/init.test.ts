/**
 * `init`, `check` and `list` through the real CLI entry point, in a throwaway
 * cwd. An empty registry makes no tool requests; the one lookup it can make,
 * the stale-pin notice's tag list, is answered by a preloaded fake fetch.
 */

import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CLI = join(ROOT, 'skills', 'radar', 'scripts', 'radar.js')
const FAKE_TAGS = join(ROOT, 'tests', 'fixtures', 'fake-radar-tags.ts')

let cwd: string

function radar(...args: string[]) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' })
}

/** The CLI with GitHub's radar tag list faked to `tags`, and no other network */
function radarWithTags(tags: Array<{ name: string; sha: string }>, ...args: string[]) {
  const api = tags.map(t => ({ name: t.name, commit: { sha: t.sha } }))
  return spawnSync(process.execPath, ['--import', FAKE_TAGS, CLI, ...args], {
    cwd,
    encoding: 'utf8',
    // a token set skips the gh lookup; the fake fetch never checks it
    env: {
      ...process.env,
      GITHUB_TOKEN: 'test-token',
      RADAR_FAKE_TAGS: JSON.stringify(api),
      RADAR_FAKE_FETCH_LOG: join(cwd, 'fetch.log')
    }
  })
}

/** The URLs the fake fetch answered in this test's runs */
const fetched = (): string[] =>
  existsSync(join(cwd, 'fetch.log')) ? readFileSync(join(cwd, 'fetch.log'), 'utf8').split('\n').filter(Boolean) : []

/** The weekly workflow as `init --workflow` writes it, pinned at `tag` */
function writeWorkflow(sha: string, tag: string): void {
  const template = readFileSync(join(ROOT, 'skills', 'radar', 'templates', 'radar.yml'), 'utf8')
  mkdirSync(join(cwd, '.github', 'workflows'), { recursive: true })
  writeFileSync(
    join(cwd, '.github', 'workflows', 'radar.yml'),
    template.replaceAll('__RADAR_SHA__', sha).replaceAll('__RADAR_TAG__', tag)
  )
}

const OLD = { name: 'v0.9.4', sha: 'a'.repeat(40) }
const NEW = { name: 'v0.9.5', sha: 'b'.repeat(40) }

describe('init on a fresh repo', () => {
  beforeEach(() => { cwd = mkdtempSync(join(tmpdir(), 'radar-init-')) })
  afterEach(() => { rmSync(cwd, { recursive: true, force: true }) })

  it('seeds a registry with the categories and zero tools', () => {
    const res = radar('init')
    assert.equal(res.status, 0, res.stderr)
    const registry = JSON.parse(readFileSync(join(cwd, '.radar', 'registry.json'), 'utf8'))
    assert.deepEqual(registry.tools, [])
    assert.deepEqual(Object.keys(registry.categories), ['official', 'competitors', 'deps', 'inspiration'])
  })

  it('check on the empty registry says nothing is tracked and exits 0', () => {
    radar('init')
    const res = radar('check')
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /No tools tracked yet/)
    // the hint names the runtime and entry actually used, as the usage lines do
    assert.match(res.stdout, /`node radar\.js add <type>/)
    assert.doesNotMatch(res.stdout, /Up to date/)
  })

  it('check on the empty registry still says the weekly workflow pin is stale', () => {
    radar('init')
    writeWorkflow(OLD.sha, OLD.name)
    const res = radarWithTags([OLD, NEW], 'check')
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /No tools tracked yet/)
    assert.match(res.stdout, /Weekly workflow pins radar v0\.9\.4; v0\.9\.5 is out — advance with `init --workflow --force`/)
  })

  it('check on the empty registry says nothing about a pin that is current', () => {
    radar('init')
    writeWorkflow(NEW.sha, NEW.name)
    const res = radarWithTags([OLD, NEW], 'check')
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /No tools tracked yet/)
    assert.doesNotMatch(res.stdout, /Weekly workflow pins/)
    // silence must come from comparing the pin, not from a lookup that never ran
    assert.deepEqual(fetched(), ['https://api.github.com/repos/mralabs/radar/tags?per_page=100'])
  })

  it('list on the empty registry gives the same add hint as check', () => {
    radar('init')
    const res = radar('list')
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /Tracked Tools \(0\)/)
    assert.match(res.stdout, /Add one with `node radar\.js add <type> <source> --category <category>`/)
  })

  it('check --json on the empty registry stays a valid, empty payload', () => {
    radar('init')
    const res = radar('check', '--json')
    assert.equal(res.status, 0, res.stderr)
    const out = JSON.parse(res.stdout)
    assert.deepEqual([out.updates, out.upToDate, out.baselined, out.errors], [[], [], [], []])
    assert.equal(out.digest.summary, 'Nothing pending')
  })
})
