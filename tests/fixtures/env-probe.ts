/**
 * Preloaded into a spawned CLI with `node --import`, so the child process
 * makes no network call: GitHub's rate_limit endpoint is answered with a fixed
 * quota, and any other request fails. On that request — made after the CLI's
 * startup, so after anything it does to its environment — it writes to
 * RADAR_PROBE_LOG (JSON) the Authorization header it was sent and the values
 * the process holds for the keys named in RADAR_PROBE_KEYS (comma-separated).
 */

import { writeFileSync } from 'node:fs'

const log = process.env.RADAR_PROBE_LOG
const keys = (process.env.RADAR_PROBE_KEYS ?? '').split(',').filter(Boolean)

globalThis.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (url !== 'https://api.github.com/rate_limit') {
    throw new Error(`env-probe: unexpected request ${url}`)
  }
  const headers = new Headers(init?.headers)
  const env: Record<string, string | null> = {}
  for (const key of keys) env[key] = process.env[key] ?? null
  if (log) writeFileSync(log, JSON.stringify({ authorization: headers.get('authorization'), env }))
  return new Response(JSON.stringify({ rate: { limit: 5000, remaining: 4999, reset: 0 } }), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  })
}
