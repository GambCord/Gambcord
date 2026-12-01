export const UPLOAD_MAX_BYTES = 1024 * 1024;
const TYPES = new Set(['image/png','image/jpeg','image/webp','image/gif']);
const error = (message, code='upload_error', status=0, retryAfter=0) => Object.assign(new Error(message), {code,status,retryAfter});

async function prepareImage(file) {
  if (!file || !TYPES.has(file.type)) throw error('Choose a PNG, JPEG, WebP, or animated GIF. Videos must be sent as links.','image_type');
  if (!file.size) throw error('This file is empty.','image_empty');
  if (file.type==='image/gif') {
    if (file.size>UPLOAD_MAX_BYTES) throw error('Animated GIFs must be 1 MiB or smaller. Choose a smaller GIF; GambCord preserves its animation.','image_size');
    return {blob:file,name:file.name||'image.gif'};
  }
  if (file.size>20*1024*1024) throw error('Choose a source image smaller than 20 MiB.','image_size');
  if (typeof createImageBitmap!=='function') {
    if(file.size>UPLOAD_MAX_BYTES)throw error('This browser cannot resize the image. Choose an image under 1 MiB.','image_resize_unavailable');
    return {blob:file,name:file.name||'image'};
  }
  let bitmap;
  try { bitmap=await createImageBitmap(file); } catch { throw error('This image could not be opened. Choose another PNG, JPEG, or WebP.','image_invalid'); }
  try {
    if (file.size<=UPLOAD_MAX_BYTES && Math.max(bitmap.width,bitmap.height)<=1920) return {blob:file,name:file.name||'image'};
    let scale=Math.min(1,1920/Math.max(bitmap.width,bitmap.height));
    const canvas=document.createElement('canvas');
    for(let attempt=0;attempt<5;attempt++) {
      canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
      const context=canvas.getContext('2d');if(!context)throw error('The browser could not resize this image.','image_resize_unavailable');
      context.drawImage(bitmap,0,0,canvas.width,canvas.height);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/webp',Math.max(.55,.86-attempt*.07)));
      if(blob && TYPES.has(blob.type) && blob.size<=UPLOAD_MAX_BYTES) {
        const extension=blob.type==='image/png'?'png':blob.type==='image/jpeg'?'jpg':'webp';
        return {blob,name:(file.name||'image').replace(/\.[^.]*$/,'').slice(0,80)+'.'+extension};
      }
      scale*=.78;
    }
    throw error('The image could not be reduced below 1 MiB. Try a smaller image.','image_size');
  } finally {bitmap.close?.();}
}

