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
// Existing workflows are preserved, including edits made in n8n. Only
// missing workflows are imported. Updating existing workflows is a separate
// manual operation so a repeat setup cannot destroy the user's work.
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

  // Import only absent workflows; never replace or activate existing ones.
  const { execFileSync } = await import("node:child_process");
  const { readFileSync, readdirSync } = await import("node:fs");
  const workflowDir = new URL("../packages/n8n/workflows/", import.meta.url);
  const CONTAINER = process.env.N8N_CONTAINER ?? "lendloop-n8n";
  const existingNames = new Set(workflows.map((workflow) => workflow.name));
  const importedNames = new Set();
  for (const file of readdirSync(workflowDir).filter((name) => name.endsWith(".json"))) {
    const workflow = JSON.parse(readFileSync(new URL(file, workflowDir), "utf8"));
    if (!OWNED.test(workflow.name ?? "")) throw new Error(`Unexpected workflow name in ${file}`);
    if (existingNames.has(workflow.name)) {
      console.log(`  preserved existing workflow: ${workflow.name}`);
      continue;
    }
    execFileSync("docker", ["exec", CONTAINER, "n8n", "import:workflow", `--input=/workflows/${file}`], { stdio: "pipe" });
    importedNames.add(workflow.name);
    existingNames.add(workflow.name);
    console.log(`  imported: ${workflow.name}`);
  }

  // --- activate ----------------------------------------------------------------
  const afterImport = await fetch(`${N8N_URL}/rest/workflows`, {
    headers: { Cookie: cookie },
  });
  const afterBody = await afterImport.json();
  const imported = Array.isArray(afterBody) ? afterBody : afterBody.data ?? [];

  let activated = 0;

  for (const workflow of imported) {
    if (!importedNames.has(workflow.name)) {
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
