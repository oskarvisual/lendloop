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
| `AUTOMATION_WEBHOOK_PATH`       | n8n                        | Path of that webhook; the workflow signs it    |
| `NEXT_PUBLIC_LOAN_TIMEZONE`     | Next.js                    | Timezone for rendering loan dates              |
| `N8N_ENCRYPTION_KEY`            | n8n container              | Encrypts n8n credentials at rest                |

### Convex deployment (`npx convex env set`)

| Variable                    | Required | Purpose                                                |
| --------------------------- | -------- | ------------------------------------------------------ |
| `CLERK_JWT_ISSUER_DOMAIN`   | yes      | Clerk Frontend API URL (JWT issuer)                    |
| `N8N_SHARED_SECRET`         | yes      | Must equal the app's `N8N_SHARED_SECRET`               |
| `AUTOMATION_SIGNING_SECRET` | yes      | Must equal the app's `AUTOMATION_SIGNING_SECRET`       |
| `AUTOMATION_WEBHOOK_URL`    | no       | Where events are delivered; absent ⇒ delivery is a no-op |
| `LOAN_TIMEZONE`             | no       | IANA timezone for loan days. Defaults to `UTC`.        |
| `ALLOW_DEV_SEEDING`         | no       | Guards the local seed helpers. **Never set in prod.**  |

### The loan timezone

A request's "from" and "until" are **calendar days**, not instants. They are
interpreted in `LOAN_TIMEZONE` (an IANA name such as `Europe/Madrid`), and the
last day is stored as the *end* of that day so the return day is inclusive: a
loan due on 12 May is overdue only from 00:00 on 13 May.

`LOAN_TIMEZONE` (Convex) and `NEXT_PUBLIC_LOAN_TIMEZONE` (the UI) **must
match**, otherwise the app can render "due 11 May" for a loan the server
considers due on the 12th.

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

`n8n import` does not overwrite an existing workflow, it creates a new one.
To replace the workflows, use the reset script — it wipes the local instance
and re-imports, so no duplicates are left behind:

```bash
./scripts/reset-n8n.sh
```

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

The container also needs these variables (all come from `.env.local`):

| Variable                  | Used by                                                     |
| ------------------------- | ----------------------------------------------------------- |
| `CONVEX_SITE_URL`         | The base URL of the Convex HTTP actions.                    |
| `AUTOMATION_WEBHOOK_PATH` | The path of the Convex → n8n webhook, which the workflow signs. |
| `N8N_SHARED_SECRET`       | The secret n8n uses to sign its requests to Convex.          |
| `AUTOMATION_SIGNING_SECRET` | The secret n8n uses to verify Convex's signature.         |

> The n8n Code node sandbox does not expose the `URL` global, so the webhook
> path is passed in as an environment variable rather than parsed from the
> request URL.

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
| **user**        | Publish and edit tools, request loans, approve/decline requests for **their own** tools, mark a loan returned when they are one of its parties. |
| **admin**       | Everything a user can do, plus: delete any listing, list all loans, manage every user, grant/revoke `trustedLender`, promote/demote admins. |

Rules enforced server-side (never in the UI):

| Rule                                                       | Where                                          |
| ---------------------------------------------------------- | ---------------------------------------------- |
| Only the owner may edit or delete a tool.                  | `convex/tools.ts`                              |
| Only the tool owner may approve or decline a request.      | `convex/requests.ts`                           |
| Only the borrower may cancel a request.                    | `convex/requests.ts`                           |
| Either party (or an admin) may mark a loan returned.       | `convex/loans.ts`                              |
| A loan/request is visible only to its two parties.         | `convex/loans.ts`, `convex/requests.ts`        |
| A tool's availability follows its loans; only `available` and `unavailable` can be set by hand. | `convex/tools.ts`              |
| A tool with an active loan or an open request cannot be deleted. | `convex/tools.ts`                       |
| Two requests for the same tool conflict only when their date ranges overlap. | `convex/requests.ts`           |
| Every private function verifies the Clerk identity first.  | `convex/lib/auth.ts`                           |

Two details worth spelling out:

- **Availability is derived, not set.** `lent` and `reserved` describe the
  relationship between a tool and a loan, so they are computed when a loan is
  approved or returned. A user can only mark a tool `available` or
  `unavailable`, and only when no loan holds it.
- **Either party can close a loan.** The borrower marks it when they hand the
  tool back; the lender can also close it, so an unresponsive borrower cannot
  keep a loan open forever.

Admin promotion uses the internal `users.grantRole` mutation. There is **no**
public self-promotion path; an existing admin promotes other users through
`users.setUserFlags`.

