import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { env } from "./_generated/server";
import { authenticateN8n, exceedsMaxBody, type AuthContext } from "./http/auth";

/**
 * HTTP endpoints consumed by the n8n workflows.
 *
 * Every handler:
 *  - authenticates the caller with the HMAC signature (method, path,
 *    timestamp, event id and body are all covered);
 *  - enforces a maximum body size;
 *  - validates the payload shape before touching the database;
 *  - responds with minimal data.
 */
const http = httpRouter();

/** Authenticate a request coming from n8n. */
async function authenticate(
  ctx: AuthContext,
  request: Request,
  body: string,
): Promise<Response | null> {
  const result = await authenticateN8n(
    ctx,
    request,
    body,
    env.N8N_SHARED_SECRET,
    (args) => ctx.runMutation(internal.seenEventIds.consumeEventId, args),
    (args) => ctx.runMutation(internal.seenEventIds.pruneSeenEventIds, args),
  );
  if (result.ok) return null;
  return new Response(result.error, { status: result.status });
}

/**
 * GET /api/automation/overdue-loans
 *
 * Returns active loans whose due date has passed. Used by the daily reminder
 * workflow to decide who needs a reminder.
 *
 * The response is deliberately minimal: loan id, borrower id, due date and
 * tool name. No emails, no descriptions, no owner details.
 */
http.route({
  path: "/api/automation/overdue-loans",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const failure = await authenticate(ctx, request, "");
    if (failure !== null) return failure;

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
 * The body must include an `idempotencyKey`. Replaying the same key updates
 * the existing activity row instead of creating a duplicate.
 */
http.route({
  path: "/api/automation/activity",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const body = await request.text();

    if (exceedsMaxBody(body)) {
      return new Response("Payload too large.", { status: 413 });
    }

    const failure = await authenticate(ctx, request, body);
    if (failure !== null) return failure;

    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return new Response("Invalid JSON.", { status: 400 });
    }

    if (!isActivityPayload(parsed)) {
      return new Response("Invalid payload.", { status: 400 });
    }

    const result = await ctx.runMutation(
      internal.automation.recordAutomationActivity,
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
      },
    );

    return Response.json({ ok: true, ...result });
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
 * The endpoint is **idempotent per event id**: the authentication layer
 * already rejects a repeated event id, so a retried delivery cannot produce
 * a second notification.
 */
http.route({
  path: "/api/automation/notify",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const body = await request.text();

    if (exceedsMaxBody(body)) {
      return new Response("Payload too large.", { status: 413 });
    }

    const failure = await authenticate(ctx, request, body);
    if (failure !== null) return failure;

    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return new Response("Invalid JSON.", { status: 400 });
    }

    if (!isNotifyPayload(parsed)) {
      return new Response("Invalid payload.", { status: 400 });
    }

    // Mock delivery: the message is logged, not sent. No personal data is
    // persisted beyond the recipient id and a short summary.
    console.log("[automation] notify", {
      type: parsed.type,
      recipientId: parsed.recipientId,
      eventId: parsed.eventId,
    });

    return Response.json({ ok: true, delivered: true, channel: "mock" });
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
