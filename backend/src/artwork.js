import { fail, randomId, validateId, integerSetting } from './common.js';
import { serverContext, recheckServerRead, requireNotTimedOut, requirePermission, serverMutation } from './permissions.js';
import { inspectImage, imageBytes, fileName, uploadLimit, cleanupImageStorage, UPLOAD_TOTAL_BYTES } from './uploads.js';

const PENDING_MS = 3600000;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TYPES = new Set(['image/png','image/jpeg','image/webp']);
const referenced = alias => `(EXISTS(SELECT 1 FROM profile_artwork p WHERE p.avatar_id=${alias}.id OR p.banner_id=${alias}.id) OR EXISTS(SELECT 1 FROM server_artwork s WHERE s.icon_id=${alias}.id OR s.banner_id=${alias}.id))`;
export const artworkView = row => ({ id: row.id, mime: row.mime, name: row.name, size: Number(row.size_bytes), width: Number(row.width), height: Number(row.height) });

export function artworkGuard(uid, serverId, kind, id, now = Date.now()) {
  return {
    sql: `(? IS NULL OR EXISTS(SELECT 1 FROM artwork WHERE id=? AND kind=? AND server_id IS ?
      AND ((committed=1 AND (? IS NOT NULL OR owner_id=?)) OR (committed=0 AND owner_id=? AND created_at>=?))))`,
    values: [id, id, kind, serverId, serverId, uid, uid, now-PENDING_MS]
  };
}
export async function validateArtwork(env, uid, serverId, kind, id) {
  if (id === null) return null;
  if (typeof id !== 'string' || !ID.test(id)) fail(400, 'invalid_artwork', 'Choose an uploaded image or remove the existing image.');
  const condition = artworkGuard(uid, serverId, kind, id);
  const found = await env.DB.prepare(`SELECT id FROM artwork WHERE id=? AND ${condition.sql}`).bind(id, ...condition.values).first();
  if (!found) fail(409, 'artwork_unavailable', 'This image is no longer available for this profile or server. Upload it again.');
  return id;
}
export async function artworkChoices(env, uid, body, serverId = null) {
  const previous = serverId
    ? await env.DB.prepare('SELECT icon_id AS first_id,banner_id FROM server_artwork WHERE server_id=?').bind(serverId).first()
    : await env.DB.prepare('SELECT avatar_id AS first_id,banner_id FROM profile_artwork WHERE uid=?').bind(uid).first();
  const firstField = serverId ? 'iconAssetId' : 'avatarAssetId';
  const firstKind = serverId ? 'server-icon' : 'profile-avatar', bannerKind = serverId ? 'server-banner' : 'profile-banner';
  // Old clients can still choose a hosted URL. An explicit URL update removes
  // the uploaded image only when no asset choice was supplied in the request.
  const firstId = body[firstField] === undefined ? (!serverId && body.avatarUrl !== undefined ? null : previous?.first_id ?? null) : body[firstField];
  const bannerId = body.bannerAssetId === undefined ? (body.bannerUrl !== undefined ? null : previous?.banner_id ?? null) : body.bannerAssetId;
  await Promise.all([validateArtwork(env, uid, serverId, firstKind, firstId), validateArtwork(env, uid, serverId, bannerKind, bannerId)]);
  const first = artworkGuard(uid, serverId, firstKind, firstId), banner = artworkGuard(uid, serverId, bannerKind, bannerId);
  return { firstId, bannerId, condition: `(${first.sql}) AND (${banner.sql})`, values: [...first.values,...banner.values] };
}
export function finishArtworkStatements(env, uid, serverId, choice, guard) {
  return [
    env.DB.prepare(`UPDATE artwork SET committed=1 WHERE id IN (?,?) AND ${guard}`).bind(choice.firstId, choice.bannerId),
    // Bounded cleanup also handles competing successful saves without leaking
    // the losing committed crop. Referenced current artwork is never deleted.
    env.DB.prepare(`DELETE FROM artwork WHERE id IN (SELECT a.id FROM artwork a WHERE a.server_id IS ? AND (? IS NOT NULL OR a.owner_id=?)
      AND a.committed=1 AND NOT ${referenced('a')} LIMIT 4) AND ${guard}`).bind(serverId, serverId, uid)
  ];
}
async function createArtwork(request, env, user, kind, serverId = null) {
  let context;
  if (serverId) { context = await serverContext(env,user.uid,serverId); requireNotTimedOut(context); requirePermission(context,'manageServer'); }
  const bytes=await imageBytes(request), info=inspectImage(bytes), supplied=(request.headers.get('content-type')||'').split(';')[0].toLowerCase();
  if (!TYPES.has(info.mime)) fail(415,'artwork_type','Use a still PNG, JPEG, or WebP for cropped profile and server artwork. Animated GIFs are supported in chat.');
  if (supplied!==info.mime) fail(415,'image_type_mismatch','The file contents do not match its image type.');
  const now=Date.now(); await uploadLimit(env,user.uid,now); await cleanupImageStorage(env,now);
  const id=randomId(),name=fileName(request,info.mime),cap=integerSetting(env,'UPLOAD_TOTAL_BYTES',UPLOAD_TOTAL_BYTES,1048576,UPLOAD_TOTAL_BYTES);
  const statement = (guard, extra = []) => env.DB.prepare(`INSERT INTO artwork(id,owner_id,server_id,kind,mime,name,size_bytes,width,height,data,created_at)
    SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE ${guard}
    AND (SELECT value FROM app_state WHERE key='upload_bytes')+?<=? AND (SELECT value FROM app_state WHERE key='upload_count')<2000
    RETURNING id,mime,name,size_bytes,width,height`).bind(id,user.uid,serverId,kind,info.mime,name,bytes.length,info.width,info.height,bytes,now,...extra,bytes.length,cap);
  let row;
  try {
    if(context) row=(await serverMutation(env,context,guard=>[statement(guard)]))[0].results[0];
    else row=(await statement('EXISTS(SELECT 1 FROM users WHERE uid=? AND disabled=0)',[user.uid]).run()).results[0];
  } catch(error) { if(/upload_capacity/.test(error.message||''))fail(507,'upload_storage_limit','Image storage is full. Remove unused artwork or old image messages to make room.'); throw error; }
  if(!row)fail(507,'upload_storage_limit','Image storage is full. Remove unused artwork or old image messages to make room.');
  return {artwork:artworkView(row),expiresAt:now+PENDING_MS};
}
async function readArtwork(env,user,id) {
  validateId(id);
  const row=await env.DB.prepare('SELECT id,owner_id,server_id,mime,committed,created_at FROM artwork WHERE id=?').bind(id).first();
  if(!row || (!row.committed && (row.owner_id!==user.uid || row.created_at<Date.now()-PENDING_MS)))fail(404,'artwork_unavailable','This image is unavailable.');
  let context;
  if(row.server_id)context=await serverContext(env,user.uid,row.server_id);
  const binary=await env.DB.prepare('SELECT data FROM artwork WHERE id=?').bind(id).first('data');
  if(!binary)fail(404,'artwork_unavailable','This image is unavailable.');
  if(context)await recheckServerRead(env,context);
  // Do not return an image removed/replaced while its bytes were being read.
  const fresh=await env.DB.prepare(`SELECT a.id FROM artwork a JOIN users u ON u.uid=a.owner_id WHERE a.id=? AND u.disabled=0
    AND ((a.committed=0 AND a.owner_id=? AND a.created_at>=?) OR (a.committed=1 AND ${referenced('a')}))`).bind(id,user.uid,Date.now()-PENDING_MS).first();
  if(!fresh)fail(404,'artwork_unavailable','This image is unavailable.');
  const bytes=binary instanceof ArrayBuffer?new Uint8Array(binary):binary instanceof Uint8Array?binary:Uint8Array.from(binary);
  return new Response(bytes,{headers:{'content-type':row.mime,'content-length':String(bytes.length),'cache-control':'private, no-store','x-content-type-options':'nosniff','content-disposition':`inline; filename="artwork.${row.mime==='image/jpeg'?'jpg':row.mime.split('/')[1]}"`,'cross-origin-resource-policy':'cross-origin'}});
}
async function deleteArtwork(env,user,id) {
  validateId(id);
  const row=await env.DB.prepare('SELECT owner_id,committed FROM artwork WHERE id=?').bind(id).first();
  if(!row)return{ok:true};
  if(row.owner_id!==user.uid)fail(403,'artwork_owner_required','Only the uploader can discard this pending image.');
  if(row.committed)fail(409,'artwork_already_saved','Remove this image through profile or server settings.');
  await env.DB.prepare('DELETE FROM artwork WHERE id=? AND owner_id=? AND committed=0').bind(id,user.uid).run();
  return{ok:true};
}
export async function handleArtworkRoute(request,env,url,user) {
  const path=url.pathname.replace(/\/$/,''); let match;
  if(request.method==='POST' && (match=/^\/v1\/profile\/artwork\/(avatar|banner)$/.exec(path)))return{handled:true,response:await createArtwork(request,env,user,'profile-'+match[1])};
  if(request.method==='POST' && (match=/^\/v1\/servers\/([^/]+)\/artwork\/(icon|banner)$/.exec(path)))return{handled:true,response:await createArtwork(request,env,user,'server-'+match[2],match[1])};
  if((match=/^\/v1\/artwork\/([^/]+)$/.exec(path))){
    if(request.method==='GET')return{handled:true,response:await readArtwork(env,user,match[1])};
    if(request.method==='DELETE')return{handled:true,response:await deleteArtwork(env,user,match[1])};
  }
  return{handled:false};
}
