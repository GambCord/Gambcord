// Tests the actual browser upload module with native Node fetch/stream types and
// small browser API fakes. No browser, Firebase project, or network is involved.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createUploadClient, UPLOAD_MAX_BYTES } from '../web/uploads.js';

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const media = (id = 'saved-image') => ({ kind: 'upload', attachmentId: id, mime: 'image/gif', name: 'animation.gif', size: 12, width: 2, height: 2 });
const json = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const imageResponse = (bytes = new Uint8Array([1, 2, 3]), mime = 'image/png', headers = {}) => new Response(bytes, { headers: { 'Content-Type': mime, ...headers } });
const gifFile = () => new File([new Uint8Array([71, 73, 70, 56, 57, 97, 2, 0, 2, 0, 0, 59])], 'animation.gif', { type: 'image/gif' });

let rt, originals;
beforeEach(() => {
  originals = {
    fetch: globalThis.fetch,
    createImageBitmap: Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap'),
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    createUrl: URL.createObjectURL,
    revokeUrl: URL.revokeObjectURL
  };
  rt = { session: 1, requests: [], tokens: [], clients: [], created: [], revoked: [], urls: new Map(), respond: async () => json({ media: media() }) };
  delete globalThis.createImageBitmap;
  delete globalThis.document;
  globalThis.fetch = async (url, options) => { rt.requests.push({ url, options }); return rt.respond(url, options); };
  URL.createObjectURL = blob => {
    const url = `blob:upload-tests/${rt.created.length + 1}`;
    rt.created.push({ url, size: blob.size, type: blob.type }); rt.urls.set(url, blob); return url;
  };
  URL.revokeObjectURL = url => { rt.revoked.push(url); rt.urls.delete(url); };
});
afterEach(() => {
  for (const client of rt.clients) client.clear();
  globalThis.fetch = originals.fetch;
  for (const key of ['createImageBitmap', 'document']) {
    if (originals[key]) Object.defineProperty(globalThis, key, originals[key]); else delete globalThis[key];
  }
  URL.createObjectURL = originals.createUrl; URL.revokeObjectURL = originals.revokeUrl;
});

function client(options = {}) {
  const value = createUploadClient({
    apiBaseUrl: options.apiBaseUrl ?? 'https://api.gambcord.example/',
    getSession: () => rt.session,
    getToken: async force => {
      rt.tokens.push(force);
      return options.getToken ? options.getToken(force) : `secret-account-${rt.session}-${force ? 'fresh' : 'initial'}`;
    }
  });
  rt.clients.push(value); return value;
}

test('cropped artwork uploads route all four scopes without re-encoding or public token URLs', async () => {
  const upload=client(),file=new File(['cropped pixels'],'my cropped image.webp',{type:'image/webp'});
  rt.respond=async()=>json({artwork:{id:'art-id',mime:'image/webp'}});
  for(const [scope,path] of [
    [{kind:'avatar'},'/v1/profile/artwork/avatar'],
    [{kind:'banner'},'/v1/profile/artwork/banner'],
    [{kind:'icon',serverId:'server/id'},'/v1/servers/server%2Fid/artwork/icon'],
    [{kind:'banner',serverId:'server/id'},'/v1/servers/server%2Fid/artwork/banner']
  ]){
    assert.equal((await upload.uploadArtwork(file,scope)).id,'art-id');
    const {url,options}=rt.requests.at(-1);
    assert.equal(url,'https://api.gambcord.example'+path);assert.equal(options.body,file);
    assert.equal(options.headers['X-File-Name'],'my%20cropped%20image.webp');
    assert.equal(options.headers.Authorization,'Bearer secret-account-1-initial');
    assert.doesNotMatch(url,/secret|token=/i);
  }
});

test('cropped artwork rejects animated files, invalid scopes, and oversized output before network use', async () => {
  const upload=client(),file=new File(['pixels'],'still.png',{type:'image/png'});
  await assert.rejects(upload.uploadArtwork(gifFile(),{kind:'avatar'}),{code:'artwork_type'});
  await assert.rejects(upload.uploadArtwork(file,{kind:'icon'}),{code:'artwork_kind'});
  await assert.rejects(upload.uploadArtwork(file,{kind:'avatar',serverId:'server'}),{code:'artwork_kind'});
  await assert.rejects(upload.uploadArtwork(new File([],'empty.png',{type:'image/png'}),{kind:'avatar'}),{code:'image_size'});
  await assert.rejects(upload.uploadArtwork({type:'image/png',size:UPLOAD_MAX_BYTES+1},{kind:'avatar'}),{code:'image_size'});
  assert.equal(rt.requests.length,0);assert.equal(rt.tokens.length,0);
});

