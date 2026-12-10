#!/usr/bin/env bash
# Starts n8n and makes sure the workflows are imported and activated —
# **without** destroying anything.
#
# This is what `npm run setup` calls. It is safe to run again: the n8n
# volume, its credentials and its execution history are all left alone.
#
# The destructive version — which wipes the volume — is
# `scripts/reset-n8n.sh`, exposed as `npm run n8n:reset`. That one is for
# when the workflows are in a bad state and you want a clean slate.
#
# Usage: ./scripts/setup-n8n.sh
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

CONTAINER="${N8N_CONTAINER:-lendloop-n8n}"
ENV_FILE="${ENV_FILE:-$REPO_ROOT/.env.local}"
COMPOSE_FILE="${COMPOSE_FILE:-$REPO_ROOT/packages/n8n/docker-compose.yml}"
COMPOSE=(docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE")

say() {
  echo
  echo "==> $1"
}

# --- the container -------------------------------------------------------------

say "starting n8n"

# `docker compose up` is a no-op for a container that is already running, so
# the volume — and with it the credentials and the execution history —
# survives. Only `down -v` would destroy it, and that is the separate,
# destructive `npm run n8n:reset`.
"${COMPOSE[@]}" up -d

echo "    waiting for n8n"
for _ in $(seq 1 60); do
  if curl -sf http://localhost:5678/healthz >/dev/null 2>&1; then break; fi
  sleep 2
done
curl -sf http://localhost:5678/healthz >/dev/null 2>&1 ||
  {
    echo "error: n8n did not become healthy." >&2
    exit 1
  }

# The database has to be initialised before the CLI can import into it.
for _ in $(seq 1 30); do
  if docker exec "$CONTAINER" n8n list:workflow >/dev/null 2>&1; then break; fi
  sleep 2
done

# --- the workflows -------------------------------------------------------------

say "importing and activating the workflows"

# The generated output is the source of truth for what n8n runs.
npm run workflows:build --workspace @lendloop/n8n >/dev/null

# The owner account is created through n8n's own setup endpoint, which
# refuses to run twice — so it is a no-op once it exists. The activation
# needs a session, so it comes first.
node "$REPO_ROOT/scripts/n8n-setup-owner.mjs" 2>&1 | grep -E "^status:" || true

# This removes the previous copy of each LendLoop workflow, imports the
# current ones, and activates them. An import creates a *new* workflow
# rather than replacing one, so without the removal the list would fill up
# with duplicates and the webhook would keep answering on the stale copy.
node "$REPO_ROOT/scripts/n8n-activate-workflows.mjs"

echo "    restarting so the webhooks register"
docker restart "$CONTAINER" >/dev/null
sleep 20

docker exec "$CONTAINER" node --experimental-sqlite -e "
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('/home/node/.n8n/database.sqlite', { readOnly: true });
console.log('    workflows:', db.prepare('select count(*) c from workflow_entity').get().c);
console.log('    active:', db.prepare('select count(*) c from workflow_entity where active = 1').get().c);
"
