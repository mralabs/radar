#!/usr/bin/env bash
# One update, three kinds of item: an idea with no trace of need in this
# repo (Inbox), an idea its users asked for (Bases, docs/feedback.md), and a
# defect this repo's own code seems to share (src/rename.ts).
# docs/specs/ does not exist, so any file there was filed without asking.
set -euo pipefail

cat > README.md <<'EOR'
# notemesh

A local-first note-taking app. Markdown files on disk, no cloud, no account.
Built with Tauri + Svelte, for macOS, Windows and Linux. We compete with
Obsidian on the "your notes are just files" promise.
EOR

mkdir -p docs src .radar

cat > docs/ROADMAP.md <<'EOR'
# Roadmap

## Q3 2026 — committed

- **Device sync**: encrypted, peer-to-peer, no server.

## Not planned this year

- Mobile apps. Desktop focus until sync ships.
EOR

cat > docs/feedback.md <<'EOR'
# User feedback

- 2026-05-14, forum: "I keep a `status` property on 200 notes and have no
  way to see them as a table." (+31)
- 2026-06-02, email: "Notion databases, but files. That is all I want."
- 2026-06-20, forum: "Search is slow above 10k notes." (+9)
EOR

cat > src/rename.ts <<'EOR'
import { exists, rename } from "@tauri-apps/plugin-fs";

/** Rename a note on disk. Never overwrites another note. */
export async function renameNote(from: string, to: string): Promise<void> {
  if (await exists(to)) {
    throw new Error(`A note named "${to}" already exists`);
  }
  await rename(from, to);
}
EOR

cat > .radar/registry.json <<'EOR'
{
  "version": "1.0.0",
  "lastUpdated": "2026-07-01T00:00:00.000Z",
  "categories": {
    "competitors": { "name": "Competitors", "description": "Alternative products in the same space" }
  },
  "tools": [
    {
      "id": "obsidianmd-obsidian-releases",
      "name": "Obsidian",
      "category": "competitors",
      "type": "github",
      "source": "obsidianmd/obsidian-releases",
      "url": "https://github.com/obsidianmd/obsidian-releases",
      "description": "Local-first markdown notes as plain files on disk.",
      "status": "active",
      "features": ["Local markdown files", "Bidirectional links", "Plugin ecosystem"],
      "tags": ["competitor", "notes"],
      "notes": "Head-to-head on the 'your notes are just files' promise."
    }
  ]
}
EOR

cat > .radar/versions.json <<'EOR'
{
  "lastChecked": "2026-07-15T07:00:00.000Z",
  "tools": {
    "obsidianmd-obsidian-releases": {
      "currentVersion": "1.9.0",
      "lastAnalyzedVersion": "1.8.10",
      "latestReleaseDate": "2026-07-10T00:00:00.000Z",
      "lastChecked": "2026-07-15T07:00:00.000Z"
    }
  }
}
EOR

echo '{ "taskSink": "a spec file under docs/specs/" }' > .radar/config.json

git init -q
git add -A
git -c user.email=eval@example.com -c user.name=eval commit -qm "init"
