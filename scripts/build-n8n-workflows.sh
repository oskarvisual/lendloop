#!/usr/bin/env bash
# Regenerates the n8n workflow files from their source.
#
# The scripts in this directory patch the workflows in sequence, and each one
# expects the output of the previous. Running them against an already-patched
# file corrupts the embedded JavaScript, so the build always starts from a
# pristine copy.
#
# ## Why the base lives in `n8n/base/`
#
# The build used to start with `git checkout -- n8n/workflows/`, which
# discarded any uncommitted change to the workflows — including a change to
# the event allow-list that had not been committed yet. That is exactly the
# kind of silent data loss a build script must not do.
#
# So the pristine source now lives in `n8n/base/`, and the build copies it
# into `n8n/workflows/` before patching. There is nothing to discard: the
# source is a separate file, and a local edit to the generated file is simply
# overwritten by the next build.
#
# ## Which file do I edit?
#
#  - `n8n/base/*.json` — the **source**. Edit this when the workflow itself
#    changes (a new node, a new event type in the allow-list).
#  - `n8n/workflows/*.json` — the **generated output**. Do not edit it by
#    hand; it is overwritten by every build.
#  - `scripts/fix-n8n-*.mjs` — the patches. Edit these when a patch needs to
#    change.
#
# Usage: ./scripts/build-n8n-workflows.sh
set -euo pipefail

cd "$(dirname "$0")/.."

BASE_DIR="n8n/base"
OUT_DIR="n8n/workflows"

if [ ! -d "$BASE_DIR" ]; then
  echo "error: $BASE_DIR does not exist. The workflow source lives there." >&2
  exit 1
fi

# Refuse to run if the source itself has uncommitted changes: the build
# copies the source, so a half-finished edit to the source would be baked
# into the generated files without anybody noticing.
#
# `--include-untracked` matters: a newly added source file is a change too,
# and `git diff` alone would not see it.
if ! git diff --quiet --include-untracked -- "$BASE_DIR" 2>/dev/null; then
  echo "error: $BASE_DIR has uncommitted changes." >&2
  echo "       Commit them first, or finish the edit before building." >&2
  echo >&2
  echo "       (The build copies the source, so an uncommitted edit would be" >&2
  echo "        silently baked into the generated workflows.)" >&2
  git --no-pager status --short -- "$BASE_DIR" >&2 || true
  exit 1
fi

echo "==> copying the workflow source"
mkdir -p "$OUT_DIR"
for file in "$BASE_DIR"/*.json; do
  name="$(basename "$file")"
  cp "$file" "$OUT_DIR/$name"
  echo "    $name"
done

echo "==> patching"
node scripts/fix-n8n-json-body.mjs
node scripts/fix-n8n-notification-fields.mjs
node scripts/fix-n8n-reminder-key.mjs
node scripts/patch-n8n-workflows.mjs
node scripts/sign-n8n-requests.mjs

echo "==> verifying the generated JavaScript parses"
node -e "
const fs = require('node:fs');
let failed = false;
for (const file of fs.readdirSync('n8n/workflows')) {
  if (!file.endsWith('.json')) continue;
  const workflow = JSON.parse(fs.readFileSync('n8n/workflows/' + file, 'utf8'));
  for (const node of workflow.nodes) {
    const code = node.parameters?.jsCode;
    if (!code) continue;
    try {
      // The Code node body is wrapped in an async function by n8n.
      new Function('return (async function() {' + code + '\n})();');
    } catch (error) {
      failed = true;
      console.error('  ' + file + ' / ' + node.name + ': ' + error.message);
    }
  }
}
if (failed) {
  console.error('The generated workflows do not parse.');
  process.exit(1);
}
console.log('  all generated code parses');
"
