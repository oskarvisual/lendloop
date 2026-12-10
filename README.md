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
| A request for a tool marked unavailable is refused.        | `convex/requests.ts`           |
| A loan holds the tool until it is returned, not until its due date. | `convex/lib/toolStatus.ts` |
| Every private function verifies the Clerk identity first.  | `convex/lib/auth.ts`                           |

Two details worth spelling out:

- **Availability is derived, not stored.** A tool can have several loans at
  once — lent to one person now, booked for another next week — so a single
  stored field cannot describe it. The status is computed from the loans at
  read time (`convex/lib/toolStatus.ts`):

  | Status       | Meaning                                                      |
  | ------------ | ------------------------------------------------------------ |
  | `lent`       | a loan has started and has not been returned                  |
  | `reserved`   | a loan exists but has not started yet                         |
  | `available`  | no loan holds it                                             |
  | `unavailable`| the owner marked it unavailable                                |

  A loan holds the tool from its start date until it is **returned** — not
  until its due date. The due date is when the loan *becomes overdue*, not
  when the tool comes back: a borrower who keeps the tool past the due date
  still has it, so the tool must not become `available` and be booked by
  somebody else.

  A running loan takes precedence over a future booking, so a tool that is
  lent now and reserved for later is `lent`. `unavailable` is the only status
  that is stored, because it is a choice by the owner rather than a fact
  about the loans; everything else is derived and therefore cannot go stale.

  Deriving it means there is no transition to schedule: a booking that
  starts tomorrow becomes `lent` on the day without anything having to run,
  and a tool becomes `available` the moment its last loan is closed.

  **The time comes from the client**, not from `Date.now()` on the server. A
  Convex query is a subscription: it re-runs when the data it reads changes,
  but *not* when the wall clock moves — the Convex documentation is explicit
  that "the query is not re-run when `Date.now()` changes". A server-side
  clock would therefore leave an open subscription showing `reserved` after
  the loan had started. The client passes the time in as an argument
  (`convex/lib/clock.ts`), rounded down to the minute so the query cache
  stays warm; when the argument changes, the subscription re-runs.

  The time is read with `useSyncExternalStore`, whose **server snapshot** is
  `undefined`. That matters because `cacheComponents` is enabled: Next.js
  prerenders the route, and a `Date.now()` during a prerender is an
  *unstable value* — Next.js rejects it with *"Next.js encountered the
  unstable value `Date.now()` in a Client Component"*. The client takes over
  on hydration, and the queries wait for it (the `"skip"` sentinel).

  A user can only mark a tool `available` or `unavailable`, and only when no
  loan holds or has booked it.
- **Either party can close a loan.** The borrower marks it when they hand the
  tool back; the lender can also close it, so an unresponsive borrower cannot
  keep a loan open forever.

### The reservation rule

A tool can be booked for **several date ranges at once**, as long as they do
not overlap.

- Creating a request is refused when an existing **loan** or **open request**
  covers any of the requested days.
- Approving a request is refused when an existing **loan** covers any of
  those days. The check and the insert happen in the same transaction, so two
  approvals racing on the same dates cannot both succeed.

**A pending request cannot be approved once its dates have passed.** A
request can sit pending for weeks. Approving it afterwards would create a
loan that was overdue the moment it was born — and the reminder workflow
would then chase a borrower for a loan that never had a useful delivery
window. The approval is refused with a message that says what to do: *"This
request's dates have passed. Ask the borrower for new dates before approving
it."*

**A loan that is overdue and not returned blocks every later range.** The
rule has three cases, and the distinction matters:

| The loan…                            | Blocks                                              |
| ------------------------------------ | --------------------------------------------------- |
| has not started yet                   | the range it covers                                  |
| is running and is **not yet overdue** | the range it covers — a later range is fine, the tool comes back |
| is **overdue** and has not been returned | **every** range from its start onwards           |

The third case is why the check cannot simply compare the requested range
with the loan's due date: an overdue loan's due date is in the past, so a
range comparison would happily book the tool for next month while it is
still in the borrower's hands. When a loan is overdue nobody knows when the
tool comes back, so booking it again would be a promise nobody can keep.
The refusal says so: *"This tool has not been returned yet, so it cannot be
booked again."*

