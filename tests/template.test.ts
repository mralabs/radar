/**
 * Workflow template tests — the template is what `init --workflow` writes
 * into consumers' CI, so "CI executes only SHA-pinned code" is checked on
 * the file itself, commented-out steps included: those are one uncomment
 * away from running.
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const template = readFileSync(new URL('../skills/radar/templates/radar.yml', import.meta.url), 'utf8')

describe('weekly workflow template', () => {
  it('pins every action, commented or not, to a commit SHA or a placeholder', () => {
    const refs = [...template.matchAll(/uses:\s*(\S+)/g)].map(m => m[1])
    assert.ok(refs.length >= 3, `expected the radar, checkout and optional steps, got ${refs.length}`)
    for (const ref of refs) {
      assert.match(ref, /@([0-9a-f]{40}|__RADAR_SHA__|<reviewed-commit-sha>)$/, `floating ref: ${ref}`)
    }
  })

  it('loads the optional analysis plugin from the same radar commit as the action', () => {
    assert.match(template, /uses: mralabs\/radar@__RADAR_SHA__/)
    assert.match(template, /#\s+ref: __RADAR_SHA__/)
  })

  it('never grants the analysis agent the radar `add` command or a bare Write', () => {
    const allowed = template.match(/--allowedTools "([^"]+)"/)?.[1]
    assert.ok(allowed, 'optional step lost its --allowedTools list')
    const rules = allowed.split(',')
    assert.ok(!rules.some(r => /radar\.js (\*|add)/.test(r)), `radar CLI rule too broad: ${allowed}`)
    assert.ok(!rules.includes('Write') && !rules.includes('Edit'), `unscoped file write: ${allowed}`)
  })
})
