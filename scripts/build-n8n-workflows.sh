#!/usr/bin/env bash
# Regenerates the n8n workflow files from the committed base.
#
# The scripts in this directory patch the workflows in sequence, and each one
# expects the output of the previous. Running them against an already-patched
# file corrupts the embedded JavaScript, so the build always starts from the
# committed version.
#
# Usage: ./scripts/build-n8n-workflows.sh
set -euo pipefail

cd "$(dirname "$0")/.."

echo "==> restoring the committed workflows"
git checkout -- n8n/workflows/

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