So a tool can be lent this weekend and booked for a week in June, and both
requests can be pending at the same time. Two requests for the *same* weekend
cannot.

The request form is therefore **not** disabled just because the tool is
currently lent or reserved: the dates decide, not the current status. The
only thing that blocks a request is the owner marking the tool
`unavailable` — and that is checked in Convex, not only in the UI. A
disabled button is a hint, not a boundary: the mutation has to refuse it
too.

> **The overlap check is a real conjunction.** Convex filter expressions are
> plain objects, so `q.lte(...) && q.gte(...)` evaluates to the *second*
> expression — the first condition is silently dropped. The check uses
> `q.and(...)`, which is the only way to combine two conditions. Getting
> this wrong would let a future booking block an earlier, non-overlapping
> one. There is a regression test for it in
> `tests/filterExpressions.test.ts`.

This is a deliberate simplification. A richer model — a queue of requests per
date range, partial overlaps, a waitlist — would be a product change, not a
bug fix, and would need its own tests.

Admin promotion uses the internal `users.grantRole` mutation. There is **no**
public self-promotion path; an existing admin promotes other users through
`users.setUserFlags`.

---

## Automation workflows

### 1. Request notifications — `n8n/workflows/request-notifications.json`

Triggered by a Convex → n8n webhook whenever a request is created, approved,
declined, cancelled or returned.

1. Convex builds a minimal event and signs it with **HMAC-SHA256**.
2. n8n recomputes the digest over the request and compares it in constant
   time.
3. n8n rejects a timestamp outside a 5-minute window (replay protection).
4. n8n validates the payload shape against a strict allow-list.
5. n8n sends the notification (a mock endpoint in this reference setup).
6. n8n writes the outcome back to Convex, keyed by `n8n:<eventId>`.

A failed delivery is recorded in Convex as
`<type>.delivery_failed` so it is visible in the dashboard.

The events and their recipients:

| Event                | Recipient | Why                                        |
| -------------------- | --------- | ------------------------------------------ |
| `request.created`    | the lender| somebody wants to borrow the tool          |
| `request.approved`   | the borrower| the request was granted                   |
| `request.declined`   | the borrower| the request was refused                   |
| `request.cancelled`  | the lender| the borrower withdrew                     |
| `request.returned`   | the other party| the tool is back with its owner        |

### 2. Overdue reminders — `n8n/workflows/overdue-reminders.json`

A daily cron (09:00 server time) starts the run.

1. The fetch node calls Convex and emits **one item per overdue loan**.
2. Every following node runs **once per item**, so each loan keeps its own
   `loanId`, `borrowerId`, message and idempotency key all the way through.
3. Convex supplies the idempotency key for each loan:
   **`<loanId>:reminder:<YYYY-MM-DD>`**, where the day is the borrower's local
   day. n8n uses the key verbatim rather than deriving its own, so the two
   can never disagree about the calendar day.
4. n8n sends the reminder and writes back the activity.
5. Because the key is derived from the day, running the workflow twice in one
   day updates the same row instead of creating a second reminder.

> The workflows are **generated**, not hand-edited. The pristine source is in
> `n8n/base/` and the output in `n8n/workflows/`; run
> `./scripts/build-n8n-workflows.sh` after changing either the source or a
> patch script. The build copies the source, so it cannot discard
> uncommitted work, and it refuses to run when the source itself has
> uncommitted changes. It also verifies that the generated JavaScript parses.

### What is actually guaranteed

