// GitHub Actions helper. The credential goes from the secret environment to
// Wrangler over stdin, without a plaintext file or a command-line argument.
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
try {
  const account = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
  const toml = await readFile(new URL('wrangler.toml', import.meta.url), 'utf8');
  const project = toml.match(/^FIREBASE_PROJECT_ID\s*=\s*"([^"]+)"/m)?.[1];
  if (account.type !== 'service_account' || account.project_id !== project || !account.client_email?.endsWith('.gserviceaccount.com') || !account.private_key?.startsWith('-----BEGIN PRIVATE KEY-----')) throw new Error('Invalid or mismatched credential');
  const compact = JSON.stringify({ type: account.type, project_id: account.project_id, client_email: account.client_email, private_key: account.private_key });
  if (Buffer.byteLength(compact) > 5000) throw new Error('Credential is too large');
  const childEnv = { ...process.env };
  delete childEnv.FIREBASE_SERVICE_ACCOUNT;
  const child = spawn(process.execPath, [fileURLToPath(new URL('node_modules/wrangler/bin/wrangler.js', import.meta.url)), 'secret', 'bulk'], { cwd: fileURLToPath(new URL('.', import.meta.url)), env: childEnv, stdio: ['pipe', 'inherit', 'inherit'], shell: false });
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify({ FIREBASE_SERVICE_ACCOUNT: compact }));
  child.once('error', () => { console.error('Could not start Wrangler.'); process.exitCode = 1; });
  child.once('close', code => { process.exitCode = code || 0; });
} catch {
  console.error('The FIREBASE_SERVICE_ACCOUNT repository secret is missing, invalid, or belongs to a different Firebase project. No credential was printed.');
  process.exitCode = 1;
}
