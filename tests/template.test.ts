/**
 * Workflow template tests — the template is what `init --workflow` writes
 * into consumers' CI, so "CI executes only SHA-pinned code" is checked on
 * the file itself, commented-out lines included: those are one uncomment
 * away from running.
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const template = readFileSync(new URL('../skills/radar/templates/radar.yml', import.meta.url), 'utf8')

describe('weekly workflow template', () => {
  it('pins every action, commented or not, to a commit SHA or the radar placeholder', () => {
    const refs = [...template.matchAll(/uses:\s*(\S+)/g)].map(m => m[1])
    assert.deepEqual(refs.length, 2, `expected checkout + radar, got ${refs.join(', ')}`)
    for (const ref of refs) {
      assert.match(ref, /@([0-9a-f]{40}|__RADAR_SHA__)$/, `floating ref: ${ref}`)
    }
  })

  // The weekly check runs no agent: an agent in CI reads third-party
  // changelog text with the job's tokens in its environment, and
  // claude-code-action's default permission mode auto-approves workspace
  // edits, so an allow list does not contain it (docs/decisions.md).
  it('runs no AI agent, not even as a commented-out step', () => {
    assert.doesNotMatch(template, /claude-code-action|ANTHROPIC_API_KEY|anthropic_api_key/)
  })
})