| Property              | Guarantee                                                                 | Notes                                                              |
| --------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| **At least once**      | A failed delivery is retried with exponential backoff (3 attempts).          | The lease is released **and** the retry is scheduled in one mutation. |
| **Not stranded**       | An event that is not being driven is found by the sweeper.                  | Runs every minute; it drives orphaned and expired leases.           |
| **Not lost**           | A delivery that exhausts its attempts is recorded as a failed activity.     | It is visible in the dashboard and can be re-delivered.             |
| **Not double-delivered by Convex** | A lease stops two Convex attempts from delivering at once.     | `delivered` and `failed` are terminal.                              |
| **Not double-recorded** | The effect and its result are written in one transaction.               | A repeat returns the stored result.                                |
| **Not re-notified**    | An operation's result is kept for 24 hours.                               | Longer than the signature window — see below.                      |
| **Replay-resistant**  | The signature covers method, path, timestamp, event id and body.          | A captured request cannot be moved or refreshed.                    |

### Delivery recovery

Two things had to be true for a failed delivery to be recoverable, and both
are easy to get subtly wrong.

**1. The release and the retry schedule must not come apart.** Releasing the
lease and scheduling the retry in two separate calls leaves a gap: a process
that dies between them leaves the event free with nothing scheduled to pick
it up. The lease is *recoverable*, but nothing is going to *recover* it.

Both now happen in a single mutation (`deliverySchedule.releaseAndScheduleRetry`).
Convex guarantees that scheduling from a mutation is atomic with the
mutation, so the event can never be stranded in between.

**2. Something has to go looking for the event.** A lease that is free, or
one whose owner died while holding it, is *claimable* — but claimable is not
the same as claimed. The **sweeper** (`deliverySweeper.sweepDeliveries`) runs
every minute and re-drives anything that is not `delivered` and not `failed`:

- a `queued` claim — the event was recorded but its delivery never started;
- a `released` claim — the attempt failed and the retry was lost;
- a `pending` claim whose lease expired — the attempt died holding it.

For the sweeper to re-drive an event it needs the **event payload**, so the
payload is stored on the claim row itself. Without it, the sweeper would know
the event id but not what to send.

**The payload is written before the delivery is scheduled.** The delivery
action creates the claim row when it starts, so an action that died before
that left *no row at all* — and the sweeper had nothing to recover. The
event is therefore recorded by `recordPendingDelivery` in the **same
mutation** as the business change that produced it, before the delivery is
scheduled. The row starts in the `queued` state — recorded, but not yet
owned by an attempt — and the first attempt claims it.

Because the recording happens in the same transaction as the business
change, there is no window in which the change is committed but the event is
not recorded: either both happen or neither does.

The sweeper is driven two ways, because neither is reliable alone:

- a **cron job** (`convex/crons.ts`), the normal way to run a periodic job
  on Convex Cloud;
- **self-scheduling** — the sweeper schedules its own next run at the end of
  every run.

