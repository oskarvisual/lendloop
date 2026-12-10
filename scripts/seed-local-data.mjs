#!/usr/bin/env node
/**
 * Seeds a local development dataset for LendLoop.
 *
 * Creates two users, a tool, an approved request and a loan whose due date is
 * already in the past, so the overdue-reminder workflow has something to act
 * on.
 *
 * Usage:
 *   node scripts/seed-local-data.mjs
 *
 * Requires the Convex CLI to be pointed at the local deployment:
 *   CONVEX_SELF_HOSTED_URL=... CONVEX_SELF_HOSTED_ADMIN_KEY=...
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DAY_MS = 24 * 60 * 60 * 1000;
const now = Date.now();

/**
 * Convex ids are opaque strings prefixed with the table name, e.g.
 * `users|abc123`. The suffix must be a valid id fragment.
 */
function convexId(table) {
  const suffix = randomUUID().replace(/-/g, "");
  return table + "|" + suffix;
}

const ids = {
  lender: convexId("users"),
  borrower: convexId("users"),
  tool: convexId("tools"),
  request: convexId("borrowRequests"),
  loan: convexId("loans"),
};

const users = [
  {
    _id: ids.lender,
    _creationTime: now,
    clerkId: "dev_lender",
    name: "Dev Lender",
    email: "lender@example.test",
    role: "user",
    trustedLender: true,
    createdAt: now,
    updatedAt: now,
  },
  {
    _id: ids.borrower,
    _creationTime: now,
    clerkId: "dev_borrower",
    name: "Dev Borrower",
    email: "borrower@example.test",
    role: "user",
    trustedLender: false,
    createdAt: now,
    updatedAt: now,
  },
];

const tools = [
  {
    _id: ids.tool,
    _creationTime: now,
    ownerId: ids.lender,
    name: "Cordless Drill",
    category: "power-tools",
    condition: "excellent",
    description: "A dev-seeded drill used to exercise the workflows.",
    status: "lent",
    createdAt: now,
    updatedAt: now,
  },
];

const borrowRequests = [
  {
    _id: ids.request,
    _creationTime: now,
    toolId: ids.tool,
    borrowerId: ids.borrower,
    lenderId: ids.lender,
    startDate: now - 10 * DAY_MS,
    endDate: now - 2 * DAY_MS,
    status: "approved",
    message: "Need it for a weekend project.",
    createdAt: now,
    updatedAt: now,
  },
];

const loans = [
  {
    _id: ids.loan,
    _creationTime: now,
    toolId: ids.tool,
    requestId: ids.request,
    lenderId: ids.lender,
    borrowerId: ids.borrower,
    startDate: now - 10 * DAY_MS,
    dueDate: now - 2 * DAY_MS,
    status: "active",
    createdAt: now,
    updatedAt: now,
  },
];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lendloop-seed-"));

try {
  for (const [table, rows] of [
    ["users", users],
    ["tools", tools],
    ["borrowRequests", borrowRequests],
    ["loans", loans],
  ]) {
    const file = path.join(tmp, `${table}.json`);
    fs.writeFileSync(file, JSON.stringify(rows, null, 2));
    execFileSync("npx", ["convex", "import", "--table", table, "--format", "jsonArray", file], {
      stdio: "inherit",
    });
  }
  console.log(`\nSeeded. Overdue loan id: ${ids.loan}`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
