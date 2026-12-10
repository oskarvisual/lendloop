#!/usr/bin/env bash
# Sets up a complete local LendLoop stack from nothing.
#
# The steps, in order:
#
#   1. check the prerequisites (Node, Docker, the Convex CLI);
#   2. copy the environment template and fill in the local defaults;
#   3. start the self-hosted Convex backend in Docker;
#   4. deploy the Convex functions and set the deployment's env vars;
#   5. start n8n and import + activate the workflows;
#   6. seed a little data.
#
# It is safe to run more than once: each step checks whether it is already
# done.
#
# Usage: ./scripts/setup-local.sh
set -euo pipefail

cd "$(dirname "$0")/.."

ENV_FILE=".env.local"
CONVEX_CONTAINER="lendloop-convex-local"
CONVEX_PORT="3210"
CONVEX_SITE_PORT="3211"

say() {
  echo
  echo "==> $1"
}

fail() {
  echo "error: $1" >&2
  exit 1
}

# --- 1. prerequisites --------------------------------------------------------

say "checking the prerequisites"

command -v node >/dev/null 2>&1 || fail "Node.js is not installed. Install Node 20 or newer."
command -v docker >/dev/null 2>&1 || fail "Docker is not installed. Install Docker Desktop."
command -v npm >/dev/null 2>&1 || fail "npm is not installed."

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 20 ]; then
  fail "Node $(node -v) is too old. LendLoop needs Node 20 or newer."
fi

docker info >/dev/null 2>&1 || fail "Docker is not running. Start Docker Desktop and try again."

echo "    node $(node -v)"
echo "    npm $(npm --version)"
echo "    docker $(docker --version | cut -d' ' -f3)"

# --- 2. the environment file -------------------------------------------------

say "preparing $ENV_FILE"

if [ ! -f "$ENV_FILE" ]; then
  cp packages/n8n/.env.example "$ENV_FILE"

  # The local defaults: a fixed set of secrets, so the stack works out of the
  # box. They are development values and must be changed before deploying.
  python3 - "$ENV_FILE" <<'PY'
import re
import sys

path = sys.argv[1]
text = open(path).read()

replacements = {
    "NEXT_PUBLIC_CONVEX_URL": "http://127.0.0.1:3210",
    "NEXT_PUBLIC_CONVEX_SITE_URL": "http://127.0.0.1:3211",
    "N8N_SHARED_SECRET": "dev-n8n-shared-secret-change-me",
    "AUTOMATION_SIGNING_SECRET": "dev-automation-signing-secret-change-me",
    "AUTOMATION_WEBHOOK_URL": "http://localhost:5678/webhook/lendloop-events",
    "AUTOMATION_WEBHOOK_PATH": "/webhook/lendloop-events",
    "N8N_ENCRYPTION_KEY": "dev-n8n-encryption-key-change-me",
    "NEXT_PUBLIC_LOAN_TIMEZONE": "Europe/Madrid",
}

for key, value in replacements.items():
    text = re.sub(rf"(?m)^{key}=.*$", f"{key}={value}", text)

open(path, "w").write(text)
PY

  echo "    created $ENV_FILE with the local defaults"
  echo "    NOTE: the Clerk keys in $ENV_FILE are placeholders. Sign up at"
  echo "    https://dashboard.clerk.com and put your own keys there."
else
  echo "    $ENV_FILE already exists, leaving it alone"
fi

# Next.js reads the environment from its own package directory. The app and
# n8n share one environment file, so the app package gets a link to it.
if [ ! -e packages/app/.env.local ]; then
  ln -s "../../$ENV_FILE" packages/app/.env.local
  echo "    linked packages/app/.env.local -> $ENV_FILE"
fi

# The Convex admin key is what links the CLI to the local deployment. It is
# written to a file outside the repository so it never gets committed.
ADMIN_KEY_FILE="${LENDLOOP_ADMIN_KEY_FILE:-/tmp/lendloop-convex-admin-key.txt}"

# --- 3. the self-hosted Convex backend ---------------------------------------

say "starting the self-hosted Convex backend"

if docker ps --format '{{.Names}}' | grep -qx "$CONVEX_CONTAINER"; then
  echo "    $CONVEX_CONTAINER is already running"
