#!/usr/bin/env bash
# Resets the local n8n instance and imports the workflows.
#
# `n8n import:workflow` creates a *new* workflow rather than replacing an
# existing one, so re-importing leaves duplicates behind. Wiping the volume
# is the only reliable way to get back to a known state: n8n re-persists its
# in-memory workflows on start, so deleting rows underneath it does not stick.
#
# This destroys the local n8n instance, including its credentials and
# execution history. It is a development helper only.
set -euo pipefail

CONTAINER="${N8N_CONTAINER:-lendloop-n8n}"
COMPOSE_FILE="${COMPOSE_FILE:-}"
# The environment file lives at the repository root. It has to be an
# absolute path, because the compose file resolves `env_file` relative to
# its own directory, which is the n8n package — and this script may be run
# from anywhere.
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="${ENV_FILE:-$REPO_ROOT/.env.local}"
COMPOSE_FILE="${COMPOSE_FILE:-$REPO_ROOT/packages/n8n/docker-compose.yml}"

# The compose file lives in the n8n package; the environment file lives at
# the repository root, next to the app's.
COMPOSE=(docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE")

echo "==> recreating the n8n container (wipes the volume)"
"${COMPOSE[@]}" down -v

# The container may have been created by a compose project with a different
# name — the repository moved into a monorepo, which changed the project
# name — so `down` does not find it. Removing it by name is safe: the
# script recreates it immediately.
if docker ps -a --format '{{.Names}}' | grep -qx "$CONTAINER"; then
  docker rm -f "$CONTAINER" >/dev/null
fi

"${COMPOSE[@]}" up -d

echo "==> waiting for n8n"
# The HTTP server has to be up before the REST API can be used, and the
# database has to be initialised before the CLI can import into it. The
# health check covers both: it only answers once n8n is serving.
for _ in $(seq 1 60); do
  if curl -sf http://localhost:5678/healthz >/dev/null 2>&1; then break; fi
  sleep 2
done
if ! curl -sf http://localhost:5678/healthz >/dev/null 2>&1; then
  echo "error: n8n did not become healthy." >&2
  exit 1
fi
for _ in $(seq 1 30); do
  if docker exec "$CONTAINER" n8n list:workflow >/dev/null 2>&1; then break; fi
  sleep 2
done

echo "==> importing workflows"
docker exec lendloop-n8n n8n import:workflow --separate --input=/workflows/

# The owner account is created first: the activation goes through the REST
# API, which needs a session.
echo "==> creating the owner account"
node "$(dirname "$0")/n8n-setup-owner.mjs"

# An imported workflow is **inactive**, and an inactive workflow has no
# production webhook — calling it answers 404. `n8n publish:workflow`
# publishes a *version*, it does not activate anything, so activation goes
# through the REST API.
echo "==> activating workflows"
node "$(dirname "$0")/n8n-activate-workflows.mjs"

echo "==> restarting so the webhooks register"
docker restart lendloop-n8n >/dev/null
sleep 30

docker exec lendloop-n8n node --experimental-sqlite -e "
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('/home/node/.n8n/database.sqlite');
console.log('workflows:', db.prepare('select count(*) c from workflow_entity').get().c);
console.log('webhooks:', JSON.stringify(db.prepare('select webhookPath, method, workflowId from webhook_entity').all()));
"

echo "==> done"
