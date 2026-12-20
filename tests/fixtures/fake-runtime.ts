/**
 * Preloaded into a spawned CLI with `node --import`, so a test on node can
 * see what radar does on another runtime version: RADAR_FAKE_BUN sets
 * process.versions.bun (the CLI then takes the bun paths), RADAR_FAKE_NODE
 * overrides process.versions.node. Both are read-only properties, but
 * configurable, so defineProperty replaces them.
 */

for (const [key, env] of [['bun', 'RADAR_FAKE_BUN'], ['node', 'RADAR_FAKE_NODE']] as const) {
  const value = process.env[env]
  if (value) Object.defineProperty(process.versions, key, { value, enumerable: true })
}
