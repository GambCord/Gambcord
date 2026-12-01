// Local-only cropping: source bytes never leave the browser until the caller
// uploads the returned file. Fixed aspect ratios match the profile/server UI.
export const CROP_SPECS=Object.freeze({
  avatar:Object.freeze({width:512,height:512,label:'avatar'}),
  profileBanner:Object.freeze({width:1200,height:400,label:'profile banner'}),
  serverBanner:Object.freeze({width:1280,height:720,label:'server banner'})
});
export const CROP_MAX_SOURCE_BYTES=20*1024*1024;
export const CROP_MAX_OUTPUT_BYTES=1024*1024;
const TYPES=new Set(['image/png','image/jpeg','image/webp']);
let generation=0,activeDismiss=null;
export function cancelActiveCrop(){generation++;activeDismiss?.();}
const cropError=(message,code='crop_error')=>Object.assign(new Error(message),{code});
const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
const finite=(value,fallback)=>Number.isFinite(Number(value))?Number(value):fallback;
export function getCropRect(imageWidth,imageHeight,aspect,zoom=1,panX=.5,panY=.5){
  if(!Number.isFinite(imageWidth)||!Number.isFinite(imageHeight)||!Number.isFinite(aspect)||imageWidth<=0||imageHeight<=0||aspect<=0)throw cropError('This image has invalid dimensions.','crop_dimensions');
  const z=clamp(finite(zoom,1),1,4),baseWidth=Math.min(imageWidth,imageHeight*aspect),width=baseWidth/z,height=width/aspect;
  return{x:(imageWidth-width)*clamp(finite(panX,.5),0,1),y:(imageHeight-height)*clamp(finite(panY,.5),0,1),width,height};
}
function specFor(kind){const spec=Object.hasOwn(CROP_SPECS,kind)?CROP_SPECS[kind]:null;if(!spec)throw cropError('Choose an avatar, profile banner, or server banner crop.','crop_kind');return spec;}
function validateFile(file){
  if(file?.type==='image/gif')throw cropError('Avatar and banner crops are still images. Choose a PNG, JPEG, or WebP; animated GIFs can still be sent in chat.','crop_gif_unsupported');
  if(!file||!TYPES.has(file.type))throw cropError('Choose a PNG, JPEG, or WebP image to crop.','crop_type');
  if(!file.size||file.size>CROP_MAX_SOURCE_BYTES)throw cropError('Choose an image between 1 byte and 20 MiB.','crop_source_size');
}
async function decodeImage(file,doc){
  const view=doc.defaultView||globalThis,bitmapFactory=view.createImageBitmap?.bind(view)||globalThis.createImageBitmap?.bind(globalThis);
  if(bitmapFactory){let bitmap;try{bitmap=await bitmapFactory(file,{imageOrientation:'from-image'});}catch{throw cropError('This image could not be opened. Try another PNG, JPEG, or WebP.','crop_decode');}
    if(!bitmap.width||!bitmap.height||bitmap.width*bitmap.height>60000000){bitmap.close?.();throw cropError('Choose a photo smaller than 60 megapixels.','crop_dimensions');}
    return{image:bitmap,width:bitmap.width,height:bitmap.height,close:()=>bitmap.close?.()};}
  const URLApi=view.URL?.createObjectURL?view.URL:globalThis.URL,ImageClass=view.Image||globalThis.Image;
  if(!URLApi?.createObjectURL||!ImageClass)throw cropError('This browser cannot open images for cropping. Try a current browser.','crop_unsupported');
  const url=URLApi.createObjectURL(file),image=new ImageClass();
  try{await new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=()=>reject(cropError('This image could not be opened.','crop_decode'));image.src=url;});
    const width=image.naturalWidth||image.width,height=image.naturalHeight||image.height;
    if(!width||!height||width*height>60000000)throw cropError('Choose a photo smaller than 60 megapixels.','crop_dimensions');
    return{image,width,height,close:()=>{image.onload=null;image.onerror=null;image.src='';URLApi.revokeObjectURL(url);}};
  }catch(error){image.onload=null;image.onerror=null;image.src='';URLApi.revokeObjectURL(url);throw error;}
}
function toBlob(canvas,type,quality){return new Promise((resolve,reject)=>{try{canvas.toBlob(blob=>blob?resolve(blob):reject(cropError('The browser could not save this crop.','crop_encode')),type,quality);}catch{reject(cropError('The browser could not save this crop.','crop_encode'));}});}
export async function exportCrop(image,rect,{kind='avatar',document:doc=globalThis.document}={}){
  const spec=specFor(kind),width=image.width||image.naturalWidth,height=image.height||image.naturalHeight;
  if(!doc?.createElement||!width||!height||![rect?.x,rect?.y,rect?.width,rect?.height].every(Number.isFinite)||rect.x<0||rect.y<0||rect.width<=0||rect.height<=0||rect.x+rect.width>width+.01||rect.y+rect.height>height+.01)throw cropError('The crop is outside this image.','crop_dimensions');
  const canvas=doc.createElement('canvas');canvas.width=spec.width;canvas.height=spec.height;
  const context=canvas.getContext('2d');if(!context)throw cropError('This browser cannot crop images. Try a current browser.','crop_unsupported');
  context.imageSmoothingEnabled=true;context.imageSmoothingQuality='high';
  const render=opaque=>{context.clearRect(0,0,canvas.width,canvas.height);if(opaque){context.fillStyle='#101a2b';context.fillRect(0,0,canvas.width,canvas.height);}context.drawImage(image,rect.x,rect.y,rect.width,rect.height,0,0,canvas.width,canvas.height);};
  try{render(false);for(const quality of [.88,.77,.64]){const blob=await toBlob(canvas,'image/webp',quality);if(TYPES.has(blob.type)&&blob.size>0&&blob.size<=CROP_MAX_OUTPUT_BYTES)return blob;}
    render(true);for(const quality of [.85,.72,.58]){const blob=await toBlob(canvas,'image/jpeg',quality);if(TYPES.has(blob.type)&&blob.size>0&&blob.size<=CROP_MAX_OUTPUT_BYTES)return blob;}
    throw cropError('The crop could not fit under 1 MiB. Try a simpler or smaller image.','crop_output_size');
  }finally{canvas.width=0;canvas.height=0;}
}
function node(doc,tag,attrs={},text=''){const n=doc.createElement(tag);for(const[key,value]of Object.entries(attrs)){if(key==='class')n.className=value;else if(key in n&&!key.startsWith('aria-')&&!key.startsWith('data-'))n[key]=value;else n.setAttribute(key,String(value));}if(text)n.textContent=text;return n;}