---

## Automation workflows

### 1. Request notifications — `n8n/workflows/request-notifications.json`

Triggered by a Convex → n8n webhook whenever a request is created, approved,
declined or cancelled.

1. Convex builds a minimal event and signs it with **HMAC-SHA256**.
2. n8n recomputes the digest over the request and compares it in constant
   time.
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
2. Convex supplies the idempotency key for each loan:
   **`<loanId>:reminder:<YYYY-MM-DD>`**, where the day is the borrower's local
   day. n8n uses the key verbatim rather than deriving its own, so the two
   can never disagree about the calendar day.
3. n8n sends the reminder and writes back the activity.
4. Because the key is derived from the day, running the workflow twice in one
   day updates the same row instead of creating a second reminder.

The loan detail page shows the result as *"Reminder sent 2 days ago"*.

### Signing, precisely

The signature covers a canonical string built from the request:

```
<METHOD>\n<PATH>\n<TIMESTAMP>\n<EVENT-ID>\n<BODY>
```

- **Method and path** mean a captured request cannot be replayed against a
  different endpoint.
- **Timestamp** means the timestamp cannot be swapped for a fresh one while
  keeping the old signature. It is also checked against a 5-minute window.
- **Event id** ties the signature to one specific event, and the id is
  **consumed on first use**: a second delivery of the same id is rejected
  with `409`, so a captured request cannot be replayed even inside the
  freshness window.
- **Body** is canonicalised (sorted keys, no insignificant whitespace)
  before hashing. The two sides serialise independently — n8n's HTTP Request
  node re-encodes the body it is given — so the signature has to cover the
  *meaning* of the body rather than its literal bytes.

The plain bearer token is no longer accepted on these endpoints: it carried no
freshness information and was a weaker path in.

### Delivering exactly once

Convex **claims** an event before it sends it. A claim is a row keyed by the
event id; the first caller wins and the event is sent, any later caller finds
the claim and stops. This closes the window where "send" followed by "record"
would deliver twice if the process died between the two steps.

A failed delivery is **retried with exponential backoff** (3 attempts, 5 s
then 10 s) rather than abandoned, and the final failure is recorded as an
activity row. The missing-webhook case is recorded too — a silent no-op is
the hardest kind of failure to notice.

---

## Security decisions

| Concern                | Decision                                                                                       |
| ---------------------- | ---------------------------------------------------------------------------------------------- |
| **Authentication**     | Clerk issues the session token; Convex verifies the issuer and audience on every request.       |
| **Authorisation**      | Enforced in Convex mutations and queries. The UI is never a gate.                              |
| **Replay attacks**     | Two layers: the timestamp is inside the signature *and* the event id is consumed on first use.  |
| **Signature forgery**  | HMAC-SHA256 with a 256-bit random secret, compared in constant time.                            |
| **Cross-endpoint replay** | The method and path are inside the signature, so a request cannot be moved to another endpoint. |
| **n8n → Convex**       | HMAC over method, path, timestamp, event id and body. Bodies above 64 KiB are refused.         |
| **Payload validation** | Strict shape checks and length caps at the edge; unknown event types are rejected.             |
| **Idempotency**        | Every write-back is keyed, and the delivery is claimed before it is sent.                       |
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
| `tests/dates.test.ts`              | Timezone-aware day boundaries, the inclusive return day, DST handling. |
| `tests/signing.test.ts`            | Canonical JSON, HMAC determinism, constant-time comparison, timestamp freshness. |
| `tests/signedRequest.test.ts`      | The request-signing scheme: method, path, timestamp and event id are all covered. |
| `tests/convex.integration.test.ts` | Tool ownership, the request lifecycle, role checks, admin permissions, the public payload shape. |
| `tests/automation.test.ts`         | Activity write-back, idempotent replay, invalid ids, `null` tolerance. |
| `tests/replay.test.ts`             | Event-id consumption, delivery claims, pruning. |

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
| Either party can close a loan                              | The lender marks the loan returned ⇒ accepted.                  |
| A loaned tool cannot be made available                     | Set its status to `available` ⇒ `follows its loan`.              |
| A tool with an open request cannot be deleted              | Delete it ⇒ `open requests`.                                    |
| Non-overlapping requests are allowed                       | Request the same tool for a different week ⇒ accepted.          |
| Non-admin cannot list all loans                            | Call `api.loans.listAllLoans` ⇒ `This action requires an administrator`. |
| Invalid signature is rejected                              | POST to the n8n webhook with a wrong digest ⇒ HTTP 500, nothing recorded. |
| A stale timestamp is rejected                              | Replay a captured request with an old timestamp ⇒ rejected.     |
| Replaying an event does not duplicate                      | Send the same signed event twice ⇒ one activity row, one notification. |
| A loan due today is not overdue                            | The reminder workflow does not pick it up until tomorrow.        |

