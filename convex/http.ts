import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { env } from "./_generated/server";
import { authenticateN8n, exceedsMaxBody } from "./http/auth";
import {
  MAX_SIGNATURE_AGE_MS,
  OPERATION_IDEMPOTENCY_TTL_MS,
} from "./lib/signing";

/**
 * HTTP endpoints consumed by the n8n workflows.
 *
 * Every handler:
 *  - authenticates the caller with the HMAC signature (method, path,
 *    timestamp, event id and body are all covered);
 *  - enforces a maximum body size;
 *  - validates the payload shape before touching the database;
 *  - is idempotent: repeating a request returns the stored result rather
 *    than doing the work twice;
 *  - responds with minimal data.
 */
const http = httpRouter();

/**
 * GET /api/automation/overdue-loans
 *
 * Returns active loans whose due date has passed. Used by the daily reminder
 * workflow to decide who needs a reminder.
 *
 * The response is deliberately minimal: loan id, borrower id, due date and
 * tool name. No emails, no descriptions, no owner details.
 *
 * A read has no side effect, so it is not idempotent-keyed; the event id is
 * still consumed to stop a captured request being replayed.
 */
http.route({
  path: "/api/automation/overdue-loans",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateN8n(
      request,
      "",
      env.N8N_SHARED_SECRET,
    );
    if (!auth.ok) {
      return new Response(auth.error, { status: auth.status });
    }

    // A replay of a read is harmless but still refused, so a captured
    // request cannot be used to keep pulling the list.
    const seen = await ctx.runMutation(
      internal.seenEventIds.consumeEventId,
      {
        eventId: auth.eventId,
        expiresAt: Date.now() + MAX_SIGNATURE_AGE_MS,
      },
    );
    if (seen?.seen === true) {
      return new Response("Event already processed.", { status: 409 });
    }

    const result = await ctx.runQuery(internal.automation.listOverdue, {});
    return Response.json(result);
  }),
});

/**
 * POST /api/automation/activity
 *
 * Write-back endpoint. n8n reports the outcome of a notification (or a
 * failure) and Convex records it against the loan/request.
 *
 * The body must include an `idempotencyKey`. Repeating the request updates
 * the existing activity row instead of creating a duplicate, and returns the
 * same result.
 */
http.route({
  path: "/api/automation/activity",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const body = await request.text();

    if (exceedsMaxBody(body)) {
      return new Response("Payload too large.", { status: 413 });
    }

    const auth = await authenticateN8n(
      request,
      body,
      env.N8N_SHARED_SECRET,
    );
    if (!auth.ok) {
      return new Response(auth.error, { status: auth.status });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return new Response("Invalid JSON.", { status: 400 });
    }

    if (!isActivityPayload(parsed)) {
      return new Response("Invalid payload.", { status: 400 });
    }

    // The effect and the result are written in one transaction, so a lost
    // response is recoverable: repeating the request returns the stored
    // result without recording the activity twice.
    const outcome = (await ctx.runMutation(
      internal.operationResults.runActivityOperation,
      {
        type: parsed.type,
        status: parsed.status,
        idempotencyKey: parsed.idempotencyKey,
        // JSON producers may send `null` for an absent value; the mutation
        // treats `null` and `undefined` the same.
        loanId: parsed.loanId ?? undefined,
        requestId: parsed.requestId ?? undefined,
        eventId: parsed.eventId ?? undefined,
        detail: parsed.detail ?? undefined,
        // The result is kept for the whole period in which this operation
        // can repeat, which is longer than the signature window: the daily
        // reminder workflow re-sends the same operation key once a day.
        expiresAt: Date.now() + OPERATION_IDEMPOTENCY_TTL_MS,
      },
    )) as { replayed: boolean; status: number; response: string | null };

    // Opportunistic cleanup keeps the tables bounded.
    await ctx.runMutation(internal.operationResults.pruneOperationResults, {});
    await ctx.runMutation(internal.seenEventIds.pruneSeenEventIds, {});

    const payload = outcome.response ? JSON.parse(outcome.response) : null;
    return Response.json(payload, { status: outcome.status });
  }),
});