// Session-bound binary transport. Bearer tokens stay in request headers, and
// private image bytes are never placed in a public URL or shared cache.
export function createUploadClient({apiBaseUrl,getToken,getSession}) {
  const base=String(apiBaseUrl||'').replace(/\/+$/,'');
  const active=new Set(),cache=new Map();let generation=0,cacheBytes=0,boundSession=getSession();
  function reset(){generation++;for(const controller of active)controller.abort();active.clear();for(const entry of cache.values())if(entry.url)URL.revokeObjectURL(entry.url);cache.clear();cacheBytes=0;boundSession=getSession();}
  function ensureSession(){if(getSession()!==boundSession)reset();}
  const same=(session,gen)=>getSession()===session&&generation===gen;
  async function request(path,{method='GET',body,headers={}}={}) {
    ensureSession();
    if(!base)throw error('Configure the GambCord backend before uploading files.','setup_required');
    const session=getSession(),gen=generation,controller=new AbortController();active.add(controller);
    const timeout=setTimeout(()=>controller.abort(),30000);
    try {
      let token=await getToken(false);if(!same(session,gen))throw error('Your account session changed.','session_changed');
      const options=()=>({method,body,headers:{Authorization:`Bearer ${token}`,...headers},signal:controller.signal,cache:'no-store',credentials:'omit'});
      let response=await fetch(base+path,options());
      if(response.status===401&&same(session,gen)){token=await getToken(true);if(!same(session,gen))throw error('Your account session changed.','session_changed');response=await fetch(base+path,options());}
      if(!same(session,gen))throw error('Your account session changed.','session_changed');
      if(!response.ok){let data={};try{data=await response.json();}catch{}throw error(data.error?.message||'The image request failed.',data.error?.code||'upload_error',response.status,Number(data.error?.retryAfter||response.headers.get('Retry-After')||0));}
      if(method==='GET'){
        const mime=(response.headers.get('content-type')||'').split(';')[0];
        if(!TYPES.has(mime)||Number(response.headers.get('content-length')||0)>UPLOAD_MAX_BYTES)throw error('The server returned an unsupported image.','image_invalid');
        const reader=response.body?.getReader();const chunks=[];let size=0;
        if(!reader)throw error('The server returned an empty image.','image_invalid');
        if(reader)for(;;){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>UPLOAD_MAX_BYTES){await reader.cancel();throw error('The server image exceeds the upload limit.','image_size');}chunks.push(value);}
        if(!size)throw error('The server returned an empty image.','image_invalid');
        if(!same(session,gen))throw error('Your account session changed.','session_changed');
        return new Blob(chunks,{type:mime});
      }
      const result=await response.json();if(!same(session,gen))throw error('Your account session changed.','session_changed');return result;
    } catch(e){if(e.name==='AbortError')throw error('The image request stopped or timed out. Try again when connected.','upload_timeout');throw e;}
    finally{clearTimeout(timeout);active.delete(controller);}
  }
  async function loadUrl(kind,id) {
      ensureSession();
      if(typeof id!=='string'||!/^[-a-zA-Z0-9_]{1,128}$/.test(id))throw error('Invalid image identifier.','invalid_upload');
      const key=kind+':'+id;
      const old=cache.get(key);if(old){cache.delete(key);cache.set(key,old);return old.promise;}
      if([...cache.values()].filter(value=>!value.url).length>=32)throw error('Images are still loading. Try this image again in a moment.','upload_busy',429,5);
      const session=getSession(),gen=generation,entry={url:null,promise:null,size:0};
      entry.promise=request(`/v1/${kind}/${encodeURIComponent(id)}`).then(blob=>{
        if(!same(session,gen)||cache.get(key)!==entry)throw error('The image view changed.','session_changed');
        entry.url=URL.createObjectURL(blob);entry.size=blob.size;cacheBytes+=blob.size;cache.delete(key);cache.set(key,entry);
        while(cache.size>128||cacheBytes>32*1024*1024){const old=[...cache.entries()].find(([oldKey,value])=>oldKey!==key&&value.url);if(!old)break;cache.delete(old[0]);cacheBytes-=old[1].size;URL.revokeObjectURL(old[1].url);}
        return entry.url;
      }).catch(e=>{if(cache.get(key)===entry)cache.delete(key);throw e;});
      cache.set(key,entry);
      return entry.promise;
    }
  async function deleteUnused(kind,id){const result=await request(`/v1/${kind}/${encodeURIComponent(id)}`,{method:'DELETE'});const key=kind+':'+id,entry=cache.get(key);if(entry?.url){URL.revokeObjectURL(entry.url);cacheBytes-=entry.size;}cache.delete(key);return result;}
  return {
    async uploadImage(file,{channelId}={}) {
      ensureSession();
      if(!channelId)throw error('Choose a text conversation first.','channel_required');
      const session=getSession(),gen=generation,prepared=await prepareImage(file);
      if(!same(session,gen))throw error('Your account session changed.','session_changed');
      const result=await request(`/v1/channels/${encodeURIComponent(channelId)}/uploads`,{method:'POST',body:prepared.blob,headers:{'Content-Type':prepared.blob.type,'X-File-Name':encodeURIComponent(prepared.name)}});
      return result.media;
    },
    async uploadArtwork(file,{kind,serverId}={}) {
      ensureSession();
      if(!file||!['image/png','image/jpeg','image/webp'].includes(file.type))throw error('Choose a still PNG, JPEG, or WebP for cropped artwork.','artwork_type');
      if(!file.size||file.size>UPLOAD_MAX_BYTES)throw error('The cropped image must be between 1 byte and 1 MiB.','image_size');
      if(!(serverId?['icon','banner']:['avatar','banner']).includes(kind))throw error('Choose a profile avatar/banner or server icon/banner.','artwork_kind');
      const path=serverId?`/v1/servers/${encodeURIComponent(serverId)}/artwork/${kind}`:`/v1/profile/artwork/${kind}`;
      const result=await request(path,{method:'POST',body:file,headers:{'Content-Type':file.type,'X-File-Name':encodeURIComponent(file.name||'artwork.webp')}});
      return result.artwork;
    },
    getUrl(id){return loadUrl('uploads',id);},
    getArtworkUrl(id){return loadUrl('artwork',id);},
    deletePending(id){return deleteUnused('uploads',id);},
    deletePendingArtwork(id){return deleteUnused('artwork',id);},
    clear(){reset();}
  };
}
