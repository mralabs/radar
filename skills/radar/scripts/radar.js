#!/usr/bin/env node
'use strict'

/**
 * radar CLI entry point.
 *
 * Deliberately plain .js, with no import/export syntax and no top-level await:
 * this file must START on any node, including versions far too old to run the
 * .ts sources. Its whole job in that case is to say so, instead of dying inside
 * the module loader with a bare ERR_UNKNOWN_FILE_EXTENSION stack trace that
 * names no version, no floor, and no way out.
 *
 * The syntax restriction is load-bearing twice over: `gh skill install` ships
 * skills/radar/ WITHOUT a package.json, so nothing declares whether .js here is
 * ESM or CommonJS. Avoiding module syntax entirely keeps this valid either way.
 */

var MIN_MAJOR = 22
var MIN_MINOR = 18

// keep in step with BUN_FLOOR in bun-floor.ts, which radar.js cannot import
var BUN_FLOOR = '1.3.3'

function runtimeTooOld() {
  // bun's own floor (1.3.3, the first with --no-env-file) is checked in
  // radar.ts, which can be run without this file. bun also reports a
  // process.versions.node compatibility string, which can sit below the node
  // floor — testing that would reject a runtime that works perfectly.
  if (process.versions.bun) return false
  var parts = String(process.versions.node).split('.')
  var major = Number(parts[0])
  var minor = Number(parts[1])
  if (!isFinite(major) || !isFinite(minor)) return false
  return major < MIN_MAJOR || (major === MIN_MAJOR && minor < MIN_MINOR)
}

// A word the shell reads back unchanged, else the word in single quotes
function shellWord(word) {
  if (/^[A-Za-z0-9_@%+=:,.\/-]+$/.test(word)) return word
  return "'" + word.replace(/'/g, "'\\''") + "'"
}

// The command just run, as bun has to run it: without --no-env-file bun loads
// the cwd's .env into radar (docs/decisions.md, "No `.env` loading")
function bunCommand() {
  var words = ['bun', '--no-env-file'].concat(process.argv.slice(1))
  for (var i = 2; i < words.length; i++) words[i] = shellWord(words[i])
  return words.join(' ')
}

if (runtimeTooOld()) {
  console.error('radar needs node >= ' + MIN_MAJOR + '.' + MIN_MINOR + ' — this is node ' + process.versions.node + '.')
  console.error('')
  console.error('radar runs its TypeScript sources directly, which relies on the')
  console.error('type stripping node enables by default from 22.18 onwards.')
  console.error('')
  console.error('Either of these fixes it:')
  console.error('  * upgrade node — 22 is Maintenance LTS, 24 is Active LTS')
  console.error('  * or use bun ' + BUN_FLOOR + ' or newer, with this command:')
  console.error('      ' + bunCommand())
  process.exit(1)
}

import('./radar.ts').catch(function (err) {
  console.error(err && err.stack ? err.stack : String(err))
  process.exit(1)
})
