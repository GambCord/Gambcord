export class HttpError extends Error {
  constructor(status, code, message, retryAfter) {
    super(message); this.status = status; this.code = code; this.retryAfter = retryAfter;
  }
}
export const fail = (status, code, message, retryAfter) => { throw new HttpError(status, code, message, retryAfter); };
export const utf8 = new TextEncoder();
export function base64url(bytes) {
  let s = ''; for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}
export function unbase64url(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]*$/.test(value)) throw new Error('Invalid base64url');
  const s = atob(value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '='));
  return Uint8Array.from(s, c => c.charCodeAt(0));
}
export function randomId() { return crypto.randomUUID(); }
export function randomCode() { return base64url(crypto.getRandomValues(new Uint8Array(16))); }
export function integerSetting(env, name, fallback, min = 0, max = 1000000000) {
  const value = Number(env[name] ?? fallback);
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : fallback;
}
export function textField(value, name, min, max) {
  if (typeof value !== 'string') fail(400, 'invalid_input', `${name} must be text.`);
  const result = value.trim();
  if (result.length < min || result.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(result))
    fail(400, 'invalid_input', `${name} must contain ${min}–${max} characters.`);
  return result;
}
export function validateBody(value) { return textField(value, 'Message', 1, 2000); }
export function validateHandle(value) {
  const h = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!/^[a-z0-9_]{3,24}$/.test(h)) fail(400, 'invalid_handle', 'Use 3–24 lowercase letters, numbers, or underscores for your handle.');
  return h;
}
export function validateColor(value) {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) fail(400, 'invalid_color', 'Choose a six-digit hex colour.');
  return value.toLowerCase();
}
export function validateId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) fail(400, 'invalid_id', 'Invalid identifier.');
  return value;
}
export function encodeCursor(row) { return base64url(utf8.encode(JSON.stringify([Number(row.created_at ?? row.createdAt), row.id]))); }
export function decodeCursor(value) {
  try {
    if (typeof value !== 'string' || value.length > 256) throw new Error();
    const tuple = JSON.parse(new TextDecoder().decode(unbase64url(value)));
    if (!Array.isArray(tuple) || tuple.length !== 2 || !Number.isSafeInteger(tuple[0]) || tuple[0] < 0 || !/^[A-Za-z0-9_-]{1,128}$/.test(tuple[1])) throw new Error();
    return { createdAt: tuple[0], id: tuple[1] };
  } catch { fail(400, 'invalid_cursor', 'This history cursor is invalid. Reload the channel.'); }
}
export function profile(row) {
  return { id: row.uid, handle: row.handle, displayName: row.display_name, color: row.color };
}
export function serverView(row) {
  return { id: row.id, name: row.name, icon: row.icon, color: row.color, ownerId: row.owner_id,
    bannerUrl: row.banner_url ?? '', iconAssetId: row.icon_asset_id ?? null, bannerAssetId: row.banner_asset_id ?? null, memberCount: Number(row.member_count ?? 0) };
}
export function channelView(row) {
  return { id: row.id, serverId: row.server_id, name: row.name, description: row.description, kind: row.channel_type || row.kind };
}
export function messageView(row) {
  return {
    id: row.id, channelId: row.channel_id,
    author: { id: row.author_id, handle: row.author_handle, displayName: row.author_name, color: row.author_color },
    body: row.deleted ? '' : row.body, createdAt: Number(row.created_at), editedAt: row.edited_at == null ? null : Number(row.edited_at), deleted: Boolean(row.deleted)
  };
}
export async function jsonBody(request) {
  if (!(request.headers.get('content-type') || '').toLowerCase().includes('application/json')) fail(415, 'json_required', 'Send application/json.');
  if (Number(request.headers.get('content-length') || 0) > 16384) fail(413, 'body_too_large', 'Request is too large.');
  const reader = request.body?.getReader();
  if (!reader) fail(400, 'invalid_json', 'A JSON object is required.');
  const chunks = []; let size = 0;
  for (;;) { const { value, done } = await reader.read(); if (done) break; size += value.length; if (size > 16384) { await reader.cancel(); fail(413, 'body_too_large', 'Request is too large.'); } chunks.push(value); }
  const bytes = new Uint8Array(size); let offset = 0; for (const c of chunks) { bytes.set(c, offset); offset += c.length; }
  try { const data = JSON.parse(new TextDecoder().decode(bytes)); if (!data || Array.isArray(data) || typeof data !== 'object') throw new Error(); return data; }
  catch { fail(400, 'invalid_json', 'A valid JSON object is required.'); }
}
export async function timedFetch(url, options = {}, timeoutMs = 5000) {
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    // Keep the deadline alive while reading the response, not only its headers.
    // Google key/token responses are small; the largest supported chat snapshot
    // is comfortably below this ceiling. A stalled body must also fall back.
    const reader = response.body?.getReader();
    const chunks = []; let size = 0;
    if (reader) for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 512 * 1024) { await reader.cancel(); throw new Error('Upstream response is too large'); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return new Response([204, 205, 304].includes(response.status) ? null : bytes, {
      status: response.status, statusText: response.statusText, headers: response.headers
    });
  } finally { clearTimeout(timer); }
}