export async function cropImage(file,{kind='avatar',document:doc=globalThis.document,signal}={}){
  validateFile(file);const spec=specFor(kind);if(!doc?.createElement||!doc.body)throw cropError('The image editor needs a browser document.','crop_unsupported');
  if(signal?.aborted)return null;
  const ownerModal=doc.activeElement?.closest?.('.modal-overlay')||doc.querySelector('.modal-overlay');
  const operation=++generation;activeDismiss?.();let cancelled=false,dismiss=null,decoded;
  const onAbort=()=>{cancelled=true;dismiss?.();};signal?.addEventListener('abort',onAbort,{once:true});
  try{
    try{decoded=await decodeImage(file,doc);}catch(error){if(cancelled||operation!==generation)return null;throw error;}
    if(cancelled||operation!==generation||(ownerModal&&!ownerModal.isConnected)){decoded.close();return null;}
    return await new Promise((resolve,reject)=>{
      const previousFocus=doc.activeElement,previousOverflow=doc.body.style.overflow,hadParentModal=Boolean(doc.querySelector('.modal-overlay'));
      const overlay=node(doc,'div',{class:'crop-overlay'}),dialog=node(doc,'section',{class:'crop-dialog',role:'dialog','aria-modal':'true',tabIndex:-1});
      const titleId='crop-title-'+operation,title=node(doc,'h2',{id:titleId},'Crop your '+spec.label);dialog.setAttribute('aria-labelledby',titleId);
      const header=node(doc,'div',{class:'crop-header'}),close=node(doc,'button',{type:'button',class:'crop-close','aria-label':'Cancel image crop'},'×');header.append(title,close);
      const description=node(doc,'p',{class:'crop-description'},'Drag to frame your image. Zoom in for a closer crop.');
      const viewport=node(doc,'div',{class:'crop-viewport'}),canvas=node(doc,'canvas',{class:'crop-canvas',tabIndex:0,'aria-label':`Crop preview for ${spec.label}. Arrow keys move the crop; plus and minus change zoom.`});
      const previewWidth=Math.min(800,spec.width);canvas.width=previewWidth;canvas.height=Math.round(previewWidth*spec.height/spec.width);
      viewport.style.aspectRatio=String(spec.width/spec.height);viewport.append(canvas,node(doc,'span',{class:'crop-thirds','aria-hidden':'true'}));
      if(kind==='avatar')viewport.append(node(doc,'span',{class:'crop-avatar-guide','aria-hidden':'true'}));
      const controls=node(doc,'div',{class:'crop-controls'}),sliders={};
      for(const[key,label,min,max,step,value]of[['zoom','Zoom',1,4,.01,1],['x','Horizontal position',0,100,1,50],['y','Vertical position',0,100,1,50]]){
        const wrap=node(doc,'label',{class:'crop-control'}),head=node(doc,'span',{class:'crop-control-label'}),output=node(doc,'output',{}),input=node(doc,'input',{type:'range',min,max,step,value,'aria-label':label});
        head.append(node(doc,'span',{},label),output);wrap.append(head,input);controls.append(wrap);sliders[key]={input,output};
      }
      const hint=node(doc,'p',{class:'crop-hint'},`${spec.width} × ${spec.height} pixels · Saved as a still image · Up to 1 MiB`),error=node(doc,'p',{class:'crop-error',role:'alert',hidden:true});
      const footer=node(doc,'div',{class:'crop-footer'}),reset=node(doc,'button',{type:'button',class:'crop-reset'},'Reset crop'),cancel=node(doc,'button',{type:'button',class:'crop-cancel'},'Cancel'),save=node(doc,'button',{type:'button',class:'crop-save'},'Use this crop');footer.append(reset,cancel,save);
      dialog.append(header,description,viewport,controls,hint,error,footer);overlay.append(dialog);doc.body.append(overlay);doc.body.style.overflow='hidden';
      let done=false,busy=false,zoom=1,panX=.5,panY=.5,drag=null,observer=null;
      const context=canvas.getContext('2d');
      function finish(value,failure){if(done)return;done=true;if(activeDismiss===dismiss)activeDismiss=null;observer?.disconnect();doc.defaultView?.removeEventListener('pagehide',onPageHide);decoded.close();canvas.width=0;canvas.height=0;overlay.remove();doc.body.style.overflow=hadParentModal&&!doc.querySelector('.modal-overlay')?'':previousOverflow;previousFocus?.isConnected&&previousFocus.focus?.();failure?reject(failure):resolve(value);}
      dismiss=()=>finish(null);activeDismiss=dismiss;
      function onPageHide(){finish(null);}
      doc.defaultView?.addEventListener('pagehide',onPageHide,{once:true});
      const Observer=doc.defaultView?.MutationObserver;if(Observer){observer=new Observer(()=>{if(!overlay.isConnected||(ownerModal&&!ownerModal.isConnected))finish(null);});observer.observe(doc.body,{childList:true,subtree:true});}
      if(!context){finish(null,cropError('This browser cannot draw the crop preview.','crop_unsupported'));return;}
      const geometry=()=>getCropRect(decoded.width,decoded.height,spec.width/spec.height,zoom,panX,panY);
      function draw(){if(done)return;const r=geometry();context.clearRect(0,0,canvas.width,canvas.height);context.imageSmoothingEnabled=true;context.imageSmoothingQuality='high';context.drawImage(decoded.image,r.x,r.y,r.width,r.height,0,0,canvas.width,canvas.height);
        sliders.zoom.input.value=String(zoom);sliders.zoom.output.value=zoom.toFixed(2)+'×';sliders.zoom.output.textContent=sliders.zoom.output.value;
        for(const[key,value,travel]of[['x',panX,decoded.width-r.width],['y',panY,decoded.height-r.height]]){sliders[key].input.value=String(Math.round(value*100));sliders[key].input.disabled=busy||travel<.01;sliders[key].output.value=Math.round(value*100)+'%';sliders[key].output.textContent=sliders[key].output.value;}
      }
      const update=()=>{zoom=clamp(finite(sliders.zoom.input.value,1),1,4);panX=clamp(finite(sliders.x.input.value,50)/100,0,1);panY=clamp(finite(sliders.y.input.value,50)/100,0,1);draw();};
      Object.values(sliders).forEach(item=>item.input.addEventListener('input',update));
      reset.addEventListener('click',()=>{if(busy)return;zoom=1;panX=.5;panY=.5;draw();});
      close.addEventListener('click',dismiss);cancel.addEventListener('click',dismiss);overlay.addEventListener('click',event=>{if(event.target===overlay)finish(null);});
      canvas.addEventListener('pointerdown',event=>{if(busy||event.button>0)return;const r=geometry();drag={id:event.pointerId,x:event.clientX,y:event.clientY,rect:r};canvas.setPointerCapture?.(event.pointerId);canvas.classList.add('is-dragging');event.preventDefault();});
      canvas.addEventListener('pointermove',event=>{if(!drag||busy||event.pointerId!==drag.id)return;const bounds=canvas.getBoundingClientRect();if(!bounds.width||!bounds.height)return;const r=drag.rect,travelX=decoded.width-r.width,travelY=decoded.height-r.height;panX=travelX>.01?clamp((r.x-(event.clientX-drag.x)*r.width/bounds.width)/travelX,0,1):.5;panY=travelY>.01?clamp((r.y-(event.clientY-drag.y)*r.height/bounds.height)/travelY,0,1):.5;draw();});
      const stopDrag=event=>{if(drag?.id===event.pointerId){drag=null;canvas.classList.remove('is-dragging');}};for(const type of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(type,stopDrag);
      canvas.addEventListener('wheel',event=>{event.preventDefault();if(busy)return;zoom=clamp(zoom+(event.deltaY<0?.1:-.1),1,4);draw();},{passive:false});
      canvas.addEventListener('keydown',event=>{if(busy)return;const step=event.shiftKey?.08:.02;let handled=true;if(event.key==='ArrowLeft')panX=clamp(panX-step,0,1);else if(event.key==='ArrowRight')panX=clamp(panX+step,0,1);else if(event.key==='ArrowUp')panY=clamp(panY-step,0,1);else if(event.key==='ArrowDown')panY=clamp(panY+step,0,1);else if(['+','='].includes(event.key))zoom=clamp(zoom+.1,1,4);else if(event.key==='-')zoom=clamp(zoom-.1,1,4);else if(event.key==='Home'){zoom=1;panX=.5;panY=.5;}else handled=false;if(handled){event.preventDefault();event.stopPropagation();draw();}});
      dialog.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();finish(null);return;}if(event.key==='Tab'){const focusable=[...dialog.querySelectorAll('button:not([disabled]),input:not([disabled]),[tabindex="0"]')],first=focusable[0],last=focusable.at(-1);if(event.shiftKey&&(doc.activeElement===first||doc.activeElement===dialog)){event.preventDefault();last?.focus();}else if(!event.shiftKey&&doc.activeElement===last){event.preventDefault();first?.focus();}}event.stopPropagation();});
      save.addEventListener('click',async()=>{if(busy||done)return;busy=true;save.disabled=true;reset.disabled=true;Object.values(sliders).forEach(item=>{item.input.disabled=true;});save.textContent='Preparing…';error.hidden=true;
        try{const blob=await exportCrop(decoded.image,geometry(),{kind,document:doc});if(done||cancelled||operation!==generation)return;const FileClass=doc.defaultView?.File||globalThis.File,extension=blob.type==='image/jpeg'?'jpg':blob.type==='image/png'?'png':'webp',name=(file.name||spec.label).replace(/\.[^.]*$/,'').slice(0,72)+'-cropped.'+extension;const result=FileClass?new FileClass([blob],name,{type:blob.type}):Object.assign(blob,{name});finish(result);
        }catch(failure){if(!done){error.textContent=failure.message||'The crop could not be saved.';error.hidden=false;}}
        finally{if(!done){busy=false;save.disabled=false;reset.disabled=false;sliders.zoom.input.disabled=false;save.textContent='Use this crop';draw();}}
      });
      try{draw();dialog.focus();}catch(failure){finish(null,cropError(failure?.message||'The image preview could not be drawn.','crop_preview'));}
    });
  }finally{signal?.removeEventListener('abort',onAbort);}
}
