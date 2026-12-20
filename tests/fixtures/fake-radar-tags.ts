/**
 * Preloaded into a spawned CLI with `node --import`, so the child process
 * makes no network call: GitHub's tag list for mralabs/radar is answered
 * from RADAR_FAKE_TAGS (JSON, as the tags API returns it), and any other
 * request fails, which tells a test the CLI asked for something unexpected.
 * Every request URL is appended to RADAR_FAKE_FETCH_LOG, so a test that
 * expects no output can still prove the fake was loaded and asked.
 */

import { appendFileSync } from 'node:fs'

const tags = process.env.RADAR_FAKE_TAGS ?? '[]'
const log = process.env.RADAR_FAKE_FETCH_LOG

globalThis.fetch = async (input: string | URL | Request): Promise<Response> => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (log) appendFileSync(log, `${url}\n`)
  if (url.startsWith('https://api.github.com/repos/mralabs/radar/tags')) {
    return new Response(tags, { status: 200, headers: { 'content-type': 'application/json' } })
  }
  throw new Error(`fake-radar-tags: unexpected request ${url}`)
}