test('chat and artwork IDs have separate authenticated cache entries and targeted cleanup', async () => {
  const upload=client();rt.respond=async(_url,options)=>options.method==='DELETE'?json({ok:true}):imageResponse();
  const chat=await upload.getUrl('same-id'),art=await upload.getArtworkUrl('same-id');
  assert.notEqual(chat,art);assert.equal(await upload.getArtworkUrl('same-id'),art);
  assert.deepEqual(rt.requests.map(r=>new URL(r.url).pathname),['/v1/uploads/same-id','/v1/artwork/same-id']);
  await upload.deletePendingArtwork('same-id');
  assert.equal(rt.requests.at(-1).options.method,'DELETE');assert.equal(rt.requests.at(-1).url,'https://api.gambcord.example/v1/artwork/same-id');
  assert.ok(rt.revoked.includes(art));assert.ok(!rt.revoked.includes(chat));
  assert.equal(await upload.getUrl('same-id'),chat);upload.clear();assert.ok(rt.revoked.includes(chat));
});

test('logout during artwork upload rejects a late saved identifier', async () => {
  const upload=client(),response=deferred();rt.respond=()=>response.promise;
  const pending=assert.rejects(upload.uploadArtwork(new File(['pixels'],'avatar.webp',{type:'image/webp'}),{kind:'avatar'}),{code:'session_changed'});
  await flush();upload.clear();assert.equal(rt.requests[0].options.signal.aborted,true);
  response.resolve(json({artwork:{id:'old-session-art'}}));await pending;
});

test('logout during artwork download prevents private blob URL creation', async () => {
  const upload=client(),response=deferred();rt.respond=()=>response.promise;
  const pending=assert.rejects(upload.getArtworkUrl('old-art'),{code:'session_changed'});
  await flush();rt.session++;response.resolve(imageResponse());await pending;
  assert.equal(rt.created.length,0);
});

test('GIF uploads preserve the original bytes and use only header authentication', async () => {
  const upload = client(), file = gifFile(); let bitmapCalls = 0;
  globalThis.createImageBitmap = () => { bitmapCalls++; throw new Error('A GIF must not be rasterised'); };
  const result = await upload.uploadImage(file, { channelId: 'party/id' });
  assert.deepEqual(result, media()); assert.equal(bitmapCalls, 0); assert.equal(rt.requests.length, 1);
  const { url, options } = rt.requests[0];
  assert.equal(url, 'https://api.gambcord.example/v1/channels/party%2Fid/uploads');
  assert.equal(options.body, file); assert.deepEqual(new Uint8Array(await options.body.arrayBuffer()), new Uint8Array(await file.arrayBuffer()));
  assert.equal(options.headers['Content-Type'], 'image/gif'); assert.equal(options.headers['X-File-Name'], 'animation.gif');
  assert.equal(options.headers.Authorization, 'Bearer secret-account-1-initial');
  assert.equal(options.method, 'POST'); assert.equal(options.credentials, 'omit'); assert.equal(options.cache, 'no-store');
  assert.doesNotMatch(url, /secret|token=|authorization=/i); assert.ok(options.signal instanceof AbortSignal);
});

test('unsupported, empty, and oversized files fail before token retrieval or network use', async () => {
  const upload = client();
  for (const [file, code] of [
    [new File(['video'], 'clip.mp4', { type: 'video/mp4' }), 'image_type'],
    [new File(['<svg/>'], 'vector.svg', { type: 'image/svg+xml' }), 'image_type'],
    [new File([], 'empty.gif', { type: 'image/gif' }), 'image_empty'],
    [{ type: 'image/gif', size: UPLOAD_MAX_BYTES + 1, name: 'large.gif' }, 'image_size'],
    [{ type: 'image/png', size: 20 * 1024 * 1024 + 1, name: 'huge.png' }, 'image_size'],
    [{ type: 'image/png', size: UPLOAD_MAX_BYTES + 1, name: 'resize-unavailable.png' }, 'image_resize_unavailable']
  ]) await assert.rejects(upload.uploadImage(file, { channelId: 'party' }), { code });
  await assert.rejects(upload.uploadImage(gifFile(), {}), { code: 'channel_required' });
  assert.equal(rt.requests.length, 0); assert.equal(rt.tokens.length, 0);
});

