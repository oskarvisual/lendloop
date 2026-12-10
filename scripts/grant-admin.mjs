#!/usr/bin/env node
/**
 * Grants the administrator role to a user.
 *
 * ## Why this is needed
 *
 * There is deliberately **no** public self-promotion path: the admin panel
 * is only visible to administrators, so a new user cannot promote
 * themselves from the UI. Somebody has to do it from the outside, once,
 * for the very first admin — and after that the panel can promote the rest.
 *
 * ## How the user is identified
 *
 * Convex links a user to their Clerk identity by the Clerk **user id** —
 * the `sub` claim of the session token, which looks like
 * `user_2abcDEF...`. It is **not** the email address, so signing up with
 * the same email does not adopt a seeded identity.
 *
 * The script accepts either the Clerk user id or the email address, and
 * looks the user up by both.
 *
 * ## Finding the Clerk user id
 *
 * The dashboard at http://127.0.0.1:3211/dashboard lists the users. Or
 * sign in to the app and open the browser console:
 *
 *     await window.Clerk.user.getId()
 *
 * ## Usage
 *
 *     node scripts/grant-admin.mjs <clerk-user-id-or-email>
 *
 * The Convex deployment has to be reachable and the admin key available:
 *
 *     export CONVEX_SELF_HOSTED_URL=http://127.0.0.1:3210
 *     export CONVEX_SELF_HOSTED_ADMIN_KEY='lendloop-local|<secret>'
 *
 * The admin key is written to /tmp/lendloop-convex-admin-key.txt by the
 * setup script; this one reads it from there when the variable is not set.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";

const CONVEX_URL = process.env.CONVEX_SELF_HOSTED_URL ?? "http://127.0.0.1:3210";
const ADMIN_KEY_FILE =
  process.env.LENDLOOP_ADMIN_KEY_FILE ?? "/tmp/lendloop-convex-admin-key.txt";
const APP_DIR = new URL("../packages/app", import.meta.url).pathname;

const target = process.argv[2];

if (!target) {
  console.error("usage: node scripts/grant-admin.mjs <clerk-user-id-or-email>");
  console.error("");
  console.error("  Find your Clerk user id in the browser console:");
  console.error("    await window.Clerk.user.getId()");
  console.error("");
  console.error("  Or list the users in the Convex dashboard:");
  console.error(`    http://127.0.0.1:3211/dashboard`);
  process.exit(2);
}

/**
 * Read `.env.local`, so the script works without the caller exporting
 * anything. The file is the same one the app and n8n use.
 */
