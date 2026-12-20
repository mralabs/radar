#!/usr/bin/env bash
# Maintains the rolling "Radar digest" issue from a `check --json` payload.
# Called by action.yml (so it is SHA-pinned with the action) and exercised
# by tests/digest-issue.test.ts against a stub gh.
#
# Body = current state (edits notify nobody); comment = an alert key not
# reported before (comments notify). The reported keys live in a hidden
# marker on the body's last line, rewritten every run with the ACTIVE keys:
# an alert that stays active never comments twice, one that clears and
# comes back comments again.
#
# Usage: update-digest-issue.sh <check.json>   (needs gh, jq, GH_TOKEN)
set -euo pipefail

JSON=$1

REPORT=$(jq '(.updates | length) + (.errors | length) + (.baselined | length) > 0' "$JSON")

# The digest is the newest issue radar itself created, never merely one
# carrying the `radar` label: users label their own issues too, and this
# script rewrites the body every week. Radar's issue is recognised by what
# only radar writes — a body whose last line is its marker (radar-alerts
# since 0.8, radar-fingerprint before, so an upgrade keeps its issue) or the
# exact title it creates the issue with (a renamed one keeps its marker).
# The LAST line, because radar always ends the body with the marker while a
# marker quoted higher up is someone's own text. Any other labelled issue is
# never edited, commented on or reopened. Newest first, as gh lists them; the
# high limit keeps a pile of labelled user issues from hiding the digest.
TITLE="📡 Radar digest"
find_digest() {
  gh issue list --label radar --state "$1" --limit 1000 --json number,title,body --jq '
    [ .[] | select(
        .title == "'"$TITLE"'"
        or ((.body // "" | split("\n") | map(select(test("\\S"))) | last // "")
            | test("^<!-- radar-(alerts|fingerprint): .*-->\\s*$"))
      ) ][0].number // empty'
}

# Nothing to report and no open issue: leave the repo alone.
# An open issue is still refreshed, down to "Nothing pending".
NUM=$(find_digest open)
if [ -z "$NUM" ] && [ "$REPORT" != "true" ]; then
  echo "Nothing to report and no open digest issue."
  exit 0
fi

KEYS=$(jq -r '[.digest.alerts[].key] | join(" ")' "$JSON")
BODY=$(printf '%s\n\n<!-- radar-alerts: %s -->' "$(jq -r '.digest.body' "$JSON")" "$KEYS")

# Create the label only when missing: --force would reset the colour and
# description of a `radar` label the user already has. Any other failure
# still stops the run.
if ! LABEL_ERR=$(gh label create radar --color 1D76DB --description "radar ecosystem updates" 2>&1 >/dev/null); then
  case "$LABEL_ERR" in
    *"already exists"*) ;;
    *) printf '%s\n' "$LABEL_ERR" >&2; exit 1 ;;
  esac
fi

# One rolling digest issue: reuse the open one, reopen a closed one (only
# when there is something to report — checked above), create only if none
# exists
if [ -z "$NUM" ]; then
  NUM=$(find_digest closed)
  if [ -n "$NUM" ]; then gh issue reopen "$NUM"; fi
fi
# Fresh issue: creating it already notifies, and the body lists every
# alert — a comment would echo it.
if [ -z "$NUM" ]; then
  gh issue create --title "$TITLE" --label radar --body "$BODY"
  exit 0
fi

# The real marker is the body's LAST marker-shaped line: text above it comes
# from external sources (versions, error messages, web page captures) and
# could carry a look-alike.
REPORTED=$(gh issue view "$NUM" --json body --jq '.body' \
  | sed -n 's/.*<!-- radar-alerts: \(.*\) -->.*/\1/p' | tail -n 1)
NEW_LINES=$(jq -r --arg reported "$REPORTED" '
  ($reported | split(" ")) as $seen
  | .digest.alerts[] | select(.key as $k | $seen | index($k) | not) | "- \(.text)"
' "$JSON")

# Comment BEFORE the body edit: the edit records the keys as reported, so a
# comment failing after it would lose the alert for good. This order costs
# at most one duplicate comment on a retry, never a lost one.
if [ -n "$NEW_LINES" ]; then
  gh issue comment "$NUM" --body "$(printf 'New since last digest (%s):\n\n%s' "$(date -u +%F)" "$NEW_LINES")"
else
  echo "No new alerts on #$NUM — refreshing the body, no comment."
fi
gh issue edit "$NUM" --body "$BODY"
