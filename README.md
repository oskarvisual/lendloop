# LendLoop

> Borrow what you need. **Lend what you don't.**

LendLoop is a community tool library. Neighbours publish the tools they own,
others request to borrow them for a date range, and the owner approves. n8n
handles the notifications and the overdue reminders in the background.

```
┌──────────────┐   Clerk    ┌──────────────┐   signed    ┌──────────────┐
│  Next.js 16  │ ─────────► │    Convex    │ ──────────► │     n8n      │
│  App Router  │ ◄───────── │  (authority) │ ◄────────── │ (automation) │
└──────────────┘   JWT      └──────────────┘  activity   └──────────────┘
      ▲                              ▲
      │ public catalogue             │ data minimisation
      └──────────────────────────────┘
```

---

## Table of contents

- [Prerequisites](#prerequisites)
- [Installation](#installation)
- [Environment variables](#environment-variables)
- [Running locally](#running-locally)
- [Importing the n8n workflows](#importing-the-n8n-workflows)
- [Architecture](#architecture)
- [Data model](#data-model)
- [Roles and authorisation](#roles-and-authorisation)
- [Automation workflows](#automation-workflows)
- [Security decisions](#security-decisions)
- [Data minimisation](#data-minimisation)
- [Testing](#testing)
- [Production notes](#production-notes)
- [Known limitations](#known-limitations)

---

## Prerequisites

| Tool            | Version                                    | Notes                                        |
| --------------- | ------------------------------------------ | -------------------------------------------- |
| Node.js         | ≥ 20.9 (Next.js 16 requires ≥ 20.9)       | Node 22 or 24 recommended                     |
| npm             | ≥ 10                                       | ships with Node                              |
| Docker          | ≥ 24                                       | for the local Convex backend and n8n          |
| Docker Compose  | v2                                          | reads `docker-compose.yml`                   |
| Convex CLI      | ≥ 1.51                                     | installed as a project dependency             |
| Clerk CLI       | latest                                     | `npx clerk@latest`                            |

A Clerk account is not strictly required: `npx clerk@latest init` provisions a
throwaway *accountless* development instance with temporary keys.

---

## Installation

```bash
# 1. Dependencies
npm install

# 2. Environment file
cp .env.example .env.local

# 3. Clerk (writes real keys into .env.local)
npx clerk@latest init

# 4. Convex — link a deployment and sync the functions
npx convex dev
```

`npx convex dev` writes `NEXT_PUBLIC_CONVEX_URL` into `.env.local` and
generates `convex/_generated/`.

If you use a **self-hosted** Convex backend instead of Convex Cloud, point the
CLI at it first:

```bash
export CONVEX_SELF_HOSTED_URL=http://127.0.0.1:3210
export CONVEX_SELF_HOSTED_ADMIN_KEY='<instance>|<key>'
npx convex dev
```

Generate the admin key with:

```bash
docker compose exec backend ./generate_admin_key.sh
```

### Declaring the Convex environment variables

Convex functions do not read `.env.local`. Declare and set them on the
deployment instead:

```bash
npx convex env set CLERK_JWT_ISSUER_DOMAIN "https://<your-app>.clerk.accounts.dev"
npx convex env set N8N_SHARED_SECRET            "<long random string>"
npx convex env set AUTOMATION_SIGNING_SECRET    "<different long random string>"
npx convex env set AUTOMATION_WEBHOOK_URL       "http://localhost:5678/webhook/lendloop-events"
```

`CLERK_JWT_ISSUER_DOMAIN` is the Clerk **Frontend API URL**. It is the JWT
issuer, so it must match the instance that signed the token.

---

## Environment variables

### Application (`.env.local`)

| Variable                        | Used by                    | Purpose                                        |
| ------------------------------- | -------------------------- | ---------------------------------------------- |
| `NEXT_PUBLIC_CONVEX_URL`        | Next.js                    | Convex deployment URL (written by `convex dev`)|
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Next.js                | Clerk publishable key                          |
| `CLERK_SECRET_KEY`              | Next.js server             | Clerk secret key                               |
| `N8N_SHARED_SECRET`             | n8n → Convex               | Shared secret for n8n → Convex HTTP calls      |
| `AUTOMATION_SIGNING_SECRET`     | Convex → n8n               | HMAC key for signing Convex → n8n payloads     |
| `AUTOMATION_WEBHOOK_URL`        | Convex → n8n               | n8n webhook that receives events               |
| `N8N_ENCRYPTION_KEY`            | n8n container              | Encrypts n8n credentials at rest                |

### Convex deployment (`npx convex env set`)

| Variable                    | Required | Purpose                                                |
| --------------------------- | -------- | ------------------------------------------------------ |
| `CLERK_JWT_ISSUER_DOMAIN`   | yes      | Clerk Frontend API URL (JWT issuer)                    |
| `N8N_SHARED_SECRET`         | yes      | Must equal the app's `N8N_SHARED_SECRET`               |
| `AUTOMATION_SIGNING_SECRET` | yes      | Must equal the app's `AUTOMATION_SIGNING_SECRET`       |
| `AUTOMATION_WEBHOOK_URL`    | no       | Where events are delivered; absent ⇒ delivery is a no-op |
| `ALLOW_DEV_SEEDING`         | no       | Guards the local seed helpers. **Never set in prod.**  |

### n8n container

`docker-compose.yml` reads `.env.local` via `env_file` and
`--env-file .env.local`, so the same file drives the app and the automation
container.

> **Never commit `.env.local`.** It is covered by `.gitignore`. `.env.example`
> is the committed, secret-free template.

---

## Running locally

```bash
# Terminal 1 — Convex functions (watch mode)
npx convex dev

# Terminal 2 — the app
npm run dev            # http://localhost:3000

# Terminal 3 — n8n
npm run n8n:up         # http://localhost:5678
npm run n8n:import     # import the exported workflows
```

On first boot n8n asks you to create the owner account. Then activate both
workflows (the toggle in the top-right of the editor) so their production
webhooks are registered.

### Local Convex backend (optional)

To run entirely offline:

```bash
docker run -d --name lendloop-convex-local \
  -p 3210:3210 -p 3211:3211 \
  -e INSTANCE_NAME=lendloop-local \
  -e CONVEX_CLOUD_ORIGIN=http://127.0.0.1:3210 \
  -e CONVEX_SITE_ORIGIN=http://127.0.0.1:3211 \
  -v lendloop-convex-data:/convex/data \
  ghcr.io/convex/convex-backend:latest
```

Then point the Convex CLI at it (see above) and set
`AUTOMATION_WEBHOOK_URL` to `http://host.docker.internal:5678/...` — from
inside the Convex container, `localhost` is the container itself.

### Seeding sample data

```bash
# Available tools owned by the dev lender
npx convex run devSeed:seedAvailableTools '{}'

# An overdue loan, so the reminder workflow has something to act on
npx convex run devSeed:seedOverdueLoan '{}'
```

Both refuse to run unless `ALLOW_DEV_SEEDING=true` is set on the deployment.

---

## Importing the n8n workflows

The exported workflows live in `n8n/workflows/` and are **sanitised of
credentials** — the shared secrets are read from the n8n environment at run
time.

```bash
# From the host
npm run n8n:import

# Or inside the container
docker exec lendloop-n8n n8n import:workflow --separate --input=/workflows/
```

`n8n import` does not overwrite an existing workflow, it creates a new one. To
replace a workflow, delete the old one in the UI first (or via the n8n API)
and re-import.

After importing, **publish** each workflow so its production webhook is
registered:

```bash
docker exec lendloop-n8n n8n publish:workflow --id=<workflow-id>
```

If the webhook is not registered, restart n8n once:

```bash
docker restart lendloop-n8n
```

### Required n8n settings

Two settings are needed for the workflows to work. Both are set in
`docker-compose.yml`:

| Setting                        | Why                                                     |
| ------------------------------ | ------------------------------------------------------- |
| `NODE_FUNCTION_ALLOW_BUILTIN=crypto` | The Code node needs `crypto` to verify the HMAC.   |
| `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` | The workflows read their secrets from `$env`.      |

---

## Architecture

### Layers

| Layer        | Responsibility                                                        |
| ------------ | --------------------------------------------------------------------- |
| **Next.js**  | Rendering, forms, and client-side interactivity. No trust decisions.  |
| **Clerk**    | Identity. Issues the session token Convex validates.                    |
| **Convex**   | The source of truth. Owns authorisation, validation, and the state machine. |
| **n8n**      | Decoupled execution of notifications and reminders.                     |

Convex is authoritative: **every** rule is enforced in a Convex query or
mutation, never in the UI. The browser is treated as untrusted input.

### Request flow

```
borrower                 browser                Convex                     n8n
   │                        │                     │                        │
   │ "request this tool"    │                      │                        │
   │───────────────────────►│ createRequest       │                        │
   │                        │────────────────────►│                        │
   │                        │                     │ validate + persist     │
   │                        │                     │ schedule deliverEvent │
   │                        │                     │───────────────────────►│
   │                        │                     │   POST /lendloop-events│
   │                        │                     │   (HMAC signed)        │
   │                        │                     │                        │ verify signature
   │                        │                     │◄───────────────────────│ notify
   │                        │                     │ POST /activity         │
   │                        │                     │◄───────────────────────│
```

### The state machine

```
                    ┌──────────┐
                    │  pending │
                    └────┬─────┘
             approve ◄───┼─────► decline
                 │       │       │
                 ▼       │       ▼
          ┌──────────┐   │  ┌───────────┐
          │ approved │   │  │ declined  │ (terminal)
          └────┬─────┘   │  └───────────┘
               │         │
          borrower       │ borrower
          marks returned │ cancels
               │         │
               ▼         ▼
        ┌──────────┐  ┌───────────┐
        │ returned │  │ cancelled │ (terminal)
        └──────────┘  └───────────┘
```

Only `pending` requests can be approved or declined. Approving creates the
loan, flips the request to `approved` and marks the tool `lent`. Returning
closes the request, marks the loan `returned` and frees the tool.

---

## Data model

| Table               | Purpose                                                           |
| ------------------- | ----------------------------------------------------------------- |
| `users`             | Minimal Clerk mirror: `clerkId`, name, email, `role`, `trustedLender`. |
| `tools`             | Listings: owner, name, category, condition, description, status. |
| `borrowRequests`    | A request for a tool over a date range, with its status.          |
| `loans`             | An approved request, with due date, return time and reminder state. |
| `automationActivity`| Bounded activity log per loan/request, keyed by a unique idempotency key. |

Statuses are normalised on write (`convex/lib/rules.ts`):

- categories → `power-tools`, `hand-tools`, `garden`, `cleaning`, `kitchen`, `outdoor`, `sports`, `electronics`, `other`
- conditions → `new`, `excellent`, `good`, `fair`
- tool status → `available`, `reserved`, `lent`, `unavailable`
- request status → `pending`, `approved`, `declined`, `cancelled`, `returned`
- loan status → `active`, `returned`, `overdue`, `cancelled`

---

## Roles and authorisation

| Role            | Can do                                                                  |
| --------------- | ----------------------------------------------------------------------- |
| **user**        | Publish tools, request loans, approve/decline requests for **their own** tools, mark **their own** loans returned. |
| **admin**       | Everything a user can do, plus: delete any listing, list all loans, manage every user, grant/revoke `trustedLender`, promote/demote admins. |

Rules enforced server-side (never in the UI):

| Rule                                                       | Where                                          |
| ---------------------------------------------------------- | ---------------------------------------------- |
| Only the owner may edit or delete a tool.                  | `convex/tools.ts`                              |
| Only the tool owner may approve or decline a request.      | `convex/requests.ts`                           |
| Only the borrower may cancel a request.                    | `convex/requests.ts`                           |
| Only the borrower (or an admin) may mark a loan returned.  | `convex/loans.ts`                              |
| A loan/request is visible only to its two parties.         | `convex/loans.ts`, `convex/requests.ts`        |
| A tool that is lent or unavailable is visible only to its owner and admins. | `convex/tools.ts`                              |
| Admins can delete any listing and list every loan.         | `convex/tools.ts`, `convex/loans.ts`           |
| Every private function verifies the Clerk identity first.  | `convex/lib/auth.ts`                           |

Admin promotion uses the internal `users.grantRole` mutation. There is **no**
public self-promotion path; an existing admin promotes other users through
`users.setUserFlags`.

---

## Automation workflows

### 1. Request notifications — `n8n/workflows/request-notifications.json`

Triggered by a Convex → n8n webhook whenever a request is created, approved,
declined or cancelled.

1. Convex builds a minimal event and signs it with **HMAC-SHA256**.
2. n8n recomputes the digest over the **raw request bytes** and compares it
   in constant time.
3. n8n rejects a timestamp outside a 5-minute window (replay protection).
4. n8n validates the payload shape against a strict allow-list.
5. n8n sends the notification (a mock endpoint in this reference setup).
6. n8n writes the outcome back to Convex, keyed by `n8n:<eventId>`.

A failed delivery is recorded in Convex as
`<type>.delivery_failed` so it is visible in the dashboard.

### 2. Overdue reminders — `n8n/workflows/overdue-reminders.json`

A daily cron (09:00 server time) starts the run.

1. n8n fetches the overdue loans from Convex, authenticating with the shared
   secret.
2. Each loan gets a deterministic idempotency key:
   **`<loanId>:reminder:<YYYY-MM-DD>`**.
3. n8n sends the reminder and writes back the activity.
4. Because the key is derived from the day, running the workflow twice in one
   day updates the same row instead of creating a second reminder.

The loan detail page shows the result as *"Reminder sent 2 days ago"*.

### Signing, precisely

The signature is computed over the **exact bytes** that go on the wire:

- Convex serialises the event with **sorted keys** (`canonicalize`) and signs
  that same string.
- n8n's Webhook node has **Raw Body** enabled, so the original bytes are
  available; the Code node hashes those bytes rather than a re-serialised
  object.

If n8n re-serialised the JSON, key order or whitespace would change and the
digest would not match. This is the single most fragile part of the
integration, and it is covered by the `request-notifications` workflow's
`Verify signature` node.

---

## Security decisions

| Concern                | Decision                                                                                       |
| ---------------------- | ---------------------------------------------------------------------------------------------- |
| **Authentication**     | Clerk issues the session token; Convex verifies the issuer and audience on every request.       |
| **Authorisation**      | Enforced in Convex mutations and queries. The UI is never a gate.                              |
| **Replay attacks**     | Signed requests carry a timestamp; anything older than 5 minutes is rejected.                  |
| **Signature forgery**  | HMAC-SHA256 with a 256-bit random secret, compared in constant time.                            |
| **n8n → Convex**       | Shared secret (bearer) or HMAC over the body. Bodies above 64 KiB are refused.                 |
| **Payload validation** | Strict shape checks and length caps at the edge; unknown event types are rejected.             |
| **Idempotency**        | Every write-back is keyed. A replay updates the existing row instead of duplicating it.        |
| **Secrets**            | Only in `.env.local`, the deployment env, and the n8n container env. Never in code or in the exported workflows. |
| **Data minimisation**  | The public query returns only the tool name and category. See below.                           |
| **Admin safety**       | An admin cannot remove their own admin role, so the instance cannot be locked out.            |

### What the public page exposes

`api.tools.listPublicTools` returns exactly:

```json
{ "id": "...", "name": "Cordless drill", "category": "power-tools" }
```

No owner, no description, no email, no dates, no status. There is a test
(`tests/convex.integration.test.ts`) asserting the payload has no owner or
description fields, so a regression fails the build.

### What leaves the system for n8n

The event envelope carries only: the event type, the request and loan ids, the
recipient's user id, the tool name, and the date range. **No email address,
no description, no free-text message.** The recipient's email is resolved
server-side, after n8n has done its work.

---

## Data minimisation

- The public listing is name + category only.
- Descriptions are visible to authenticated users only, and only for tools
  that are available (or to the owner / an admin).
- n8n receives ids and a short human-readable line, never personal data.
- `automationActivity.detail` is capped at 300 characters.
- Request bodies are capped at 64 KiB.
- Email addresses are stored only on the `users` row and are never exposed by
  a public query.

---

## Testing

```bash
npm test          # 74 unit + integration tests
npm run typecheck
npm run lint
```

| File                                | Covers                                                       |
| ----------------------------------- | ------------------------------------------------------------ |
| `tests/rules.test.ts`              | Date parsing, range validation, category/condition normalisation, reminder keys. |
| `tests/signing.test.ts`            | Canonical JSON, HMAC determinism, constant-time comparison, timestamp freshness. |
| `tests/convex.integration.test.ts` | Tool ownership, the request lifecycle, role checks, admin permissions, the public payload shape. |
| `tests/automation.test.ts`         | Activity write-back, idempotent replay, invalid ids, `null` tolerance. |

The integration tests use [`convex-test`](https://www.npmjs.com/package/convex-test),
which runs the real Convex functions against an in-memory backend — no
deployment required.

### Manual checks

| Check                                                    | How                                                            |
| -------------------------------------------------------- | -------------------------------------------------------------- |
| Anonymous visitor sees only name + category                | Open `/`, inspect the network payload for `tools:listPublicTools`. |
| Anonymous visitor cannot reach private data                | Call `api.tools.listMyTools` from the console ⇒ `You must be signed in`. |
| A user cannot edit somebody else's tool                    | Two accounts; try to edit the other's listing.                  |
| Only the owner approves                                    | A third party tries to approve ⇒ `Only the owner of the tool can approve`. |
| Only the borrower returns                                  | The lender tries to mark the loan returned ⇒ rejected.          |
| Non-admin cannot list all loans                            | Call `api.loans.listAllLoans` ⇒ `This action requires an administrator`. |
| Invalid signature is rejected                              | POST to the n8n webhook with a wrong digest ⇒ HTTP 500, nothing recorded. |
| Replaying an event does not duplicate                      | Send the same signed event twice ⇒ one activity row.             |

---

## Production notes

This reference implementation deliberately stops short of a production
deployment. Before going live, address at least the following.

### Event delivery

- **Use a queue or event bus.** The current design fires a webhook from a
  Convex action. If n8n is down, the event is lost (it is recorded as a
  failure, but never retried). Move to a durable queue — Convex
  `@convex-dev/rate-limiter`-style helpers, SQS, or a managed event bus — and
  have a worker drain it.
- **Dead-letter queue** for events that fail repeatedly.
- **Delivery retries with backoff** at the queue level; n8n's own retries only
  cover a single execution.

### Notifications

- Replace the mock `/api/automation/notify` endpoint with a real provider
  (Resend, Postmark, SES…). Resolve the recipient's email server-side, at
  send time, so addresses never travel through the automation layer.
- Use a transactional-email provider with bounce and complaint webhooks.
- Respect per-user notification preferences and unsubscribe links.

### Observability

- Structured logs with a correlation id (`eventId`) across Convex and n8n.
- Metrics: event delivery latency, delivery success rate, webhook signature
  failures, overdue-loan count, reminder volume.
- Error tracking (Sentry) in both the Next.js app and the Convex functions.
- Alert on a sustained `*.delivery_failed` rate.

### Rate limits and abuse

- Rate-limit request creation and tool creation per user (Convex has
  `@convex-dev/rate-limiter`).
- Rate-limit the public listing endpoint at the edge.
- Cap the number of open requests per user and per tool.
- Consider a captcha or email-verification gate for sign-ups if the instance
  is public.

### Secrets

- Store secrets in a managed secret store (Vercel Environment Variables,
  AWS Secrets Manager, GCP Secret Manager) — never in `.env.local` on a
  server.
- Rotate `N8N_SHARED_SECRET`, `AUTOMATION_SIGNING_SECRET` and
  `N8N_ENCRYPTION_KEY` on a schedule. Rotation of the signing secret requires
  updating both the Convex deployment and the n8n container together.
- Run n8n with `N8N_ENCRYPTION_KEY` set so credentials are encrypted at rest.
- Use a dedicated n8n service account with least-privilege API keys.

### Audit and backups

- Keep an append-only audit log of admin actions (promotions, deletions,
  trust grants). `automationActivity` covers automation only.
- Back up the Convex database and the n8n volume on a schedule; test restores.
- Consider Convex audit log export to your SIEM.

### Deployment

- Deploy the Next.js app on Vercel (or a managed Node host) and set the
  environment variables there.
- Deploy Convex with `npx convex deploy` and set the production env vars.
- Run n8n as a managed service (n8n Cloud, or a container on ECS/Fly/Render)
  rather than on a laptop.
- Run the n8n task runner in **external** mode with
  `N8N_RUNNERS_AUTH_TOKEN` — the internal mode is deprecated in n8n 3.x.
- Put the whole stack behind HTTPS with a real domain; Clerk's production
  instances require it.

---

## Known limitations

- **Event delivery is at-most-once.** A failed webhook is recorded but never
  retried by Convex. Use a queue (see above).
- **The mock notification endpoint sends no email.** It logs the message and
  returns `{ delivered: true }`. Swap in a real provider.
- **There is no pagination.** `listTools`, `listAllTools`, `listAllLoans` and
  the request lists read every matching document. Fine for a community-sized
  dataset; add pagination before it grows.
- **`automationActivity` grows without bound.** It is bounded *per loan*, not
  overall. Add a retention job.
- **The category filter on the landing page runs client-side** over the
  already-fetched public list. That is deliberate: it keeps the request count
  low and guarantees the filter cannot leak fields the public query does not
  return. It does mean every public tool is sent to the browser.
- **`trustedLender` is a flag with no behaviour attached yet.** It is stored,
  exposed in the admin panel and settable by admins, but nothing in the
  product currently treats a trusted lender differently.
- **The local dev seeder is gated by an environment variable.** It is safe by
  default, but do not set `ALLOW_DEV_SEEDING` in production.
- **`splitInBatches` output ordering is easy to get wrong.** In the overdue
  workflow the loop is output index 1 and "done" is index 0. Changing it
  silently produces a workflow that runs but does nothing.
- **Clerk's Convex integration has two modes.** The modern one relies on the
  session token carrying `aud: "convex"`; the legacy one uses a JWT template
  named `convex`. `ConvexProviderWithClerk` picks the right one
  automatically. See `convex/auth.config.ts`.

---

## Project layout

```
convex/
  schema.ts              tables, indexes, and the canonical vocabularies
  auth.config.ts         Clerk as the JWT issuer
  convex.config.ts       declared environment variables
  users.ts               profile, admin flags, internal role grant
  tools.ts               listings, public listing, ownership rules
  requests.ts            the request state machine
  loans.ts               loans, returns, activity trail
  automation.ts          event delivery and activity write-back
  devSeed.ts             local-only seeding helpers (guarded)
  http.ts                HTTP endpoints for n8n
  http/auth.ts           shared-secret / HMAC authentication
  lib/
    auth.ts              identity resolution and role helpers
    rules.ts             validation, normalisation, business rules
    signing.ts           canonical JSON and HMAC
    events.ts            event construction and delivery
n8n/workflows/
  request-notifications.json
  overdue-reminders.json
scripts/
  patch-n8n-workflows.cjs        raw-body signature verification
  fix-n8n-json-body.cjs          send objects, not stringified JSON
  fix-n8n-notification-fields.cjs carry request/loan ids through
  seed-local-data.mjs            sample data for local development
docker-compose.yml      n8n
tests/                   unit and integration tests
```
