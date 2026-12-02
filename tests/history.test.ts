/**
 * History Tests
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { formatVersion } from '../skills/radar/scripts/core/history.ts'

describe('formatVersion', () => {
  it('prefixes a bare dotted version with v', () => {
    assert.strictEqual(formatVersion('2.1.334'), 'v2.1.334')
    assert.strictEqual(formatVersion('2.22'), 'v2.22')
    assert.strictEqual(formatVersion('7.1.0-beta'), 'v7.1.0-beta')
  })

  it('leaves tag-style ids, commit anchors and prefixed versions as stored', () => {
    assert.strictEqual(formatVersion('bun-v1.4.5'), 'bun-v1.4.5')
    assert.strictEqual(formatVersion('commit-83021e2'), 'commit-83021e2')
    assert.strictEqual(formatVersion('v1.2.3'), 'v1.2.3')
    assert.strictEqual(formatVersion('2026-11-01'), '2026-11-01')
  })
})
