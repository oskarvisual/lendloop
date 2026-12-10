#!/usr/bin/env node
// Creates the n8n owner account for the local development instance.
//
// `scripts/reset-n8n.sh` wipes the n8n volume, which also removes the owner
// account. This recreates it so the instance is usable again.
//
// Usage: node scripts/n8n-setup-owner.mjs
import { execFileSync } from "node:child_process";

const CONTAINER = process.env.N8N_CONTAINER ?? "lendloop-n8n";
const EMAIL = process.env.N8N_OWNER_EMAIL ?? "dev@lendloop.local";
const PASSWORD = process.env.N8N_OWNER_PASSWORD ?? "Lendloop123";
const FIRST_NAME = "Lend";
const LAST_NAME = "Loop";

// n8n hashes the password itself, so the account is created through its own
// setup endpoint rather than by writing to the database directly.
const payload = JSON.stringify({
  email: EMAIL,
  firstName: FIRST_NAME,
  lastName: LAST_NAME,
  password: PASSWORD,
});

const script = `
const http = require('http');

const payload = ${JSON.stringify(payload)};

const request = http.request(
  {
    host: '127.0.0.1',
    port: 5678,
    path: '/rest/owner/setup',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload),
    },
  },
  (response) => {
    let body = '';
    response.on('data', (chunk) => (body += chunk));
    response.on('end', () => {
      console.log('status: ' + response.statusCode);
      console.log(body.slice(0, 300));
    });
  },
);

request.on('error', (error) => {
  console.error(error.message);
  process.exit(1);
});

request.write(payload);
request.end();
`;

execFileSync("docker", ["exec", "-i", CONTAINER, "node", "-e", script], {
  stdio: "inherit",
});
