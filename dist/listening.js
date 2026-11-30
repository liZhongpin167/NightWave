(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const icon = name => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const read = (key, fallback) => {try{return JSON.parse(localStorage.getItem(key)||'null')??fallback;}catch{return fallback;}};
  const write = (key, value) => {try{localStorage.setItem(key,JSON.stringify(value));return true;}catch{return false;}};
  const number = (value, fallback, low, high) => Number.isFinite(value)?Math.min(high,Math.max(low,value)):fallback;
  const fonts = {
    system:'system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif',
    ubuntu:'"NightWave Ubuntu",Ubuntu,"Noto Sans CJK SC","Microsoft YaHei","PingFang SC","WenQuanYi Micro Hei",sans-serif',
    sans:'"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif',
    serif:'"Songti SC","SimSun","Noto Serif CJK SC",serif',
    kai:'"KaiTi","STKaiti","Kaiti SC",serif',
    rounded:'"Yuanti SC","YouYuan","Arial Rounded MT Bold",sans-serif',
    mono:'"Cascadia Code","Consolas","SFMono-Regular",monospace'
  };
  function validTrackOffsets(value){const result=Object.create(null);if(!value||typeof value!=='object'||Array.isArray(value))return result;for(const [id,offset] of Object.entries(value).slice(0,5000))if(id.length>0&&id.length<=200&&Number.isFinite(offset))result[id]=number(offset,0,-5,5);return result;}
  const clock = seconds => {const s=Math.max(0,Math.ceil(seconds));return `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`;};
  function normalizeLists(payload) {
    const ids=new Set(),lists=[];
    for(const item of Array.isArray(payload?.playlists)?payload.playlists.slice(0,80):[]){
      if(!item||typeof item.id!=='string'||!item.id||item.id.length>100||ids.has(item.id)||typeof item.name!=='string'||!item.name.trim())continue;
      ids.add(item.id);lists.push({id:item.id,name:item.name.trim().slice(0,80),trackIds:[...new Set((Array.isArray(item.trackIds)?item.trackIds:[]).filter(id=>typeof id==='string'&&id.length<=200))].slice(0,5000)});
    }
    return {revision:Number.isSafeInteger(payload?.revision)&&payload.revision>=0?payload.revision:0,playlists:lists};
  }

  class Listening {
    constructor(bridge) {
      this.bridge=bridge;this.mode='loading';this.storage='loading';this.data={revision:0,playlists:[]};this.selected='';this.error='';this.notice='';this.localOnly=read('nightwave-playlists-library-local-only',false)===true;this.busy=false;this.generation=0;this.lastRead=0;this.sleep=null;this.sleepInterval=null;this.sleepFactor=1;this.drag=null;
      const saved=read('nightwave-listening',{});
      this.preferences={size:number(saved?.size,100,80,150),weight:[400,500,600,700].includes(saved?.weight)?saved.weight:500,intensity:number(saved?.intensity,75,0,100),lyricOffset:number(saved?.lyricOffset,0,-5,5),font:Object.hasOwn(fonts,saved?.font)?saved.font:'system',layout:saved?.layout==='flow'?'flow':'focus',wordHighlight:saved?.wordHighlight!==false,lyricProgress:saved?.lyricProgress!==false,theme:['album','night','aurora','sunset','mono'].includes(saved?.theme)?saved.theme:'album',align:saved?.align==='middle'?'middle':'cover',coverSize:number(saved?.coverSize,100,75,115),columnGap:number(saved?.columnGap,100,60,140),lyricPosition:number(saved?.lyricPosition,0,-100,100),trackOffsets:validTrackOffsets(saved?.trackOffsets),timeStyle:['classic','badge','minimal'].includes(saved?.timeStyle)?saved.timeStyle:'classic',playerLayout:saved?.playerLayout==='classic'?'classic':'wide',lyricLanguage:['both','original','translation'].includes(saved?.lyricLanguage)?saved.lyricLanguage:'both'};
      this.applyPreferences();this.bind();
      const refreshAlignment=()=>this.alignCover();
      if(window.ResizeObserver){this.alignmentObserver=new ResizeObserver(refreshAlignment);for(const selector of ['#big-cover','#lyric-window'])this.alignmentObserver.observe($(selector));}
      window.addEventListener('resize',refreshAlignment);
    }
    currentLyricOffset(){const id=this.bridge.current()?.id;return this.preferences.lyricOffset+(id?this.preferences.trackOffsets[id]||0:0);}
    syncCurrentTrack(){const id=this.bridge.current()?.id,value=id?this.preferences.trackOffsets[id]||0:0;$('#track-lyric-offset').disabled=!id;$('#track-lyric-offset').value=value;$('#track-lyric-offset-value').textContent=value===0?'0 秒':`${value>0?'提前':'延后'} ${Math.abs(value).toFixed(1)} 秒`;}
    alignCover() {
      const player=$('#immersive'),cover=$('#big-cover'),windowEl=$('#lyric-window'),stage=windowEl.closest('.lyric-stage');
      if(player.hidden||innerWidth<=850||!cover.getClientRects().length)return;
      // The cover's entry animation transforms its painted rectangle; use layout
      // coordinates so that the animation cannot shift the final lyric alignment.
      const parent=cover.offsetParent,b=windowEl.getBoundingClientRect(),top=parseFloat(getComputedStyle(stage).top)||0;
      if(!parent)return;
      const coverCenter=parent.getBoundingClientRect().top+cover.offsetTop+cover.offsetHeight/2;
      const offset=Math.round(coverCenter-(b.top+b.height/2-top));
      if(this.coverAlignment!==offset){this.coverAlignment=offset;player.style.setProperty('--cover-align-offset',offset+'px');}
    }
    applyPreferences() {
      const p=this.preferences,style=document.documentElement.style,immersive=$('#immersive');
      style.setProperty('--lyric-scale',String(p.size/100));style.setProperty('--lyric-weight',String(p.weight));style.setProperty('--atmosphere',String(p.intensity/100));style.setProperty('--device-font',fonts[p.font]);style.setProperty('--font-ui',fonts[p.font]);
      immersive.dataset.timeStyle=p.timeStyle;$('#time-style').value=p.timeStyle;immersive.dataset.playerLayout=p.playerLayout;$('#player-layout').value=p.playerLayout;immersive.dataset.theme=p.theme;immersive.dataset.align=p.align;immersive.style.setProperty('--cover-size',String(p.coverSize/100));immersive.style.setProperty('--column-gap',String(p.columnGap/100));immersive.style.setProperty('--lyric-position',p.lyricPosition+'px');
      $('#appearance-theme').value=p.theme;$('#appearance-align').value=p.align;for(const [id,value,suffix] of [['cover-size',p.coverSize,'%'],['column-gap',p.columnGap,'%'],['lyric-position',p.lyricPosition,' px']]){$('#'+id).value=value;$('#'+id+'-value').textContent=value+suffix;}
      $('#lyric-language').value=p.lyricLanguage;this.syncCurrentTrack();
      immersive.dataset.lyricLayout=p.layout;immersive.dataset.lyricLanguage=p.lyricLanguage;immersive.dataset.wordHighlight=String(p.wordHighlight);immersive.dataset.lyricProgress=String(p.lyricProgress);
      $('#lyric-size').value=p.size;$('#lyric-size-value').textContent=p.size+'%';$('#lyric-offset').value=p.lyricOffset.toFixed(1);$('#lyric-offset-value').textContent=p.lyricOffset===0?'0 秒':`${p.lyricOffset>0?'提前':'延后'} ${Math.abs(p.lyricOffset).toFixed(1)} 秒`;$('#lyric-weight').value=p.weight;$('#device-font').value=p.font;$('#lyric-layout').value=p.layout;$('#lyric-word-highlight').checked=p.wordHighlight;$('#lyric-progress-enabled').checked=p.lyricProgress;$('#atmosphere-intensity').value=p.intensity;$('#atmosphere-value').textContent=p.intensity+'%';
      for(const id of ['lyric-size','lyric-offset','atmosphere-intensity']){const range=$('#'+id);range.style.setProperty('--fill',`${(range.value-range.min)/(range.max-range.min)*100}%`);}
      this.bridge.appearance(p.intensity/100);this.bridge.updateLyrics();requestAnimationFrame(()=>this.alignCover());
    }
    bind() {
      for(const [id,key] of [['lyric-size','size'],['lyric-offset','lyricOffset'],['lyric-weight','weight'],['device-font','font'],['atmosphere-intensity','intensity']])$('#'+id).addEventListener(id.includes('weight')||id.includes('font')?'change':'input',event=>{this.preferences[key]=key==='font'?event.target.value:Number(event.target.value);this.applyPreferences();write('nightwave-listening',this.preferences);});
      for(const [id,key] of [['lyric-layout','layout'],['player-layout','playerLayout'],['lyric-word-highlight','wordHighlight'],['lyric-progress-enabled','lyricProgress']])$('#'+id).addEventListener('change',event=>{this.preferences[key]=event.target.type==='checkbox'?event.target.checked:event.target.value;this.applyPreferences();write('nightwave-listening',this.preferences);});
      for(const [id,key] of [['appearance-theme','theme'],['appearance-align','align'],['time-style','timeStyle'],['cover-size','coverSize'],['column-gap','columnGap'],['lyric-position','lyricPosition']])$('#'+id).addEventListener((id.startsWith('appearance-')||id==='time-style')?'change':'input',event=>{this.preferences[key]=(id.startsWith('appearance-')||id==='time-style')?event.target.value:Number(event.target.value);this.applyPreferences();write('nightwave-listening',this.preferences);});
      $('#track-lyric-offset').addEventListener('input',event=>{const id=this.bridge.current()?.id;if(!id)return;const value=number(Number(event.target.value),0,-5,5);if(value)this.preferences.trackOffsets[id]=value;else delete this.preferences.trackOffsets[id];write('nightwave-listening',this.preferences);this.syncCurrentTrack();this.bridge.updateLyrics();});
      $('#lyric-language').addEventListener('change',event=>{this.preferences.lyricLanguage=event.target.value;this.applyPreferences();write('nightwave-listening',this.preferences);this.bridge.renderLyrics?.();this.bridge.updateLyrics();});
      const presets={record:{theme:'album',align:'cover',coverSize:110,columnGap:100,lyricPosition:0,size:100,weight:500,intensity:75,layout:'flow',wordHighlight:false,lyricProgress:true,motion:true,visualizer:true},lyrics:{theme:'album',align:'cover',coverSize:85,columnGap:95,lyricPosition:0,size:125,weight:600,intensity:65,layout:'focus',wordHighlight:true,lyricProgress:true,motion:true,visualizer:true},night:{theme:'night',align:'cover',coverSize:95,columnGap:100,lyricPosition:0,size:100,weight:500,intensity:35,layout:'flow',wordHighlight:false,lyricProgress:false,motion:true,visualizer:false},economy:{theme:'mono',align:'cover',coverSize:100,columnGap:100,lyricPosition:0,size:100,weight:500,intensity:20,layout:'flow',wordHighlight:false,lyricProgress:false,motion:false,visualizer:false},default:{theme:'album',align:'cover',coverSize:100,columnGap:100,lyricPosition:0,size:100,weight:500,intensity:75,layout:'focus',wordHighlight:true,lyricProgress:true,motion:true,visualizer:true}};
      const applyEffects=(motion,visualizer)=>{const button=$('#motion-button'),check=$('#visualizer-enabled');if(typeof motion==='boolean'&&(button.getAttribute('aria-pressed')==='true')!==motion)button.click();if(typeof visualizer==='boolean'&&check.checked!==visualizer){check.checked=visualizer;check.dispatchEvent(new Event('change',{bubbles:true}));}};
      $('#appearance-preset').addEventListener('change',event=>{const preset=presets[event.target.value];if(!preset)return;const {motion,visualizer,...appearance}=preset;Object.assign(this.preferences,appearance);this.applyPreferences();write('nightwave-listening',this.preferences);applyEffects(motion,visualizer);this.bridge.notify('风格已应用，还可以继续微调。');});
      for(const id of ['appearance-theme','appearance-align','cover-size','column-gap','lyric-position','lyric-size','lyric-weight','lyric-layout','player-layout','lyric-word-highlight','lyric-progress-enabled','atmosphere-intensity'])$('#'+id).addEventListener('input',()=>{$('#appearance-preset').value='custom';});
      $('#export-preferences').addEventListener('click',()=>{const data={format:'nightwave-preferences',version:1,preferences:this.preferences,motion:$('#motion-button').getAttribute('aria-pressed')==='true',visualizer:$('#visualizer-enabled').checked};const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'})),link=document.createElement('a');link.href=url;link.download='nightwave-preferences.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});
      $('#import-preferences').addEventListener('click',()=>$('#preferences-file').click());
      $('#preferences-file').addEventListener('change',async event=>{const file=event.target.files?.[0];event.target.value='';if(!file)return;try{if(file.size>1048576)throw Error('设置文件过大');const data=JSON.parse(await file.text());if(data?.format!=='nightwave-preferences'||data.version!==1||!data.preferences||typeof data.preferences!=='object'||Array.isArray(data.preferences))throw Error('设置文件格式不正确');const saved=data.preferences,p=this.preferences;
        for(const [key,low,high] of [['size',80,150],['intensity',0,100],['lyricOffset',-5,5],['coverSize',75,115],['columnGap',60,140],['lyricPosition',-100,100]])if(Number.isFinite(saved[key]))p[key]=number(saved[key],p[key],low,high);
        for(const key of ['wordHighlight','lyricProgress'])if(typeof saved[key]==='boolean')p[key]=saved[key];
        if([400,500,600,700].includes(saved.weight))p.weight=saved.weight;if(Object.hasOwn(fonts,saved.font))p.font=saved.font;if(['focus','flow'].includes(saved.layout))p.layout=saved.layout;if(['album','night','aurora','sunset','mono'].includes(saved.theme))p.theme=saved.theme;if(['cover','middle'].includes(saved.align))p.align=saved.align;if(['classic','badge','minimal'].includes(saved.timeStyle))p.timeStyle=saved.timeStyle;if(['wide','classic'].includes(saved.playerLayout))p.playerLayout=saved.playerLayout;if(['both','original','translation'].includes(saved.lyricLanguage))p.lyricLanguage=saved.lyricLanguage;if(saved.trackOffsets)p.trackOffsets=validTrackOffsets(saved.trackOffsets);
        this.applyPreferences();this.bridge.renderLyrics?.();write('nightwave-listening',p);applyEffects(data.motion,data.visualizer);$('#appearance-preset').value='custom';this.bridge.notify('设置已导入这台设备。');
      }catch(error){this.bridge.notify(error.message||'导入失败，请选择有效的夜航设置文件。');}});
      document.addEventListener('click',event=>{
        const button=event.target.closest('[data-listening],[data-sleep-minutes]');if(!button||button.disabled)return;
        event.preventDefault();event.stopPropagation();
        if(button.dataset.sleepMinutes){$('#sleep-minutes').value=button.dataset.sleepMinutes;this.syncSleepPresets();return;}
        const action=button.dataset.listening,id=button.dataset.id;
        if(action==='settings'){this.bridge.reveal();window.NightwaveMotion.open($('#listening-dialog'),{modal:false});this.renderSleep();}
        else if(action==='close-settings')window.NightwaveMotion.close($('#listening-dialog'));
        else if(action==='cancel-sleep')this.cancelSleep();
        else if(action==='create'||action==='create-from-picker'){if(action==='create-from-picker')window.NightwaveMotion.close($('#playlist-picker'));else this.pickerTrackId='';this.openEditor('create');}
        else if(action==='rename'||action==='delete')this.openEditor(action,id);
        else if(action==='close-editor')window.NightwaveMotion.close($('#playlist-editor'));
        else if(action==='open-playlist'){this.selected=id;this.bridge.render();}
        else if(action==='all-playlists'){this.selected='';this.bridge.render();}
        else if(action==='refresh-playlists')void this.loadLists(true);
        else if(action==='add'||action==='add-current')this.openPicker(action==='add'?button.dataset.trackId:this.bridge.current()?.id);
        else if(action==='close-picker')window.NightwaveMotion.close($('#playlist-picker'));
        else if(action==='choose-playlist')void this.addToList(id,this.pickerTrackId);
        else if(action==='remove-track')void this.mutate({action:'remove',id,trackId:button.dataset.trackId}).then(()=>this.bridge.notify('已从歌单移除，歌曲文件还在曲库里。')).catch(error=>this.bridge.notify(error.message));
        else if(action==='play-playlist'){const items=this.bridge.visible(this.items());if(items.length)this.bridge.playQueue(items);}
        else if(action==='queue-up'||action==='queue-down')this.bridge.moveQueue(button.dataset.trackId,action==='queue-up'?-1:1,true);
      },true);
      $('#listening-dialog').addEventListener('keydown',event=>{if(event.key==='Escape'){event.stopPropagation();window.NightwaveMotion.close($('#listening-dialog'));}});
      $('#playlist-form').addEventListener('submit',event=>{event.preventDefault();void this.saveEditor();});
      $('#sleep-form').addEventListener('submit',event=>{event.preventDefault();if(!event.target.reportValidity())return;this.startSleep(Number($('#sleep-minutes').value),Number($('#sleep-fade').value));});
      $('#sleep-minutes').addEventListener('input',()=>this.syncSleepPresets());
      for(const id of ['listening-dialog','playlist-editor','playlist-picker']){
        const dialog=$('#'+id);dialog.addEventListener('close',()=>this.bridge.reveal());dialog.addEventListener('click',event=>{if(event.target!==dialog)return;const b=dialog.getBoundingClientRect();if(event.clientX<b.left||event.clientX>b.right||event.clientY<b.top||event.clientY>b.bottom)window.NightwaveMotion.close(dialog);});
      }
      document.addEventListener('visibilitychange',()=>{this.tickSleep();if(!document.hidden&&this.mode==='library'&&!this.busy&&Date.now()-this.lastRead>10000)void this.loadLists(true);});
      this.bridge.audio.addEventListener('timeupdate',()=>this.tickSleep());
      window.addEventListener('pageshow',()=>this.tickSleep());
      this.bindQueueDrag();this.syncSleepPresets();
    }
    async request(method, body) {
      const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),12000);
      try{
        const response=await fetch('/api/playlists',{method,credentials:'same-origin',cache:'no-store',signal:controller.signal,headers:body?{'Content-Type':'application/json','X-Nightwave-Action':'playlists'}:{},body:body?JSON.stringify(body):undefined});
        let payload;try{payload=await response.json();}catch{payload={};}
        if(!response.ok){const error=new Error(typeof payload.error==='string'?payload.error:'歌单暂时没有连上。');error.status=response.status;error.payload=payload;throw error;}
        return payload;
      }catch(error){if(error.name==='AbortError'){const timeoutError=new Error('歌单服务响应超时，请稍后重试。');timeoutError.status=0;throw timeoutError;}throw error;}
      finally{clearTimeout(timeout);}
    }
    setLocalOnly(value) {
      this.localOnly=Boolean(value);
      try{if(this.localOnly)localStorage.setItem('nightwave-playlists-library-local-only','true');else localStorage.removeItem('nightwave-playlists-library-local-only');}catch{}
    }
    async setMode(mode) {if(mode===this.mode&&this.storage!=='loading')return;this.mode=mode;this.selected='';this.storage='loading';this.data={revision:0,playlists:[]};await this.loadLists();}
    async loadLists(quiet=false) {
      const generation=++this.generation,mode=this.mode;this.lastRead=Date.now();
      try{
        let data,storage,notice='';
        if(mode==='demo'){data=normalizeLists(read('nightwave-playlists-demo',{}));storage='browser';}
        else if(mode==='library'){
          const local=normalizeLists(read('nightwave-playlists-library',{}));
          try{
            const server=normalizeLists(await this.request('GET'));
            if(this.localOnly&&local.playlists.length){
              const ids=new Set(server.playlists.map(item=>item.id));
              data=normalizeLists({...server,playlists:[...server.playlists,...local.playlists.filter(item=>!ids.has(item.id))]});
              storage='browser';notice='夜航服务器已恢复；当前浏览器歌单与服务器歌单已合并显示，后续更改只保存在此浏览器。';
              write('nightwave-playlists-library',data);this.setLocalOnly(true);
            }else{data=server;storage='server';this.setLocalOnly(false);}
          }
          catch(error){
            const unavailable=[0,404,501,502,503,504].includes(error.status)||error instanceof TypeError;
            if(!unavailable)throw error;
            data=local;storage='browser';this.setLocalOnly(true);
            notice='夜航服务器歌单暂不可用，已切换为当前浏览器保存；不同设备之间不会同步。';
          }
        }else return;
        if(generation!==this.generation||mode!==this.mode)return;
        const changed=JSON.stringify(this.data)!==JSON.stringify(data)||this.storage!==storage||Boolean(this.error)||this.notice!==notice;this.data=data;this.storage=storage;this.error='';this.notice=notice;
        if(this.selected&&!this.data.playlists.some(list=>list.id===this.selected))this.selected='';
        if(changed||!quiet)this.bridge.render();if($('#playlist-picker').open)this.renderPicker();
      }catch(error){if(generation!==this.generation)return;this.error=error.message;this.notice='';this.storage='error';this.bridge.render();}
    }
    browserMutation(operation) {
      const draft=structuredClone(this.data),item=draft.playlists.find(item=>item.id===operation.id);
      if(operation.action==='create'){
        if(draft.playlists.length>=80)throw new Error('最多保存 80 张歌单。');
        const id=crypto.randomUUID?crypto.randomUUID().replaceAll('-',''):Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join('');
        draft.playlists.push({id,name:operation.name,trackIds:[]});draft.createdId=id;
      }else{
        if(!item)throw new Error('歌单不存在，请刷新歌单。');
        if(operation.action==='rename')item.name=operation.name;
        else if(operation.action==='delete')draft.playlists=draft.playlists.filter(list=>list!==item);
        else if(operation.action==='add'){if(item.trackIds.length>=5000)throw new Error('这张歌单已达到 5000 首的上限。');if(!item.trackIds.includes(operation.trackId))item.trackIds.push(operation.trackId);}
        else if(operation.action==='remove')item.trackIds=item.trackIds.filter(id=>id!==operation.trackId);
      }
      draft.revision++;if(!write('nightwave-playlists-'+this.mode,draft))throw new Error('浏览器保存空间不可用，歌单没有保存。');if(this.mode==='library')this.setLocalOnly(true);return draft;
    }
    async mutate(operation) {
      if(this.busy)throw new Error('正在保存歌单，稍等一下。');if(!['server','browser'].includes(this.storage))throw new Error('先连接歌单，再试一次。');
      this.busy=true;this.renderPicker();
      try{
        let result;
        if(this.storage==='server'){
          try{result=await this.request('POST',{...operation,revision:this.data.revision});}
          catch(error){
            if(![404,501,503].includes(error.status))throw error;
            this.storage='browser';this.setLocalOnly(true);this.notice='夜航服务器歌单暂不可用，后续更改仅保存在当前浏览器；不同设备之间不会同步。';
            result=this.browserMutation(operation);
          }
        }else result=this.browserMutation(operation);
        this.data=normalizeLists(result);this.error='';if(this.selected&&!this.data.playlists.some(item=>item.id===this.selected))this.selected='';this.bridge.render();return result;
      }catch(error){if(error.status===409){this.data=normalizeLists(error.payload);this.bridge.render();}throw error;}
      finally{this.busy=false;if($('#playlist-picker').open)this.renderPicker();}
    }
    selectedList(){return this.data.playlists.find(list=>list.id===this.selected)||null;}
    items(){const list=this.selectedList(),byId=new Map(this.bridge.tracks().map(track=>[track.id,track]));return list?list.trackIds.map(id=>byId.get(id)).filter(Boolean):this.bridge.tracks();}
    view(rowRenderer) {
      const ready=['server','browser'].includes(this.storage),list=this.selectedList();
      const where=this.storage==='server'?'保存在夜航，不同设备共享歌单。':this.storage==='browser'?'保存在当前浏览器。':'正在连接歌单…';
      const banner=this.error||this.notice?`<p class="library-notice" role="status">${esc(this.error||this.notice)}</p>`:'';
      const controls=`<button type="button" class="soft-button" data-listening="refresh-playlists">${icon('refresh')}刷新歌单</button><button type="button" class="soft-button primary-button" data-listening="create" ${ready?'':'disabled'}>${icon('plus')}新建歌单</button>`;
      if(list){
        const available=this.items(),visible=this.bridge.visible(available),missing=list.trackIds.length-available.length;
        return `<button class="text-link" type="button" data-listening="all-playlists">← 我的歌单</button><div class="playlist-heading"><div><h1>${esc(list.name)}</h1><p>${available.length} 首歌曲${missing?` · ${missing} 首暂时不在曲库`:''}</p></div></div><div class="playlist-toolbar"><button class="soft-button primary-button" type="button" data-listening="play-playlist" ${visible.length?'':'disabled'}>${icon('play')}播放歌单</button><button class="soft-button" type="button" data-listening="rename" data-id="${esc(list.id)}" ${ready?'':'disabled'}>改名</button><button class="text-link" type="button" data-listening="delete" data-id="${esc(list.id)}" ${ready?'':'disabled'}>删除歌单</button></div><p class="playlist-save-status">${where}</p>${banner}${visible.length?rowRenderer(visible,true,list.id):`<div class="empty-state">${icon('list')}<h2>${available.length?'没有匹配的歌曲':'给这张歌单放点喜欢的声音'}</h2><p>${available.length?'清除筛选，或换一个关键词。':'到音乐库点歌曲旁边的加号，就能加入歌单。'}</p><div class="playlist-empty-actions"><a class="soft-button" href="#home">去音乐库</a></div></div>`}`;
      }
      const query=this.bridge.query().trim().toLocaleLowerCase(),byId=new Map(this.bridge.tracks().map(track=>[track.id,track]));
      const cards=this.data.playlists.filter(item=>!query||item.name.toLocaleLowerCase().includes(query)).map(item=>{
        const available=item.trackIds.map(id=>byId.get(id)).filter(Boolean),covers=available.slice(0,4);
        return `<button type="button" class="playlist-card" data-listening="open-playlist" data-id="${esc(item.id)}"><span class="playlist-art ${covers.length===1?'one':covers.length?'':'empty'}">${covers.length?covers.map(track=>`<img src="${esc(track.coverUrl)}" alt="" loading="lazy">`).join(''):icon('list')}</span><strong>${esc(item.name)}</strong><small>${available.length} 首歌曲</small></button>`;
      }).join('');
      return `<div class="playlist-heading"><div><h1>我的歌单</h1><p>把喜欢的声音，排成自己的夜晚。</p></div></div><div class="playlist-toolbar">${controls}</div><p class="playlist-save-status">${where}</p>${banner}${cards?`<div class="playlist-grid">${cards}</div>`:`<div class="empty-state">${icon('list')}<h2>${query?'没有匹配的歌单':'第一张歌单，从这里开始'}</h2><p>${query?'换个歌单名称搜索。':'可以为通勤、学习和睡前各留一张。'}</p></div>`}`;
    }
    openEditor(action,id='') {
      if(!['server','browser'].includes(this.storage)){this.bridge.notify('歌单还没连上，点刷新歌单再试。');return;}
      const item=this.data.playlists.find(list=>list.id===id);if(action!=='create'&&!item)return;
      this.editorAction={action,id};$('#playlist-editor-title').textContent=action==='create'?'新建歌单':action==='rename'?'歌单改名':'删除这张歌单？';
      $('.playlist-name-label').hidden=action==='delete';$('#playlist-name').required=action!=='delete';$('#playlist-name').value=item?.name||'';
      $('#playlist-editor-note').textContent=action==='delete'?`「${item.name}」会从夜航歌单中移除，原音乐文件和播放队列保留。`:'名称只保存在夜航里。';
      $('#save-playlist').textContent=action==='delete'?'确认删除':'保存';$('#playlist-editor-error').hidden=true;window.NightwaveMotion.open($('#playlist-editor'));if(action!=='delete')$('#playlist-name').focus();
    }
    async saveEditor() {
      if(this.busy)return;const operation={...this.editorAction};
      if(operation.action!=='delete'){operation.name=$('#playlist-name').value.trim();if(!operation.name||operation.name.length>80){$('#playlist-name').focus();return;}}
      $('#save-playlist').disabled=true;$('#playlist-editor-error').hidden=true;
      try{
        const result=await this.mutate(operation);const created=result.createdId;
        if(created&&this.pickerTrackId){await this.mutate({action:'add',id:created,trackId:this.pickerTrackId});this.bridge.notify('已新建歌单并加入歌曲。');}
        else this.bridge.notify(operation.action==='delete'?'歌单已删除，原歌曲保留。':operation.action==='rename'?'歌单名称已保存。':'歌单已创建。');
        if(created){this.selected=created;this.bridge.render();}window.NightwaveMotion.close($('#playlist-editor'));
      }catch(error){$('#playlist-editor-error').textContent=error.message;$('#playlist-editor-error').hidden=false;}
      finally{$('#save-playlist').disabled=false;}
    }
    openPicker(trackId) {if(!trackId)return;this.pickerTrackId=trackId;this.bridge.reveal();this.renderPicker();window.NightwaveMotion.open($('#playlist-picker'));}
    renderPicker() {
      const track=this.bridge.tracks().find(track=>track.id===this.pickerTrackId);$('#playlist-picker-song').textContent=track?`${track.title} · ${track.artist}`:'';
      const ready=['server','browser'].includes(this.storage),message=this.error||this.notice||'还没有歌单，先创建一张吧。';$('#playlist-picker-content').innerHTML=this.data.playlists.length?`${this.notice?`<p class="library-notice" role="status">${esc(this.notice)}</p>`:''}${this.data.playlists.map(item=>{const added=item.trackIds.includes(this.pickerTrackId);return `<button type="button" class="playlist-choice" data-listening="choose-playlist" data-id="${esc(item.id)}" ${added||this.busy||!ready?'disabled':''}><strong>${esc(item.name)}</strong><small>${added?'已加入':'加入'}</small></button>`;}).join('')}`:`<p class="preference-note">${esc(message)}</p>`;
      $('[data-listening="create-from-picker"]').disabled=this.busy||!ready;
    }
    async addToList(id,trackId) {try{await this.mutate({action:'add',id,trackId});this.bridge.notify('已加入歌单。');}catch(error){this.bridge.notify(error.message);}}
    syncSleepPresets(){for(const button of document.querySelectorAll('[data-sleep-minutes]'))button.classList.toggle('selected',button.dataset.sleepMinutes===$('#sleep-minutes').value);}
    startSleep(minutes,fadeSeconds) {
      if(!Number.isInteger(minutes)||minutes<1||minutes>180)return;
      this.cancelSleep(false);const fade=this.bridge.fadeSupported()?Math.min(minutes*60,fadeSeconds):0;
      this.sleep={deadline:Date.now()+minutes*60000,fadeMs:Math.max(0,fade)*1000,fadeSupported:fade>0};this.sleepInterval=setInterval(()=>this.tickSleep(),500);this.tickSleep();this.bridge.notify(`将在 ${minutes} 分钟后暂停${fade?'，最后 '+fade+' 秒慢慢降低音量':'。此浏览器不支持网页调节音量'}`);
    }
    cancelSleep(announce=true) {clearInterval(this.sleepInterval);this.sleepInterval=null;this.sleep=null;this.sleepFactor=1;this.bridge.sleepGain(1);this.renderSleep();if(announce)this.bridge.notify('定时已取消，音量恢复。');}
    tickSleep() {
      if(!this.sleep)return false;
      const remaining=this.sleep.deadline-Date.now();
      if(remaining<=0){clearInterval(this.sleepInterval);this.sleepInterval=null;this.sleep=null;this.bridge.pause();this.sleepFactor=1;this.bridge.sleepGain(1);this.renderSleep();this.bridge.notify('定时到了，音乐已暂停。晚安。');return true;}
      const ratio=this.sleep.fadeMs?Math.min(1,remaining/this.sleep.fadeMs):1,factor=(1-Math.cos(Math.PI*ratio))/2;
      if(Math.abs(factor-this.sleepFactor)>.001){this.sleepFactor=factor;this.bridge.sleepGain(factor);}
      this.renderSleep();return false;
    }
    renderSleep() {
      const active=Boolean(this.sleep),remaining=active?Math.max(0,this.sleep.deadline-Date.now())/1000:0;
      const label=active?(this.sleepFactor<.999?'正在渐弱 · ':'还有 ')+clock(remaining):'未设置';$('#sleep-status').textContent=label;$('#cancel-sleep').hidden=!active;$('#start-sleep').textContent=active?'重新定时':'开始定时';
      for(const chip of document.querySelectorAll('.sleep-status-chip')){chip.hidden=!active;chip.textContent='睡眠 '+clock(remaining);}
    }
    restoreQueue(mode) {const saved=read('nightwave-queue-'+mode,{});return {ids:Array.isArray(saved?.ids)?[...new Set(saved.ids.filter(id=>typeof id==='string'&&id.length<=200))].slice(0,5000):[],source:['collection','album'].includes(saved?.source)?saved.source:'library'};}
    saveQueue(ids,source,mode){write('nightwave-queue-'+mode,{ids,source});}
    bindQueueDrag() {
      const content=$('#queue-content');
      content.addEventListener('pointerdown',event=>{
        const handle=event.target.closest('.queue-grip');if(!handle||event.button!==0||this.drag)return;
        const row=handle.closest('.queue-track');if(!row)return;event.preventDefault();
        const ghost=document.createElement('div');ghost.className='queue-drag-ghost';ghost.textContent=row.querySelector('strong').textContent;$('#queue-dialog').append(ghost);
        this.drag={id:row.dataset.queueId,pointerId:event.pointerId,handle,row,ghost,target:'',after:false,bounds:content.getBoundingClientRect()};row.classList.add('dragging');ghost.style.left=event.clientX+14+'px';ghost.style.top=event.clientY+'px';try{handle.setPointerCapture(event.pointerId);}catch{}
      });
      content.addEventListener('pointermove',event=>{
        const d=this.drag;if(!d||event.pointerId!==d.pointerId)return;event.preventDefault();d.ghost.style.left=Math.min(event.clientX+14,innerWidth-190)+'px';d.ghost.style.top=event.clientY+'px';
        if(event.clientY<d.bounds.top+40)content.scrollTop-=14;else if(event.clientY>d.bounds.bottom-40)content.scrollTop+=14;
        const hit=document.elementFromPoint(event.clientX,event.clientY)?.closest('.queue-track');
        for(const row of content.querySelectorAll('.drop-before,.drop-after'))row.classList.remove('drop-before','drop-after');
        if(hit&&content.contains(hit)&&hit!==d.row){d.target=hit.dataset.queueId;d.after=event.clientY>hit.getBoundingClientRect().top+hit.offsetHeight/2;hit.classList.add(d.after?'drop-after':'drop-before');}else d.target='';
      });
      const finish=(event,cancel)=>{const d=this.drag;if(!d||event.pointerId!==d.pointerId)return;this.drag=null;d.row.classList.remove('dragging');d.ghost.remove();for(const row of content.querySelectorAll('.drop-before,.drop-after'))row.classList.remove('drop-before','drop-after');try{d.handle.releasePointerCapture(d.pointerId);}catch{}if(!cancel&&d.target)this.bridge.reorderQueue(d.id,d.target,d.after);};
      content.addEventListener('pointerup',event=>finish(event,false));content.addEventListener('pointercancel',event=>finish(event,true));
      content.addEventListener('keydown',event=>{const handle=event.target.closest('.queue-grip');if(!handle||!['ArrowUp','ArrowDown'].includes(event.key))return;event.preventDefault();this.bridge.moveQueue(handle.closest('.queue-track').dataset.queueId,event.key==='ArrowUp'?-1:1,true,'grip');});
      $('#queue-dialog').addEventListener('close',()=>{if(this.drag)finish({pointerId:this.drag.pointerId},true);});
    }
    snapshot(){return {preferences:{...this.preferences},playlists:this.data.playlists.map(item=>({...item,trackIds:[...item.trackIds]})),playlistStorage:this.storage,selectedPlaylist:this.selected,sleep:this.sleep?{remainingMs:Math.max(0,this.sleep.deadline-Date.now()),fadeMs:this.sleep.fadeMs,factor:this.sleepFactor}:null};}
  }
  window.NightwaveListening=Listening;
})();
