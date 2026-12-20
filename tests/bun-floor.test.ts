/**
 * bun older than 1.3.3 ignores --no-env-file and loads the cwd's .env, so
 * radar refuses it before anything else (bun-floor.ts). The spawned cases run
 * the real CLI on node with process.versions faked (fixtures/fake-runtime.ts):
 * the same code path a real bun takes, without needing a bun here. CI runs
 * the real ones (ci.yml, bun-smoke and bun-too-old).
 */

import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUN_FLOOR, bunTooOld, bunTooOldMessage } from '../skills/radar/scripts/bun-floor.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CLI = join(ROOT, 'skills', 'radar', 'scripts', 'radar.js')
const FAKE = join(ROOT, 'tests', 'fixtures', 'fake-runtime.ts')
const PROBE = join(ROOT, 'tests', 'fixtures', 'env-probe.ts')

describe('bunTooOld', () => {
  it('is pinned to the first bun with --no-env-file', () => {
    assert.equal(BUN_FLOOR, '1.3.3')
  })

  for (const version of ['1.3.2', '1.2.99', '0.9.0', '1.3.2-canary.5']) {
    it(`refuses ${version}`, () => assert.equal(bunTooOld(version), true))
  }

  for (const version of ['1.3.3', '1.3.10', '1.4.0', '2.0.0', '1.3.3-canary.1']) {
    it(`accepts ${version}`, () => assert.equal(bunTooOld(version), false))
  }

  for (const version of ['', 'dev', '1.3', 'v1.3.2']) {
    it(`accepts the unparseable ${JSON.stringify(version)}`, () => assert.equal(bunTooOld(version), false))
  }
})

describe('bunTooOldMessage', () => {
  const message = bunTooOldMessage('1.3.2')

  it('names the floor and the bun that is running', () => {
    assert.match(message, /^radar needs bun >= 1\.3\.3 — this is bun 1\.3\.2\./)
  })

  it('says why and that nothing ran', () => {
    assert.match(message, /ignores --no-env-file and loads your repo's \.env/)
    assert.match(message, /Nothing was run\./)
  })

  it('gives both ways out', () => {
    assert.match(message, /bun upgrade/)
    assert.match(message, /node 22\.18 or newer/)
  })
})

describe('the CLI under bun', () => {
  let cwd: string

  /** radar.js from cwd with process.versions faked, and a gh that leaves a mark */
  function run(fake: Record<string, string>, ...args: string[]) {
    const base: Record<string, string | undefined> = { ...process.env }
    delete base.GITHUB_TOKEN
    delete base.GH_TOKEN
    return spawnSync(process.execPath, ['--import', FAKE, '--import', PROBE, CLI, ...args], {
      cwd,
      encoding: 'utf8',
      env: {
        ...base,
        PATH: `${join(cwd, 'bin')}:${process.env.PATH}`,
        RADAR_PROBE_LOG: join(cwd, 'probe.json'),
        ...fake
      }
    })
  }

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'radar-bun-floor-'))
    mkdirSync(join(cwd, 'bin'))
    writeFileSync(join(cwd, 'bin', 'gh'), `#!/bin/sh\ntouch '${join(cwd, 'gh-called')}'\necho gh-login-token\n`, { mode: 0o755 })
  })
  afterEach(() => { rmSync(cwd, { recursive: true, force: true }) })

  it('refuses bun 1.3.2 with exit 1, even for help', () => {
    const res = run({ RADAR_FAKE_BUN: '1.3.2' }, 'help')
    assert.equal(res.status, 1, res.stderr)
    assert.ok(res.stdout.includes(bunTooOldMessage('1.3.2')), res.stdout)
    assert.doesNotMatch(res.stdout, /Usage:/)
  })

  it('refuses before resolving a token or calling the API', () => {
    const res = run({ RADAR_FAKE_BUN: '1.3.2' }, 'rate-limit')
    assert.equal(res.status, 1, res.stderr)
    assert.equal(existsSync(join(cwd, 'gh-called')), false, 'gh was asked for a token')
    assert.equal(existsSync(join(cwd, 'probe.json')), false, 'the API was called')
  })

  it('runs on bun 1.3.3', () => {
    const res = run({ RADAR_FAKE_BUN: '1.3.3' }, 'help')
    assert.equal(res.status, 0, res.stdout + res.stderr)
    assert.match(res.stdout, /Usage: node --no-env-file radar\.js/)
  })
})

describe('the node-floor hint', () => {
  it('hands over a pasteable bun command at the floor, with the flag and the args', () => {
    const res = spawnSync(process.execPath, ['--import', FAKE, CLI, 'check', '--tool', "it's here"], {
      encoding: 'utf8',
      env: { ...process.env, RADAR_FAKE_NODE: '20.19.0' }
    })
    assert.equal(res.status, 1)
    assert.match(res.stderr, /radar needs node >= 22\.18 — this is node 20\.19\.0\./)
    assert.match(res.stderr, /or use bun 1\.3\.3 or newer, with this command:/)
    assert.ok(res.stderr.includes(`      bun --no-env-file ${CLI} check --tool 'it'\\''s here'\n`), res.stderr)
    assert.doesNotMatch(res.stderr, /no version floor/)
  })
})