else
  CONVEX_LOCAL_KEY="$(cat "$ADMIN_KEY_FILE" 2>/dev/null || echo "")"
  if [ -z "$CONVEX_LOCAL_KEY" ]; then
    echo "    generating a local deployment key"
    CONVEX_LOCAL_KEY="$(docker run --rm ghcr.io/get-convex/convex-local-backend:latest \
      generate-key 2>/dev/null || openssl rand -hex 32)"
    echo "$CONVEX_LOCAL_KEY" > "$ADMIN_KEY_FILE"
    chmod 600 "$ADMIN_KEY_FILE"
  fi

  docker run -d \
    --name "$CONVEX_CONTAINER" \
    --restart unless-stopped \
    -p "$CONVEX_PORT:3210" \
    -p "$CONVEX_SITE_PORT:3211" \
    -v convex-local-data:/convex/data \
    -e CONVEX_LOCAL_KEY="$CONVEX_LOCAL_KEY" \
    ghcr.io/get-convex/convex-local-backend:latest \
    --instance-name lendloop-local \
    --instance-secret "$CONVEX_LOCAL_KEY" \
    --port 3210 \
    --site-proxy-port 3211 \
    --convex-origin "http://127.0.0.1:$CONVEX_PORT" \
    --convex-site "http://127.0.0.1:$CONVEX_SITE_PORT" \
    --beacon-tag self-hosted-docker \
    --do-not-require-ssl \
    >/dev/null
  echo "    started $CONVEX_CONTAINER"
fi

echo "    waiting for Convex"
for _ in $(seq 1 60); do
  if curl -sf "http://127.0.0.1:$CONVEX_PORT/healthz" >/dev/null 2>&1; then break; fi
  sleep 2
done
curl -sf "http://127.0.0.1:$CONVEX_PORT/healthz" >/dev/null 2>&1 ||
  fail "The Convex backend did not become healthy."

# --- 4. the Convex functions and their environment ---------------------------

say "deploying the Convex functions"

export CONVEX_SELF_HOSTED_URL="http://127.0.0.1:$CONVEX_PORT"
export CONVEX_SELF_HOSTED_ADMIN_KEY="$(cat "$ADMIN_KEY_FILE")"
# The template ships a CONVEX_DEPLOYMENT for a different setup; it conflicts
# with the self-hosted flags.
unset CONVEX_DEPLOYMENT

npx convex dev --once --configure new >/dev/null 2>&1 ||
  npx convex dev --once >/dev/null

# The deployment's own environment: the secrets the functions read at runtime.
# The values come from .env.local so the two sides always agree.
set -a
# shellcheck disable=SC1091
. "./$ENV_FILE"
set +a

npx convex env set N8N_SHARED_SECRET "$N8N_SHARED_SECRET" >/dev/null
npx convex env set AUTOMATION_SIGNING_SECRET "$AUTOMATION_SIGNING_SECRET" >/dev/null
npx convex env set AUTOMATION_WEBHOOK_URL "$AUTOMATION_WEBHOOK_URL" >/dev/null
npx convex env set AUTOMATION_WEBHOOK_PATH "$AUTOMATION_WEBHOOK_PATH" >/dev/null
npx convex env set LOAN_TIMEZONE "$NEXT_PUBLIC_LOAN_TIMEZONE" >/dev/null
npx convex env set ALLOW_DEV_SEEDING "true" >/dev/null

echo "    functions deployed, environment set"
echo "    admin key: $ADMIN_KEY_FILE"

# --- 5. n8n -------------------------------------------------------------------

say "starting n8n and importing the workflows"

npm run workflows:build --workspace @lendloop/n8n >/dev/null
npm run n8n:reset --workspace @lendloop/n8n

# --- 6. data ------------------------------------------------------------------

say "seeding sample data"

if [ -z "${CLERK_SECRET_KEY:-}" ] ||
   [ "$CLERK_SECRET_KEY" = "sk_test_replace_me" ]; then
  echo "    skipped: the Clerk keys are still the placeholders."
  echo "    Put real ones in $ENV_FILE and run this script again to seed."
else
  npm run seed --workspace @lendloop/app || echo "    the seed failed; that is not fatal."
fi

# --- done ---------------------------------------------------------------------

say "done"
cat <<EOF
LendLoop is running.

  the web app       http://localhost:3000
  n8n               http://localhost:5678   (dev@lendloop.local / Lendloop123)
  the Convex backend http://127.0.0.1:$CONVEX_PORT

Start the app with:

  npm run dev

Then sign up at http://localhost:3000 — the first account is an ordinary
user, and an admin can promote others from the Admin panel.
EOF