### End-to-end check

The workflows are exercised against the real Convex deployment:

```bash
# 1. Reset n8n and import the workflows
./scripts/reset-n8n.sh

# 2. Create a request (as a signed-in user)
#    — the Convex action signs the event and delivers it to n8n

# 3. Check the outcome
npx convex run --inline-query \
  'await ctx.db.query("automationActivity").collect()'
```

`scripts/reset-n8n.sh` wipes the local n8n instance (credentials and
execution history included) and re-imports the workflows, because
`n8n import:workflow` creates a *new* workflow rather than replacing one.

---

## Production notes

This reference implementation deliberately stops short of a production
deployment. Before going live, address at least the following.

### Event delivery

- **Use a queue or event bus.** The current design fires a webhook from a
  Convex action and retries it in-process with exponential backoff. If n8n is
  down for longer than the retry window, the event is lost (it is recorded as
  a failure, but the retries do not survive a restart). Move to a durable
  queue — Convex `@convex-dev/rate-limiter`-style helpers, SQS, or a managed
  event bus — and have a worker drain it.
- **Dead-letter queue** for events that fail repeatedly.
- **Delivery retries with backoff** at the queue level; the in-process retries
  only cover a single execution.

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

- **Delivery retries are in-process.** A failed webhook is retried three times
  with exponential backoff by the Convex action, but the retries do not
  survive a Convex restart. A durable queue is still the right answer for
  production (see above).
- **The mock notification endpoint sends no email.** It logs the message and
  returns `{ delivered: true }`. Swap in a real provider.
- **The notification is not atomic with its record.** The delivery is claimed
  before it is sent, so a retry cannot double-send. But if the process dies
  between the send and the write-back, the activity row is missing while the
  notification went out. With a real provider that supports idempotency keys,
  pass the same key through and the provider closes the gap.
- **There is no pagination.** `listTools`, `listAllTools`, `listAllLoans` and
  the request lists read every matching document. Fine for a community-sized
  dataset; add pagination before it grows.
- **`automationActivity` grows without bound.** It is bounded *per loan*, not
  overall. Add a retention job.
- **`seenEventIds` and `deliveryClaims` also grow.** Rows are pruned once
  their freshness window passes, but `deliveryClaims` has no pruning yet.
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
- **Overlapping requests are rejected, not queued.** Two requests for the same
  tool whose date ranges overlap cannot both exist. If reservations are
  expected rather than first-come-first-served, that rule needs to change.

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
  automation.ts          event delivery, delivery claims, activity write-back
  seenEventIds.ts        replay protection for inbound requests
  devSeed.ts             local-only seeding helpers (guarded)
  http.ts                HTTP endpoints for n8n
  http/auth.ts           request authentication and replay protection
  lib/
    auth.ts              identity resolution and role helpers
    rules.ts             validation, normalisation, business rules
    dates.ts             timezone-aware calendar days
    timezone.ts          the configured loan timezone
    signing.ts           canonical JSON and HMAC
    signedRequest.ts     the shared request-signing scheme
    events.ts            event construction and delivery
    toolNames.ts         shared tool-name lookup
n8n/workflows/
  request-notifications.json
  overdue-reminders.json
scripts/
  reset-n8n.sh                wipe and re-import the local n8n instance
  patch-n8n-workflows.mjs     the request-signature verification node
  sign-n8n-requests.mjs       sign the outgoing n8n -> Convex requests
  fix-n8n-json-body.mjs       send objects, not stringified JSON
  fix-n8n-notification-fields.mjs  carry request/loan ids through
  fix-n8n-reminder-key.mjs    use Convex's idempotency key
  n8n-dev-api-key.mjs         create a local n8n API key
  seed-local-data.mjs         sample data for local development
docker-compose.yml      n8n
tests/                   unit and integration tests
```

The `n8n/workflows/*.json` files are **generated** by the scripts in
`scripts/`. They are committed so the workflows can be imported without
running anything, but the scripts are the source of truth: run them in order
after changing the signing scheme.

```bash
git checkout n8n/workflows/
node scripts/fix-n8n-json-body.mjs
node scripts/fix-n8n-notification-fields.mjs
node scripts/fix-n8n-reminder-key.mjs
node scripts/patch-n8n-workflows.mjs
node scripts/sign-n8n-requests.mjs
```
