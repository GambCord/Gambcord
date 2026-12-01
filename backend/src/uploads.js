import { fail, randomId, validateId, integerSetting } from './common.js';
import { channelAccess, requireChannelMutation, channelMutation, recheckChannelRead } from './permissions.js';
import { reserveUsage, utcDay } from './quota.js';

export const UPLOAD_MAX_BYTES = 1024 * 1024;
export const UPLOAD_TOTAL_BYTES = 64 * 1024 * 1024;
const PENDING_MS = 3600000;
const ascii = (b, start, end) => String.fromCharCode(...b.subarray(start, end));
const u16 = (b, p) => b[p] * 256 + b[p + 1];
const le16 = (b, p) => b[p] + b[p + 1] * 256;
const le24 = (b, p) => b[p] + b[p + 1] * 256 + b[p + 2] * 65536;
const u32 = (b, p) => (b[p] * 16777216 + b[p + 1] * 65536 + b[p + 2] * 256 + b[p + 3]);
const le32 = (b, p) => (b[p] + b[p + 1] * 256 + b[p + 2] * 65536 + b[p + 3] * 16777216);

// Header/dimension validation, not an image decoder. Only inert raster MIME
// types are served; SVG/HTML and arbitrary binary files are never accepted.
export function inspectImage(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!b.length || b.length > UPLOAD_MAX_BYTES) fail(413, 'image_size', 'Images and GIFs must be 1 MiB or smaller.');
  let mime, width, height;
  if (b.length >= 33 && b[0] === 137 && ascii(b, 1, 8) === 'PNG\r\n\x1a\n' && ascii(b, 12, 16) === 'IHDR' && u32(b, 8) === 13) {
    mime = 'image/png'; width = u32(b, 16); height = u32(b, 20);
  } else if (b.length >= 14 && ['GIF87a', 'GIF89a'].includes(ascii(b, 0, 6))) {
    mime = 'image/gif'; width = le16(b, 6); height = le16(b, 8);
  } else if (b.length >= 12 && b[0] === 255 && b[1] === 216 && b[2] === 255) {
    let p = 2;
    while (p + 3 < b.length) {
      if (b[p++] !== 255) break;
      while (b[p] === 255) p++;
      const marker = b[p++];
      if (marker === 217 || marker === 218) break;
      if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
      const length = u16(b, p);
      if (length < 2 || p + length > b.length) break;
      if ([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker) && length >= 8) {
        mime = 'image/jpeg'; height = u16(b, p + 3); width = u16(b, p + 5); break;
      }
      p += length;
    }
  } else if (b.length >= 25 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP' && le32(b, 4) + 8 === b.length) {
    const type = ascii(b, 12, 16);
    if (type === 'VP8X' && b.length >= 30) { mime = 'image/webp'; width = 1 + le24(b, 24); height = 1 + le24(b, 27); }
    else if (type === 'VP8L' && b[20] === 47) { mime = 'image/webp'; width = 1 + (b[21] | (b[22] & 63) << 8); height = 1 + ((b[22] >> 6) | b[23] << 2 | (b[24] & 15) << 10); }
    else if (type === 'VP8 ' && b.length >= 30 && b[23] === 157 && b[24] === 1 && b[25] === 42) { mime = 'image/webp'; width = le16(b, 26) & 16383; height = le16(b, 28) & 16383; }
  }
  if (!mime) fail(415, 'image_type', 'Choose a PNG, JPEG, WebP, or animated GIF file. Videos must be sent as links.');
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width > 8192 || height > 8192 || width * height > 20000000) fail(413, 'image_dimensions', 'The image is too large. Use at most 8,192 pixels on either side and 20 megapixels.');
  return { mime, width, height };
}
export async function imageBytes(request) {
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > UPLOAD_MAX_BYTES) fail(413, 'image_size', 'Images and GIFs must be 1 MiB or smaller.');
  const reader = request.body?.getReader(); if (!reader) fail(400, 'image_required', 'Choose an image or GIF to upload.');
  const chunks = []; let size = 0;
  for (;;) { const { value, done } = await reader.read(); if (done) break; size += value.byteLength; if (size > UPLOAD_MAX_BYTES) { await reader.cancel(); fail(413, 'image_size', 'Images and GIFs must be 1 MiB or smaller.'); } chunks.push(value); }
  const result = new Uint8Array(size); let p = 0; for (const chunk of chunks) { result.set(chunk, p); p += chunk.length; }
  return result;
}
export function fileName(request, mime) {
  let name = request.headers.get('x-file-name') || '';
  try { name = decodeURIComponent(name); } catch { name = ''; }
  name = name.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 96);
  return name || `image.${mime === 'image/jpeg' ? 'jpg' : mime.split('/')[1]}`;
}
export function uploadView(row) {
  return { kind: 'upload', attachmentId: row.id, mime: row.mime, name: row.name, size: Number(row.size_bytes), width: Number(row.width), height: Number(row.height) };
}
export async function uploadLimit(env, uid, now) {
  const period = utcDay(now), retry = Math.max(1, Math.ceil((Date.parse(period + 'T00:00:00Z') + 86400000 - now) / 1000));
  if (!await reserveUsage(env.DB, 'upload-user-' + uid, period, { requests: 1 }, { requests: 20 }, now)) fail(429, 'upload_daily_limit', 'You can upload 20 chat images, GIFs, or artwork files per UTC day.', retry);
  if (!await reserveUsage(env.DB, 'uploads', period, { requests: 1 }, { requests: 100 }, now)) fail(429, 'upload_app_limit', 'This app has reached its 100-file daily image allowance. Try again after UTC midnight.', retry);
}
export async function cleanupImageStorage(env, now = Date.now()) {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM uploads WHERE id IN (SELECT u.id FROM uploads u WHERE (u.message_id IS NULL AND u.created_at<?) OR EXISTS(SELECT 1 FROM channel_extras e WHERE e.channel_id=u.channel_id AND e.type='group' AND e.archived=1) LIMIT 5)`).bind(now - PENDING_MS),
    env.DB.prepare(`DELETE FROM artwork WHERE id IN (SELECT a.id FROM artwork a WHERE a.created_at<?
      AND NOT EXISTS(SELECT 1 FROM profile_artwork p WHERE p.avatar_id=a.id OR p.banner_id=a.id)
      AND NOT EXISTS(SELECT 1 FROM server_artwork s WHERE s.icon_id=a.id OR s.banner_id=a.id) LIMIT 5)`).bind(now - PENDING_MS)
  ]);
}
export async function createUpload(request, env, user, channelId) {
  const channel = await channelAccess(env, user.uid, channelId);
  if (channel.kind === 'voice') fail(400, 'voice_channel', 'Send images in a text conversation.');
  requireChannelMutation(channel, 'sendMessages'); requireChannelMutation(channel, 'embedLinks');
  const bytes = await imageBytes(request), info = inspectImage(bytes), suppliedType = (request.headers.get('content-type') || '').split(';')[0].toLowerCase();
  if (suppliedType !== info.mime) fail(415, 'image_type_mismatch', 'The file contents do not match its image type.');
  const now = Date.now(); await uploadLimit(env, user.uid, now);
  // Bounded cleanup keeps abandoned uploads from permanently taking space.
  await cleanupImageStorage(env, now);
  const id = randomId(), name = fileName(request, info.mime), cap = integerSetting(env, 'UPLOAD_TOTAL_BYTES', UPLOAD_TOTAL_BYTES, 1048576, UPLOAD_TOTAL_BYTES);
  let result;
  try {
    result = await channelMutation(env, channel, user.uid, guard => [env.DB.prepare(`INSERT INTO uploads(id,channel_id,owner_id,mime,name,size_bytes,width,height,data,created_at)
      SELECT ?,?,?,?,?,?,?,?,?,? WHERE ${guard} AND (SELECT value FROM app_state WHERE key='upload_bytes')+? <= ?
      AND (SELECT value FROM app_state WHERE key='upload_count')<2000 RETURNING id,mime,name,size_bytes,width,height`)
      .bind(id, channelId, user.uid, info.mime, name, bytes.length, info.width, info.height, bytes, now, bytes.length, cap)]);
  } catch (error) { if (/upload_capacity/.test(error.message || '')) fail(507, 'upload_storage_limit', 'Image storage is full. Delete old image messages to make room.'); throw error; }
  const row = result[0].results[0]; if (!row) fail(507, 'upload_storage_limit', 'Image storage is full. Delete old image messages to make room.');
  return { media: uploadView(row), expiresAt: now + PENDING_MS };
}
export const UPLOAD_MESSAGE_GUARD = `(?=0 OR EXISTS(SELECT 1 FROM uploads WHERE id=? AND owner_id=? AND channel_id=? AND (message_id IS NULL OR message_id=?)))`;
export function uploadGuardBindings(uid, channelId, messageId, media) { return [media?.kind === 'upload' ? 1 : 0, media?.kind === 'upload' ? media.attachmentId : '', uid, channelId, messageId]; }
export async function validateMessageUpload(env, uid, channelId, messageId, media) {
  if (media?.kind !== 'upload') return media;
  const row = await env.DB.prepare('SELECT id,owner_id,channel_id,message_id,mime,name,size_bytes,width,height,created_at FROM uploads WHERE id=?').bind(media.attachmentId).first();
  if (!row || row.owner_id !== uid || row.channel_id !== channelId || (row.message_id && row.message_id !== messageId) || (!row.message_id && row.created_at < Date.now() - PENDING_MS)) fail(409, 'upload_unavailable', 'This image is no longer available for this message. Upload it again.');
  return uploadView(row);
}
export function uploadCommitStatements(env, uid, channelId, messageId, media, guard = '1=1') {
  if (media?.kind !== 'upload') return [];
  return [env.DB.prepare(`UPDATE uploads SET message_id=? WHERE id=? AND owner_id=? AND channel_id=? AND (message_id IS NULL OR message_id=?) AND ${guard}
    AND EXISTS(SELECT 1 FROM messages WHERE id=? AND author_id=? AND channel_id=? AND deleted=0)
    AND EXISTS(SELECT 1 FROM message_media WHERE message_id=? AND json_extract(media_json,'$.kind')='upload' AND json_extract(media_json,'$.attachmentId')=?)`)
    .bind(messageId, media.attachmentId, uid, channelId, messageId, messageId, uid, channelId, messageId, media.attachmentId)];
}
export function uploadDeleteStatements(env, messageId, keepAttachmentId = null, guard = '1=1') {
  return [env.DB.prepare(`DELETE FROM uploads WHERE message_id=? AND (? IS NULL OR id!=?) AND ${guard} AND changes()=1`).bind(messageId, keepAttachmentId, keepAttachmentId)];
}
async function readUpload(env, user, id) {
  validateId(id);
  const row = await env.DB.prepare(`SELECT u.id,u.channel_id,u.owner_id,u.message_id,u.mime,u.name,u.size_bytes,u.created_at,m.deleted FROM uploads u LEFT JOIN messages m ON m.id=u.message_id WHERE u.id=?`).bind(id).first();
  if (!row || (row.message_id && row.deleted !== 0) || (!row.message_id && (row.owner_id !== user.uid || row.created_at < Date.now() - PENDING_MS))) fail(404, 'upload_not_found', 'This image is unavailable.');
  const channel = await channelAccess(env, user.uid, row.channel_id);
  const blocked = await env.DB.prepare('SELECT 1 AS blocked FROM user_blocks WHERE blocker_id=? AND blocked_id=?').bind(user.uid, row.owner_id).first();
  if (blocked) fail(404, 'upload_not_found', 'This image is unavailable.');
  const binary = await env.DB.prepare('SELECT data FROM uploads WHERE id=?').bind(id).first('data');
  if (!binary) fail(404, 'upload_not_found', 'This image is unavailable.');
  await recheckChannelRead(env, user.uid, channel);
  // A block made while the binary read was pending must not return the image.
  const fresh=await env.DB.prepare(`SELECT u.id FROM uploads u LEFT JOIN messages m ON m.id=u.message_id WHERE u.id=? AND (u.message_id IS NULL OR m.deleted=0) AND NOT EXISTS(SELECT 1 FROM user_blocks WHERE blocker_id=? AND blocked_id=u.owner_id)`).bind(id,user.uid).first();
  if(!fresh)fail(404,'upload_not_found','This image is unavailable.');
  const bytes = binary instanceof ArrayBuffer ? new Uint8Array(binary) : binary instanceof Uint8Array ? binary : Uint8Array.from(binary);
  return new Response(bytes, { headers: { 'content-type': row.mime, 'content-length': String(bytes.length), 'content-disposition': `inline; filename="image.${row.mime === 'image/jpeg' ? 'jpg' : row.mime.split('/')[1]}"`, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'cross-origin' } });
}
async function deletePendingUpload(env, user, id) {
  validateId(id);
  const row = await env.DB.prepare('SELECT owner_id,message_id FROM uploads WHERE id=?').bind(id).first();
  if (!row) return { ok: true };
  if (row.owner_id !== user.uid) fail(403, 'upload_owner_required', 'You can only remove your own pending uploads.');
  if (row.message_id) fail(409, 'upload_already_sent', 'Delete the image message to remove this uploaded file.');
  await env.DB.prepare('DELETE FROM uploads WHERE id=? AND owner_id=? AND message_id IS NULL').bind(id, user.uid).run();
  return { ok: true };
}
export async function handleUploadRoute(request, env, url, user) {
  let match; const path = url.pathname.replace(/\/$/, '');
  if (request.method === 'POST' && (match = /^\/v1\/channels\/([^/]+)\/uploads$/.exec(path))) return { handled: true, response: await createUpload(request, env, user, match[1]) };
  if ((match = /^\/v1\/uploads\/([^/]+)$/.exec(path))) {
    if (request.method === 'GET') return { handled: true, response: await readUpload(env, user, match[1]) };
    if (request.method === 'DELETE') return { handled: true, response: await deletePendingUpload(env, user, match[1]) };
  }
  return { handled: false };
}