test('static image resizing bounds dimensions, uploads the encoded blob, and releases its bitmap', async () => {
  const upload = client(), source = new File([new Uint8Array(UPLOAD_MAX_BYTES + 1)], 'large screenshot.png', { type: 'image/png' });
  let closed = 0; const draws = [], encodings = [];
  globalThis.createImageBitmap = async () => ({ width: 3840, height: 2160, close() { closed++; } });
  globalThis.document = { createElement(tag) {
    assert.equal(tag, 'canvas');
    return { width: 0, height: 0, getContext: () => ({ drawImage: (...args) => draws.push(args) }), toBlob(callback, type, quality) { encodings.push({ width: this.width, height: this.height, type, quality }); callback(new Blob(['encoded pixels'], { type })); } };
  } };
  await upload.uploadImage(source, { channelId: 'screenshots' });
  assert.equal(closed, 1); assert.equal(draws.length, 1); assert.deepEqual([encodings[0].width, encodings[0].height], [1920, 1080]);
  const sent = rt.requests[0].options;
  assert.notEqual(sent.body, source); assert.equal(sent.body.type, 'image/webp'); assert.equal(await sent.body.text(), 'encoded pixels');
  assert.equal(sent.headers['X-File-Name'], 'large%20screenshot.webp');
});

test('a 401 refreshes the token once and retries the same binary body without token URLs', async () => {
  const upload = client(), file = gifFile(); let attempts = 0;
  rt.respond = async () => ++attempts === 1 ? json({ error: { code: 'expired', message: 'Expired token' } }, 401) : json({ media: media('after-refresh') });
  assert.equal((await upload.uploadImage(file, { channelId: 'party' })).attachmentId, 'after-refresh');
  assert.deepEqual(rt.tokens, [false, true]); assert.equal(rt.requests.length, 2);
  assert.equal(rt.requests[0].options.headers.Authorization, 'Bearer secret-account-1-initial');
  assert.equal(rt.requests[1].options.headers.Authorization, 'Bearer secret-account-1-fresh');
  for (const request of rt.requests) { assert.equal(request.options.body, file); assert.doesNotMatch(request.url, /secret/); }
});

test('a second 401 stops retrying and server rate errors retain Retry-After', async () => {
  const upload = client(); rt.respond = async () => json({ error: { code: 'unauthorized', message: 'Sign in again' } }, 401);
  await assert.rejects(upload.getUrl('protected'), { code: 'unauthorized', status: 401 });
  assert.equal(rt.requests.length, 2); assert.deepEqual(rt.tokens, [false, true]);
  rt.respond = async () => json({ error: { code: 'upload_rate', message: 'Wait before uploading' } }, 429, { 'Retry-After': '90' });
  await assert.rejects(upload.uploadImage(gifFile(), { channelId: 'party' }), { code: 'upload_rate', status: 429, retryAfter: 90 });
});

test('clear during upload aborts its request and rejects a late successful response', async () => {
  const upload = client(), response = deferred(); rt.respond = () => response.promise;
  const pending = assert.rejects(upload.uploadImage(gifFile(), { channelId: 'party' }), { code: 'session_changed' });
  await flush(); assert.equal(rt.requests.length, 1);
  upload.clear(); assert.equal(rt.requests[0].options.signal.aborted, true);
  response.resolve(json({ media: media('too-late') })); await pending;
  assert.equal(rt.created.length, 0);
});

test('session change during upload cannot return media from the previous account', async () => {
  const upload = client(), response = deferred(); rt.respond = () => response.promise;
  const pending = assert.rejects(upload.uploadImage(gifFile(), { channelId: 'party' }), { code: 'session_changed' });
  await flush(); rt.session++;
  response.resolve(json({ media: media('old-account') })); await pending;
  assert.equal(rt.requests.length, 1); assert.equal(rt.created.length, 0);
});

test('clear during image decoding prevents a later upload and closes the decoded bitmap', async () => {
  const upload = client(), decoded = deferred(); let closed = 0;
  globalThis.createImageBitmap = () => decoded.promise;
  const pending = assert.rejects(upload.uploadImage(new File(['pixels'], 'image.png', { type: 'image/png' }), { channelId: 'party' }), { code: 'session_changed' });
  upload.clear(); decoded.resolve({ width: 100, height: 100, close() { closed++; } });
  await pending; assert.equal(closed, 1); assert.equal(rt.requests.length, 0); assert.equal(rt.tokens.length, 0);
});

test('session changes during token refresh cannot start a second authenticated request', async () => {
  const refreshed = deferred(), upload = client({ getToken: force => force ? refreshed.promise : 'old-token' });
  rt.respond = async () => json({ error: { code: 'expired' } }, 401);
  const pending = assert.rejects(upload.getUrl('protected'), { code: 'session_changed' });
  await flush(); assert.deepEqual(rt.tokens, [false, true]); rt.session++; refreshed.resolve('new-token');
  await pending; assert.equal(rt.requests.length, 1); assert.equal(rt.created.length, 0);
});

