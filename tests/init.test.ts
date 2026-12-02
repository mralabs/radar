/**
 * `init` and `check` through the real CLI entry point, in a throwaway cwd.
 * An empty registry makes no requests, so nothing here touches the network.
 */

import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'skills', 'radar', 'scripts', 'radar.js')

let cwd: string

function radar(...args: string[]) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' })
}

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

  it('check --json on the empty registry stays a valid, empty payload', () => {
    radar('init')
    const res = radar('check', '--json')
    assert.equal(res.status, 0, res.stderr)
    const out = JSON.parse(res.stdout)
    assert.deepEqual([out.updates, out.upToDate, out.baselined, out.errors], [[], [], [], []])
    assert.equal(out.digest.summary, 'Nothing pending')
  })
})
