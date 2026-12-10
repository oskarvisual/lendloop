#!/usr/bin/env node
/**
 * Seeds a local development dataset for LendLoop.
 *
 * Creates two users, a tool, an approved request and a loan whose due date is
 * already in the past, so the overdue-reminder workflow has something to act
 * on.
 *
 * ## Why the ids are not supplied
 *
 * The Convex import rejects an explicit `_id` unless it matches the
 * backend's own id format exactly — even an id the backend generated itself
 * is refused. So the rows are imported **without** ids, the backend
 * generates them, and the script looks them up afterwards by the fields it
 * controls (`clerkId`, and the references between the rows).
 *
 * The references are the tricky part: the tool references the user, the
 * request references both, and the loan references the request. They are
 * resolved in two passes — first the users, then the rows that point at
 * them, each pass looking the ids up by a temporary marker.
 *
 * Usage:
 *   node scripts/seed-local-data.mjs
 *
 * Requires the Convex CLI to be pointed at the local deployment:
 *   CONVEX_SELF_HOSTED_URL=... CONVEX_SELF_HOSTED_ADMIN_KEY=...
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DAY_MS = 24 * 60 * 60 * 1000;
const now = Date.now();

const APP_DIR = path.join(import.meta.dirname, "..", "packages", "app");

/** Run the Convex CLI from the app package, where convex is a dependency. */
function convex(args, options = {}) {
  return execFileSync("npx", ["convex", ...args], {
    stdio: "pipe",
    cwd: APP_DIR,
    encoding: "utf8",
    ...options,
  });
}

/** Import rows into a table. */
function importRows(table, rows) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lendloop-seed-"));
  try {
    const file = path.join(tmp, `${table}.json`);
    fs.writeFileSync(file, JSON.stringify(rows, null, 2));
    convex(
      [
        "import",
        "--table",
        table,
        "--format",
        "jsonArray",
        // The tables already exist, so the data is appended to them.
        "--append",
        file,
      ],
      { stdio: "inherit" },
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Read the ids of the rows matching a query, through the Convex CLI. */
function idsOf(query) {
  const output = convex(["run", "--inline-query", query]);
  try {
    return JSON.parse(output);
  } catch {
    throw new Error(`Could not read the seeded ids: ${output}`);
  }
}

/** Wait for a background import to land before the next one starts. */
const IMPORT_SETTLE_MS = 2_000;
const settle = () =>
  new Promise((resolve) => setTimeout(resolve, IMPORT_SETTLE_MS));

async function main() {
  // The seed has to be repeatable: running it twice must not fail on rows it
  // already inserted. The development rows are removed first.
  try {
    convex(["run", "devSeed:clearSeedData"]);
  } catch {
    // The clearing mutation may not be deployed yet; the import below will
    // report the real problem.
  }
  await settle();

  // --- the users ---------------------------------------------------------
  importRows("users", [
    {
      clerkId: "dev_lender",
      name: "Dev Lender",
      email: "lender@example.test",
      role: "user",
      trustedLender: true,
      createdAt: now,
      updatedAt: now,
    },
    {
      clerkId: "dev_borrower",
      name: "Dev Borrower",
      email: "borrower@example.test",
      role: "user",
      trustedLender: false,
      createdAt: now,
      updatedAt: now,
    },
  ]);
  await settle();

  const userIds = idsOf(
    'const u = await ctx.db.query("users").filter(q => q.or(q.eq(q.field("clerkId"), "dev_lender"), q.eq(q.field("clerkId"), "dev_borrower"))).collect(); return u.map(x => ({ clerkId: x.clerkId, id: x._id }));',
  );
  const lender = userIds.find((u) => u.clerkId === "dev_lender")?.id;
  const borrower = userIds.find((u) => u.clerkId === "dev_borrower")?.id;
  if (!lender || !borrower) {
    throw new Error("The development users were not imported.");
  }

  // --- the tool ----------------------------------------------------------
  importRows("tools", [
    {
      ownerId: lender,
      name: "Cordless Drill",
      category: "power-tools",
      condition: "excellent",
      description: "A dev-seeded drill used to exercise the workflows.",
      createdAt: now,
      updatedAt: now,
    },
  ]);
  await settle();

  const toolId = idsOf(
    'const t = await ctx.db.query("tools").filter(q => q.eq(q.field("name"), "Cordless Drill")).first(); return t ? t._id : null;',
  );
  if (!toolId) {
    throw new Error("The dev tool was not imported.");
  }

  // --- the request -------------------------------------------------------
  importRows("borrowRequests", [
    {
      toolId,
      borrowerId: borrower,
      lenderId: lender,
      startDate: now - 10 * DAY_MS,
      endDate: now - 2 * DAY_MS,
      status: "approved",
      message: "Need it for a weekend project.",
      createdAt: now,
      updatedAt: now,
    },
  ]);
  await settle();

  const requestId = idsOf(
    'const r = await ctx.db.query("borrowRequests").filter(q => q.eq(q.field("toolId"), "' +
      toolId +
      '")).first(); return r ? r._id : null;',
  );
  if (!requestId) {
    throw new Error("The dev request was not imported.");
  }

  // --- the loan ----------------------------------------------------------
  importRows("loans", [
    {
      toolId,
      requestId,
      lenderId: lender,
      borrowerId: borrower,
      startDate: now - 10 * DAY_MS,
      dueDate: now - 2 * DAY_MS,
      status: "active",
      createdAt: now,
      updatedAt: now,
    },
  ]);
  await settle();

  const loanId = idsOf(
    'const l = await ctx.db.query("loans").filter(q => q.eq(q.field("requestId"), "' +
      requestId +
      '")).first(); return l ? l._id : null;',
  );
  if (!loanId) {
    throw new Error("The dev loan was not imported.");
  }

  console.log(`\nSeeded. Overdue loan id: ${loanId}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
