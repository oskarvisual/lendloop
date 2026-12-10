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
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.yml}"
ENV_FILE="${ENV_FILE:-.env.local}"

echo "==> recreating the n8n container (wipes the volume)"
docker compose --env-file "$ENV_FILE" down -v
docker compose --env-file "$ENV_FILE" up -d

echo "==> waiting for n8n"
for _ in $(seq 1 45); do
  if curl -sf http://localhost:5678/healthz >/dev/null 2>&1; then break; fi
  sleep 2
done
# The database has to be initialised before the CLI can import into it.
for _ in $(seq 1 30); do
  if docker exec "$CONTAINER" n8n list:workflow >/dev/null 2>&1; then break; fi
  sleep 2
done

echo "==> importing workflows"
docker exec lendloop-n8n n8n import:workflow --separate --input=/workflows/

echo "==> publishing workflows"
for id in $(docker exec lendloop-n8n n8n list:workflow | cut -d'|' -f1); do
  docker exec lendloop-n8n n8n publish:workflow --id="$id" | grep -i publishing || true
done

echo "==> restarting so the webhooks register"
docker restart lendloop-n8n >/dev/null
sleep 30

docker exec lendloop-n8n node --experimental-sqlite -e "
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('/home/node/.n8n/database.sqlite');
console.log('workflows:', db.prepare('select count(*) c from workflow_entity').get().c);
console.log('webhooks:', JSON.stringify(db.prepare('select webhookPath, method, workflowId from webhook_entity').all()));
"

# The volume wipe also removes the owner account.
echo "==> creating the owner account"
node "$(dirname "$0")/n8n-setup-owner.mjs"
