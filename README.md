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

- [What it does](#what-it-does)
- [Repository layout](#repository-layout)
- [Prerequisites](#prerequisites)
- [Install from zero](#install-from-zero)
- [Creating the first user](#creating-the-first-user)
- [Creating the first administrator](#creating-the-first-administrator)
- [The local accounts](#the-local-accounts)
- [Environment variables](#environment-variables)
- [Running the stack](#running-the-stack)
- [Architecture](#architecture)
- [Data model](#data-model)
- [Roles and authorisation](#roles-and-authorisation)
- [Reservations](#reservations)
- [Automation workflows](#automation-workflows)
- [Delivery guarantees](#delivery-guarantees)
- [Security decisions](#security-decisions)
- [Data minimisation](#data-minimisation)
- [Testing](#testing)
- [Production notes](#production-notes)
- [Known limitations](#known-limitations)
- [Contributing](#contributing)
- [License](#license)

---

## What it does

A tool library has a handful of rules, and LendLoop enforces all of them:

- **Anyone can publish a tool.** Name, category, condition and a description.
- **Anyone can borrow one** for a date range, as long as it is not their own
  and the dates do not clash with an existing booking.
- **Only the owner approves or declines** a request.
- **Either party can close a loan**, so an unresponsive borrower cannot keep a
  tool forever.
- **A tool's availability follows its loans**, so the catalogue never shows a
  tool that is already out.
- **Notifications are delivered through n8n**, signed, retried, and never
  duplicated.

The interesting parts are the delivery guarantees, which are documented in
[Delivery guarantees](#delivery-guarantees) — they are the reason this project
is worth reading.

---

## Repository layout

A npm workspace with two packages:

```
lendloop/
├── packages/
│   ├── app/                     @lendloop/app — the web app
│   │   ├── convex/              Convex functions (the authority)
│   │   ├── src/                 Next.js App Router pages
│   │   └── tests/               unit and integration tests
│   └── n8n/                     @lendloop/n8n — the automation
│       ├── base/                the workflow **source**
│       ├── workflows/           the workflow **generated output**
│       ├── .env.example         the environment template
│       └── docker-compose.yml   the local n8n stack
├── scripts/                     build, reset and validation helpers
├── package.json                 the workspace root
└── .env.local                   your environment (gitignored, copied from
                                 packages/n8n/.env.example)
```

The two packages are independent: the app knows nothing about n8n's
internals, and n8n knows nothing about Convex's schema. They meet at a
signed HTTP boundary.

---

## Prerequisites

| Tool           | Version                              | Notes                                    |
| -------------- | ------------------------------------ | ---------------------------------------- |
| Node.js        | ≥ 20.9 (Next.js 16 requires ≥ 20.9)  | Node 22 or 24 recommended                |
| npm            | ≥ 10                                 | ships with Node                         |
| Docker         | ≥ 24                                 | for the local Convex backend and n8n     |
| Docker Compose | v2                                   | reads `packages/n8n/docker-compose.yml`  |
| Convex CLI     | ≥ 1.51                               | installed as a project dependency        |
| Clerk CLI      | latest                               | `npx clerk@latest`                       |

You need a **Clerk account** — the app's authentication is Clerk. The
quickest way to get one is `npx clerk@latest init`, which provisions an
*accountless* development instance with temporary keys.

---

## Install from zero

This is the whole thing, from an empty checkout to a running stack.

### 1. Get the code and install

```bash
git clone https://github.com/oskarvisual/lendloop.git
cd lendloop
npm install
```

### 2. Set up the stack

```bash
npm run setup
```

The setup script can be run more than once. It preserves the n8n volume and
existing workflows, including edits made in n8n:

1. checks Node, npm and Docker;
2. creates `.env.local` from `packages/n8n/.env.example`, with working local
   defaults;
3. starts a **self-hosted Convex backend** in Docker;
4. sets the deployment's environment and deploys the Convex functions;
5. starts **n8n**, imports and activates any missing LendLoop workflows;
6. seeds sample data (once your Clerk keys are real).

It prints the URLs when it is done.

> **The Clerk keys are placeholders.** The setup script creates
> `.env.local` with `pk_test_replace_me` / `sk_test_replace_me`. Put your own
> keys there — see [step 3](#3-configure-clerk).

> **Running it again is safe.** It does *not* wipe the n8n volume, so your
> n8n credentials and execution history survive. The destructive version is
> a separate command, `npm run n8n:reset` — see
> [Resetting n8n](#resetting-n8n-the-destructive-way).

Existing workflows are left untouched, even if they are inactive or have
local edits. A repeat setup does not automatically install workflow updates.
To update one, first export or back it up in n8n, then manually import the
corresponding JSON from `packages/n8n/workflows/` and manage activation and
webhook conflicts in n8n. The reset command deletes the n8n volume and all
of its workflows, credentials and execution history.

### 3. Configure Clerk

Two things are needed, and **both** of them.

#### 3a. The keys

```bash
npx clerk@latest init
```

That writes `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY` into
`.env.local`. If you already have a Clerk application, copy the two keys
from the dashboard instead.

#### 3b. Activate the Convex integration

This is the step that is easy to miss. Convex rejects a session token whose
audience does not match, and the audience is only added when the **Convex
integration is activated in Clerk**:

1. open <https://dashboard.clerk.com/apps/setup/convex> and click
   **Activate**;
2. copy the **Frontend API URL** — in development it looks like
   `https://verb-noun-00.clerk.accounts.dev`.

Without this, the sign-in works but every private query fails with
*"Invalid token"*, because the plain session token carries no `aud` claim at
all.

#### 3c. Point Convex at your Clerk instance

The Frontend API URL is the JWT **issuer**, so the Convex deployment has to
be told about it. The setup script derives it from your publishable key, so
if you have run `npm run setup` after adding your keys it is already set.
To set it by hand:

```bash
cd packages/app

# The self-hosted backend needs the URL and the admin key. The setup script
# writes the admin key to /tmp/lendloop-convex-admin-key.txt.
export CONVEX_SELF_HOSTED_URL=http://127.0.0.1:3210
export CONVEX_SELF_HOSTED_ADMIN_KEY="$(cat /tmp/lendloop-convex-admin-key.txt)"

npx convex env set CLERK_JWT_ISSUER_DOMAIN "https://verb-noun-00.clerk.accounts.dev"

cd ../..
```

> `npx convex env set` needs both variables. Without them the CLI talks to
> Convex Cloud and fails with *"add `convex` to your package.json
> dependencies"* or a deployment error — a confusing message for what is
> really a missing environment variable.

Then run the setup again so it picks up the new keys:

```bash
npm run setup
```

### 4. Run it

```bash
npm run dev
```

| Service        | URL                        | Notes                                  |
| -------------- | -------------------------- | -------------------------------------- |
| The web app    | http://localhost:3000      | `npm run dev`                          |
| n8n            | http://localhost:5678      | `dev@lendloop.local` / `Lendloop123`   |
| Convex backend | http://127.0.0.1:3210      | the API; 3211 is the site proxy        |
| Convex dashboard | http://127.0.0.1:3211/dashboard | the data, in a browser             |

### 5. Seed some data (optional)

```bash
npm run seed --workspace @lendloop/app
```

---

## Creating the first user

LendLoop has no "register" screen of its own — **Clerk owns the accounts**,
and the app uses Clerk's pre-built sign-in and sign-up pages.

1. Open http://localhost:3000 and click **Sign up**.
2. Create an account with any email address. In a Clerk *development*
   instance the email does not have to be real.
3. You are signed in. Publish a tool, and request someone else's.

A user row in Convex is created the first time you do something — a query
cannot write, so the row appears with your first action.

## Creating the first administrator

There is deliberately **no** public self-promotion path: the Admin panel is
only visible to administrators, so a new user cannot promote themselves from
the UI. Somebody has to do it from the outside, once.

```bash
npm run grant-admin -- <your-clerk-user-id-or-email>
```

For example:

```bash
npm run grant-admin -- alice@example.com
```

### Finding your Clerk user id

Convex links a user to their Clerk identity by the Clerk **user id** — the
`sub` claim of the session token, which looks like `user_2abcDEF...`. It is
**not** the email address.

Any of these will do:

- in the browser console, with the app open and signed in:

  ```js
  await window.Clerk.user.getId()
  ```

- the Convex dashboard, at <http://127.0.0.1:3211/dashboard>, lists the
  users with their ids;
- the script lists the users it knows about when it cannot find a match:

  ```bash
  npm run grant-admin -- someone@example.com
  # error: no user matches "someone@example.com".
  # The users in this deployment:
  #   user_2abcDEF...  alice@example.com  user
  ```

The script creates the Convex user row if it does not exist yet, so it works
even before you have done anything in the app. It is idempotent: running it
again on an administrator says so and does nothing.

It accepts either the Clerk user id or the email address. The user is
looked up among the Convex rows first, and then — because **Clerk owns the
identities** — in Clerk itself, so it also works for somebody who has not
done anything in the app yet and therefore has no Convex row. Lookup in Clerk
requires a valid `CLERK_SECRET_KEY` in the root `.env.local` and network access.

Under the hood it calls the internal `users.bootstrapAdmin` mutation, which
needs the Convex deployment to be reachable:

```bash
export CONVEX_SELF_HOSTED_URL=http://127.0.0.1:3210
export CONVEX_SELF_HOSTED_ADMIN_KEY="$(cat /tmp/lendloop-convex-admin-key.txt)"
```

The script reads `.env.local` itself, so nothing has to be exported. The
admin key comes from the environment when it is set, and from
`/tmp/lendloop-convex-admin-key.txt` otherwise — which is where the setup
script writes it.

> **Why it is a script and not a button.** A public "make me an admin"
> endpoint would be a self-promotion hole: anybody could make themselves an
> administrator. The internal mutation is not reachable from the client, so
> only somebody with the deployment's admin key can call it.

### The other administrators

Once you are one, the **Admin** panel is visible in the app's header, and
it can promote the rest.

### The local accounts

The seed creates these **simulated** users, so the workflows have something
to act on:

| Clerk id               | Name         | Role  | Use it for                        |
| ---------------------- | ------------ | ----- | --------------------------------- |
| `dev_lender`           | Dev Lender   | user  | owns tools, approves and declines |
| `dev_borrower`         | Dev Borrower | user  | requests to borrow                |
| `dev_borrower_approve` | Dev Borrower | user  | a second borrower, for conflicts  |

**They are simulated data, not accounts you can sign in to.** A Convex user
is linked to its Clerk identity by the Clerk *user id*, so there is no way
to "become" `dev_lender` from the browser — signing up with the same email
gives you a different identity, and the seeded rows stay where they are.

They are useful for the automation: the overdue-reminder workflow needs an
overdue loan, and the request-notification workflow needs a request to
approve. For the *interface*, sign up through Clerk with real accounts —
that is what the workflow tests use, and it is the only way to see both sides
of a request as two different people.

The **n8n** instance has its own account, created by the setup script:

```
dev@lendloop.local / Lendloop123
```

### Resetting n8n (the destructive way)

`npm run setup` is safe to re-run. If the workflows end up in a bad state,
the destructive reset is a separate command:

```bash
npm run n8n:reset
```

> **This destroys the n8n volume** — its credentials, its owner account and
> its execution history. The setup script recreates the owner account and
> re-imports the workflows, but anything you had set up in the n8n UI is
> gone.

---

## Environment variables

### Application (`.env.local` at the repository root)

| Variable                          | Used by     | Purpose                                          |
| --------------------------------- | ----------- | ------------------------------------------------ |
| `NEXT_PUBLIC_CONVEX_URL`          | Next.js     | Convex deployment URL                            |
| `NEXT_PUBLIC_CONVEX_SITE_URL`     | Next.js     | Convex site proxy URL                            |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Next.js   | Clerk publishable key                            |
| `CLERK_SECRET_KEY`                | Next.js     | Clerk secret key                                 |
| `N8N_SHARED_SECRET`               | n8n → Convex | Shared secret for n8n → Convex HTTP calls      |
| `AUTOMATION_SIGNING_SECRET`       | Convex → n8n | HMAC key for signing Convex → n8n payloads     |
| `AUTOMATION_WEBHOOK_URL`          | Convex → n8n | n8n webhook that receives events               |
| `AUTOMATION_WEBHOOK_PATH`         | n8n         | Path of that webhook; the workflow signs it      |
| `NEXT_PUBLIC_LOAN_TIMEZONE`       | Next.js     | Timezone for rendering loan dates                |
| `N8N_ENCRYPTION_KEY`              | n8n         | Encrypts n8n credentials at rest                 |

### Convex deployment (`npx convex env set`)

Convex functions do not read `.env.local` — declare and set them on the
deployment instead.

| Variable                    | Required | Purpose                                                 |
| --------------------------- | -------- | ------------------------------------------------------- |
| `CLERK_JWT_ISSUER_DOMAIN`   | yes      | Clerk Frontend API URL (the JWT issuer)                 |
| `N8N_SHARED_SECRET`         | yes      | Must equal the app's `N8N_SHARED_SECRET`                |
| `AUTOMATION_SIGNING_SECRET` | yes      | Must equal the app's `AUTOMATION_SIGNING_SECRET`        |
| `AUTOMATION_WEBHOOK_URL`    | no       | Where events are delivered; absent ⇒ delivery is a no-op |
| `AUTOMATION_WEBHOOK_PATH`   | no       | The path the workflow signs over                        |
| `LOAN_TIMEZONE`             | no       | IANA timezone for loan days. Defaults to `UTC`.         |
| `ALLOW_DEV_SEEDING`         | no       | Guards the local seed helpers. **Never set in prod.**   |

The setup script sets all of them from `.env.local`, so the two sides cannot
drift apart.

### The loan timezone

A request's "from" and "until" are **calendar days**, not instants. They are
interpreted in `LOAN_TIMEZONE` (an IANA name such as `Europe/Madrid`), and the
last day is stored as the *end* of that day, so the return day is inclusive: a
loan due on 12 May is overdue only from 00:00 on 13 May.

`LOAN_TIMEZONE` (Convex) and `NEXT_PUBLIC_LOAN_TIMEZONE` (the UI) **must
match**, otherwise the app can render "due 11 May" for a loan the server
considers due on the 12th.

---

## Running the stack

```bash
npm run dev               # the web app
npm run setup             # set up (or re-set up) the whole stack — safe to repeat
npm run grant-admin -- <id>   # make somebody an administrator
npm run n8n:up            # start n8n
npm run n8n:down          # stop it
npm run n8n:logs          # follow the logs
npm run n8n:setup         # import and activate missing workflows; preserve existing ones
npm run n8n:reset         # wipe n8n — DESTRUCTIVE, see below
npm run workflows:build   # regenerate the workflows from packages/n8n/base
npm run convex:dev        # push the Convex functions
```

`npm run n8n:reset` removes the n8n
volume, so the credentials, the owner account and the execution history are
gone. `npm run n8n:setup` and `npm run setup` leave all of it alone.

### The n8n workflows are generated

`packages/n8n/base/*.json` is the **source**; `packages/n8n/workflows/*.json`
is the **generated output**. The build applies a chain of patch scripts and
then verifies that the generated JavaScript parses.

```bash
npm run workflows:build
```

Edit the **source**, never the output. The build refuses to run when either
directory has uncommitted changes, so a half-finished edit cannot be baked
in silently; `--force` overrides that.

---

## Architecture

Convex is the **authority**: it holds the data and every rule that changes
it. The browser never writes to the database. Next.js is a thin, reactive
view over Convex queries and mutations. n8n is a **side effect**: it
notifies people and reports back.

The boundary between Convex and n8n is signed. Every request carries:

```
<METHOD>\n<PATH>\n<TIMESTAMP>\n<EVENT-ID>\n<BODY>
```

signed with HMAC-SHA256. The method and the path are covered, so a captured
request cannot be replayed against a different endpoint; the timestamp is
covered, so it cannot be swapped for a fresh one while keeping the old
signature; and the event id ties the signature to one specific event.

---

## Data model

| Table              | Holds                                                          |
| ------------------ | -------------------------------------------------------------- |
| `users`            | a Clerk mirror, the role, and the trusted-lender flag          |
| `tools`            | a listing: owner, name, category, condition, description       |
| `borrowRequests`   | the request state machine: pending → approved/declined/cancelled/returned |
| `loans`            | an approved request, with the window it covers                 |
| `automationActivity` | what the automation did, keyed by an idempotency key         |
| `deliveryClaims`   | the delivery lease for each event                              |
| `operationResults` | the result of a completed operation, keyed by its idempotency key |
| `seenEventIds`     | event ids already consumed, for replay protection              |

---

## Roles and authorisation

| Rule                                                       | Where                                          |
| ---------------------------------------------------------- | ---------------------------------------------- |
| Only the owner may edit or delete a tool.                  | `convex/tools.ts`                              |
| Only the tool owner may approve or decline a request.      | `convex/requests.ts`                           |
| Only the borrower may cancel a request.                    | `convex/requests.ts`                           |
| Either party (or an admin) may mark a loan returned.       | `convex/loans.ts`                              |
| A loan/request is visible only to its two parties.         | `convex/loans.ts`, `convex/requests.ts`        |
| A tool's availability follows its loans.                    | `convex/lib/toolStatus.ts`                     |
| A tool with an active loan or an open request cannot be deleted. | `convex/tools.ts`                      |
| Two requests for the same tool conflict only when their date ranges overlap. | `convex/requests.ts`           |
| A request for a tool marked unavailable is refused.        | `convex/requests.ts`                           |
| Every private function verifies the Clerk identity first.  | `convex/lib/auth.ts`                           |

---

## Reservations

A tool can be booked for **several date ranges at once**, as long as they do
not overlap. A tool can be lent this weekend and booked for a week in June,
and both requests can be pending at the same time. Two requests for the
*same* weekend cannot.

**The overlap check is a real conjunction.** Convex filter expressions are
plain objects, so `q.lte(...) && q.gte(...)` evaluates to the *second*
expression — the first condition would be silently dropped, and a future
booking would block an earlier, non-overlapping one. The check uses
`q.and(...)`.

**A loan holds the tool until it is returned**, not until its due date. The
due date is when the loan *becomes overdue*, not when the tool comes back: a
borrower who keeps the tool past the due date still has it.

**An overdue, unreturned loan blocks every later range.** We do not know
when the tool comes back, so booking it again would be a promise nobody can
keep. The refusal says so: *"This tool has not been returned yet, so it
cannot be booked again."*

**A pending request cannot be approved once its dates have passed.** It would
create a loan that was overdue the moment it was born.

**Availability is derived, not stored.** A tool can be lent now and reserved
for later at the same time, so a single field cannot describe it. The status
is computed from the loans at read time:

| Status        | Meaning                                       |
| ------------- | --------------------------------------------- |
| `lent`        | a loan has started and has not been returned   |
| `reserved`    | a loan exists but has not started yet          |
| `available`   | no loan holds it                              |
| `unavailable` | the owner marked it unavailable               |

Deriving it means there is no transition to schedule: a booking that starts
tomorrow becomes `lent` on the day without anything having to run.

---

## Automation workflows

### 1. Request notifications — `packages/n8n/workflows/request-notifications.json`

Triggered by a Convex → n8n webhook whenever a request is created, approved,
declined, cancelled or returned.

1. Convex builds a minimal event and signs it with **HMAC-SHA256**.
2. n8n recomputes the digest and compares it in constant time.
3. n8n rejects a timestamp outside a 5-minute window.
4. n8n validates the payload shape against a strict allow-list.
5. n8n sends the notification (a mock endpoint in this reference setup).
6. n8n writes the outcome back to Convex, keyed by the event id.

**The failure branch answers 502**, not 200. Convex reads a 2xx as "the
event was delivered" and closes the lease; a failed notification that
answered 200 would be lost forever. A 5xx makes the delivery action treat
the attempt as failed, release the lease and schedule a retry. The retry
re-runs the whole workflow, and the write-back is keyed by the event id, so
it stays idempotent.

### 2. Overdue reminders — `packages/n8n/workflows/overdue-reminders.json`

A daily cron starts the run.

1. The fetch node calls Convex and emits **one item per overdue loan**.
2. Every following node runs **once per item**, so each loan keeps its own
   `loanId`, `borrowerId`, message and idempotency key all the way through.
3. Convex supplies the idempotency key for each loan:
   **`<loanId>:reminder:<YYYY-MM-DD>`**, where the day is the borrower's
   local day. n8n uses the key verbatim rather than deriving its own, so the
   two can never disagree about the calendar day.
4. n8n sends the reminder and writes back the activity.

---

## Delivery guarantees

| Property                | Guarantee                                                     |
| ----------------------- | ------------------------------------------------------------- |
| **At least once**       | A failed delivery is retried with exponential backoff.          |
| **Not lost**            | An event that exhausts its attempts is recorded as a failure.   |
| **Not stranded**        | A sweeper re-drives anything that is not being delivered.      |
| **Not double-delivered**| A lease stops two Convex attempts from delivering at once.     |
| **Not double-recorded** | The effect and its result are written in one transaction.      |
| **Not re-notified**     | An operation's result is kept for 24 hours.                   |
| **Replay-resistant**    | The signature covers method, path, timestamp, event id, body.  |

**Delivery is not exactly-once.** The lease stops two *Convex* attempts from
delivering the same event at the same time, but it cannot stop this:

1. Convex sends the webhook to n8n.
2. n8n processes it and sends the notification.
3. Convex **loses the HTTP response**.
4. Convex treats the attempt as failed and retries.

n8n then processes the event a second time. The write-back is safe — the
operation is keyed and returns the stored result — but the *notification*
would be sent twice unless the provider deduplicates it.

**How to close that gap:** use a notification provider that accepts an
idempotency key (Resend, Postmark and SES all do) and pass the event id
through as that key. This reference implementation uses a mock endpoint, so
it has no such protection.

### The recovery machinery

- The lease is released **and** the retry scheduled in a **single mutation**.
  Scheduling from a mutation is atomic, so the event can never end up free
  with nothing scheduled to pick it up.
- The event is recorded **before** the delivery is scheduled, in the same
  mutation as the business change. If the delivery action dies before it
  creates its claim, there is still a row for the sweeper to recover.
- A **sweeper** runs every minute and re-drives anything that is not
  `delivered` and not `failed`: a queued event, a released lease, and an
  expired lease.
- The sweeper is driven by a cron **and** by self-scheduling. The
  self-hosted Convex backend stores cron definitions but does not run them,
  so the self-scheduling half is what keeps the sweeper alive there.

### The two windows

| Window                 | Question it answers                | Length |
| ---------------------- | ----------------------------------- | ------ |
| Signature freshness    | "Is this request fresh?"           | 5 min  |
| Operation idempotency  | "Has this operation already run?"   | 24 h   |

The idempotency window has to cover the period in which the operation *can
repeat*: the daily reminder workflow re-runs once a day and sends the same
operation key for the same loan and the same calendar day.

---

## Security decisions

- **The shared secret alone was not enough.** The bearer token carried no
  freshness information, so it was replaced with a signed request covering
  the method, the path, the timestamp, the event id and the body.
- **Bodies are canonicalised before hashing.** Both sides serialise
  independently, so the signature covers the *meaning* of the body rather
  than its literal bytes.
- **The event id is consumed only after the operation completes.** Consuming
  it during authentication would mean a request that failed *after*
  authentication could never be retried.
- **Requests are size-capped** at 64 KiB.
- **The public catalogue returns name and category only** — no owner, no
  description, no email, no dates.

---

## Data minimisation

- The public listing is name + category only.
- Descriptions are visible to authenticated users only.
- n8n receives ids and a short human-readable line, never personal data.
- `automationActivity.detail` is capped at 300 characters.
- Request bodies are capped at 64 KiB.
- The recipient's email address is resolved server-side, after n8n has done
  its work.

---

## Testing

```bash
npm test        # unit + integration tests
npm run typecheck
npm run lint
```

The integration tests use [`convex-test`](https://www.npmjs.com/package/convex-test),
which runs the real Convex functions against an in-memory backend — no
deployment required.

| File                              | Covers                                                     |
| --------------------------------- | ---------------------------------------------------------- |
| `tests/rules.test.ts`            | Date parsing, range validation, normalisation.             |
| `tests/dates.test.ts`            | Timezone-aware day boundaries, the inclusive return day.   |
| `tests/signing.test.ts`          | Canonical JSON, HMAC determinism, constant-time comparison. |
| `tests/signedRequest.test.ts`    | The request-signing scheme.                                |
| `tests/convex.integration.test.ts` | Tool ownership, the request lifecycle, role checks.       |
| `tests/automation.test.ts`       | Activity write-back, idempotent replay.                     |
| `tests/replay.test.ts`           | The delivery lease and its states.                         |
| `tests/operationResults.test.ts` | The effect and its result, written together.               |
| `tests/reservations.test.ts`     | Overlapping bookings, the derived tool status.              |
| `tests/filterExpressions.test.ts`| Convex filter expressions are not booleans.                 |
| `tests/sweeperScheduling.test.ts`| The sweeper's chain and its search.                         |
| `tests/toolHoldings.test.ts`     | A loan holds the tool until it is returned.                 |
| `tests/eventRecording.test.ts`   | The event is recorded before it is delivered.               |

### Checking the running system

The unit tests cannot tell you that the *imported* workflows work. These
scripts can:

```bash
node scripts/validate-integration.mjs      # security and idempotency
node scripts/validate-delivery-retry.mjs   # the retry and recovery path
node scripts/validate-sweeper.mjs          # the recovery sweeper
```

They need the Convex admin key in the environment:

```bash
export CONVEX_SELF_HOSTED_URL=http://127.0.0.1:3210
export CONVEX_SELF_HOSTED_ADMIN_KEY="$(cat /tmp/lendloop-convex-admin-key.txt)"
```

---

## Production notes

Before deploying anywhere real:

- Use **Convex Cloud**, not the self-hosted backend. The self-hosted backend
  does not run cron jobs, so the sweeper depends on its self-scheduling half.
- Set the deployment environment variables with `npx convex env set`, from a
  secret manager — never from a file in the repository.
- **Rotate** `N8N_SHARED_SECRET`, `AUTOMATION_SIGNING_SECRET` and
  `N8N_ENCRYPTION_KEY`. Changing the signing secret means updating the Convex
  deployment and the n8n container together.
- Run n8n with a real encryption key and behind TLS.
- Do not set `ALLOW_DEV_SEEDING`.
- Give the notification provider the event id as its idempotency key. That is
  what closes the exactly-once gap.

---

## Known limitations

- **The notification provider is a mock.** It logs the message and returns
  `{ delivered: true }`. Nothing is sent to anyone, so the reference setup
  proves the *pipeline* — signing, the lease, the retries, the per-loan
  processing, the write-back — but nothing about a real provider.
- **Delivery is at-least-once, not exactly-once.** See above.
- **The retries are scheduled, not queued.** A scheduled function is lost if
  the deployment is torn down before it runs. The sweeper is the backstop;
  a durable queue is the right answer for production.
- **`automationActivity`, `operationResults`, `seenEventIds` and
  `deliveryClaims` grow without bound.** Add a retention job.
- **There is no pagination.** The list queries read every matching document.
- **Overlapping bookings are rejected, not queued.** A queue of requests per
  date range would be a product change, not a bug fix.
- **The availability is derived at read time**, so the catalogue reads the
  loans for every tool. Fine at community scale; a larger deployment wants a
  denormalised field kept up to date by a trigger.

---

## Contributing

```bash
npm install
npm run setup
npm test
```

The tests are the specification. If a change breaks one of them, the test is
probably right and the change is wrong — read it before you change it.

Two conventions worth knowing:

- **Convex filter expressions are not booleans.** Use `q.and(...)`, never
  `&&` between two expressions.
- **The availability of a tool is derived**, never stored. If you find
  yourself writing a `status` to a tool, that is the wrong shape.

---

## License

MIT.
