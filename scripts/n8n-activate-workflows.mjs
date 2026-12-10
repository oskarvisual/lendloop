#!/usr/bin/env node
// Makes the imported n8n workflows the **active** ones.
//
// `n8n import:workflow` creates a workflow **inactive**. An inactive
// workflow has no production webhook: calling it answers 404 with "The
// requested webhook is not registered". Convex would then treat every
// delivery as a failure, and nothing would ever be delivered.
//
// The n8n CLI has no "activate" command — `publish:workflow` publishes a
// *version*, it does not activate anything — so this uses the REST API:
// `POST /rest/workflows/:id/activate` with the workflow's `versionId`.
//
// It also removes the previous copy of a LendLoop workflow first. An import
// creates a *new* workflow rather than replacing one, so without this the
// list fills up with duplicates and the webhook keeps answering on the
// stale copy.
//
// Usage: node scripts/n8n-activate-workflows.mjs
const N8N_URL = process.env.N8N_URL ?? "http://127.0.0.1:5678";
const EMAIL = process.env.N8N_OWNER_EMAIL ?? "dev@lendloop.local";
const PASSWORD = process.env.N8N_OWNER_PASSWORD ?? "Lendloop123";

/** The workflows this project owns. */
const OWNED = /^LendLoop —/;

/**
 * Log in and return the session cookie.
 *
 * The API key would be simpler, but it has to be created first — and
 * creating it needs the owner account, which the volume wipe removes. The
 * password is the credential that always exists.
 */
async function login() {
  const response = await fetch(`${N8N_URL}/rest/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ emailOrLdapLoginId: EMAIL, password: PASSWORD }),
  });

  if (response.status === 429) {
    // n8n rate-limits the login endpoint. The limit is per window, so
    // waiting is the only way through it.
    throw new Error(
      "The n8n login endpoint is rate-limiting this client (429). " +
        "Wait a minute and run the command again.",
    );
  }

  if (!response.ok) {
    throw new Error(`Login failed with ${response.status}`);
  }

  const cookie = response.headers.get("set-cookie");
  if (!cookie) {
    throw new Error("The login response carried no cookie.");
  }

  return cookie.split(";")[0];
}

async function main() {
  const cookie = await login();

  const listResponse = await fetch(`${N8N_URL}/rest/workflows`, {
    headers: { Cookie: cookie },
  });
  if (!listResponse.ok) {
    throw new Error(`Listing workflows failed with ${listResponse.status}`);
  }

  const body = await listResponse.json();
  const workflows = Array.isArray(body) ? body : body.data ?? [];

  // --- remove the previous copies ---------------------------------------------
  //
  // An import adds a workflow rather than replacing one, so the previous
  // copy has to go. Everything is removed and the import is done fresh, so
  // the active workflow is always the one that was just imported.
  const owned = workflows.filter((workflow) => OWNED.test(workflow.name ?? ""));
  const keep = new Set();

  for (const workflow of owned) {
    // An active workflow holds its webhook path, and the new workflow wants
    // the same one — so the old copy has to be deactivated *before* it is
    // deleted, or the activation below fails with a 409 conflict.
    if (workflow.active) {
      await fetch(`${N8N_URL}/rest/workflows/${workflow.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ active: false }),
      });
    }

    // A *published* workflow cannot be deleted either: n8n keeps a published
    // version, and the new import wants the same name. Unpublishing first
    // releases both the version and the webhook path.
    //
    // The endpoint is on the public API (`/api/v1`), not on `/rest`.
    const unpublish = await fetch(
      `${N8N_URL}/api/v1/workflows/${workflow.id}/unpublish`,
      { method: "POST", headers: { Cookie: cookie } },
    );
    if (!unpublish.ok && unpublish.status !== 404) {
      const text = await unpublish.text();
      throw new Error(
        `Unpublishing "${workflow.name}" failed with ${unpublish.status}: ` +
          text.slice(0, 200),
      );
    }

    // An archived workflow can be deleted; a live one cannot. Archiving is
    // the step n8n requires before a delete.
    const archive = await fetch(
      `${N8N_URL}/rest/workflows/${workflow.id}/archive`,
      { method: "POST", headers: { Cookie: cookie } },
    );
    if (!archive.ok && archive.status !== 404) {
      const text = await archive.text();
      throw new Error(
        `Archiving "${workflow.name}" failed with ${archive.status}: ` +
          text.slice(0, 200),
      );
    }

    const response = await fetch(`${N8N_URL}/rest/workflows/${workflow.id}`, {
      method: "DELETE",
      headers: { Cookie: cookie },
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(
        `Removing the previous copy of "${workflow.name}" failed with ` +
          `${response.status}: ${text.slice(0, 200)}`,
      );
    }

    console.log(`  removed the previous copy of "${workflow.name}"`);
  }

  // --- import ------------------------------------------------------------------
  const { execFileSync } = await import("node:child_process");
  const CONTAINER = process.env.N8N_CONTAINER ?? "lendloop-n8n";
  execFileSync(
    "docker",
    ["exec", CONTAINER, "n8n", "import:workflow", "--separate", "--input=/workflows/"],
    { stdio: "pipe" },
  );
  console.log("  imported the workflows");

  // --- activate ----------------------------------------------------------------
  const afterImport = await fetch(`${N8N_URL}/rest/workflows`, {
    headers: { Cookie: cookie },
  });
  const afterBody = await afterImport.json();
  const imported = Array.isArray(afterBody) ? afterBody : afterBody.data ?? [];

  let activated = 0;

  for (const workflow of imported) {
    if (!OWNED.test(workflow.name ?? "")) {
      continue;
    }
    if (workflow.active) {
      console.log(`  already active: ${workflow.name}`);
      continue;
    }

    if (!workflow.versionId) {
      throw new Error(
        `The workflow "${workflow.name}" has no version, so it cannot be activated.`,
      );
    }

    const response = await fetch(
      `${N8N_URL}/rest/workflows/${workflow.id}/activate`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ versionId: workflow.versionId }),
      },
    );

    if (!response.ok) {
      const text = await response.text();
      throw new Error(
        `Activating "${workflow.name}" failed with ${response.status}: ${text.slice(0, 200)}`,
      );
    }

    console.log(`  activated: ${workflow.name}`);
    activated++;
  }

  console.log(`${activated} workflow(s) activated`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