test('clear during download aborts and rejects a late body without creating a blob URL', async () => {
  const upload = client(), response = deferred(); rt.respond = () => response.promise;
  const pending = assert.rejects(upload.getUrl('private-image'), { code: 'session_changed' });
  await flush(); upload.clear(); assert.equal(rt.requests[0].options.signal.aborted, true);
  response.resolve(imageResponse()); await pending; assert.equal(rt.created.length, 0);
});

test('session change while reading a download stream cannot expose a completed URL', async () => {
  const upload = client(); let controller;
  const stream = new ReadableStream({ start(value) { controller = value; } });
  rt.respond = async () => imageResponse(stream);
  const pending = assert.rejects(upload.getUrl('streaming-image'), { code: 'session_changed' });
  await flush(); rt.session++; controller.enqueue(new Uint8Array([1, 2, 3])); controller.close();
  await pending; assert.equal(rt.created.length, 0);
});

test('a cached private URL is revoked and refetched when getSession changes without clear', async () => {
  const upload = client(); rt.respond = async () => imageResponse();
  const oldUrl = await upload.getUrl('account-image'); rt.session++;
  const newUrl = await upload.getUrl('account-image');
  assert.notEqual(oldUrl, newUrl); assert.ok(rt.revoked.includes(oldUrl)); assert.equal(rt.requests.length, 2);
  assert.equal(rt.requests[1].options.headers.Authorization, 'Bearer secret-account-2-initial');
  assert.equal(rt.urls.has(oldUrl), false); assert.equal(rt.urls.has(newUrl), true);
});

test('download retries deduplicate in flight and reuse the completed private blob URL', async () => {
  const upload = client(), response = deferred(); rt.respond = () => response.promise;
  const first = upload.getUrl('same-image'), second = upload.getUrl('same-image'); await flush();
  assert.equal(rt.requests.length, 1); response.resolve(imageResponse(new Uint8Array([9, 8, 7]), 'image/gif'));
  const [a, b] = await Promise.all([first, second]); assert.equal(a, b); assert.equal(rt.created.length, 1);
  assert.equal(await upload.getUrl('same-image'), a); assert.equal(rt.requests.length, 1);
  assert.equal(rt.urls.get(a).type, 'image/gif'); assert.deepEqual(new Uint8Array(await rt.urls.get(a).arrayBuffer()), new Uint8Array([9, 8, 7]));
  assert.equal(rt.requests[0].options.headers.Authorization, 'Bearer secret-account-1-initial'); assert.doesNotMatch(rt.requests[0].url, /secret/);
  upload.clear(); assert.equal(rt.urls.size, 0); assert.deepEqual(rt.revoked, [a]);
});

test('a failed download is evicted so a user retry can succeed', async () => {
  const upload = client(); let attempts = 0;
  rt.respond = async () => ++attempts === 1 ? json({ error: { code: 'temporary_image', message: 'Try again' } }, 503) : imageResponse();
  await assert.rejects(upload.getUrl('retry-image'), { code: 'temporary_image', status: 503 });
  assert.match(await upload.getUrl('retry-image'), /^blob:/); assert.equal(rt.requests.length, 2); assert.equal(rt.created.length, 1);
});

test('an old rejected request cannot remove a replacement cache entry after clear', async () => {
  const upload = client(), oldResponse = deferred(); let attempts = 0;
  rt.respond = () => ++attempts === 1 ? oldResponse.promise : Promise.resolve(imageResponse());
  const old = assert.rejects(upload.getUrl('reused-id'), { code: 'session_changed' }); await flush();
  upload.clear(); const fresh = await upload.getUrl('reused-id');
  oldResponse.resolve(imageResponse()); await old;
  assert.equal(await upload.getUrl('reused-id'), fresh); assert.equal(rt.requests.length, 2); assert.equal(rt.urls.has(fresh), true);
});

