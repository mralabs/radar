/**
 * The oldest bun radar runs under.
 *
 * Under bun radar is only safe as `bun --no-env-file`: without the flag bun
 * loads the cwd's .env into the process (docs/decisions.md, "No `.env`
 * loading"). The flag first shipped in bun 1.3.3, and older bun does not
 * reject it: it skips the unknown flag without a word and loads .env anyway.
 * So a user who copies the right command onto an old bun still leaks, and the
 * only safe answer is to refuse that bun.
 *
 * A sibling of radar.ts rather than part of core/: it is about the runtime,
 * like auth.ts, and tests import it without starting the CLI.
 */

// keep in step with BUN_FLOOR in radar.js, which names it in the node-floor hint
export const BUN_FLOOR = '1.3.3'

/**
 * Whether `version` is a bun older than BUN_FLOOR.
 *
 * A string that does not start with major.minor.patch counts as new enough,
 * the same way radar.js treats an unparseable node version: refusing there
 * could block a runtime that works, and no such bun version is known.
 */
export function bunTooOld(version: string): boolean {
  const have = /^(\d+)\.(\d+)\.(\d+)/.exec(version)
  if (!have) return false
  const floor = BUN_FLOOR.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    const part = Number(have[i + 1])
    if (part !== floor[i]) return part < floor[i]
  }
  return false
}

/** What radar prints instead of running, on a bun older than BUN_FLOOR */
export function bunTooOldMessage(version: string): string {
  return [
    `radar needs bun >= ${BUN_FLOOR} — this is bun ${version}.`,
    '',
    "Older bun ignores --no-env-file and loads your repo's .env",
    'into radar. Nothing was run.',
    '',
    'Either of these fixes it:',
    '  * upgrade bun: bun upgrade',
    '  * or use node 22.18 or newer'
  ].join('\n')
}
