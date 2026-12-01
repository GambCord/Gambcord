import config from '../web/config.js';
import { readFile, readdir } from 'node:fs/promises';
const failures = [];
const warnings = [];
for (const key of ['apiKey', 'authDomain', 'projectId', 'appId']) {
  if (!config.firebase?.[key] || /YOUR_|REPLACE|PASTE/i.test(config.firebase[key])) warnings.push(`web/config.js: fill in firebase.${key}`);
}
if (!config.apiBaseUrl) warnings.push('web/config.js: fill in apiBaseUrl with your deployed Worker HTTPS origin');
else {
  try {
    const url = new URL(config.apiBaseUrl);
    if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) failures.push('apiBaseUrl must use HTTPS.');
    if (url.pathname !== '/' || url.search || url.hash) failures.push('apiBaseUrl must be an origin without /v1, a query, or a fragment.');
  } catch { failures.push('apiBaseUrl is not a valid URL.'); }
}
async function scan(directory) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const path = new URL(item.name + (item.isDirectory() ? '/' : ''), directory);
    if (item.isDirectory()) await scan(path);
    else if (/\.(?:js|json|html|txt|css)$/i.test(item.name)) {
      const text = await readFile(path, 'utf8');
      if (/-----BEGIN (?:RSA )?PRIVATE KEY-----/.test(text) || /"type"\s*:\s*"service_account"/.test(text)) failures.push(`PRIVATE CREDENTIAL FOUND IN PUBLIC FILE: ${path.pathname}`);
    }
  }
}
await scan(new URL('../web/', import.meta.url));
const toml = await readFile(new URL('../backend/wrangler.toml', import.meta.url), 'utf8').catch(() => '');
const project = toml.match(/^FIREBASE_PROJECT_ID\s*=\s*"([^"]+)"/m)?.[1];
if (config.firebase?.projectId && project && config.firebase.projectId !== project) failures.push('The public Firebase projectId differs from FIREBASE_PROJECT_ID in backend/wrangler.toml.');
const webKey = toml.match(/^FIREBASE_WEB_API_KEY\s*=\s*"([^"]+)"/m)?.[1];
const publicApp = toml.match(/^PUBLIC_APP_URL\s*=\s*"([^"]+)"/m)?.[1];
const allowedOrigins = (toml.match(/^ALLOWED_ORIGINS\s*=\s*"([^"]+)"/m)?.[1] || '').split(',').map(s => s.trim());
const unfinished = value => !value || /YOUR_|REPLACE|PASTE/.test(value);
if (unfinished(webKey)) warnings.push('backend/wrangler.toml: fill in FIREBASE_WEB_API_KEY for account recovery');
else if (config.firebase?.apiKey && webKey !== config.firebase.apiKey) failures.push('FIREBASE_WEB_API_KEY differs from the public Firebase apiKey.');
if (unfinished(publicApp)) warnings.push('backend/wrangler.toml: fill in PUBLIC_APP_URL with the full website URL, including its repository path');
else {
  try {
    const url = new URL(publicApp);
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) || url.search || url.hash || url.username || url.password) failures.push('PUBLIC_APP_URL must be the HTTPS website URL without credentials, query, or fragment.');
    if (!allowedOrigins.includes(url.origin)) failures.push('PUBLIC_APP_URL has an origin absent from ALLOWED_ORIGINS.');
  } catch { failures.push('PUBLIC_APP_URL is not a valid URL.'); }
}
if (warnings.length) console.log('Setup is not finished (the local demo remains available):\n' + warnings.map(s => '  - ' + s).join('\n'));
if (failures.length) { console.error(failures.join('\n')); process.exitCode = 1; }
else console.log(warnings.length ? 'No private credentials found in public files.' : 'Public configuration and credential checks passed. Complete the live smoke test in SETUP.md.');