test('downloads reject unsupported MIME and declared or streamed bodies above 1 MiB', async () => {
  const upload = client();
  rt.respond = async () => imageResponse(new Uint8Array([1]), 'text/html');
  await assert.rejects(upload.getUrl('html-file'), { code: 'image_invalid' });
  rt.respond = async () => imageResponse(new Uint8Array([1]), 'image/png', { 'Content-Length': String(UPLOAD_MAX_BYTES + 1) });
  await assert.rejects(upload.getUrl('declared-too-large'), { code: 'image_invalid' });
  let cancelled = 0;
  rt.respond = async () => imageResponse(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(UPLOAD_MAX_BYTES)); controller.enqueue(new Uint8Array([1])); },
    cancel() { cancelled++; }
  }));
  await assert.rejects(upload.getUrl('stream-too-large'), { code: 'image_size' });
  assert.equal(cancelled, 1); assert.equal(rt.created.length, 0);
  rt.respond = async () => imageResponse(new Uint8Array(UPLOAD_MAX_BYTES));
  assert.match(await upload.getUrl('at-limit'), /^blob:/); assert.equal(rt.created.at(-1).size, UPLOAD_MAX_BYTES);
});

test('image responses without a body or with an empty stream never produce a blob URL', async () => {
  const upload = client();
  rt.respond = async () => new Response(null, { status: 204, headers: { 'Content-Type': 'image/png' } });
  await assert.rejects(upload.getUrl('missing-body'), { code: 'image_invalid' });
  rt.respond = async () => imageResponse(new ReadableStream({ start(controller) { controller.close(); } }));
  await assert.rejects(upload.getUrl('empty-stream'), { code: 'image_invalid' });
  assert.equal(rt.requests.length, 2); assert.equal(rt.created.length, 0); assert.equal(rt.urls.size, 0);
});

test('the image cache enforces a 128-entry limit and retains recently used entries', async () => {
  const upload = client(); rt.respond = async () => imageResponse(new Uint8Array([1]));
  const urls = []; for (let i = 0; i < 128; i++) urls.push(await upload.getUrl(`image-${i}`));
  assert.equal(await upload.getUrl('image-0'), urls[0]);
  await upload.getUrl('image-128');
  assert.equal(rt.urls.size, 128); assert.deepEqual(rt.revoked, [urls[1]]); assert.equal(rt.urls.has(urls[0]), true);
  upload.clear(); assert.equal(rt.urls.size, 0); assert.equal(new Set(rt.revoked).size, 129);
});

test('the cache caps retained image bytes at 32 MiB even below its entry limit', async () => {
  const upload = client(), bytes = new Uint8Array(UPLOAD_MAX_BYTES); rt.respond = async () => imageResponse(bytes);
  let first; for (let i = 0; i < 33; i++) { const url = await upload.getUrl(`large-image-${i}`); if (!i) first = url; }
  assert.equal(rt.urls.size, 32); assert.equal([...rt.urls.values()].reduce((sum, blob) => sum + blob.size, 0), 32 * 1024 * 1024);
  assert.ok(rt.revoked.includes(first)); assert.equal(rt.urls.has(first), false);
});

test('at most 32 unique downloads run concurrently while duplicate requests remain shared', async () => {
  const upload = client(), responses = [];
  rt.respond = () => { const response = deferred(); responses.push(response); return response.promise; };
  const pending = []; for (let i = 0; i < 32; i++) pending.push(upload.getUrl(`pending-${i}`));
  const duplicate = upload.getUrl('pending-0'); await flush(); assert.equal(rt.requests.length, 32);
  await assert.rejects(upload.getUrl('one-too-many'), { code: 'upload_busy', status: 429, retryAfter: 5 });
  for (const response of responses) response.resolve(imageResponse());
  const values = await Promise.all(pending); assert.equal(await duplicate, values[0]); assert.equal(rt.created.length, 32);
});

test('deleting a pending upload revokes its cached URL and uses an authenticated DELETE', async () => {
  const upload = client(); rt.respond = async (url, options) => options.method === 'DELETE' ? json({ ok: true }) : imageResponse();
  const url = await upload.getUrl('unused-image'); assert.deepEqual(await upload.deletePending('unused-image'), { ok: true });
  assert.ok(rt.revoked.includes(url)); assert.equal(rt.urls.has(url), false);
  const request = rt.requests.at(-1); assert.equal(request.options.method, 'DELETE'); assert.equal(request.options.headers.Authorization, 'Bearer secret-account-1-initial');
  assert.equal(request.url, 'https://api.gambcord.example/v1/uploads/unused-image'); assert.doesNotMatch(request.url, /secret/);
});

test('invalid image IDs and an unconfigured backend fail before sending requests', async () => {
  const upload = client();
  for (const id of ['../private', 'image?token=secret', '', 'x'.repeat(129)]) await assert.rejects(upload.getUrl(id), { code: 'invalid_upload' });
  await assert.rejects(client({ apiBaseUrl: '' }).uploadImage(gifFile(), { channelId: 'party' }), { code: 'setup_required' });
  assert.equal(rt.requests.length, 0); assert.equal(rt.tokens.length, 0);
});