/**
 * POST /api/automation/notify
 *
 * The notification endpoint. In this reference implementation it records a
 * mock notification instead of sending an email, which keeps the local setup
 * free of third-party credentials. Swap the body of this handler for a real
 * provider (Resend, Postmark, SES) in production.
 *
 * The endpoint is idempotent per operation: repeating a request returns the
 * stored result, so a retried delivery cannot produce a second
 * notification.
 */
http.route({
  path: "/api/automation/notify",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const body = await request.text();

    if (exceedsMaxBody(body)) {
      return new Response("Payload too large.", { status: 413 });
    }

    const auth = await authenticateN8n(
      request,
      body,
      env.N8N_SHARED_SECRET,
    );
    if (!auth.ok) {
      return new Response(auth.error, { status: auth.status });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return new Response("Invalid JSON.", { status: 400 });
    }

    if (!isNotifyPayload(parsed)) {
      return new Response("Invalid payload.", { status: 400 });
    }

    // The notification is keyed by its event id: the same event is the same
    // notification. The delivery and the record happen in one transaction, so
    // a repeated request returns the stored result instead of notifying
    // again.
    const outcome = (await ctx.runMutation(
      internal.operationResults.runNotificationOperation,
      {
        type: parsed.type,
        recipientId: parsed.recipientId,
        eventId: parsed.eventId,
        message: parsed.message ?? undefined,
        idempotencyKey: `notify:${parsed.eventId}`,
        // Kept for the whole period in which the notification can repeat.
        // The signature window is shorter and would let the same event
        // notify the borrower a second time.
        expiresAt: Date.now() + OPERATION_IDEMPOTENCY_TTL_MS,
      },
    )) as { replayed: boolean; status: number; response: string | null };

    // Opportunistic cleanup keeps the tables bounded.
    await ctx.runMutation(internal.operationResults.pruneOperationResults, {});
    await ctx.runMutation(internal.seenEventIds.pruneSeenEventIds, {});

    const payload = outcome.response ? JSON.parse(outcome.response) : null;
    return Response.json(payload, { status: outcome.status });
  }),
});

type ActivityPayload = {
  type: string;
  status: "pending" | "success" | "failed";
  idempotencyKey: string;
  loanId?: string | null;
  requestId?: string | null;
  eventId?: string | null;
  detail?: string | null;
};

/**
 * Validate the shape of an activity write-back payload.
 *
 * Ids are checked for shape only here; they are resolved to real documents
 * (and therefore validated against the right table) inside the mutation,
 * where `ctx.db.get` is available.
 *
 * Optional fields accept `null` as well as `undefined`: JSON producers
 * (notably n8n) serialise an absent value as `null`, and rejecting that
 * would make the integration depend on each producer's quirks.
 */
function isActivityPayload(value: unknown): value is ActivityPayload {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.type === "string" &&
    v.type.length > 0 &&
    v.type.length <= 80 &&
    (v.status === "pending" ||
      v.status === "success" ||
      v.status === "failed") &&
    typeof v.idempotencyKey === "string" &&
    v.idempotencyKey.length > 0 &&
    v.idempotencyKey.length <= 200 &&
    (v.loanId === undefined ||
      v.loanId === null ||
      (typeof v.loanId === "string" && v.loanId.length <= 64)) &&
    (v.requestId === undefined ||
      v.requestId === null ||
      (typeof v.requestId === "string" && v.requestId.length <= 64)) &&
    (v.eventId === undefined ||
      v.eventId === null ||
      (typeof v.eventId === "string" && v.eventId.length <= 200)) &&
    (v.detail === undefined ||
      v.detail === null ||
      (typeof v.detail === "string" && v.detail.length <= 300))
  );
}

type NotifyPayload = {
  type: string;
  recipientId: string;
  eventId: string;
  message?: string | null;
};

function isNotifyPayload(value: unknown): value is NotifyPayload {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.type === "string" &&
    typeof v.recipientId === "string" &&
    typeof v.eventId === "string" &&
    (v.message === undefined ||
      v.message === null ||
      typeof v.message === "string")
  );
}

export default http;
