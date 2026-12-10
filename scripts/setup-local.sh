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
elif docker ps -a --format '{{.Names}}' | grep -qx "$CONVEX_CONTAINER"; then
  docker start "$CONVEX_CONTAINER" >/dev/null
  echo "    started the existing $CONVEX_CONTAINER"
else
  CONVEX_INSTANCE_SECRET="$(openssl rand -hex 32)"

  docker run -d \
    --name "$CONVEX_CONTAINER" \
    --restart unless-stopped \
    -p "$CONVEX_PORT:3210" \
    -p "$CONVEX_SITE_PORT:3211" \
    -v convex-local-data:/convex/data \
    -e INSTANCE_NAME=lendloop-local \
    -e INSTANCE_SECRET="$CONVEX_INSTANCE_SECRET" \
    -e CONVEX_CLOUD_ORIGIN="http://127.0.0.1:$CONVEX_PORT" \
    -e CONVEX_SITE_ORIGIN="http://127.0.0.1:$CONVEX_SITE_PORT" \
    -e DO_NOT_REQUIRE_SSL=1 \
    ghcr.io/convex/convex-backend:latest \
    >/dev/null
  echo "    started $CONVEX_CONTAINER"
fi

echo "    waiting for Convex"
# The self-hosted backend answers /version; it has no /healthz.
for _ in $(seq 1 60); do
  if curl -sf "http://127.0.0.1:$CONVEX_PORT/version" >/dev/null 2>&1; then break; fi
  sleep 2
done
curl -sf "http://127.0.0.1:$CONVEX_PORT/version" >/dev/null 2>&1 ||
  fail "The Convex backend did not become healthy."

# The admin key is **derived** from the instance name and secret by the
# backend's own key generator, so it is read from the container rather than
# assembled by hand.
if [ ! -f "$ADMIN_KEY_FILE" ]; then
  echo "    generating the admin key"
  CONVEX_LOCAL_KEY=""
  for _ in $(seq 1 30); do
    CONVEX_LOCAL_KEY="$(docker exec "$CONVEX_CONTAINER" ./generate_admin_key.sh 2>/dev/null | tail -1 || true)"
    if [ -n "$CONVEX_LOCAL_KEY" ]; then break; fi
    sleep 2
  done
  if [ -z "$CONVEX_LOCAL_KEY" ]; then
    fail "Could not generate the Convex admin key."
  fi
  echo "$CONVEX_LOCAL_KEY" > "$ADMIN_KEY_FILE"
  chmod 600 "$ADMIN_KEY_FILE"
else
  echo "    the admin key is already at $ADMIN_KEY_FILE"
fi

# --- 4. the Convex functions and their environment ---------------------------

say "setting the deployment's environment"

export CONVEX_SELF_HOSTED_URL="http://127.0.0.1:$CONVEX_PORT"
export CONVEX_SELF_HOSTED_ADMIN_KEY="$(cat "$ADMIN_KEY_FILE")"
# The template ships a CONVEX_DEPLOYMENT for a different setup; it conflicts
# with the self-hosted flags.
unset CONVEX_DEPLOYMENT

# The deployment's own environment: the secrets the functions read at runtime.
# The values come from .env.local so the two sides always agree.
set -a
# shellcheck disable=SC1091
. "./$ENV_FILE"
set +a

convex_env() {
  (cd packages/app && npx convex env set "$1" "$2" >/dev/null)
}

convex_env N8N_SHARED_SECRET "$N8N_SHARED_SECRET"
convex_env AUTOMATION_SIGNING_SECRET "$AUTOMATION_SIGNING_SECRET"
convex_env AUTOMATION_WEBHOOK_URL "$AUTOMATION_WEBHOOK_URL"
convex_env AUTOMATION_WEBHOOK_PATH "$AUTOMATION_WEBHOOK_PATH"
convex_env LOAN_TIMEZONE "$NEXT_PUBLIC_LOAN_TIMEZONE"
convex_env ALLOW_DEV_SEEDING "true"

# The Clerk issuer: the Frontend API URL of the developer's own instance.
# Convex validates the session tokens with it, so it must be the instance
# that signed them.
#
# It is derived from the publishable key when it is not set explicitly: the
# key is `<prefix>_<base64 of "domain$">`, and the domain is the Frontend
# API URL.
CLERK_ISSUER="${CLERK_JWT_ISSUER_DOMAIN:-}"
if [ -z "$CLERK_ISSUER" ] || [ "$CLERK_ISSUER" = "https://replace-me.clerk.accounts.dev" ]; then
  CLERK_ISSUER="$(node -e '
    const key = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? "";
    try {
      const raw = Buffer.from(key.split("_")[2], "base64").toString("utf8");
      const domain = raw.replace(/\$$/, "");
      if (domain.includes(".")) {
        console.log("https://" + domain);
      }
    } catch {}
  ')"
fi
if [ -z "$CLERK_ISSUER" ]; then
  # The functions *declare* the issuer, so a deploy without it fails. A
  # placeholder keeps the setup going: the deployment is then usable for
  # everything that does not need a signed-in user, and the app says plainly
  # that the Clerk keys are still missing.
  echo "    WARNING: the Clerk keys are still the placeholders." >&2
  echo "             The Clerk issuer could not be determined, so a" >&2
  echo "             placeholder was set. Sign-in will not work until you" >&2
  echo "             add your own keys to $ENV_FILE and run this again." >&2
  echo >&2
  echo "             See the README, step 3." >&2
  convex_env CLERK_JWT_ISSUER_DOMAIN "https://replace-me.clerk.accounts.dev"
else
  convex_env CLERK_JWT_ISSUER_DOMAIN "$CLERK_ISSUER"
  echo "    the Clerk issuer is $CLERK_ISSUER"
fi

echo "    the environment is set"

say "deploying the Convex functions"

# The Convex CLI resolves the deployment from the package it runs in, so it
# always runs from the app package.
(cd packages/app && npx convex dev --once --configure new >/dev/null 2>&1) ||
  (cd packages/app && npx convex dev --once >/dev/null)

echo "    the functions are deployed"
echo "    the admin key is at $ADMIN_KEY_FILE"

# --- 5. n8n -------------------------------------------------------------------

say "starting n8n and importing the workflows"

# The **non-destructive** setup: it leaves the n8n volume, its credentials
# and its execution history alone, so it can be run again — which matters,
# because the README tells people to run it a second time once they have
# added their Clerk keys.
#
# `npm run n8n:reset` is the destructive one, and is a separate command.
npm run n8n:setup --workspace @lendloop/n8n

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
