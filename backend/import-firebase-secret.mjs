// Run locally after `npm install` and `npx wrangler login` in this directory.
// Only the path is a command argument; secret bytes go through stdin.
import { readFile, access } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('.', import.meta.url));
const filename = process.argv[2];
if (!filename || process.argv.length !== 3) {
  console.error('Usage: node import-firebase-secret.mjs "path/to/service-account.json"');
  process.exit(1);
}
try {
  const raw = await readFile(resolve(filename), 'utf8');
  if (Buffer.byteLength(raw) > 16384) throw new Error('The file is too large to be a normal service-account credential.');
  const account = JSON.parse(raw);
  if (account.type !== 'service_account' || !account.project_id || !account.client_email?.endsWith('.gserviceaccount.com') || !account.private_key?.startsWith('-----BEGIN PRIVATE KEY-----')) {
    throw new Error('This is not a Google service-account JSON key. Do not use the public Firebase web configuration.');
  }
  const toml = await readFile(new URL('wrangler.toml', import.meta.url), 'utf8');
  const configuredProject = toml.match(/^FIREBASE_PROJECT_ID\s*=\s*"([^"]+)"/m)?.[1];
  if (configuredProject && configuredProject !== account.project_id) {
    throw new Error('The key project does not match FIREBASE_PROJECT_ID in wrangler.toml. Correct the configuration first.');
  }
  // Keep only fields needed by the Worker, under the Worker secret size limit.
  const secret = JSON.stringify({ type: account.type, project_id: account.project_id, client_email: account.client_email, private_key: account.private_key });
  if (Buffer.byteLength(secret) > 5000) throw new Error('The credential is larger than the supported Worker secret size.');
  const cli = fileURLToPath(new URL('node_modules/wrangler/bin/wrangler.js', import.meta.url));
  try { await access(cli); } catch { throw new Error('Wrangler is not installed here. Run npm install in the backend folder first.'); }
  console.log('Uploading the private credential to your Cloudflare Worker secret. No key is written into your project.');
  const child = spawn(process.execPath, [cli, 'secret', 'bulk'], { cwd: directory, stdio: ['pipe', 'inherit', 'inherit'], shell: false });
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify({ FIREBASE_SERVICE_ACCOUNT: secret }));
  child.once('error', () => { console.error('Could not launch Wrangler. Check Node.js and your backend installation.'); process.exitCode = 1; });
  child.once('close', code => {
    process.exitCode = code || 0;
    if (code === 0) console.log('Secret uploaded. Keep the original key outside this project and out of GitHub.');
  });
} catch (error) {
  // Never print the parsed JSON or credential bytes.
  console.error('Credential import stopped:', error instanceof SyntaxError ? 'The file does not contain valid JSON.' : error.message);
  process.exitCode = 1;
}