The self-scheduling half is not belt-and-braces: the **self-hosted Convex
backend stores cron definitions but does not run them** (the cron runner is
part of the hosted deployment's infrastructure). On a self-hosted deployment
the cron never fires, so without the self-scheduling fallback an orphaned
event would sit there forever. The chain is (re)started from every event
emission, so it comes back up after a deployment restart.

**The two drivers do not both keep a chain alive.** The cron passes
`reschedule: false`; the self-scheduled run passes `reschedule: true`. If the
cron run also rescheduled itself, every cron tick would start *another*
perpetual chain and the number of chains would grow without bound. Exactly
one of them is active at a time.

Both drivers only ever *schedule* an attempt. The attempt takes the lease, and
the lease token guards the completion, so two runs cannot both deliver the
same event: the second finds the lease held and stops.

The expired leases are found with a `(state, leaseExpiresAt)` index, so the
sweeper seeks **straight to** them. Reading the first N pending claims and
filtering them in memory would hide an expired claim behind a batch of live
ones, and it could be deferred over and over under load.

**When an event gives up**, it moves to the terminal `failed` state. That is
what stops the sweeper from re-driving an event forever.

A terminal claim cannot be reopened by the ordinary path: `claimDelivery`
refuses a `failed` claim, so re-sending the same payload does nothing. That
is deliberate — an ordinary retry must not be able to reopen a terminal
state — but it means recovery needs its own operation.

### Requeueing a failed delivery

`deliveryAdmin.requeueFailedDelivery` is the admin-only recovery path:

```ts
// convex/deliveryAdmin.ts
await api.deliveryAdmin.requeueFailedDelivery({ eventId });
```

It moves the claim back to `released` and schedules a fresh attempt, in one
mutation. The attempt number keeps counting up, so the backoff grows rather
than resetting — a requeued event that fails again is visibly further along.

The event id is unchanged, so the operation stays deduplicated: if the
notification already went out and only the *response* was lost, the requeued
attempt returns the stored result instead of notifying again.

It is **admin-only** on purpose: reopening a terminal state is a deliberate
act, not something the delivery pipeline may do on its own.

### The two windows: signature freshness vs. operation idempotency

These answer different questions and have to be different lengths.

| Window                | Question it answers                                     | Length | Where |
| --------------------- | -------------------------------------------------------- | ------ | ----- |
| **Signature freshness** | "Is this request fresh?"                                  | 5 min  | `MAX_SIGNATURE_AGE_MS` |
| **Operation idempotency** | "Has this operation already run?"                        | 24 h   | `OPERATION_IDEMPOTENCY_TTL_MS` |

The signature window bounds how long a captured request can be replayed, so
five minutes is right for it.

The idempotency window has to cover the whole period in which the operation
*can repeat*. The daily reminder workflow re-runs once a day and sends the
same operation key for the same loan and the same calendar day. If the result
were pruned after the signature window, the next day's run would notify the
borrower again for a reminder they already received — which is exactly the
bug that a five-minute idempotency window causes.

So the result is kept for a day, and the operation key (`<loanId>:reminder:
<YYYY-MM-DD>`) does the rest of the work.

### What is *not* guaranteed

**Delivery is not exactly-once.** The lease stops two *Convex* attempts from
delivering the same event at the same time, but it cannot stop this sequence:

1. Convex sends the webhook to n8n.
2. n8n processes it and sends the notification.
3. Convex **loses the HTTP response** (network blip, timeout, restart).
4. Convex treats the attempt as failed and retries.

n8n will then process the event a second time. The write-back is safe —
the operation is keyed and returns the stored result — but the *notification*
would be sent twice unless the provider deduplicates it.

**How to close that gap:** use a notification provider that accepts an
idempotency key (Resend, Postmark and SES all do) and pass the event id
through as that key. The event id is stable across attempts, so the provider
treats the retry as the same message. This reference implementation uses a
mock endpoint, so it has no such protection — the mock is idempotent only at
the Convex boundary.

### The mock channel, and what it does not prove

`POST /api/automation/notify` is a mock. It logs the message and returns
`{ ok: true, delivered: true, channel: "mock" }`. Nothing is sent to anyone.

That means the reference setup proves the **delivery pipeline** — signing,
the lease, the retries, the per-loan processing, the write-back, the replay
protection — but it does **not** prove anything about a real provider:

| What the mock does                    | What it does not prove                                        |
| ------------------------------------- | ------------------------------------------------------------- |
| Returns 200 and records the result    | That a provider accepted the message.                        |
| Is keyed by the idempotency key       | That a provider would deduplicate on that key.               |
| Fails fast when the payload is wrong  | That a provider's validation errors are surfaced correctly.  |
| Sends nothing                         | That the message body is right, or that it reaches anyone.   |

There is no provider-side window in the mock, because there is no provider.
With a real one, the gap between "the provider accepted it" and "Convex
recorded the result" is real, and a crash inside it means the retry sends
again. Only the provider's own idempotency closes that gap. So the mock
channel must not be read as evidence that delivery is exactly-once.

**Recovering a failed delivery:** the failure is recorded as
`<type>.delivery_failed`, with the attempt count in the detail. The claim is
`released`, so the event is still recoverable — re-running
`delivery:deliverEvent` with the same event payload claims it and delivers.
The event id is unchanged, so the operation stays deduplicated.

In practice the recovery does not need a manual step: the last attempt
schedules a backoff retry before it gives up, and that retry delivers once
the webhook is reachable again. The sweeper is the backstop for the case
where even that retry was lost. The manual path exists for the case where
the attempts were exhausted and the claim went terminal.

### Replay protection vs. operation idempotency

These are two different things and are kept apart on purpose:

- The **event id** identifies a *delivery attempt*. It is signed, and it is
  consumed when the operation it carries completes.
- The **idempotency key** identifies the *operation*. The effect and its
  result are written in one transaction.

The consequence:

| Situation                                                      | Result                                                        |
| -------------------------------------------------------------- | -------------------------------------------------------------- |
| The same request is repeated after the operation completed        | The stored result is returned; the effect does not run again.  |
| The same request is repeated after the operation **failed**       | The operation runs again — the previous attempt never committed. |
| The same request is repeated a day later (the daily workflow)     | The stored result is returned; no second notification.          |
| A captured request is replayed with a fresh timestamp           | Rejected: the signature covers the timestamp.                   |
| A captured request is replayed verbatim inside the window      | The operation result short-circuits it; no second effect.      |

### The signature, precisely

```
<METHOD>\n<PATH>\n<TIMESTAMP>\n<EVENT-ID>\n<BODY>
```

- **Method and path** mean a captured request cannot be replayed against a
  different endpoint.
- **Timestamp** means it cannot be swapped for a fresh one while keeping the
  old signature. It is also checked against a 5-minute window.
- **Event id** ties the signature to one specific event.
- **Body** is canonicalised (sorted keys) before hashing, because the two
  sides serialise independently — n8n's HTTP Request node re-encodes the body
  it is given, so the signature has to cover the *meaning* of the body
  rather than its literal bytes.

Each delivery attempt uses a **fresh** signature timestamp, so a retry after a
long outage is not rejected as stale. The logical event id is unchanged, so
the operation stays deduplicated across attempts.

The loan detail page shows the result as *"Reminder sent 2 days ago"*.

The plain bearer token is no longer accepted on these endpoints: it carried no
freshness information and was a weaker path in.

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
npm test          # unit + integration tests
npm run typecheck
npm run lint
```

| File                                | Covers                                                       |
| ----------------------------------- | ------------------------------------------------------------ |
| `tests/rules.test.ts`              | Date parsing, range validation, category/condition normalisation, reminder keys. |
| `tests/dates.test.ts`              | Timezone-aware day boundaries, the inclusive return day, DST handling. |
| `tests/signing.test.ts`            | Canonical JSON, HMAC determinism, constant-time comparison, timestamp freshness. |
| `tests/signedRequest.test.ts`      | The request-signing scheme: method, path, timestamp and event id are all covered. |
| `tests/convex.integration.test.ts` | Tool ownership, the request lifecycle, role checks, admin permissions, the public payload shape, overlapping bookings. |
| `tests/automation.test.ts`         | Activity write-back, idempotent replay, invalid ids, `null` tolerance. |
| `tests/replay.test.ts`             | The delivery lease: terminal states, expired leases, lease ownership, the atomic release-and-schedule, the sweeper's search. |
| `tests/reservations.test.ts`       | Overlapping bookings, non-overlapping bookings, the derived tool status, the `lent`/`reserved` precedence. |
| `tests/filterExpressions.test.ts`  | A Convex filter expression is not a boolean: `a && b` is `b`, so the conditions must be combined with `q.and(...)`. |
| `tests/sweeperScheduling.test.ts`  | The cron does not start a chain, the self-scheduled run does, at most one chain exists, and an expired lease is found behind a batch of live ones. |
| `tests/toolHoldings.test.ts`       | A loan holds the tool until it is returned; an unavailable tool refuses requests in Convex; returning a loan emits an event. |
| `tests/queryClock.test.ts`         | The query time is an argument, rounded to the minute, so a date boundary wakes the subscription. |
| `tests/toolHoldings.test.ts`       | A loan holds the tool until it is returned; an unavailable tool refuses requests; returning a loan emits an event; an overdue loan blocks every later range. |
| `tests/eventRecording.test.ts`     | The event is recorded before it is delivered, the sweeper finds it, a cancelled sweep does not count as a running chain, and an expired request cannot be approved. |
| `tests/operationResults.test.ts`   | The effect and its result are written together; a repeat replays the result; the retention window outlives the signature window. |
| `tests/operationResults.test.ts`   | The effect and its result are written together; a repeat replays the result. |

The integration tests use [`convex-test`](https://www.npmjs.com/package/convex-test),
which runs the real Convex functions against an in-memory backend — no
deployment required.

### Checking the workflows against a live stack

The unit tests cannot tell you that the *imported* workflows work. These
scripts check the running system:

```bash
# Rebuild the workflows from the committed base and reset n8n
./scripts/build-n8n-workflows.sh
./scripts/reset-n8n.sh

# The security and idempotency behaviour of the HTTP endpoints
node scripts/validate-integration.mjs

# The delivery retry path (points the webhook at a dead port itself)
node scripts/validate-delivery-retry.mjs

# The sweeper: orphaned and expired deliveries are re-driven
node scripts/validate-sweeper.mjs

# A signed request from a terminal
node scripts/signed-request.mjs /api/automation/overdue-loans '{}'
```

`validate-integration.mjs` covers: an invalid signature, a signature made
with the wrong secret, a stale timestamp, a timestamp in the future, a
signature moved to another path, an oversized body, and a repeated request.

`validate-delivery-retry.mjs` covers: a delivery that fails while the webhook
is down, the lease being released, a later attempt being accepted, the event
never being marked delivered without a successful send, the recovery — the
same event delivering once the webhook is back — and the terminal state of an
event that exhausts its attempts. The script points the webhook at a dead
port for the duration and restores it afterwards, so it is safe to run
against a working stack.

`validate-sweeper.mjs` covers: an orphaned lease being found, an expired
lease being found, the payload travelling with the claim, the sweeper
delivering what it finds, and the sweeper chain being self-sustaining.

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
| Overlapping requests are refused                           | Request the same tool for the same days ⇒ `already booked`.     |
| Non-overlapping requests are allowed                       | Request the same tool for a different week ⇒ accepted.          |
| Non-admin cannot list all loans                            | Call `api.loans.listAllLoans` ⇒ `This action requires an administrator`. |
| Invalid signature is rejected                              | POST to the n8n webhook with a wrong digest ⇒ rejected.        |
| A stale timestamp is rejected                              | Replay a captured request with an old timestamp ⇒ rejected.     |
| Replaying a completed operation does not duplicate          | Send the same signed request twice ⇒ one activity row.          |
| A lost response is recoverable                             | Repeat the request ⇒ the stored result comes back.             |
| A loan due today is not overdue                            | The reminder workflow does not pick it up until tomorrow.        |
| Two overdue loans get two reminders                        | Run the workflow with two loans ⇒ two notifications, two activity rows, each with its own loan id. |
| A returned loan notifies the other party                   | Mark a loan returned ⇒ a `request.returned` event is delivered. |
| An overdue loan still holds the tool                      | Let a loan pass its due date ⇒ the tool is still `lent`, not `available`. |
| An unavailable tool refuses requests                       | Mark a tool unavailable ⇒ `createRequest` refuses it. |
| A lent tool can still be requested for other dates        | Open a lent tool ⇒ the request button is enabled. |
| An overdue, unreturned loan blocks a later booking        | Request a tool with an overdue loan ⇒ `has not been returned yet`. |
| The production build prerenders                          | `npm run build` ⇒ every page prerenders, no unstable-value error. |
| An undelivered event is recovered                        | Record an event without delivering it ⇒ the sweeper finds it and delivers it. |
| An expired request cannot be approved                    | Approve a request whose dates have passed ⇒ `dates have passed`. |
| A failed delivery is retried                               | Point the webhook at a dead port ⇒ the lease is released and a later attempt is accepted. |
| An orphaned delivery is recovered                          | Release a lease without scheduling a retry ⇒ the sweeper finds it and delivers it. |
| An event that gave up is not retried                      | Exhaust the attempts ⇒ the claim is terminal and the sweeper ignores it. |
| A failed delivery can be requeued by an admin             | `deliveryAdmin.requeueFailedDelivery` ⇒ the claim reopens and the event delivers. |
| The cron does not start a second sweep chain              | Run the sweep with `reschedule: false` ⇒ no new sweep is queued. |
| A future booking does not block an earlier one            | Book next month, then book this week ⇒ both are approved. |
| The catalogue reflects the loans                          | Approve a future booking ⇒ the tool is `reserved`, not `available`. |
| The same loan is not reminded twice in a day              | Run the reminder workflow twice ⇒ one activity row per loan.     |

### End-to-end check

The workflows are exercised against the real Convex deployment:

```bash
# 1. Rebuild and import the workflows
./scripts/build-n8n-workflows.sh
./scripts/reset-n8n.sh

# 2. Check the HTTP endpoints
node scripts/validate-integration.mjs
node scripts/validate-delivery-retry.mjs
node scripts/validate-sweeper.mjs

# 3. Check the outcome
npx convex run --inline-query \
  'await ctx.db.query("automationActivity").collect()'
```

`scripts/reset-n8n.sh` wipes the local n8n instance (credentials and
execution history included) and re-imports the workflows, because
`n8n import:workflow` creates a *new* workflow rather than replacing one. It
also recreates the owner account, which the volume wipe removes.

The workflows are **generated**, not hand-edited: `scripts/build-n8n-workflows.sh`
starts from the committed base, applies the patches in order, and verifies that
the generated JavaScript parses.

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

- **Delivery retries are scheduled, not queued.** A failed webhook is retried
  three times with exponential backoff, and the retry is scheduled by the same
  mutation that releases the lease, so the two cannot come apart. But the
  scheduled function is not a durable queue: it is lost if the deployment is
  torn down before it runs. The sweeper is the backstop, but a durable queue
  is still the right answer for production (see above).
- **The self-hosted Convex backend does not run cron jobs.** It stores the
  cron definitions (`Crons Added: [...]` in the backend log) but the runner is
  part of the hosted deployment's infrastructure, so the cron never fires
  locally. That is why the sweeper also schedules its own next run — without
  that, an orphaned event would sit there forever on a self-hosted
  deployment. On Convex Cloud both drivers run, and they are safe to run
  together because the lease serialises the actual delivery. The cron passes
  `reschedule: false` so that it does not start a second chain.
- **Delivery is not exactly-once.** The lease stops two Convex attempts from
  delivering at the same time, but it cannot stop n8n from processing a
  webhook whose response Convex never saw. The write-back is safe; the
  *notification* is only safe if the provider deduplicates on the event id.
  See [What is not guaranteed](#what-is-not-guaranteed).
- **The mock notification endpoint sends no email.** It logs the message and
  returns `{ delivered: true }`. It is idempotent at the Convex boundary
  only. Swap in a real provider that accepts an idempotency key.
- **The mock endpoint has no provider-side window.** With a real provider
  there is a gap between "the provider accepted the message" and "Convex
  recorded the result". A crash in that gap means the retry sends again.
  Only the provider's idempotency closes it.
- **There is no pagination.** `listTools`, `listAllTools`, `listAllLoans` and
  the request lists read every matching document. Fine for a community-sized
  dataset; add pagination before it grows.
- **`automationActivity` grows without bound.** It is bounded *per loan*, not
  overall. Add a retention job.
- **`operationResults`, `seenEventIds` and `deliveryClaims` also grow.**
  `operationResults` and `seenEventIds` are pruned once their window passes;
  `deliveryClaims` has no pruning yet. It should be pruned once a claim is
  terminal and older than the idempotency window — but note that the sweeper
  reads it every minute, so pruning has to keep the recent rows.
- **The category filter on the landing page runs client-side** over the
  already-fetched public list. That is deliberate: it keeps the request count
  low and guarantees the filter cannot leak fields the public query does not
  return. It does mean every public tool is sent to the browser.
- **`trustedLender` is a flag with no behaviour attached yet.** It is stored,
  exposed in the admin panel and settable by admins, but nothing in the
  product currently treats a trusted lender differently.
- **The local dev seeder is gated by an environment variable.** It is safe by
  default, but do not set `ALLOW_DEV_SEEDING` in production.
- **The generated workflows depend on n8n internals.** The Code nodes rely on
  `this.helpers.httpRequest`, `$json` and the per-item execution mode. A
  change in n8n's sandbox could break them silently, so
  `scripts/build-n8n-workflows.sh` verifies that the generated code parses
  and the validation scripts check the behaviour end to end.
- **Clerk's Convex integration has two modes.** The modern one relies on the
  session token carrying `aud: "convex"`; the legacy one uses a JWT template
  named `convex`. `ConvexProviderWithClerk` picks the right one
  automatically. See `convex/auth.config.ts`.
- **Overlapping bookings are rejected, not queued.** Two requests for the
  same tool whose date ranges overlap cannot both exist. Non-overlapping
  ranges are allowed, so a tool can be lent now and booked for later at the
  same time. A queue of requests per date range would be a product change,
  not a bug fix.
- **The tool's availability is derived, not stored.** That is what keeps it
  from going stale, but it means the catalogue reads the loans for every
  tool. At a community's scale that is fine; at a larger one, the listings
  would need a denormalised availability field kept in step by a trigger.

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
  automation.ts          activity write-back and the overdue query
  delivery.ts            the delivery entry point
  deliveryAttempt.ts     one delivery attempt: lease, sign, send, complete
  deliverySchedule.ts    the atomic release-and-schedule mutation
  deliveryClaims.ts      the delivery lease: claim, complete, state, recover
  deliverySweeper.ts     re-drives orphaned deliveries (cron + self-scheduled)
  deliveryAdmin.ts       admin-only requeue of a failed delivery
  crons.ts               the periodic sweep
  operationResults.ts    the effect and its result, written together
  seenEventIds.ts        replay protection for inbound requests
  devSeed.ts             local-only seeding helpers (guarded)
  http.ts                HTTP endpoints for n8n
  http/auth.ts           request authentication and replay protection
  lib/
    auth.ts              identity resolution and role helpers
    rules.ts             validation, normalisation, business rules
    dates.ts             timezone-aware calendar days
    timezone.ts          the configured loan timezone
    toolStatus.ts        the availability derived from a tool's loans
    clock.ts             the current time a query reasons about
    signing.ts           canonical JSON and HMAC
    signedRequest.ts     the shared request-signing scheme
    events.ts            event construction and delivery
    toolNames.ts         shared tool-name lookup
n8n/base/               the workflow source, copied by the build
  request-notifications.json
  overdue-reminders.json
n8n/workflows/          the generated output — do not edit by hand
  request-notifications.json
  overdue-reminders.json
scripts/
  build-n8n-workflows.sh      regenerate the workflows from n8n/base/
  reset-n8n.sh                wipe and re-import the local n8n instance
  n8n-setup-owner.mjs         recreate the n8n owner account
  patch-n8n-workflows.mjs     the request-signature verification node
  sign-n8n-requests.mjs       sign the outgoing n8n -> Convex requests
  fix-n8n-json-body.mjs       send objects, not stringified JSON
  fix-n8n-notification-fields.mjs  carry request/loan ids through
  fix-n8n-reminder-key.mjs    use Convex's idempotency key
  n8n-dev-api-key.mjs         create a local n8n API key
  validate-integration.mjs    the HTTP endpoints: security and idempotency
  validate-delivery-retry.mjs the delivery retry and recovery path
  validate-sweeper.mjs        the sweeper: orphaned deliveries are re-driven
  signed-request.mjs          send a signed request from a terminal
  seed-local-data.mjs         sample data for local development
docker-compose.yml      n8n
tests/                   unit and integration tests
```

The `n8n/workflows/*.json` files are **generated** by the scripts in
`scripts/`. They are committed so the workflows can be imported without
running anything, but the scripts are the source of truth. Regenerate them
after changing the signing scheme:

```bash
./scripts/build-n8n-workflows.sh
```

The build starts from the committed base, applies the patches in order, and
verifies that the generated JavaScript parses.
```