function loadEnvFile() {
  const path = new URL("../.env.local", import.meta.url).pathname;
  if (!fs.existsSync(path)) {
    return;
  }
  for (const line of fs.readFileSync(path, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const eq = trimmed.indexOf("=");
    if (eq === -1) {
      continue;
    }
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    // Strip the surrounding quotes, if there are any.
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadEnvFile();

/** The admin key: the environment, or the file the setup script wrote. */
function adminKey() {
  if (process.env.CONVEX_SELF_HOSTED_ADMIN_KEY) {
    return process.env.CONVEX_SELF_HOSTED_ADMIN_KEY;
  }
  if (fs.existsSync(ADMIN_KEY_FILE)) {
    return fs.readFileSync(ADMIN_KEY_FILE, "utf8").trim();
  }
  console.error(
    `error: no Convex admin key. Set CONVEX_SELF_HOSTED_ADMIN_KEY, or run\n` +
      `       "npm run setup" first (it writes ${ADMIN_KEY_FILE}).`,
  );
  process.exit(1);
}

/** Run the Convex CLI from the app package. */
function convex(args) {
  const output = execFileSync("npx", ["convex", ...args], {
    encoding: "utf8",
    cwd: APP_DIR,
    env: {
      ...process.env,
      CONVEX_SELF_HOSTED_URL: CONVEX_URL,
      CONVEX_SELF_HOSTED_ADMIN_KEY: adminKey(),
    },
  });
  try {
    return JSON.parse(output);
  } catch {
    return output;
  }
}

/** The users, so the target can be resolved by id or by email. */
function listUsers() {
  const result = convex([
    "run",
    "--inline-query",
    'const u = await ctx.db.query("users").collect(); return u.map(x => ({ id: x._id, clerkId: x.clerkId, name: x.name, email: x.email, role: x.role ?? "user" }));',
  ]);
  return Array.isArray(result) ? result : [];
}

const users = listUsers();
const needle = target.trim().toLowerCase();

const match = users.find(
  (user) =>
    user.clerkId?.toLowerCase() === needle ||
    user.email?.toLowerCase() === needle ||
    user.id?.toLowerCase() === needle,
);

/**
 * Look the target up in Clerk when it is not in Convex.
 *
 * Clerk owns the identities, so it is the source of truth for "which Clerk
 * user has this email". Convex only has a row for a user who has done
 * something in the app, so a brand-new account is not there yet.
 */
async function clerkUserByTarget(value, byId) {
  const secret = process.env.CLERK_SECRET_KEY;
  if (!secret) {
    return null;
  }
  try {
    const response = await fetch(
      byId
        ? "https://api.clerk.com/v1/users/" + encodeURIComponent(value)
        : "https://api.clerk.com/v1/users?email_address=" + encodeURIComponent(value),
      { headers: { Authorization: `Bearer ${secret}` } },
    );
    if (!response.ok) {
      return null;
    }
    const body = await response.json();
    if (byId) return body.id ? body : null;
    const list = Array.isArray(body) ? body : body.data ?? [];
    return list[0] ?? null;
  } catch {
    return null;
  }
}

/**
 * A Clerk user id looks like `user_2abcDEF...`. The `sub` claim of the
 * session token is the same value, and it is what Convex stores.
 */
const looksLikeClerkId = /^user_[A-Za-z0-9]+$/.test(target.trim());


let clerkId = match?.clerkId ?? target.trim();
let email = match?.email;
let name = match?.name;

let clerkUser = null;
if (!match) {
  // Not in Convex: try Clerk, which owns the identities.
  clerkUser = await clerkUserByTarget(target.trim(), looksLikeClerkId);
  if (clerkUser) {
    clerkId = clerkUser.id;
    email = clerkUser.email_addresses?.[0]?.email_address ?? email;
    name =
      clerkUser.first_name || clerkUser.last_name
        ? [clerkUser.first_name, clerkUser.last_name].filter(Boolean).join(" ")
        : (name ?? undefined);
    console.log(`Found ${clerkId} in Clerk.`);
  }
}

// The role lives on the Convex row, so that is where it is read from —
// including when the user was found through Clerk.
const resolvedClerkId = match?.clerkId ?? clerkUser?.id;
const resolvedRow = users.find((user) => user.clerkId === resolvedClerkId);

if (resolvedRow?.role === "admin") {
  console.log(`${resolvedClerkId} is already an administrator.`);
  process.exit(0);
}

if (!match && !clerkUser) {
  console.error(`error: no user matches "${target}".`);
  console.error("");
  console.error("The users in this deployment:");
  if (users.length === 0) {
    console.error("  (none yet — sign up in the app first)");
  }
  for (const user of users) {
    console.error(
      `  ${user.clerkId}  ${user.email ?? "(no email)"}  ${user.role}`,
    );
  }
  console.error("");
  console.error("Or pass the Clerk user id, which looks like user_2abcDEF...");
  process.exit(1);
}

// Convex's `v.optional(v.string())` rejects an explicit `null`, so the
// fields that are not known are left out rather than sent as null.
const args = { clerkId };
if (name) {
  args.name = name;
}
if (email) {
  args.email = email;
}

const result = convex([
  "run",
  "users:bootstrapAdmin",
  JSON.stringify(args),
]);

console.log(
  result?.created
    ? `Created ${clerkId} and granted the administrator role.`
    : `Granted the administrator role to ${clerkId}.`,
);
console.log("Sign in at http://localhost:3000 and open the Admin panel.");
