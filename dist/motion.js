(() => {
  'use strict';
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const ease='cubic-bezier(.22,1,.36,1)';
  let speed=1;
  try{const value=Number(localStorage.getItem('nightwave-motion-speed'));if([.7,1,1.6].includes(value))speed=value;}catch{}
  const enabled=()=>!reduced.matches&&!document.body.classList.contains('motion-disabled');
  const duration=ms=>enabled()?Math.round(ms*speed):0;
  const jobs=new WeakMap(),swaps=new Map();
  function cancel(element){const job=jobs.get(element);if(job){jobs.delete(element);job.animation.cancel();}}
  async function run(element,frames,ms){
    cancel(element);
    if(!duration(ms))return true;
    const animation=element.animate(frames,{duration:duration(ms),easing:ease,fill:'both'}),job={animation};jobs.set(element,job);
    try{await animation.finished;}catch{return false;}
    if(jobs.get(element)!==job)return false;
    jobs.delete(element);animation.cancel();return true;
  }
  function clearCovers(){for(const [img,job]of swaps){job.cancelled=true;if(job.url)img.src=job.url;job.ghost?.remove();cancel(img);if(job.ghost)cancel(job.ghost);}swaps.clear();}
  function open(dialog,{modal=true}={}){
    // A modeless dialog outside the fullscreen player cannot be painted above it.
    if(dialog.id==='listening-dialog'){
      const player=document.getElementById?.('immersive');
      const host=player&&!player.hidden?player:document.body;
      if(host.append&&dialog.parentNode!==host)host.append(dialog);
    }
    dialog.classList.remove('nw-closing');
    const computed=getComputedStyle(dialog),opacity=dialog.open?computed.opacity:'0',preferences=dialog.id==='listening-dialog'||dialog.id==='queue-dialog'||dialog.classList.contains('midnight-collection-dialog');
    const start=preferences?{opacity,transform:dialog.open?computed.transform:'translateX(18px)',filter:dialog.open?computed.filter:'blur(3px)'}:{opacity,transform:'translateY(10px)'};cancel(dialog);
    if(!dialog.open){if(modal)dialog.showModal();else dialog.show();}
    void run(dialog,[start,preferences?{opacity:1,transform:'translateX(0)',filter:'blur(0px)'}:{opacity:1,transform:'translateY(0)'}],preferences?320:280);
  }
  const closes=new WeakMap();
  function close(dialog,value){
    if(!dialog?.open)return Promise.resolve(false);
    if(closes.has(dialog)&&jobs.has(dialog))return closes.get(dialog);
    dialog.classList.add('nw-closing');
    const computed=getComputedStyle(dialog),opacity=computed.opacity,preferences=dialog.id==='listening-dialog'||dialog.id==='queue-dialog'||dialog.classList.contains('midnight-collection-dialog');
    const frames=preferences?[{opacity,transform:computed.transform,filter:computed.filter},{opacity:0,transform:'translateX(14px)',filter:'blur(3px)'}]:[{opacity,transform:'translateY(0)'},{opacity:0,transform:'translateY(8px)'}];
    const task=run(dialog,frames,preferences?260:220).then(completed=>{if(completed&&dialog.open){dialog.close(value);dialog.classList.remove('nw-closing');return true;}return false;}).finally(()=>{if(closes.get(dialog)===task)closes.delete(dialog);});
    closes.set(dialog,task);return task;
  }
  async function swap(img,url){
    const old=swaps.get(img);if(old){old.cancelled=true;old.ghost?.remove();if(old.ghost)cancel(old.ghost);cancel(img);}
    const job={cancelled:false,url};swaps.set(img,job);
    if((img.currentSrc||img.src)===new URL(url,location.href).href){swaps.delete(img);return;}
    const preload=new Image();preload.src=url;
    try{await preload.decode();}catch{if(!job.cancelled)img.src=url;if(swaps.get(img)===job)swaps.delete(img);return;}
    if(job.cancelled||swaps.get(img)!==job)return;
    // Measure after decode, when the current theme and player layout are settled.
    const rect=img.getBoundingClientRect();
    if(!enabled()||!rect.width||!rect.height||!img.isConnected){img.src=url;swaps.delete(img);return;}
    const ghost=img.cloneNode(false);ghost.removeAttribute('id');ghost.className='nw-cover-ghost';ghost.alt='';ghost.setAttribute('aria-hidden','true');
    const computed=getComputedStyle(img),coverOpacity=computed.opacity;Object.assign(ghost.style,{position:'fixed',left:rect.left+'px',top:rect.top+'px',width:rect.width+'px',height:rect.height+'px',margin:'0',padding:'0',opacity:coverOpacity,objectFit:computed.objectFit,objectPosition:computed.objectPosition,maskImage:computed.maskImage,maskSize:computed.maskSize,maskPosition:computed.maskPosition,borderRadius:computed.borderRadius,zIndex:'90',pointerEvents:'none'});
    const heroGrid=img.closest('.immersive-grid');
    if(document.documentElement.dataset.nwTheme==='flow'&&matchMedia('(min-width:901px)').matches&&heroGrid){const panel=heroGrid.getBoundingClientRect();Object.assign(ghost.style,{position:'absolute',left:(rect.left-panel.left-heroGrid.clientLeft)+'px',top:(rect.top-panel.top-heroGrid.clientTop)+'px',zIndex:'0'});heroGrid.append(ghost);}else (document.fullscreenElement||document.body).append(ghost);job.ghost=ghost;img.src=url;
    await Promise.all([run(ghost,[{opacity:coverOpacity},{opacity:0}],450),run(img,[{opacity:0,transform:'scale(.985)'},{opacity:coverOpacity,transform:'scale(1)'}],450)]);
    ghost.remove();if(swaps.get(img)===job)swaps.delete(img);
  }
  function player(element,opening){
    clearCovers();
    const interrupted=jobs.has(element),opacity=opening&&!interrupted?'0':getComputedStyle(element).opacity;
    const desktop=matchMedia('(min-width:901px)').matches;
    // Keep fixed artwork, controls and canvas in one stable coordinate space.
    return run(element,[{opacity},{opacity:opening?1:0}],desktop?(opening?420:340):(opening?280:220));
  }
  function page(element){if(element)void run(element,[{opacity:0,transform:'translateY(10px)'},{opacity:1,transform:'translateY(0)'}],300);}
  const replacements=new WeakMap();
  async function replace(container,update,animate=true){
    const revision=(replacements.get(container)||0)+1;replacements.set(container,revision);
    if(animate&&enabled()&&container.firstElementChild){const finished=await run(container,[{opacity:getComputedStyle(container).opacity},{opacity:0}],110);if(!finished||replacements.get(container)!==revision)return;}
    else cancel(container);
    if(replacements.get(container)!==revision)return;
    update();
    if(animate)void run(container,[{opacity:0},{opacity:1}],220);
  }
  let themeRevision=0;
  async function theme(apply){
    const revision=++themeRevision;clearCovers();
    const target=document.querySelector('#immersive:not([hidden]) .immersive-grid')||document.querySelector('.workspace');
    if(target){const completed=await run(target,[{opacity:getComputedStyle(target).opacity},{opacity:0}],140);if(!completed||revision!==themeRevision)return;}
    if(revision!==themeRevision)return;apply();
    if(target)void run(target,[{opacity:0},{opacity:1}],260);
  }
  const listGhosts=new WeakMap();
  function list(container,update){
    for(const ghost of listGhosts.get(container)||[]){cancel(ghost);ghost.remove();}
    listGhosts.set(container,[]);
    const before=new Map();
    if(enabled()&&container.getClientRects().length){for(const row of container.querySelectorAll('[data-queue-id]')){const rect=row.getBoundingClientRect();if(rect.bottom>0&&rect.top<innerHeight&&before.size<60)before.set(row.dataset.queueId,{rect,row});}}
    update();if(!enabled()||!container.getClientRects().length)return;
    const after=new Set();
    for(const row of container.querySelectorAll('[data-queue-id]')){
      after.add(row.dataset.queueId);const previous=before.get(row.dataset.queueId),rect=row.getBoundingClientRect();
      if(rect.bottom<=0||rect.top>=innerHeight)continue;
      if(previous){const delta=previous.rect.top-rect.top;if(Math.abs(delta)>.5)void run(row,[{transform:`translateY(${delta}px)`},{transform:'translateY(0)'}],280);}
      else void run(row,[{opacity:0,transform:'translateY(6px)'},{opacity:1,transform:'translateY(0)'}],220);
    }
    const ghosts=[];listGhosts.set(container,ghosts);
    for(const [id,{rect,row}]of before){if(after.has(id))continue;const ghost=row.cloneNode(true);ghost.inert=true;ghost.setAttribute('aria-hidden','true');ghost.classList.add('nw-list-ghost');ghost.removeAttribute('data-queue-id');
      Object.assign(ghost.style,{position:'fixed',left:rect.left+'px',top:rect.top+'px',width:rect.width+'px',height:rect.height+'px',margin:'0',pointerEvents:'none',zIndex:'2'});
      (container.closest('dialog')||container).append(ghost);ghosts.push(ghost);void run(ghost,[{opacity:1,transform:'translateX(0)'},{opacity:0,transform:'translateX(14px)'}],180).then(()=>ghost.remove());
    }
  }
  function trackText(elements){for(const element of elements)if(element?.getClientRects().length)void run(element,[{opacity:0,transform:'translateY(4px)'},{opacity:1,transform:'translateY(0)'}],240);}

  const applySpeed=()=>{document.documentElement.style.setProperty('--nw-dialog-exit',duration(220)+'ms');document.documentElement.style.setProperty('--nw-dialog-enter',duration(280)+'ms');document.documentElement.style.setProperty('--nw-background-duration',duration(1000)+'ms');document.documentElement.style.setProperty('--nw-ui-duration',duration(180)+'ms');};
  function playback(button){const glyph=button.querySelector('svg');if(glyph)void run(glyph,[{opacity:0,transform:'scale(.8)'},{opacity:1,transform:'scale(1)'}],180);}
  function focusArtwork(apply){
    const image=document.querySelector('#immersive .big-cover');
    const flow=document.documentElement.dataset.nwTheme==='flow'&&matchMedia('(min-width:901px)').matches;
    const before=flow&&image?image.getBoundingClientRect():null;
    if(before)cancel(image);
    apply();
    if(!before||!enabled())return;
    const after=image.getBoundingClientRect();if(!after.width||!after.height)return;
    void run(image,[{transformOrigin:'0 0',transform:`translate(${before.left-after.left}px,${before.top-after.top}px) scale(${before.width/after.width},${before.height/after.height})`},{transformOrigin:'0 0',transform:'translate(0,0) scale(1)'}],650);
  }
  window.NightwaveMotion={duration,enabled,open,close,swap,player,page,replace,theme,list,trackText,playback,clearCovers,focusArtwork};
  document.addEventListener('cancel',event=>{if(event.target instanceof HTMLDialogElement){event.preventDefault();event.stopImmediatePropagation();void close(event.target);}},true);
  window.addEventListener('resize',clearCovers);document.addEventListener('fullscreenchange',clearCovers);reduced.addEventListener('change',()=>{clearCovers();applySpeed();});
  applySpeed();
  const setup=()=>{const target=document.querySelector('.theme-settings');if(!target)return;const label=document.createElement('label');label.className='preference-select';label.textContent='动画节奏';const select=document.createElement('select');select.setAttribute('aria-label','动画节奏');for(const [value,name]of [['0.7','轻快'],['1','均衡'],['1.6','电影感']])select.add(new Option(name,value));select.value=String(speed);select.onchange=()=>{speed=Number(select.value);try{localStorage.setItem('nightwave-motion-speed',String(speed));}catch{}applySpeed();};label.append(select);target.append(label);};
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',setup);else setup();
})();
