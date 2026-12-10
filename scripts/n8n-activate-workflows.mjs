#!/usr/bin/env node
// Activates the imported n8n workflows.
//
// `n8n import:workflow` creates the workflow **inactive**. An inactive
// workflow has no production webhook: calling it answers 404 with
// "The requested webhook is not registered". Convex would then treat every
// delivery as a failure, and nothing would ever be delivered.
//
// The n8n CLI has no "activate" command — `publish:workflow` publishes a
// *version*, it does not activate anything. So this uses the REST API:
// `POST /rest/workflows/:id/activate` with the workflow's `versionId`.
//
// Usage: node scripts/n8n-activate-workflows.mjs
const N8N_URL = process.env.N8N_URL ?? "http://127.0.0.1:5678";
const EMAIL = process.env.N8N_OWNER_EMAIL ?? "dev@lendloop.local";
const PASSWORD = process.env.N8N_OWNER_PASSWORD ?? "Lendloop123";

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

  let activated = 0;

  for (const workflow of workflows) {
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
