(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const {groupLyricLines,visibleLyricLines,resolveLyricOffset,shiftedLyricTime,audioTimeForLyric}=window.NightWaveLyrics;
  const $$ = selector => Array.from(document.querySelectorAll(selector));
  const icon = name => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
  const placeholder = 'assets/library-placeholder.svg';
  const palettes = [
    {color:['#69374c','#343260','#192e4c'],accent:'#d4b5f1'},
    {color:['#1d5862','#254549','#172d48'],accent:'#a2d7d5'},
    {color:['#57245f','#37245f','#57253f'],accent:'#d0afff'}
  ];
  const demoTracks = [
    {id:'night',title:'夜航',album:'夜航',lyrics:['城市慢慢安静下来','风穿过窗台','把今天的心事放开','让夜色陪着我醒来','灯火落进人海','把梦留给下一站']},
    {id:'tides',title:'潮汐',album:'潮汐',lyrics:['晚风吹过海面','有一束光搁浅','让潮汐带走疲倦','在浪花里遇见明天','听远方慢慢靠岸','心事也有了答案']},
    {id:'echoes',title:'回声',album:'回声',lyrics:['路灯照着旧街口','影子走得很温柔','把回声收进口袋','陪我走过这片人海','还没说完的以后','写进今晚的宇宙']}
  ].map(track => ({...track,artist:'原创演示音轨',duration:48,format:'演示音轨',audioUrl:`assets/${track.id}.wav`,coverUrl:`assets/${track.id}.jpg`,lyrics:track.lyrics.map((text,index)=>({time:index*8,text}))}));
  let tracks = [], trackById = new Map(), transientTrack = null;
  const audio = $('#audio');
  const main = $('#main-content');
  const immersive = $('#immersive');
  const queue = $('#queue-dialog');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const nativeAudioPreferred=/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
  const views = ['home','favorites','recent','albums','playlists'];
  function parseRoute(hash=location.hash){
    const route=String(hash).replace(/^#/,''),albumMatch=/^album\/(.+)$/.exec(route);
    if(albumMatch){try{return {view:'albums',albumTitle:decodeURIComponent(albumMatch[1])};}catch{}}
    return {view:views.includes(route)?route:'home',albumTitle:''};
  }
  const initialRoute=parseRoute();
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('nightwave-preferences') || '{}') || {}; } catch {}
  const savedIds = value => Array.isArray(value) ? value.filter(id=>typeof id==='string'&&id.length<=200).slice(0,5000) : [];
  const savedPlayback = saved.lastPlayback&&typeof saved.lastPlayback.id==='string'&&saved.lastPlayback.id.length<=200&&Number.isFinite(saved.lastPlayback.time)?{id:saved.lastPlayback.id,time:Math.max(0,Math.min(604800,saved.lastPlayback.time))}:null;
  const state = {
    index:-1,view:initialRoute.view,albumTitle:initialRoute.albumTitle,
    favorites:new Set(savedIds(saved.favorites)),recent:savedIds(saved.recent).slice(0,200),
    listeningHistory:{},sharedPositions:{},lastPlayback:savedPlayback,lastFavoritePlayback:typeof saved.lastFavoritePlayback==='string'?saved.lastFavoritePlayback:null,visualizer:saved.visualizer!==false,
    volume:Number.isFinite(saved.volume)?Math.min(1,Math.max(0,saved.volume)):.65,
    motion:reduced.matches?false:saved.motion!==false,shuffle:false,repeat:true,query:'',lyric:-1,seekDragging:false,
    mode:'loading',refreshing:false,error:'',warning:'',scannedAt:'',artist:'',album:'',scope:['all','favorites','recent'].includes(saved.scope)?saved.scope:'all',sort:['default','title-asc','title-desc','artist','album','duration-asc','duration-desc','favorites','recent','added'].includes(saved.sort)?saved.sort:'default',discovered:window.NightwaveLibraryTools?.readDiscovery()||{}
  };
  let graph=null,requestId=0,returnFocus=null,toastTimer=null,previousVolume=state.volume||.65,animation=null,initialPlaybackRestored=false,positionRestorePending=false,lastPositionTrack='',lastPositionTime=0;
  let renderedRows=new Map(),activeRow=null,queueRows=new Map(),activeQueueRow=null,queueDirty=true,lyricLines=[],lyricGroups=[],lyricGroupByLine=[];
  let handoffPlaying=false,coverAnimation=null,immersiveAnimation=null,immersiveClosing=false,energyLevel=0;
  let paletteRevision=0,paletteCover='',artworkLayer=0,focusMode=false,focusIdleTimer=null,midnightNavTimer=null,lastFocusActivity=0,midnightControlsHovered=false,fullscreenOwned=false,fullscreenPending=false,fullscreenCancel=false,fullscreenState=false,fullscreenExitedAt=-Infinity,sceneInstrumental=false;
  let listening=null,queueIds=[],queueSource='library',queueMode='',sleepFactor=1,atmosphereIntensity=.75,volumeMutable=true,sleepStopped=false;
  let lyricLayoutDirty=true,lyricOffsets=[],lyricHeights=[],lyricWindowHeight=0,lastLyricProgress='',lastLyricOptions='',lastSpectrumAt=-Infinity,lastVisualAt=-Infinity;
  const lyricList=$('#lyric-list');
  let meteors=null;try{if(window.NightwaveMeteorField)meteors=new window.NightwaveMeteorField($('#meteor-canvas'));}catch{/* A missing visual canvas must never stop audio controls. */}
  const currentTrack = () => transientTrack || tracks[state.index] || null;
  const availableFavorites = () => tracks.filter(track=>state.favorites.has(track.id));
  const availableRecent = () => state.recent.map(id=>trackById.get(id)).filter(Boolean);
  const replayTracks=()=>tracks.filter(track=>(state.listeningHistory[track.id]?.count||0)>=2).sort((a,b)=>{
    const score=track=>{const entry=state.listeningHistory[track.id];return entry.count/(1+Math.max(0,Date.now()/1000-entry.lastPlayed)/2592000);};
    return score(b)-score(a);
  }).slice(0,12);
  let listeningSession=null;
  function measureListening(){
    const track=currentTrack(),now=performance.now(),position=audio.currentTime;
    if(!track)return;
    if(!listeningSession||listeningSession.id!==track.id)listeningSession={id:track.id,seconds:0,counted:false,at:now,position};
    const session=listeningSession,elapsed=(now-session.at)/1000,advance=position-session.position;
    session.at=now;session.position=position;
    if(!audio.paused&&!audio.seeking&&advance>0&&elapsed>0&&elapsed<5&&advance<=elapsed*Math.max(1,audio.playbackRate)+.5)session.seconds+=Math.min(elapsed,advance/Math.max(.1,audio.playbackRate));
    const length=Number.isFinite(audio.duration)?audio.duration:track.duration,threshold=length>0?Math.min(30,length/2):30;
    if(!session.counted&&session.seconds>=threshold){session.counted=true;const eventId=crypto.randomUUID().replaceAll('-','');window.NightwaveProfileSync?.push({kind:'listen',id:track.id,eventId});}
  }
  function persist() { try { localStorage.setItem('nightwave-preferences',JSON.stringify({favorites:[...state.favorites],recent:state.recent,lastPlayback:state.lastPlayback,lastFavoritePlayback:state.lastFavoritePlayback,volume:state.volume,motion:state.motion,visualizer:state.visualizer,sort:state.sort,scope:state.scope})); } catch {} }
  function rememberPlaybackPosition(force=false) {
    const track=currentTrack();if(!track||(audio.paused&&state.lastPlayback?.id!==track.id)||(positionRestorePending&&state.lastPlayback?.id===track.id))return;
    const time=Math.max(0,Number.isFinite(audio.currentTime)?audio.currentTime:0);
    if(!force&&lastPositionTrack===track.id&&Math.abs(time-lastPositionTime)<5)return;
    state.sharedPositions[track.id]={time,updatedAt:Date.now()/1000};state.lastPlayback={id:track.id,time};window.NightwaveProfileSync?.push({kind:'position',id:track.id,value:time});lastPositionTrack=track.id;lastPositionTime=time;persist();syncShortcutCounts();
  }
  function formatTime(seconds) { if(!Number.isFinite(seconds)||seconds<0)return '0:00';const s=Math.floor(seconds);return `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`; }
  function notify(text) { clearTimeout(toastTimer);$('#toast').textContent=text;$('#toast').hidden=false;toastTimer=setTimeout(()=>{$('#toast').hidden=true;},3500); }
  function safeUrl(value,fallback='') {
    if(typeof value!=='string'||!value||value.length>4096||/^[a-z][a-z\d+.-]*:/i.test(value)||/^[\\/]{2}/.test(value)||value.includes('\\'))return fallback;
    try { const url=new URL(value,document.baseURI);return url.origin===location.origin ? url.pathname+url.search : fallback; } catch { return fallback; }
  }
  function normalizeTracks(items) {
    const seen=new Set(),result=[];
    for(const item of items) {
      if(!item||typeof item!=='object'||typeof item.id!=='string'||!item.id||item.id.length>200||seen.has(item.id))continue;
      const audioUrl=safeUrl(item.audioUrl);if(!audioUrl)continue;
      seen.add(item.id);
      const text=(value,fallback)=>typeof value==='string'&&value.trim()?value.trim().slice(0,2048):fallback;
      const lyrics=Array.isArray(item.lyrics)?item.lyrics.filter(line=>line&&Number.isFinite(line.time)&&line.time>=0&&typeof line.text==='string'&&line.text.trim()).slice(0,10000).map(line=>({time:line.time,text:line.text.slice(0,4096),words:Array.isArray(line.words)?line.words.filter(word=>word&&Number.isFinite(word.time)&&word.time>=0&&typeof word.text==='string').slice(0,2000):[]})).sort((a,b)=>a.time-b.time):[];
      const palette=palettes[result.length%palettes.length];
      const metadataSources=item.metadataSources&&typeof item.metadataSources==='object'&&!Array.isArray(item.metadataSources)?Object.fromEntries(Object.entries(item.metadataSources).filter(([field,source])=>typeof field==='string'&&typeof source==='string').slice(0,40).map(([field,source])=>[field.slice(0,40),source.slice(0,100)])):{};
      result.push({id:item.id,title:text(item.title,'未命名歌曲'),artist:text(item.artist,'未知歌手'),album:text(item.album,'未知专辑'),albumArtist:text(item.albumArtist,''),trackNumber:item.trackNumber,discNumber:item.discNumber,year:text(item.year,''),fileName:text(item.fileName,item.title),sourceId:text(item.sourceId,'local'),duration:Number.isFinite(item.duration)&&item.duration>0?item.duration:0,format:text(item.format,'音频').slice(0,40),audioUrl,coverUrl:safeUrl(item.coverUrl,placeholder),lyrics,plainLyrics:typeof item.plainLyrics==='string'?item.plainLyrics.slice(0,200000).trim():'',instrumental:item.instrumental===true,metadataSources,scrapeState:typeof item.scrapeState==='string'?item.scrapeState.slice(0,40):'',scrapeMessage:typeof item.scrapeMessage==='string'?item.scrapeMessage.slice(0,4096):'',scrapeMissing:Array.isArray(item.scrapeMissing)?item.scrapeMissing.filter(field=>typeof field==='string').slice(0,20):[],...palette,index:result.length});
    }
    return result;
  }
  function albumGroups(items) {
    const albums=new Map(),natural=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'});
    const number=value=>{const match=String(value||'').match(/\d+/);return match?Number(match[0]):Infinity;};
    for(const track of items){
      const owner=track.albumArtist||track.artist,key=JSON.stringify([track.sourceId||'local',owner,track.album]);
      let album=albums.get(key);
      if(!album){album={key,title:track.album,tracks:[],artists:new Set()};albums.set(key,album);}
      album.tracks.push(track);album.artists.add(owner);
    }
    for(const album of albums.values())album.tracks.sort((a,b)=>(number(a.discNumber)-number(b.discNumber))||(number(a.trackNumber)-number(b.trackNumber))||natural.compare(a.fileName||a.title,b.fileName||b.title));
    return [...albums.values()];
  }
  function albumByTitle(key){const albums=albumGroups(tracks);return albums.find(album=>album.key===key)||albums.find(album=>album.title===key)||null;}
  function selectVisibleTracks(items){return window.NightwaveLibraryTools?window.NightwaveLibraryTools.select(items,state):items;}
  function browsingTracks(){return state.view==='favorites'?availableFavorites():state.view==='recent'?availableRecent():state.view==='playlists'&&listening?.selectedList()?listening.items():tracks;}
  function hasLibraryFilter(){return Boolean(state.query.trim()||state.artist||state.album||state.scope!=='all');}
  function syncLibraryTools(){
    const tools=$('#library-tools');tools.hidden=!tracks.length||state.mode==='loading'||state.mode==='error'||Boolean(state.albumTitle)||(state.view==='playlists'&&!listening?.selectedList());if(tools.hidden)return;
    const base=browsingTracks(),facets=window.NightwaveLibraryTools?.facets(base,state)||{artists:[],albums:[]};
    for(const [id,field,choices,label] of [['filter-artist','artist',facets.artists,'全部歌手'],['filter-album','album',facets.albums,'全部专辑']]){
      const select=$('#'+id),selected=state[field],options=[new Option(label,'')];
      for(const item of choices)options.push(new Option(`${item.value} · ${item.count}`,item.value));
      if(selected&&!choices.some(item=>item.value===selected))options.push(new Option(`${selected} · 0`,selected));
      select.replaceChildren(...options);select.value=selected;
    }
    $('#filter-scope').value=state.scope;$('#sort-tracks').value=state.sort;$('#filter-count').textContent=`显示 ${selectVisibleTracks(base).length} / ${base.length} 首`;
    $('#reset-filters').disabled=!hasLibraryFilter()&&state.sort==='default';
  }
  function albumCard(album) {
    const track=album.tracks[0],artist=album.artists.size===1?[...album.artists][0]:'群星';
    return `<article class="album-card" data-album="${escape(album.key)}"><button type="button" class="album-cover-button" data-album-open="${escape(album.key)}" aria-label="查看${escape(album.title)}专辑曲目"><img class="album-cover" src="${escape(track.coverUrl)}" alt="${escape(album.title)}专辑封面" loading="lazy" width="640" height="640"><span class="album-open-hint">${icon('list')}查看曲目</span></button><button type="button" class="album-card-meta" data-album-open="${escape(album.key)}" aria-label="查看${escape(album.title)}专辑曲目"><strong title="${escape(album.title)}">${escape(album.title)}</strong><span title="${escape(artist)}">${escape(artist)} · ${album.tracks.length} 首</span></button></article>`;
  }
  function recentTrackCard(track) {
    return `<button type="button" class="recent-track ${track.index===state.index?'is-current':''}" data-track="${track.index}" aria-label="播放${escape(track.title)}"><img src="${escape(track.coverUrl)}" alt="" loading="lazy" width="48" height="48"><span class="recent-track-copy"><strong title="${escape(track.title)}">${escape(track.title)}</strong><small title="${escape(track.artist)}">${escape(track.artist)}</small></span><span class="recent-track-play" aria-hidden="true">${icon('play')}</span></button>`;
  }
  function trackRows(items,header=true,playlistId='',options={}) {
    const albumColumn=options.showAlbum===false?'<span class="track-album album-column-placeholder" aria-hidden="true"></span>':'<span class="track-album">专辑</span>';
    return `<div class="track-list">${header?`<div class="track-row list-head"><span>#</span><span>歌曲</span>${albumColumn}<span>收藏</span><span>操作</span><span class="track-length">时长</span></div>`:''}${items.map((track,i)=>{
      const favorite=state.favorites.has(track.id),index=track.index,rowMotion=options.animateRows&&i<18?`style="--row-entry:${i}"`:'';
      return `<div class="track-row ${index===state.index?'is-current':''} ${options.animateRows&&i<18?'album-row-enter':''}" data-row="${index}" ${rowMotion}><span class="track-number" data-ordinal="${i+1}">${index===state.index&&!audio.paused?icon('wave'):String(i+1).padStart(2,'0')}</span><button class="track-select" data-track="${index}" type="button" aria-label="播放${escape(track.title)}"><img src="${escape(track.coverUrl)}" alt="" loading="lazy" width="49" height="49"><span><strong title="${escape(track.title)}">${escape(track.title)}</strong><span class="song-meta" title="${escape(track.artist)}">${escape(track.artist)}</span></span></button>${options.showAlbum===false?'<span class="track-album album-column-placeholder" aria-hidden="true"></span>':`<span class="track-album" title="${escape(track.album)}">${escape(track.album)}</span>`}<button type="button" class="icon-button" data-favorite="${index}" aria-label="${favorite?'取消收藏':'收藏'}${escape(track.title)}" aria-pressed="${favorite}">${icon('heart')}</button><button type="button" class="icon-button track-more" data-track-menu="${escape(track.id)}" data-playlist-id="${escape(playlistId)}" aria-label="${escape(track.title)}的更多操作" aria-haspopup="dialog"><span aria-hidden="true">···</span></button><span class="track-length">${track.duration?formatTime(track.duration):'—'}</span></div>`;
    }).join('')}</div>`;
  }
  function renderAlbumDetail(album){
    const cover=album.tracks[0],artist=[...album.artists].join('、');
    return `<div class="album-detail"><button type="button" class="album-detail-back" data-view="albums">${icon('disc')}返回专辑</button><section class="album-detail-hero"><img class="album-detail-cover" src="${escape(cover.coverUrl)}" alt="${escape(album.title)}专辑封面" width="640" height="640"><div class="album-detail-info"><p class="album-detail-eyebrow">专辑</p><h1>${escape(album.title)}</h1><p class="album-detail-artist">${escape(artist)}</p><p class="album-detail-count">${album.tracks.length} 首歌曲</p><button class="soft-button album-play-all" type="button" data-play-album="${escape(album.key)}">${icon('play')}播放全部</button></div></section><section class="album-detail-tracks"><div class="section-header"><h2>曲目</h2><span class="muted-count">${album.tracks.length} 首</span></div>${trackRows(album.tracks,true,'',{showAlbum:false,animateRows:true})}</section></div>`;
  }
  function empty(title,detail,name='disc') { return `<div class="empty-state">${icon(name)}<h2>${escape(title)}</h2><p>${escape(detail)}</p></div>`; }
  function syncLibraryStatus() {
    const label=state.mode==='demo'?'演示曲库':state.mode==='loading'?'正在读取曲库':'曲库';
    $('#library-mode').textContent=label;
    $('#library-count').textContent=state.mode==='error'?'暂时无法连接':state.mode==='loading'?'稍等一下，音乐马上到':`${tracks.length} 首${state.mode==='demo'?'原创演示音轨':'歌曲'}`;
    const refresh=$('#refresh-library');refresh.disabled=state.refreshing||state.mode==='loading';refresh.setAttribute('aria-busy',String(state.refreshing));
    refresh.querySelector('span').textContent=state.refreshing?'扫描中':'刷新曲库';
    $('#favorite-count').textContent=availableFavorites().length;
  }
  function syncShortcutCounts() {
    const favoriteCount=availableFavorites().length;
    $('#favorite-count').textContent=favoriteCount;
    const favoriteLabel=main.querySelector('[data-favorites-count]');if(favoriteLabel)favoriteLabel.textContent=`${favoriteCount} 首喜欢的歌`;
    const favoriteTrack=state.favorites.has(state.lastFavoritePlayback)&&trackById.get(state.lastFavoritePlayback);
    const favoriteCard=main.querySelector('.shortcut-favorites');
    if(favoriteCard){favoriteCard.classList.toggle('has-cover',Boolean(favoriteTrack?.coverUrl));if(favoriteTrack?.coverUrl){favoriteCard.style.setProperty('--shortcut-cover',`url(${JSON.stringify(favoriteTrack.coverUrl)})`);favoriteCard.title=`上次在收藏中播放 · ${favoriteTrack.title}`;}else{favoriteCard.style.removeProperty('--shortcut-cover');favoriteCard.removeAttribute('title');}}
    const recentTrack=(state.lastPlayback&&trackById.get(state.lastPlayback.id))||availableRecent()[0];
    const recentLabel=main.querySelector('[data-recent-caption]');if(recentLabel)recentLabel.textContent=recentTrack?`接着听 · ${recentTrack.title}`:availableRecent().length?'接着上一次的心情':'听过的歌，留在这里';
    const recentButton=main.querySelector('.shortcut-recent');if(recentButton){if(recentTrack)recentButton.title=`接着听《${recentTrack.title}》`;else recentButton.removeAttribute('title');recentButton.classList.toggle('has-cover',Boolean(recentTrack?.coverUrl));if(recentTrack?.coverUrl)recentButton.style.setProperty('--shortcut-cover',`url(${JSON.stringify(recentTrack.coverUrl)})`);else recentButton.style.removeProperty('--shortcut-cover');}
  }
  function setRowIndicator(row,playing) {
    if(!row)return;
    const indicator=row.querySelector('.track-number');if(!indicator)return;
    const mode=playing?'playing':indicator.dataset.ordinal;
    if(indicator.dataset.display===mode)return;
    indicator.dataset.display=mode;indicator.innerHTML=playing?icon('wave'):String(indicator.dataset.ordinal).padStart(2,'0');
  }
  function syncCurrentRows() {
    const row=renderedRows.get(state.index)||null,playing=Boolean(currentTrack()&&!audio.paused&&!audio.ended);
    if(activeRow&&activeRow!==row){activeRow.classList.remove('is-current');activeRow.querySelector('.track-select')?.removeAttribute('aria-current');setRowIndicator(activeRow,false);}
    if(row){row.classList.add('is-current');row.querySelector('.track-select')?.setAttribute('aria-current','true');setRowIndicator(row,playing);}
    activeRow=row;
  }
  function cacheViewRows() {
    renderedRows=new Map(Array.from(main.querySelectorAll('[data-row]'),row=>[Number(row.dataset.row),row]));activeRow=null;syncCurrentRows();
  }
  function reconcileTrackRows(items,list) {
    const keep=new Set(items.map(track=>track.index));
    for(const [index,row] of renderedRows)if(!keep.has(index)){row.remove();renderedRows.delete(index);if(activeRow===row)activeRow=null;}
    const header=list.querySelector('.list-head');let cursor=header?header.nextElementSibling:list.firstElementChild;
    for(const [position,track] of items.entries()){
      let row=renderedRows.get(track.index);
      if(!row){const template=document.createElement('template');template.innerHTML=trackRows([track],false);row=template.content.querySelector('.track-row');renderedRows.set(track.index,row);}
      if(row!==cursor)list.insertBefore(row,cursor);else cursor=cursor.nextElementSibling;
      const indicator=row.querySelector('.track-number');indicator.dataset.ordinal=position+1;if(row!==activeRow)setRowIndicator(row,false);
    }
    syncCurrentRows();
  }
  function syncCollectionRows() {
    if(state.view!=='favorites'&&state.view!=='recent')return;
    const items=selectVisibleTracks(state.view==='favorites'?availableFavorites():availableRecent()),list=main.querySelector('.track-list');
    if(!list||!items.length){renderView(false);return;}
    reconcileTrackRows(items,list);
    const count=main.querySelector('[data-collection-count]');if(count)count.textContent=`${items.length} 首歌曲`;
    const playAll=main.querySelector('[data-play-collection]');if(playAll)playAll.dataset.playCollection=items[0].id;
    syncCurrentRows();syncLibraryTools();
  }
  let discoveryKeys=[],discoveryHistoryReady=false;
  let previousDiscovery=[];try{previousDiscovery=JSON.parse(localStorage.getItem('nightwave-album-discovery')||'[]');if(!Array.isArray(previousDiscovery))previousDiscovery=[];}catch{}
  function discoveryAlbums(albums){
    const limit=matchMedia('(min-width:1200px)').matches&&document.documentElement.dataset.nwTheme!=='flow'?8:6;
    const byKey=new Map(albums.map(album=>[album.key,album]));
    discoveryKeys=discoveryKeys.filter(key=>byKey.has(key));
    if(discoveryKeys.length<Math.min(limit,albums.length)){
      const candidates=albums.filter(album=>!discoveryKeys.includes(album.key));
      const picked=window.NightwaveAlbumDiscovery(candidates,{history:state.listeningHistory,recent:state.recent,previous:previousDiscovery,limit:limit-discoveryKeys.length});
      discoveryKeys.push(...picked.map(album=>album.key));
      try{localStorage.setItem('nightwave-album-discovery',JSON.stringify(discoveryKeys));}catch{}
    }
    return discoveryKeys.slice(0,limit).map(key=>byKey.get(key));
  }
  function renderView(animate=true) {
    const filtered=selectVisibleTracks(tracks),albums=albumGroups(filtered),titles={home:'曲库',favorites:'收藏',recent:'最近播放',albums:'专辑',playlists:'我的歌单'};
    let content='';
    const status=state.error||state.warning;
    const banner=status?`<div class="library-notice" role="status">${escape(status)}</div>`:'';
    if(state.mode==='loading')content=`<div class="page-title"><h1>${titles[state.view]}</h1></div>${empty('正在读取曲库','首次扫描可能需要一点时间。','disc')}`;
    else if(state.mode==='error')content=`<div class="page-title"><h1>${titles[state.view]}</h1></div>${empty('曲库暂时没有连上',state.error||'请检查曲库服务，再点右上角刷新重试。','disc')}`;
    else if(state.view==='playlists')content=listening?listening.view(trackRows):empty('正在读取歌单','稍等一下。','list');
    else if(!tracks.length)content=`<div class="page-title"><h1>${titles[state.view]}</h1><span>曲库 · 0 首</span></div>${banner}${empty('曲库里暂时没有歌曲',state.warning||'放入音乐文件后，点右上角“刷新曲库”。','disc')}`;
    else if(state.albumTitle){const album=albumByTitle(state.albumTitle);content=album?renderAlbumDetail(album):`<button type="button" class="album-detail-back" data-view="albums">${icon('disc')}返回专辑</button>${empty('没有找到这张专辑','曲库可能刚刚发生变化，请返回专辑列表。','disc')}`;}
    else if(state.view==='home') {
      const recent=hasLibraryFilter()?[]:selectVisibleTracks(availableRecent()).slice(0,9);
      content=`<div class="page-title"><div><h1>曲库</h1></div><span>${state.mode==='demo'?'原创演示音轨':'曲库'} · ${tracks.length} 首</span></div>${banner}${hasLibraryFilter()?'':`<div class="shortcut-grid"><button type="button" class="shortcut shortcut-roam" data-roam><strong>漫游</strong><small>下一首，交给偶然。</small><span class="roam-action">${icon('play')}开始播放</span></button><button type="button" class="shortcut shortcut-favorites" data-view="favorites">${icon('heart')}<strong>收藏</strong><small data-favorites-count>${availableFavorites().length} 首喜欢的歌</small></button><button type="button" class="shortcut shortcut-recent" data-view="recent">${icon('clock')}<strong>最近播放</strong><small data-recent-caption>${availableRecent().length?'接着上一次的心情':'听过的歌，留在这里'}</small></button></div>`}${recent.length?`<section class="home-recent-section"><div class="section-header"><h2>最近播放</h2><a href="#recent" class="text-link">查看全部</a></div><div class="recent-track-grid">${recent.map(recentTrackCard).join('')}</div></section>`:''}${!hasLibraryFilter()&&replayTracks().length?`<section class="home-recent-section"><div class="section-header"><h2>继续回味</h2><button class="soft-button" type="button" data-play-replay>播放全部</button></div><div class="recent-track-grid">${replayTracks().map(recentTrackCard).join('')}</div></section>`:''}<section><div class="section-header"><h2>${hasLibraryFilter()?'匹配的专辑':'挖掘专辑'}</h2>${hasLibraryFilter()?'':'<a href="#albums" class="text-link">查看全部</a>'}</div>${filtered.length?`<div class="album-grid">${(hasLibraryFilter()?albums:discoveryAlbums(albums)).map(albumCard).join('')}</div>`:empty('没有匹配的歌曲','换一个歌手、专辑，或清除筛选再试。','search')}</section>${filtered.length?`<section class="home-song-section"><div class="section-header"><h2>${hasLibraryFilter()?'匹配歌曲':'全部歌曲'}</h2><span class="muted-count">${filtered.length} 首</span></div>${trackRows(filtered)}</section>`:''}`;
    } else if(state.view==='albums')content=`<div class="page-title"><div><h1>专辑</h1><p>${albums.length} 张专辑</p></div></div>${banner}${albums.length?`<div class="album-grid">${albums.map(albumCard).join('')}</div>`:empty('没有匹配的专辑','试试其他关键词。','search')}`;
    else {
      const isFavorite=state.view==='favorites',base=isFavorite?availableFavorites():availableRecent(),items=selectVisibleTracks(base);
      content=`<div class="collection-header"><div class="collection-art">${icon(isFavorite?'heart':'clock')}</div><div><h1>${titles[state.view]}</h1><p data-collection-count>${items.length} 首歌曲</p>${items.length?`<button class="soft-button" type="button" data-play-collection="${escape(items[0].id)}">${icon('play')}播放全部</button>`:''}</div></div>${banner}${items.length?trackRows(items):base.length?empty('没有匹配的歌曲','换一个筛选条件，或清除筛选再试。','search'):empty(isFavorite?'给喜欢的声音留个位置':'还没有播放记录',isFavorite?'点歌曲旁边的爱心，就能在这里找到它。':'播放一首歌，它会出现在这里。',isFavorite?'heart':'clock')}`;
    }
    void window.NightwaveMotion.replace(main,()=>{main.innerHTML=`<div class="${animate?'view-in':'view-static'}">${content}</div>`;cacheViewRows();syncShortcutCounts();},animate);
    $$('[data-nav]').forEach(link=>{const active=link.dataset.nav===state.view;link.classList.toggle('active',active);if(active)link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');});
    syncLibraryStatus();syncLibraryTools();document.title=state.albumTitle?`${albumByTitle(state.albumTitle)?.title||'专辑'} · 夜航`:`${titles[state.view]} · 夜航`;
  }
  function renderQueue() {
    if(!queueDirty){syncQueueCurrent();return;}
    const items=queuedTracks();$('#queue-count').textContent=`${items.length} 首歌曲`;
    const queueContent=$('#queue-content'),focused=document.activeElement,focusLabel=queueContent.contains(focused)?focused.getAttribute('aria-label'):null;
    window.NightwaveMotion.list(queueContent,()=>{queueContent.innerHTML=items.length?items.map((track,position)=>`<div class="queue-track ${track.index===state.index?'active':''} ${position<18?'queue-enter':''}" data-queue-id="${escape(track.id)}" data-queue-index="${track.index}" style="--queue-entry:${Math.min(position,16)}"><button type="button" class="queue-grip" aria-label="拖动${escape(track.title)}排序，或用上下箭头移动">${icon('grip')}</button><button type="button" class="queue-select" data-track="${track.index}"><img src="${escape(track.coverUrl)}" alt="" loading="lazy" width="42" height="42"><span><strong>${escape(track.title)}</strong><span class="song-meta">${escape(track.artist)} · ${track.duration?formatTime(track.duration):'时长未知'}</span></span></button><span class="queue-moves"><button type="button" data-queue-remove="${escape(track.id)}" aria-label="从队列移除${escape(track.title)}">${icon('close')}</button><button type="button" data-listening="queue-up" data-track-id="${escape(track.id)}" aria-label="上移${escape(track.title)}" ${position===0?'disabled':''}>${icon('up')}</button><button type="button" data-listening="queue-down" data-track-id="${escape(track.id)}" aria-label="下移${escape(track.title)}" ${position===items.length-1?'disabled':''}>${icon('down')}</button></span></div>`).join(''):empty('播放队列还是空的','选择一首歌曲，开始听吧。');});
    if(focusLabel){const target=Array.from(queueContent.querySelectorAll('button')).find(button=>button.getAttribute('aria-label')===focusLabel&&!button.disabled)||queueContent.querySelector('button');(target||$('#close-queue')).focus({preventScroll:true});}
    queueRows=new Map(Array.from($('#queue-content').querySelectorAll('[data-queue-index]'),row=>[Number(row.dataset.queueIndex),row]));activeQueueRow=null;queueDirty=false;syncQueueCurrent();
  }
  function queuedTracks(){return queueIds.map(id=>trackById.get(id)).filter(Boolean);}
  function queueStorageMode(mode=state.mode){return mode+'-'+(window.NightwaveDeviceSource?.get()||'local');}
  function setQueue(items,source='collection'){
    const ids=[...new Set(items.map(track=>track.id).filter(id=>trackById.has(id)))].slice(0,5000);
    const changed=JSON.stringify(queueIds)!==JSON.stringify(ids);queueIds=ids;queueSource=source;listening?.saveQueue(queueIds,queueSource,queueStorageMode());if(changed){queueDirty=true;if(queue.open)renderQueue();}
  }
  let queueOrderedIds=[];
  function startCollection(items,selectedId,source='collection'){
    queueOrderedIds=items.map(track=>track.id);
    let ordered=[...items];
    if(state.shuffle){ordered=ordered.filter(track=>track.id!==selectedId);for(let i=ordered.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[ordered[i],ordered[j]]=[ordered[j],ordered[i]];}const selected=items.find(track=>track.id===selectedId);if(selected)ordered.unshift(selected);}
    setQueue(ordered,source);
  }
  function toggleShuffle(){
    state.shuffle=!state.shuffle;
    if(state.shuffle){queueOrderedIds=[...queueIds];startCollection(queuedTracks(),currentTrack()?.id,queueSource);}
    else{const ids=[...queueOrderedIds.filter(id=>queueIds.includes(id)),...queueIds.filter(id=>!queueOrderedIds.includes(id))];setQueue(ids.map(id=>trackById.get(id)).filter(Boolean),queueSource);}
    $$('[data-action=shuffle]').forEach(button=>button.setAttribute('aria-pressed',String(state.shuffle)));
    notify(state.shuffle?'已开启随机播放':'已关闭随机播放');
  }
  function reorderQueue(id,target,after){
    if(id===target||!queueIds.includes(id)||!queueIds.includes(target))return;
    const ids=queueIds.filter(item=>item!==id);ids.splice(ids.indexOf(target)+(after?1:0),0,id);setQueue(ids.map(id=>trackById.get(id)),queueSource);
    $('#queue-announcement').textContent=`${trackById.get(id)?.title||'歌曲'}已移到第 ${queueIds.indexOf(id)+1} 首。`;
  }
  function moveQueue(id,direction,focus=false,control=''){
    const position=queueIds.indexOf(id),target=queueIds[position+direction];if(position<0||!target)return;reorderQueue(id,target,direction>0);
    if(focus){const row=queueRows.get(trackById.get(id)?.index);const button=control==='grip'?row?.querySelector('.queue-grip'):row?.querySelector(`[data-listening="queue-${direction>0?'down':'up'}"]`);if(button&&!button.disabled)button.focus({preventScroll:true});else row?.querySelector('.queue-grip')?.focus({preventScroll:true});}
  }
  function syncQueueCurrent() {
    if(queueDirty)return;
    const row=queueRows.get(state.index)||null;
    if(activeQueueRow&&activeQueueRow!==row){activeQueueRow.classList.remove('active');activeQueueRow.removeAttribute('aria-current');}
    if(row){row.classList.add('active');row.setAttribute('aria-current','true');}
    activeQueueRow=row;
  }
  function isInstrumentalTrack(track) {
    if(track?.instrumental)return true;
    const lines=track?.lyrics?.map(line=>line.text.trim())||[];
    const marker=text=>/^(?:纯音乐[，,、。\s]*(?:请欣赏)?|instrumental)$/i.test(text);
    return lines.length>0&&lines.length<=5&&lines.some(marker)&&lines.every(text=>marker(text)||/^(?:作曲|作词|编曲|制作人|composer|arranger)\s*[:：]/i.test(text));
  }
  const lyricSegmenters=(()=>{if(typeof Intl.Segmenter!=='function')return{};try{return{default:new Intl.Segmenter(undefined,{granularity:'word'}),zh:new Intl.Segmenter('zh-CN',{granularity:'word'}),ja:new Intl.Segmenter('ja',{granularity:'word'}),ko:new Intl.Segmenter('ko',{granularity:'word'})};}catch{return{};}})();
  function splitLyricWords(text) {
    const segmenter=/[\u3040-\u30ff]/u.test(text)?lyricSegmenters.ja:/[\uac00-\ud7af]/u.test(text)?lyricSegmenters.ko:/[\u3400-\u9fff]/u.test(text)?lyricSegmenters.zh:lyricSegmenters.default;
    if(segmenter)return Array.from(segmenter.segment(text),part=>({text:part.segment,word:Boolean(part.isWordLike)}));
    const parts=text.match(/\s+|[\u3400-\u9fff]|[^\s]/gu)||[];
    return parts.map(part=>({text:part,word:/[\p{L}\p{N}\u3400-\u9fff]/u.test(part)}));
  }
  function renderLyrics() {
    const track=currentTrack();sceneInstrumental=isInstrumentalTrack(track);
    const lyrics=sceneInstrumental?[]:track?.lyrics||[];state.lyric=-1;lyricLayoutDirty=true;lastLyricProgress='';
    immersive.classList.toggle('instrumental-scene',sceneInstrumental);$('#instrumental-view').hidden=!sceneInstrumental;
    $('#instrumental-album').textContent=track?.album||'';$('#lyric-window').setAttribute('aria-hidden',String(sceneInstrumental));meteors?.setInstrumental(sceneInstrumental);
    $('#lyric-list').style.transform='';$('#lyric-window').classList.toggle('without-lyrics',!lyrics.length);
    $('#lyric-window').classList.toggle('with-plain-lyrics',Boolean(!sceneInstrumental&&!lyrics.length&&track?.plainLyrics));
    if(!lyrics.length){lyricLines=[];if(track?.plainLyrics&&!sceneInstrumental){$('#lyric-list').replaceChildren(...track.plainLyrics.split(/\r?\n/).slice(0,5000).map(line=>{const text=document.createElement('p');text.className='plain-lyric-line';text.textContent=line||'\u00a0';return text;}));return;}const text=document.createElement('p');text.className='lyric-empty';text.textContent=sceneInstrumental?'纯音乐':track?'暂无歌词，听听音乐就好。':'选一首歌，开始听吧。';$('#lyric-list').replaceChildren(text);return;}
    ({groups:lyricGroups,byLine:lyricGroupByLine}=groupLyricLines(lyrics));
    const visible=visibleLyricLines(lyricGroups,listening?.preferences?.lyricLanguage||'both');
    lyricLines=lyrics.map((line,index)=>{
      const button=document.createElement('button');button.className='lyric-line';button.hidden=!visible.has(index);button.type='button';button.dataset.lyric=index;button.setAttribute('aria-label',`跳到${formatTime(line.time)}：${line.text}`);
      const group=lyricGroups[lyricGroupByLine[index]]||[index];if(group.length>1)button.classList.add(index===group[0]?'paired-origin':'paired-translation');
      const label=document.createElement('span');label.className='lyric-text';let wordIndex=0;
      const timed=line.words?.length&&line.words.map(word=>word.text).join('')===line.text;
      button.wordTimes=timed?line.words.map(word=>word.time):[];
      (timed?line.words.map(word=>({text:word.text,word:true})): [{text:line.text,word:false}]).forEach(part=>{if(!part.word){label.append(document.createTextNode(part.text));return;}const word=document.createElement('span');word.className='lyric-token';word.dataset.word=String(wordIndex++);word.dataset.wordText=part.text;const ink=document.createElement('span');ink.className='lyric-token-ink';ink.textContent=part.text;word.append(ink);label.append(word);});
      button.lyricTokens=Array.from(label.querySelectorAll('.lyric-token'));button.lyricWeights=button.lyricTokens.map(word=>Math.max(1,Array.from(word.textContent).length));button.lyricWeightTotal=button.lyricWeights.reduce((sum,weight)=>sum+weight,0);
      const progress=document.createElement('span');progress.className='lyric-progress';progress.setAttribute('aria-hidden','true');button.append(label,progress);return button;
    });$('#lyric-list').replaceChildren(...lyricLines);updateLyrics();
  }
  function syncFavorites() { const track=currentTrack(),favorite=track?state.favorites.has(track.id):false;$$('.favorite-action').forEach(button=>{button.disabled=!track||Boolean(transientTrack);button.setAttribute('aria-pressed',String(favorite));button.setAttribute('aria-label',favorite?'取消收藏当前歌曲':'收藏当前歌曲');});$('#favorite-count').textContent=availableFavorites().length; }
  function syncTrackControls() {
    const track=currentTrack();
    $$('[data-action=toggle],[data-action=next],[data-action=previous],[data-action=shuffle],[data-action=repeat]').forEach(button=>{button.disabled=!track;});
    $('#dock-song').disabled=!track;syncFavorites();
  }
  function updateFlowStrip(){
    const strip=$('#flow-track-strip');if(!strip)return;
    const track=currentTrack(),items=queuedTracks(),position=Math.max(0,items.findIndex(item=>item.id===track?.id)),visible=items.slice(position,position+3);
    const key=JSON.stringify(visible.map(item=>[item.id,item.title,item.artist,item.coverUrl]));if(strip.dataset.contentKey===key)return;strip.dataset.contentKey=key;
    const render=()=>strip.replaceChildren(...visible.map(item=>{const button=document.createElement('button');button.type='button';button.className='flow-strip-track';button.setAttribute('aria-label','播放'+item.title);button.setAttribute('aria-current',String(item.id===track?.id));const image=document.createElement('img');image.src=item.coverUrl||placeholder;image.alt='';image.loading='lazy';const text=document.createElement('span');text.className='flow-strip-copy';const title=document.createElement('strong');title.textContent=item.title;const artist=document.createElement('small');artist.textContent=item.artist;text.append(title,artist);button.append(image,text);button.onclick=()=>void selectTrack(item.index,{play:true,resume:false});return button;}));
    const animate=document.documentElement.dataset.nwTheme==='flow'&&!immersive.hidden&&matchMedia('(min-width:901px)').matches;
    if(window.NightwaveMotion?.replace)void window.NightwaveMotion.replace(strip,render,animate);else render();
  }
  function upcomingTrack(){
    const current=currentTrack(),items=queuedTracks(),position=items.findIndex(item=>item.id===current?.id);if(position<0||sleepStopped)return null;
    if(position<items.length-1)return items[position+1];
    if(queueSource==='album'||(queueSource==='library'&&state.shuffle))return {id:'library-roam',title:'全曲库随机漫游'};
    return state.repeat?items[0]:null;
  }
  function updateUpcoming(){
    const hint=$('#flow-upcoming');if(!hint)return;
    const length=duration(),remaining=length-audio.currentTime,next=upcomingTrack(),show=Boolean(next&&length>0&&remaining>0&&remaining<=Math.min(20,length*.2));
    hint.classList.toggle('is-visible',show);hint.setAttribute('aria-hidden',String(!show));
    const title=hint.querySelector('strong');if(show&&title.textContent!==next.title)title.textContent=next.title;
  }
  function updateTrackUI(reset=true) {
    const track=currentTrack();
    const cover=track?.coverUrl||placeholder;
    document.documentElement.style.setProperty('--cover-url',`url(${JSON.stringify(cover)})`);
    listening?.syncCurrentTrack?.();refreshAlbumAtmosphere(cover);
    $$('.dock-cover,#big-cover,#phone-clock-cover').forEach(img=>{if(img.dataset.coverUrl!==cover){img.dataset.coverUrl=cover;delete img.dataset.fallback;if(window.NightwaveMotion)void window.NightwaveMotion.swap(img,cover);else img.src=cover;}img.alt=track?track.title+'封面':'音乐封面';});
    const textChanged=$('#player-title').textContent!==(track?.title||'暂无歌曲');
    $('#dock-title').textContent=track?.title||(state.mode==='loading'?'正在读取曲库':'暂无歌曲');$('#player-title').textContent=track?.title||'暂无歌曲';
    $('#dock-artist').textContent=track?.artist||'等一段喜欢的声音';$('#player-artist').textContent=track?.artist||'';$('#track-format').textContent=track?.format||'';$$('.flow-capsule-format').forEach(el=>el.textContent=track?.format||'');
    $('#phone-clock-title').textContent=track?.title||'NightWave';$('#phone-clock-artist').textContent=track?.artist||'正在播放';
    if(textChanged)window.NightwaveMotion?.trackText([$('#dock-title').parentElement,$('#player-title').parentElement]);
    if(reset){audio.currentTime=0;$$('.elapsed').forEach(el=>el.textContent='0:00');}
    renderLyrics();syncTrackControls();syncCurrentRows();syncQueueCurrent();updateTimeline();updateFlowStrip();
    if('mediaSession' in navigator&&typeof MediaMetadata!=='undefined') {
      try{navigator.mediaSession.metadata=track?new MediaMetadata({title:track.title,artist:track.artist,album:track.album,artwork:[{src:new URL(cover,location.href).href}]}):null;}catch{}
    }
  }
  function applyAlbumPalette(palette) {
    palette.color.forEach((color,index)=>document.documentElement.style.setProperty(`--c${index+1}`,color));
    document.documentElement.style.setProperty('--accent',palette.accent);document.documentElement.style.setProperty('--album-accent',palette.accent);meteors?.setPalette(palette);
  }
  function refreshAlbumAtmosphere(cover) {
    if(paletteCover===cover)return;paletteCover=cover;const revision=++paletteRevision;
    const fallback={color:['#563247','#302c63','#183b52'],accent:'#d5b5ff'};
    const palette=window.NightwaveAlbumColors?.read(cover,fallback)||Promise.resolve(fallback);
    void palette.then(value=>{if(revision===paletteRevision)applyAlbumPalette(value);}).catch(()=>{if(revision===paletteRevision)applyAlbumPalette(fallback);});
    // Only the current request may replace the cross-fade layers after decoding/baking.
    void window.NightwaveAmbientTextures.read(cover).then(texture=>{
      if(revision!==paletteRevision)return;
      const layers=$$('.immersive-art'),next=layers[artworkLayer++%layers.length],image=`url(${JSON.stringify(texture)})`;
      document.documentElement.style.setProperty('--ambient-art-url',image);
      const libraryAmbient=document.querySelector('body>.ambient');
      if(libraryAmbient){
        let libraryLayers=Array.from(libraryAmbient.querySelectorAll('.library-atmosphere-art'));
        if(!libraryLayers.length){for(let i=0;i<2;i++){const layer=document.createElement('div');layer.className='library-atmosphere-art';layer.setAttribute('aria-hidden','true');libraryAmbient.prepend(layer);libraryLayers.push(layer);}}
        const libraryNext=libraryLayers[(artworkLayer-1)%libraryLayers.length];libraryNext.style.backgroundImage=image;libraryLayers.forEach(layer=>layer.classList.toggle('is-visible',layer===libraryNext));
      }

      next.style.backgroundImage=image;layers.forEach(layer=>layer.classList.toggle('is-visible',layer===next));
      $$('.midnight-panel-art').forEach((layer,index)=>{const visible=index===layers.indexOf(next);if(visible)layer.style.backgroundImage=image;layer.classList.toggle('is-visible',visible);});
    }).catch(()=>{if(revision===paletteRevision){document.documentElement.style.removeProperty('--ambient-art-url');$$('.immersive-art,.library-atmosphere-art').forEach(layer=>layer.classList.remove('is-visible'));}});
  }
  function syncAtmosphere(){
    meteors?.setActive(Boolean(!immersive.hidden&&!immersiveClosing&&!document.hidden&&!audio.paused&&state.motion&&atmosphereIntensity>0&&!reduced.matches));
    scheduleFrame();
  }
  function revealFocusControls(force=false) {
    if(immersive.hidden)return;
    const now=performance.now();if(!force&&!immersive.classList.contains('focus-idle')&&now-lastFocusActivity<180)return;
    lastFocusActivity=now;clearTimeout(focusIdleTimer);const wasIdle=immersive.classList.contains('focus-idle');immersive.classList.remove('focus-idle');if(wasIdle)updateTimeline();
    clearTimeout(midnightNavTimer);immersive.classList.remove('midnight-nav-idle');
    if(!document.hidden&&document.documentElement.dataset.nwTheme==='midnight'&&matchMedia('(min-width:901px)').matches){
      midnightNavTimer=setTimeout(()=>{if(!immersive.hidden&&!document.hidden&&!document.querySelector('dialog[open]')&&!immersive.querySelector('.midnight-nav :focus-visible'))immersive.classList.add('midnight-nav-idle');},4500);
    }
    const midnightFocus=focusMode&&document.documentElement.dataset.nwTheme==='midnight'&&matchMedia('(min-width:901px)').matches;
    if(document.hidden||!focusMode||(audio.paused&&!midnightFocus))return;
    focusIdleTimer=setTimeout(()=>{if(focusMode&&!midnightControlsHovered&&(!audio.paused||midnightFocus)&&!immersive.hidden&&!document.hidden&&!document.querySelector('dialog[open]')&&!immersive.querySelector(':focus-visible')){immersive.classList.add('focus-idle');}},4500);
  }
  function setFocusMode(value){
    const next=Boolean(value);if(focusMode===next){if(!immersive.hidden)revealFocusControls(true);return;}
    focusMode=next;clearTimeout(focusIdleTimer);const applyFocus=()=>immersive.classList.toggle('focus-mode',focusMode);if(window.NightwaveMotion.focusArtwork)window.NightwaveMotion.focusArtwork(applyFocus);else applyFocus();immersive.classList.remove('focus-idle');$('#focus-mode').setAttribute('aria-pressed',String(focusMode));
    lyricLayoutDirty=true;if(!immersive.hidden)revealFocusControls(true);
  }
  function syncFullscreenMode(){
    const full=document.fullscreenElement===immersive;
    if(fullscreenState===full)return;fullscreenState=full;
    if(!full&&focusMode)fullscreenExitedAt=performance.now();
    // Cancel the opening fade before promotion to the native fullscreen surface.
    if(!immersiveClosing){immersiveAnimation?.cancel();immersiveAnimation=null;}coverAnimation?.cancel();coverAnimation=null;
    setFocusMode(full&&!immersive.hidden&&!immersiveClosing);
    $('#fullscreen-player').setAttribute('aria-pressed',String(full));$('#fullscreen-player').setAttribute('aria-label',full?'退出全屏':'进入全屏');
    if(!full){fullscreenOwned=false;if(!immersive.hidden&&!immersiveClosing)immersive.focus({preventScroll:true});}
    lyricLayoutDirty=true;meteors?.resize();syncAtmosphere();updateTimeline();
  }
  async function toggleFullscreen(){
    if(fullscreenPending)return;fullscreenPending=true;fullscreenCancel=false;
    try{
      if(document.fullscreenElement){await document.exitFullscreen();}
      else if(immersive.requestFullscreen){
        immersiveAnimation?.cancel();immersiveAnimation=null;coverAnimation?.cancel();coverAnimation=null;
        await immersive.requestFullscreen({navigationUI:'hide'});fullscreenOwned=document.fullscreenElement===immersive;
        if(fullscreenOwned&&(fullscreenCancel||immersive.hidden||immersiveClosing))await document.exitFullscreen();
      }else notify('这个浏览器暂时不支持全屏，播放页仍可正常使用。');
      syncFullscreenMode();
    }catch{fullscreenOwned=false;syncFullscreenMode();notify('这个浏览器暂时无法进入全屏，播放页仍可正常使用。');}
    finally{fullscreenPending=false;}
  }
  function handlePlayerEscape(){
    if(fullscreenPending){fullscreenCancel=true;return;}
    if(document.fullscreenElement){void toggleFullscreen();return;}
    if(focusMode){setFocusMode(false);return;}
    // Some browsers deliver Escape after fullscreenchange for the same keypress.
    if(performance.now()-fullscreenExitedAt<350)return;
    closeImmersive();
  }
  function applyLibrary(nextTracks,mode,payload={}) {
    const previous=currentTrack(),oldId=previous?.id,oldUrl=previous?.audioUrl;
    const snapshot=payload._snapshot===true;
    tracks=nextTracks;trackById=new Map(tracks.map(track=>[track.id,track]));queueDirty=true;
    state.mode=mode;state.error='';state.warning=typeof payload.warning==='string'?payload.warning.slice(0,4096):'';state.scannedAt=typeof payload.scannedAt==='string'?payload.scannedAt:'';
    if(queueMode!==queueStorageMode(mode)){const restored=listening?.restoreQueue(queueStorageMode(mode))||{ids:[],source:'library'};queueIds=restored.ids;queueSource=restored.source;queueMode=queueStorageMode(mode);}
    // A saved snapshot can be older than the queue. Only the server response is authoritative.
    if(!snapshot)queueIds=queueIds.filter(id=>trackById.has(id));
    if(queueSource==='library'){const known=new Set(queueIds);for(const track of tracks)if(!known.has(track.id))queueIds.push(track.id);}
    if(!queueIds.length&&queueSource==='library'){queueIds=tracks.map(track=>track.id);}if(!snapshot)listening?.saveQueue(queueIds,queueSource,queueStorageMode(mode));
    const remembered=state.lastPlayback&&trackById.get(state.lastPlayback.id),retained=trackById.get(oldId);
    const keepPlaying=previous&&!audio.paused&&!audio.ended&&(!retained||retained.audioUrl!==oldUrl);
    const missingPaused=!snapshot&&!keepPlaying&&((previous&&!retained)||(!initialPlaybackRestored&&state.lastPlayback&&!remembered));
    if(keepPlaying){transientTrack=previous;state.index=-1;state.warning='当前歌曲已从最新曲库移除或音源地址发生变化；将尽量继续播放当前音频，切歌后使用最新曲库。';notify(state.warning);}
    else {transientTrack=null;
      if(missingPaused){state.warning='上次播放的歌曲已不在最新曲库中，可能已移动或删除；请选择其他歌曲。';notify(state.warning);}
      if(!initialPlaybackRestored&&tracks.length){state.index=(remembered||tracks[0]).index;initialPlaybackRestored=Boolean(remembered||!snapshot||!state.lastPlayback);positionRestorePending=Boolean(remembered&&state.lastPlayback.time>0);}
      else state.index=retained?retained.index:tracks.length?0:-1;
    }
    const unchanged=Boolean(keepPlaying||(retained&&retained.audioUrl===oldUrl&&currentTrack()?.id===oldId));
    if(!unchanged){requestId++;handoffPlaying=false;audio.pause();if(currentTrack())audio.src=currentTrack().audioUrl;else audio.removeAttribute('src');audio.load();if(!currentTrack()&&!immersive.hidden)closeImmersive();}
    updateTrackUI(!unchanged);renderView(!previous);if(queue.open)renderQueue();syncPlayback();void listening?.setMode(mode);
  }
  async function loadLibrary(rescan=false) {
    if(state.refreshing)return;
    state.refreshing=true;state.error='';syncLibraryStatus();
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),180000);
    try {
      const response=await fetch(rescan?'/api/rescan':'/api/library',{method:rescan?'POST':'GET',cache:'no-store',credentials:'same-origin',headers:rescan?{Accept:'application/json','X-Nightwave-Action':'rescan'}:{Accept:'application/json'},signal:controller.signal});
      if(!rescan&&response.status===404){
        libraryNetworkReady=true;
        if(state.mode==='library')throw new Error('曲库服务暂不可用，当前保留上次的曲库；请检查服务后重试。');
        applyLibrary(normalizeTracks(demoTracks),'demo');return;
      }
      if(!response.ok)throw new Error(`曲库服务返回 HTTP ${response.status}，请检查服务后重试。`);
      const payload=await response.json();
      if(!payload||payload.mode!=='library'||!Array.isArray(payload.tracks))throw new Error('曲库服务返回的数据不完整，请检查服务后重试。');
      const nextTracks=normalizeTracks(payload.tracks);
      if(payload.tracks.length&&!nextTracks.length)throw new Error('曲库里的音频地址无效，请检查服务后重试。');
      state.discovered=window.NightwaveLibraryTools?.recordDiscovery(nextTracks)||state.discovered;libraryNetworkReady=true;applyLibrary(nextTracks,'library',payload);void window.NightwaveLibraryCache?.save(payload);if(rescan&&!transientTrack&&!state.warning)notify(`曲库已刷新，共 ${tracks.length} 首歌曲。`);
    } catch(error) {
      state.error=error.name==='AbortError'?'扫描用时较长，暂时未收到结果。稍后点刷新重试。':error.message?.startsWith('曲库')?error.message:'无法连接曲库服务，请检查服务后点刷新重试。';
      if(state.mode==='loading'){state.mode='error';updateTrackUI();}
      if(listening?.mode==='loading')void listening.setMode('library');
      renderView(false);
      if(rescan)notify(state.error);
    } finally { clearTimeout(timer);state.refreshing=false;syncLibraryStatus(); }
  }
  function setCoverImage(img,cover,alt='') {
    if(!img)return;
    const previous=img.dataset.coverUrl||img.getAttribute('src');img.dataset.coverUrl=cover;
    if(previous!==cover){delete img.dataset.fallback;if(window.NightwaveMotion)void window.NightwaveMotion.swap(img,cover);else img.src=cover;}
    img.alt=alt;
  }
  function patchTrackRow(row,track) {
    const select=row.querySelector('.track-select'),title=row.querySelector('.track-select strong'),artist=row.querySelector('.song-meta'),album=row.querySelector('.track-album'),length=row.querySelector('.track-length'),favorite=row.querySelector('[data-favorite]');
    if(select)select.setAttribute('aria-label',`播放${track.title}`);
    if(title){title.textContent=track.title;title.title=track.title;}if(artist){artist.textContent=track.artist;artist.title=track.artist;}if(album){album.textContent=track.album;album.title=track.album;}if(length)length.textContent=track.duration?formatTime(track.duration):'—';
    if(favorite)favorite.setAttribute('aria-label',`${state.favorites.has(track.id)?'取消收藏':'收藏'}${track.title}`);
    setCoverImage(row.querySelector('img'),track.coverUrl);
  }
  function patchAlbumCards() {
    const grid=main.querySelector('.album-grid'),albums=albumGroups(selectVisibleTracks(tracks)).slice(0,state.view==='home'&&!hasLibraryFilter()?6:Infinity);
    if(state.view==='albums'&&!state.albumTitle&&Boolean(grid)!==Boolean(albums.length)){renderView(false);return;}if(!grid)return;
    const existing=new Map(Array.from(grid.querySelectorAll('.album-card'),card=>[card.dataset.album,card])),keep=new Set(albums.map(album=>album.key));
    for(const [title,card] of existing)if(!keep.has(title))card.remove();
    let cursor=grid.firstElementChild;
    for(const album of albums){let card=existing.get(album.key);if(!card){const template=document.createElement('template');template.innerHTML=albumCard(album);card=template.content.firstElementChild;}else{const track=album.tracks[0],artist=album.artists.size===1?[...album.artists][0]:'群星',buttons=card.querySelectorAll('[data-album-open]'),heading=card.querySelector('.album-card-meta strong'),description=card.querySelector('.album-card-meta span');for(const button of buttons){button.dataset.albumOpen=album.key;button.setAttribute('aria-label',`查看${album.title}专辑曲目`);}heading.textContent=album.title;heading.title=album.title;description.textContent=`${artist} · ${album.tracks.length} 首`;description.title=artist;setCoverImage(card.querySelector('img'),track.coverUrl,album.title+'专辑封面');}if(card!==cursor)grid.insertBefore(card,cursor);else cursor=cursor.nextElementSibling;}
    if(state.view==='albums'){const count=main.querySelector('.page-title p');if(count)count.textContent=`${albums.length} 张专辑`;}
  }
  function patchLibraryMetadata(payload) {
    if(!payload||payload.mode!=='library'||!Array.isArray(payload.tracks))throw new Error('曲库信息暂时无法读取。');
    const incoming=normalizeTracks(payload.tracks),byId=new Map(incoming.map(track=>[track.id,track])),scroll=window.scrollY;
    const fields=['title','artist','album','duration','coverUrl','lyrics','plainLyrics','instrumental','metadataSources','scrapeState','scrapeMessage','scrapeMissing'];
    let currentChanged=false;
    for(const track of tracks){const next=byId.get(track.id);if(!next)continue;const changed=fields.some(field=>JSON.stringify(track[field])!==JSON.stringify(next[field]));if(!changed)continue;for(const field of fields)track[field]=next[field];if(track===currentTrack())currentChanged=true;const row=renderedRows.get(track.index);if(row)patchTrackRow(row,track);const queued=queueRows.get(track.index);if(queued&&!queueDirty){queued.querySelector('strong').textContent=track.title;queued.querySelector('.song-meta').textContent=`${track.artist} · ${track.duration?formatTime(track.duration):'时长未知'}`;setCoverImage(queued.querySelector('img'),track.coverUrl);}}
    if(currentChanged)updateTrackUI(false);
    if(state.view==='favorites'||state.view==='recent')syncCollectionRows();
    else if(state.view==='home'){const items=selectVisibleTracks(tracks),list=main.querySelector('.track-list');if(list&&items.length)reconcileTrackRows(items,list);else renderView(false);}
    else if(state.view==='playlists')renderView(false);
    patchAlbumCards();syncShortcutCounts();syncLibraryTools();syncPlayback();
    window.scrollTo({top:scroll,behavior:'instant'});
  }
  async function ensureGraph() {
    if(nativeAudioPreferred)return;
    const Context=window.AudioContext||window.webkitAudioContext;if(!Context)return;
    if(!graph){try{const context=new Context(),source=context.createMediaElementSource(audio),analyser=context.createAnalyser(),gain=context.createGain();analyser.fftSize=256;analyser.smoothingTimeConstant=.82;gain.gain.value=state.volume*sleepFactor;source.connect(analyser);analyser.connect(gain);gain.connect(context.destination);audio.volume=1;graph={context,source,analyser,gain,bins:new Uint8Array(analyser.frequencyBinCount)};}catch{notify('声音可以播放，音频光效暂不可用。');}}
    if(graph&&graph.context.state!=='running'&&graph.context.state!=='closed')await graph.context.resume();
  }
  function rememberFavoritePlayback(){
    const track=currentTrack();
    if(track&&state.favorites.has(track.id)&&(state.view==='favorites'||state.scope==='favorites')){state.lastFavoritePlayback=track.id;persist();syncShortcutCounts();}
  }
  async function play() {
    if(!currentTrack())return;sleepStopped=false;const id=requestId;
    try{await ensureGraph();if(id!==requestId)return;await audio.play();rememberFavoritePlayback();}
    catch(error){if(id!==requestId||error.name==='AbortError')return;notify(error.name==='NotAllowedError'?'点击播放按钮后再试一次。':'这首歌暂时无法播放，可能是浏览器不支持此格式或文件无法读取。');}
    finally{if(id===requestId){handoffPlaying=false;syncPlayback();}}
  }
  function pausePlayback(){rememberPlaybackPosition(true);requestId++;handoffPlaying=false;audio.pause();syncPlayback();}
  function toggle(){if(!currentTrack())return;if((!audio.paused&&!audio.ended)||handoffPlaying)pausePlayback();else void play();}
  async function selectTrack(index,options={play:true,open:false,source:null}) {
    if(!Number.isInteger(index)||!tracks[index])return;
    initialPlaybackRestored=true;
    if(!queueIds.includes(tracks[index].id))setQueue([...queuedTracks(),tracks[index]],queueSource);
    if(index===state.index){if(options.play&&!audio.paused)rememberFavoritePlayback();if(options.open)openImmersive(options.source);if(options.play){if((audio.paused||audio.ended)&&!handoffPlaying)await play();}else pausePlayback();return;}
    const from=options.source?.getBoundingClientRect(),old=state.index,targetId=tracks[index].id;
    if(state.lastPlayback?.id!==targetId)rememberPlaybackPosition(true);
    const sharedPosition=state.sharedPositions[targetId];if(options.resume!==false&&sharedPosition?.time>0&&(!tracks[index].duration||sharedPosition.time<tracks[index].duration-2))state.lastPlayback={id:targetId,time:sharedPosition.time};
    handoffPlaying=Boolean(options.play&&(!audio.paused||handoffPlaying));requestId++;audio.pause();transientTrack=null;state.index=index;positionRestorePending=Boolean(state.lastPlayback?.id===targetId&&state.lastPlayback.time>0);audio.src=tracks[index].audioUrl;audio.load();updateTrackUI();syncPlayback();
    const alreadyOpen=!immersive.hidden&&!immersiveClosing;
    if(options.open&&!alreadyOpen)openImmersive(options.source,from);
    if(options.play)await play();
  }
  function adjacent(direction) {
    if(!currentTrack())return;
    if(direction<0&&audio.currentTime>3){audio.currentTime=0;updateTimeline();return;}
    const items=queuedTracks();if(!items.length)return;const position=items.findIndex(track=>track.id===currentTrack().id);
    let next=position<0?(direction>0?0:items.length-1):position+direction;
    if(next>=items.length&&!state.repeat){pausePlayback();notify('已经听到队列最后一首。');return;}
    else next=(next+items.length)%items.length;
    void selectTrack(items[next].index,{play:true,resume:false});
  }
  function favorite(index){const track=tracks[index];if(!track)return;const removing=state.favorites.has(track.id);if(removing)state.favorites.delete(track.id);else state.favorites.add(track.id);window.NightwaveProfileSync?.push({kind:'favorite',id:track.id,value:!removing});persist();syncFavorites();const button=renderedRows.get(index)?.querySelector('[data-favorite]');if(button){button.setAttribute('aria-pressed',String(!removing));button.setAttribute('aria-label',`${removing?'收藏':'取消收藏'}${track.title}`);}syncShortcutCounts();if(state.view==='favorites')syncCollectionRows();notify(removing?'已取消收藏':'已加入收藏');}
  function openImmersive(source,origin) {
    if(!currentTrack())return;
    if(!immersive.hidden&&!immersiveClosing)return;
    const from=origin||source?.getBoundingClientRect(),opacity=immersive.hidden?0:getComputedStyle(immersive).opacity,dockOrigin=$('#dock').getBoundingClientRect();
    immersiveAnimation?.cancel();immersiveAnimation=null;immersiveClosing=false;coverAnimation?.cancel();coverAnimation=null;
    returnFocus=source?.closest('button')||$('#dock-song');immersive.hidden=false;$('#dock').hidden=!matchMedia('(min-width:901px)').matches;$('#dock').inert=true;document.body.classList.add('player-open');document.body.style.overflow='hidden';$('.workspace').inert=true;$('.sidebar').inert=true;lyricLayoutDirty=true;updateLyrics();
    setFocusMode(Boolean(document.fullscreenElement));meteors?.resize();syncAtmosphere();updateTimeline();revealFocusControls(true);
    void window.NightwaveMotion.player(immersive,true,dockOrigin);
    immersive.focus({preventScroll:true});
  }
  function closeImmersive(){
    if(immersive.hidden||immersiveClosing)return;
    const opacity=getComputedStyle(immersive).opacity;immersiveAnimation?.cancel();immersiveAnimation=null;immersiveClosing=true;
    syncAtmosphere();if(fullscreenOwned&&document.fullscreenElement){fullscreenOwned=false;void document.exitFullscreen().catch(()=>{});}
    const finish=()=>{setFocusMode(false);immersive.hidden=true;immersiveClosing=false;immersiveAnimation=null;coverAnimation?.cancel();coverAnimation=null;$('#dock').hidden=false;$('#dock').inert=false;document.body.classList.remove('player-open');document.body.style.overflow='';$('.workspace').inert=false;$('.sidebar').inert=false;syncAtmosphere();updateTimeline();if(returnFocus?.isConnected&&!returnFocus.disabled)returnFocus.focus({preventScroll:true});else $('#dock-song').focus({preventScroll:true});};
    void window.NightwaveMotion.player(immersive,false).then(completed=>{if(completed&&immersiveClosing)finish();});
  }

  function openQueue(){renderQueue();window.NightwaveMotion.open(queue);$$('[data-action=queue]').forEach(button=>button.setAttribute('aria-expanded','true'));}
  function openImmersiveCollection(view='favorites'){
    if(immersive.hidden||!matchMedia('(min-width:901px)').matches)return;
    const items=view==='favorites'?availableFavorites():view==='home'?availableRecent():tracks;
    const title=view==='favorites'?'收藏':view==='home'?'最近播放':'曲库';
    const dialog=document.createElement('dialog');dialog.className='midnight-collection-dialog';dialog.setAttribute('aria-label','沉浸模式'+title);
    const header=document.createElement('header');header.className='panel-header';const heading=document.createElement('h2');heading.textContent=title+' · '+items.length+' 首';
    const close=document.createElement('button');close.type='button';close.className='icon-button';close.setAttribute('aria-label','关闭沉浸'+title);close.innerHTML=icon('close');close.onclick=()=>void window.NightwaveMotion.close(dialog);
    header.append(heading,close);dialog.append(header);
    if(!items.length){const message=document.createElement('p');message.className='preference-note';message.textContent=view==='favorites'?'还没有收藏，点播放器的爱心，就能把喜欢的歌留在这里。':'这里暂时没有歌曲。';dialog.append(message);}
    for(const track of items){const button=document.createElement('button');button.type='button';button.className='midnight-collection-track';button.setAttribute('aria-label','播放'+track.title);const image=document.createElement('img');image.src=track.coverUrl;image.alt='';image.loading='lazy';const text=document.createElement('span');const name=document.createElement('strong');name.textContent=track.title;const artist=document.createElement('small');artist.textContent=track.artist;text.append(name,artist);button.append(image,text);button.onclick=()=>{startCollection(items,track.id);void selectTrack(track.index,{play:true,resume:false});void window.NightwaveMotion.close(dialog);};dialog.append(button);}
    dialog.addEventListener('close',()=>{dialog.remove();revealFocusControls(true);});dialog.addEventListener('click',event=>{if(event.target!==dialog)return;const rect=dialog.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)void window.NightwaveMotion.close(dialog);});
    immersive.append(dialog);window.NightwaveMotion.open(dialog);revealFocusControls(true);
  }
  function closeQueue(){if(queue.open)window.NightwaveMotion.close(queue);}
  function syncPlayback() {
    const playing=Boolean(currentTrack()&&!audio.paused&&!audio.ended);
    const buffering=playing&&audio.readyState<3;
    $$('[data-action=toggle]').forEach(button=>{button.setAttribute('aria-busy',String(buffering));if(buffering)button.setAttribute('title','正在加载音乐，点击可暂停');else button.removeAttribute('title');});
    const label=playing||handoffPlaying?'暂停':'播放';$$('[data-action=toggle]').forEach(button=>{if(button.getAttribute('aria-label')!==label){button.innerHTML=icon(playing||handoffPlaying?'pause':'play');button.setAttribute('aria-label',label);window.NightwaveMotion?.playback(button);}});
    document.body.classList.toggle('motion-disabled',!state.motion||reduced.matches);
    document.body.classList.toggle('motion-off',!state.motion||((!playing||buffering)&&!handoffPlaying)||reduced.matches);document.body.classList.toggle('is-playing',(playing&&!buffering)||handoffPlaying);
    syncAtmosphere();revealFocusControls(true);
    syncCurrentRows();syncQueueCurrent();
    if('mediaSession' in navigator)navigator.mediaSession.playbackState=currentTrack()?(playing?'playing':'paused'):'none';
    syncPositionState();
  }
  ['waiting','playing','canplay','emptied','error'].forEach(event=>audio.addEventListener(event,syncPlayback));
  function duration(){return Number.isFinite(audio.duration)&&audio.duration>0?audio.duration:currentTrack()?.duration||0;}
  function syncPositionState(){if(!navigator.mediaSession?.setPositionState)return;try{const length=duration();if(currentTrack()&&length>0)navigator.mediaSession.setPositionState({duration:length,playbackRate:audio.playbackRate||1,position:Math.min(length,Math.max(0,audio.currentTime))});else navigator.mediaSession.setPositionState();}catch{}}
  function seekTo(time){const length=duration();if(!currentTrack()||!length||!Number.isFinite(time))return;try{audio.currentTime=Math.min(length,Math.max(0,time));updateTimeline();}catch{notify('这首歌还在加载，稍后再试。');}}
  function invalidateLyricLayout(){lyricLayoutDirty=true;updateLyrics();}
  function updateLyrics() {
    const lyrics=currentTrack()?.lyrics||[],lines=lyricLines;if(immersive.hidden||document.hidden||!lines.length||lines.length!==lyrics.length)return;
    // Read layout together, only after a track, font, size or viewport change.
    const layoutChanged=lyricLayoutDirty;
    if(layoutChanged){lyricOffsets=lines.map(line=>line.offsetTop);lyricHeights=lines.map(line=>line.offsetHeight);lyricWindowHeight=$('#lyric-window').clientHeight;lyricLayoutDirty=false;}
    const wordEnabled=listening?.preferences?.wordHighlight!==false,progressEnabled=listening?.preferences?.lyricProgress!==false;
    const options=`${wordEnabled}:${progressEnabled}`;
    if(options!==lastLyricOptions){lastLyricOptions=options;lastLyricProgress='';for(const line of lines){line.querySelector('.is-current')?.classList.remove('is-current');delete line.dataset.activeWord;}}
    const lyricTime=shiftedLyricTime(audio.currentTime,resolveLyricOffset(listening?.preferences,currentTrack()?.id));let low=0,high=lyrics.length;while(low<high){const mid=(low+high)>>1;if(lyrics[mid].time<=lyricTime)low=mid+1;else high=mid;}
    const current=Math.max(0,low-1),groupIndex=lyricGroupByLine[current]??current,group=lyricGroups[groupIndex]||[current],visibleGroup=group.filter(index=>!lines[index].hidden),firstLine=visibleGroup[0]??group[0],changed=state.lyric!==groupIndex;
    if(changed){
      state.lyric=groupIndex;lastLyricProgress='';
      lines.forEach((line,index)=>{const lineGroup=lyricGroupByLine[index]??index,distance=Math.abs(lineGroup-groupIndex),active=distance===0&&!line.hidden;line.classList.toggle('active',active);line.style.opacity=String(active?1:Math.max(.12,.7-distance*.18));line.style.filter=state.motion&&!reduced.matches?`blur(${Math.min(3,distance*.8)}px)`:'none';if(progressEnabled)line.style.setProperty('--line-progress',lineGroup<groupIndex?'1':'0');if(!active||index!==firstLine){line.querySelector('.lyric-token.is-current')?.classList.remove('is-current');delete line.dataset.activeWord;}if(active)line.setAttribute('aria-current','true');else line.removeAttribute('aria-current');});
    }
    const row=lines[firstLine],lastLine=visibleGroup.at(-1)??group[group.length-1],progressRow=lines[lastLine];
    if(changed||layoutChanged){
      const groupHeight=lyricOffsets[lastLine]+lyricHeights[lastLine]-lyricOffsets[firstLine],window=$('#lyric-window');
      // A long bilingual pair may exceed the phone's default window. Grow once per
      // group/resize rather than clipping the translation or shrinking the user's font.
      window.style.setProperty('--active-lyric-height',`${Math.ceil(groupHeight/.86)}px`);
      lyricWindowHeight=window.clientHeight;
      const anchor=Math.max(12,(lyricWindowHeight-groupHeight)/2);lyricList.style.transform=`translateY(${anchor-lyricOffsets[firstLine]}px)`;
    }
    if(!wordEnabled&&!progressEnabled)return;
    const start=lyrics[group[0]].time,nextGroup=lyricGroups[groupIndex+1],end=nextGroup?lyrics[nextGroup[0]].time:duration()||start+8,progress=Math.max(0,Math.min(1,(lyricTime-start)/Math.max(.25,end-start)));
    if(progressEnabled){const value=progress.toFixed(4);if(value!==lastLyricProgress){progressRow.style.setProperty('--line-progress',value);lastLyricProgress=value;}}
    if(!wordEnabled)return;
    const words=row.lyricTokens||[],times=row.wordTimes||[];
    if(words.length&&times.length===words.length){let activeIndex=-1;for(let index=0;index<times.length;index++)if(times[index]<=lyricTime)activeIndex=index;for(let index=0;index<words.length;index++){words[index].classList.toggle('is-current',index===activeIndex);words[index].classList.toggle('is-sung',index<activeIndex);}row.dataset.activeWord=String(activeIndex);}

  }
  function previewSeek(input,event){const preview=input.parentElement.querySelector('.seek-preview'),bounds=input.getBoundingClientRect();if(!preview||input.disabled||!bounds.width)return;const offset=Math.max(0,Math.min(bounds.width,event.clientX-bounds.left)),ratio=offset/bounds.width;preview.textContent=formatTime(ratio*(duration()||0));preview.style.left=`${Math.max(14,Math.min(bounds.width-14,offset))}px`;preview.hidden=false;}
  function syncSeekProgress(){const length=duration(),ratio=length?Math.min(1,Math.max(0,audio.currentTime/length)):0;$$('.seek').forEach(input=>{if(!state.seekDragging){input.max=length||1;input.value=audio.currentTime;input.style.setProperty('--fill',`${ratio*100}%`);}});}
  function updateTimeline(){const length=duration();$$('.elapsed').forEach(el=>el.textContent=formatTime(audio.currentTime));$$('.duration').forEach(el=>el.textContent=formatTime(length));$$('.seek').forEach(input=>input.disabled=!currentTrack()||!length);syncSeekProgress();updateLyrics();syncPositionState();updateUpcoming();updateFlowStrip();}
  function applyOutputVolume(){const value=state.volume*sleepFactor;audio.muted=state.volume===0;if(graph)graph.gain.gain.setTargetAtTime(value,graph.context.currentTime,.075);else{audio.volume=value;volumeMutable=Math.abs(audio.volume-value)<.02;}}
  function setVolume(value){const volume=Number(value);if(!Number.isFinite(volume))return;state.volume=Math.max(0,Math.min(1,volume));applyOutputVolume();$('#volume').value=state.volume;$('#volume').style.setProperty('--fill',`${state.volume*100}%`);const button=$('[data-action=mute]');button.innerHTML=icon(state.volume===0?'mute':'volume');button.setAttribute('aria-label',state.volume===0?'取消静音':'静音');persist();}
  function setSleepGain(factor){sleepFactor=Math.min(1,Math.max(0,factor));applyOutputVolume();}
  function setMotion(value){state.motion=Boolean(value);$('#motion-button').setAttribute('aria-pressed',String(state.motion));syncPlayback();state.lyric=-1;updateLyrics();persist();}
  function setVisualizer(value){state.visualizer=Boolean(value);$('#visualizer-enabled').checked=state.visualizer;document.body.classList.toggle('visualizer-off',!state.visualizer);resetSpectrum();scheduleFrame();persist();}
  const albumHalo=$('.album-halo'),energyBars=$$('.energy-bars span');
  const spectrumBars=$$('.instrumental-spectrum span');
  const pointerGlows=[document.createElement('div'),document.createElement('div')];
  pointerGlows.forEach((glow,index)=>{glow.className='pointer-glow';glow.setAttribute('aria-hidden','true');(index?immersive:document.body).append(glow);});
  let pointerX=-600,pointerY=-600,pointerGlowFrame=0;
  const finePointer=matchMedia('(hover:hover) and (pointer:fine)');
  document.addEventListener('pointermove',event=>{
    if(event.pointerType==='touch'||!finePointer.matches||!state.motion||reduced.matches||document.hidden)return;
    pointerX=event.clientX;pointerY=event.clientY;if(pointerGlowFrame)return;
    pointerGlowFrame=requestAnimationFrame(()=>{pointerGlowFrame=0;pointerGlows[immersive.hidden?0:1].style.transform=`translate(${pointerX-230}px,${pointerY-230}px)`;});
  },{passive:true});
  function resetSpectrum(){
    energyLevel=0;albumHalo.style.setProperty('--energy','0');meteors?.setEnergy(0);
    energyBars.forEach(bar=>{bar.style.transform='scaleY(.06)';});spectrumBars.forEach(bar=>{bar.style.transform='scaleY(.035)';});
  }
  function scheduleFrame(){
    const running=!document.hidden&&!audio.paused&&!audio.ended;
    if(running){if(animation===null)animation=requestAnimationFrame(frame);}
    else{if(animation!==null)cancelAnimationFrame(animation);animation=null;resetSpectrum();}
  }
  function frame(now){
    animation=null;if(document.hidden||audio.paused||audio.ended)return;
    // Progress remains responsive on high-refresh displays without running at 144/240 Hz.
    if(now-lastVisualAt>=1000/60-1){lastVisualAt=now;syncSeekProgress();}
    if(now-lastSpectrumAt>=1000/30-1){
      const elapsed=Math.min(100,now-lastSpectrumAt);lastSpectrumAt=now;
      if(!immersive.hidden&&!immersiveClosing){
        const animate=graph&&state.motion&&state.visualizer&&!reduced.matches;let energy=0;
        if(animate){graph.analyser.getByteFrequencyData(graph.bins);for(let i=2;i<18;i++)energy+=graph.bins[i];energy=Math.min(1,energy/(16*150))*Math.min(1,state.volume*sleepFactor*1.5);}
        energyLevel=animate?energyLevel+(energy-energyLevel)*(1-Math.exp(-elapsed/(energy>energyLevel?85:200))):0;
        if(animate){albumHalo.style.setProperty('--energy',(energyLevel*atmosphereIntensity).toFixed(3));(sceneInstrumental?spectrumBars:energyBars).forEach((bar,index)=>{const level=graph.bins[(sceneInstrumental?3:4)+index*(sceneInstrumental?2:4)]/255*state.volume*sleepFactor;bar.style.transform=`scaleY(${Math.max(sceneInstrumental?.035:.06,level).toFixed(3)})`;});}
        meteors?.setEnergy(energyLevel*atmosphereIntensity);updateLyrics();
      }
    }
    meteors?.draw(now);animation=requestAnimationFrame(frame);
  }
  document.addEventListener('error',event=>{const img=event.target;if(!(img instanceof HTMLImageElement)||img.dataset.fallback)return;img.dataset.coverUrl=img.dataset.coverUrl||img.getAttribute('src');img.dataset.fallback='true';img.src=placeholder;},{capture:true});
  document.addEventListener('click',event=>{
    const songRow=event.target.closest('.track-row[data-row]');
    if(songRow&&!event.target.closest('button,a,input,select,textarea,[role="button"]')&&!window.getSelection()?.toString()){
      songRow.querySelector('.track-select')?.click();return;
    }
    const button=event.target.closest('button');if(!button||button.disabled)return;
    if(button.dataset.trackMenu){
      document.querySelector('#track-actions-menu')?.remove();
      const id=button.dataset.trackMenu,track=trackById.get(id);if(!track)return;
      const menu=document.createElement('dialog');menu.id='track-actions-menu';menu.className='track-actions-menu';menu.setAttribute('aria-label',track.title+'的更多操作');
      const heading=document.createElement('p');heading.textContent=track.title;menu.append(heading);
      const addAction=(label,action)=>{const item=document.createElement('button');item.type='button';item.textContent=label;item.onclick=()=>{void window.NightwaveMotion.close(menu).then(closed=>{if(closed){menu.remove();button.focus();action();}});};menu.append(item);};
      addAction('下一首播放',()=>{const items=queuedTracks().filter(item=>item.id!==id),position=items.findIndex(item=>item.id===currentTrack()?.id);items.splice(position+1,0,track);setQueue(items,'collection');notify('已设为下一首');});
      addAction('添加到队尾',()=>{setQueue([...queuedTracks().filter(item=>item.id!==id),track],'collection');notify('已加入队尾');});
      addAction('加入歌单',()=>{const proxy=document.createElement('button');proxy.dataset.listening='add';proxy.dataset.trackId=id;proxy.hidden=true;document.body.append(proxy);proxy.click();proxy.remove();});
      if(button.dataset.playlistId)addAction('从当前歌单移除',()=>{const proxy=document.createElement('button');proxy.dataset.listening='remove-track';proxy.dataset.trackId=id;proxy.dataset.id=button.dataset.playlistId;proxy.hidden=true;document.body.append(proxy);proxy.click();proxy.remove();});
      addAction('关闭',()=>{});menu.addEventListener('click',event=>{if(event.target===menu){const rect=menu.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom){void window.NightwaveMotion.close(menu).then(closed=>{if(closed){menu.remove();button.focus();}});}}});menu.addEventListener('close',()=>{menu.remove();button.focus();});document.body.append(menu);window.NightwaveMotion.open(menu);return;
    }
    if(button.hasAttribute('data-queue-clear')){const current=currentTrack();setQueue(current?[current]:[],'collection');notify('已清空待播，当前歌曲继续播放');return;}
    if(button.dataset.queueRemove){setQueue(queuedTracks().filter(track=>track.id!==button.dataset.queueRemove),'collection');return;}
    if(button.dataset.queueNext||button.dataset.queueAdd){const id=button.dataset.queueNext||button.dataset.queueAdd,track=trackById.get(id);if(!track)return;const items=queuedTracks().filter(item=>item.id!==id);const position=items.findIndex(item=>item.id===currentTrack()?.id);items.splice(button.dataset.queueNext?position+1:items.length,0,track);setQueue(items,'collection');notify(button.dataset.queueNext?'已设为下一首':'已加入队尾');return;}
    if(button.dataset.albumOpen!==undefined){location.hash=`album/${encodeURIComponent(button.dataset.albumOpen)}`;return;}
    if(button.hasAttribute('data-play-replay')){const items=replayTracks();if(items.length){startCollection(items,items[0].id);void selectTrack(items[0].index,{play:true});}return;}
    if(button.dataset.playAlbum!==undefined){const album=albumByTitle(button.dataset.playAlbum);if(album?.tracks.length){startCollection(album.tracks,album.tracks[0].id,'album');void selectTrack(album.tracks[0].index,{play:true});}return;}
    if(button.dataset.track!==undefined){
      const track=tracks[Number(button.dataset.track)];if(!track)return;
      if(!button.closest('#queue-dialog')){
        const album=state.albumTitle?albumByTitle(state.albumTitle):null;
        const items=album?album.tracks:button.closest('.home-recent-section')? (button.closest('section').querySelector('[data-play-replay]')?replayTracks():availableRecent()):selectVisibleTracks(browsingTracks());
        startCollection(items,track.id,album?'album':'collection');
      }
      void selectTrack(track.index,{play:true,open:button.dataset.open==='true',source:button.querySelector('img')});return;
    }
    if(button.dataset.favorite!==undefined){favorite(Number(button.dataset.favorite));return;}
    if(button.dataset.view){if(button.dataset.view==='recent'&&state.lastPlayback){const last=trackById.get(state.lastPlayback.id);if(last){void selectTrack(last.index,{play:false,open:true,source:$('#dock .dock-cover')});notify(`已回到《${last.title}》，点击播放继续。`);return;}}location.hash=button.dataset.view;return;}
    if(button.hasAttribute('data-roam')){if(tracks.length){startLibraryRoam();openImmersive($('#dock .dock-cover'));}return;}
    if(button.dataset.playCollection){const track=trackById.get(button.dataset.playCollection);if(track){startCollection(selectVisibleTracks(browsingTracks()),track.id);void selectTrack(track.index,{play:true});}return;}
    if(button.dataset.lyric!==undefined){const line=currentTrack()?.lyrics[Number(button.dataset.lyric)];if(line)seekTo(audioTimeForLyric(line.time,resolveLyricOffset(listening?.preferences,currentTrack()?.id)));return;}
    switch(button.dataset.action){case'toggle':toggle();break;case'next':adjacent(1);break;case'previous':adjacent(-1);break;case'favorite':favorite(state.index);break;case'queue':openQueue();break;case'mute':if(state.volume>0){previousVolume=state.volume;setVolume(0);}else setVolume(previousVolume);break;case'shuffle':toggleShuffle();break;case'repeat':state.repeat=!state.repeat;button.setAttribute('aria-pressed',String(state.repeat));notify(state.repeat?'列表循环已开启':'列表循环已关闭');break;}
  });
  $('#refresh-library').addEventListener('click',()=>void loadLibrary(true));
  $('#dock-song').addEventListener('click',()=>openImmersive($('.dock-cover')));$('#close-player').addEventListener('click',closeImmersive);$('#close-queue').addEventListener('click',closeQueue);
  $('#focus-mode').addEventListener('click',()=>{if(document.documentElement.dataset.nwTheme==='flow'&&matchMedia('(min-width:901px)').matches)setFocusMode(!focusMode);else void toggleFullscreen();});$('#fullscreen-player').hidden=!document.documentElement.requestFullscreen||!document.fullscreenEnabled;$('#fullscreen-player').addEventListener('click',()=>void toggleFullscreen());
  document.addEventListener('fullscreenchange',syncFullscreenMode);
  function updateControlHover(event){
    const wasHovered=midnightControlsHovered;midnightControlsHovered=false;
    const restricted=focusMode&&document.documentElement.dataset.nwTheme==='midnight'&&matchMedia('(min-width:901px)').matches;
    if(document.documentElement.dataset.nwTheme==='midnight'&&matchMedia('(min-width:901px)').matches){
      const rects=['.player-seek','.full-controls','.midnight-tools'].map(selector=>immersive.querySelector(selector)?.getBoundingClientRect()).filter(rect=>rect&&rect.width&&rect.height);
      if(rects.length){const left=Math.min(...rects.map(r=>r.left))-16,right=Math.max(...rects.map(r=>r.right))+16,top=Math.min(...rects.map(r=>r.top))-24,bottom=Math.max(...rects.map(r=>r.bottom))+16;
        midnightControlsHovered=event.clientX>=left&&event.clientX<=right&&event.clientY>=top&&event.clientY<=bottom;}
    }
    if(!restricted||midnightControlsHovered)revealFocusControls();
    else if(wasHovered&&!immersive.classList.contains('focus-idle'))revealFocusControls(true);
  }
  immersive.addEventListener('pointermove',updateControlHover,{passive:true});immersive.addEventListener('pointerleave',()=>{const wasHovered=midnightControlsHovered;midnightControlsHovered=false;if(wasHovered&&!immersive.classList.contains('focus-idle'))revealFocusControls(true);},{passive:true});immersive.addEventListener('pointerdown',event=>{if(event.pointerType==='touch')revealFocusControls(true);else updateControlHover(event);},{passive:true});immersive.addEventListener('keydown',()=>revealFocusControls(true),{capture:true});immersive.addEventListener('focusin',event=>{if(event.target!==immersive)revealFocusControls(true);});
  queue.addEventListener('click',event=>{if(event.target===queue){const rectangle=queue.getBoundingClientRect();if(event.clientX<rectangle.left||event.clientX>rectangle.right||event.clientY<rectangle.top||event.clientY>rectangle.bottom)closeQueue();}});
  queue.addEventListener('close',()=>{$$('[data-action=queue]').forEach(button=>button.setAttribute('aria-expanded','false'));revealFocusControls(true);});
  $('#motion-button').addEventListener('click',()=>setMotion(!state.motion));$('#visualizer-enabled').addEventListener('change',event=>setVisualizer(event.target.checked));$('#volume').addEventListener('input',event=>setVolume(event.target.value));
  for(const [id,field] of [['filter-scope','scope'],['filter-artist','artist'],['filter-album','album'],['sort-tracks','sort']])$('#'+id).addEventListener('change',event=>{state[field]=event.target.value;if(field==='sort'||field==='scope')persist();renderView(false);});
  $('#reset-filters').addEventListener('click',()=>{state.artist='';state.album='';state.scope='all';state.sort='default';state.query='';$('#search').value='';persist();renderView(false);});
  $$('.seek').forEach(input=>{input.addEventListener('pointerenter',event=>previewSeek(input,event));input.addEventListener('pointermove',event=>previewSeek(input,event));input.addEventListener('pointerleave',()=>{const preview=input.parentElement.querySelector('.seek-preview');if(preview)preview.hidden=true;});input.addEventListener('focus',()=>{const preview=input.parentElement.querySelector('.seek-preview');if(preview){preview.textContent=formatTime(Number(input.value));preview.style.left=`${Math.max(14,input.getBoundingClientRect().width*Number(input.value)/Number(input.max)-14)}px`;preview.hidden=false;}});input.addEventListener('blur',()=>{const preview=input.parentElement.querySelector('.seek-preview');if(preview)preview.hidden=true;});input.addEventListener('pointerdown',()=>{if(!input.disabled)state.seekDragging=true;});input.addEventListener('input',()=>{if(input.disabled)return;state.seekDragging=true;const ratio=Number(input.max)?Math.min(1,Math.max(0,Number(input.value)/Number(input.max))):0;input.style.setProperty('--fill',`${ratio*100}%`);seekTo(Number(input.value));});input.addEventListener('change',()=>{state.seekDragging=false;updateTimeline();});});
  window.addEventListener('pointerup',()=>{state.seekDragging=false;updateTimeline();});$('#search').addEventListener('input',event=>{state.query=event.target.value;renderView(false);});
  window.addEventListener('hashchange',()=>{const route=parseRoute();state.view=route.view;state.albumTitle=route.albumTitle;state.query='';$('#search').value='';renderView();window.scrollTo({top:0,behavior:state.motion&&!reduced.matches?'smooth':'instant'});});window.addEventListener('resize',invalidateLyricLayout);window.addEventListener('nightwave-lyrics-change',()=>{renderLyrics();invalidateLyricLayout();});
  new ResizeObserver(invalidateLyricLayout).observe(lyricList);document.fonts?.addEventListener('loadingdone',invalidateLyricLayout);
  audio.addEventListener('loadedmetadata',()=>{if(positionRestorePending&&currentTrack()?.id===state.lastPlayback?.id){seekTo(Math.min(state.lastPlayback.time,Math.max(0,duration()-.5)));positionRestorePending=false;}updateTimeline();});audio.addEventListener('timeupdate',()=>{measureListening();updateTimeline(false);rememberPlaybackPosition(false);});audio.addEventListener('seeked',updateTimeline);audio.addEventListener('pause',syncPlayback);
  audio.addEventListener('play',()=>{if(audio.currentTime<.5&&listeningSession?.counted)listeningSession=null;if(listeningSession){listeningSession.at=performance.now();listeningSession.position=audio.currentTime;}initialPlaybackRestored=true;syncPlayback();const track=currentTrack();if(!track)return;state.recent=[track.id,...state.recent.filter(item=>item!==track.id)].slice(0,200);window.NightwaveProfileSync?.push({kind:'recent',id:track.id});rememberPlaybackPosition(true);syncShortcutCounts();if(state.view==='recent')syncCollectionRows();});
  function startLibraryRoam(){
    const candidates=tracks.filter(track=>track.id!==currentTrack()?.id);
    const next=candidates[Math.floor(Math.random()*candidates.length)]||tracks[0];if(!next)return;
    state.shuffle=true;startCollection(tracks,next.id,'library');
    $$('[data-action=shuffle]').forEach(button=>button.setAttribute('aria-pressed','true'));
    void selectTrack(next.index,{play:true,resume:false});
  }
  function handleTrackEnded(){
    listeningSession=null;if(sleepStopped||listening?.tickSleep()||!currentTrack())return;
    const position=queueIds.indexOf(currentTrack().id),atEnd=position===queueIds.length-1;
    if(atEnd&&(queueSource==='album'||(queueSource==='library'&&state.shuffle))){startLibraryRoam();return;}
    if(position<queueIds.length-1||state.repeat||state.shuffle)adjacent(1);else syncPlayback();
  }
  audio.addEventListener('ended',handleTrackEnded);
  audio.addEventListener('error',()=>{if(audio.error&&currentTrack()){notify('音频读取失败，请检查文件权限和浏览器格式支持。');syncPlayback();}});
  document.addEventListener('keydown',event=>{if(event.defaultPrevented||event.target.closest('input,textarea,select,button,a')||document.querySelector('dialog[open]'))return;if(event.code==='Space'){event.preventDefault();toggle();}if(event.code==='Escape'&&!immersive.hidden){event.preventDefault();handlePlayerEscape();}});
  immersive.addEventListener('keydown',event=>{if(document.querySelector('dialog[open]'))return;if(event.code==='Escape'){event.preventDefault();event.stopPropagation();handlePlayerEscape();}if(event.code==='Tab'){const controls=Array.from(immersive.querySelectorAll('button:not(:disabled),input:not(:disabled)')).filter(element=>element.getClientRects().length),first=controls[0],last=controls[controls.length-1];if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}}});
  window.addEventListener('pageshow',()=>{syncPlayback();updateTimeline();});audio.addEventListener('ratechange',syncPositionState);
  if('mediaSession' in navigator){[['play',()=>void play()],['pause',pausePlayback],['stop',()=>{pausePlayback();seekTo(0);}],['previoustrack',()=>adjacent(-1)],['nexttrack',()=>adjacent(1)],['seekto',details=>seekTo(details.seekTime)],['seekbackward',details=>seekTo(audio.currentTime-(details.seekOffset||10))],['seekforward',details=>seekTo(audio.currentTime+(details.seekOffset||10))]].forEach(([name,handler])=>{try{navigator.mediaSession.setActionHandler(name,handler);}catch{}});}
  if(window.NightwaveListening)listening=new window.NightwaveListening({audio,current:currentTrack,tracks:()=>tracks,renderLyrics:()=>renderLyrics(),query:()=>state.query,visible:selectVisibleTracks,render:()=>{if(state.view==='playlists')renderView(false);},notify,reveal:()=>revealFocusControls(true),updateLyrics:invalidateLyricLayout,appearance:value=>{atmosphereIntensity=value;syncAtmosphere();},sleepGain:setSleepGain,pause:()=>{sleepStopped=true;pausePlayback();},fadeSupported:()=>Boolean(graph)||volumeMutable,playQueue:items=>{setQueue(items);void selectTrack(items[0].index,{play:true});},moveQueue,reorderQueue});
  updateTrackUI();renderView();setVolume(state.volume);setMotion(state.motion);setVisualizer(state.visualizer);syncPlayback();scheduleFrame();
  const readState=()=>({song:currentTrack()?.title||null,id:currentTrack()?.id||null,playing:Boolean(currentTrack()&&!audio.paused),currentTime:audio.currentTime,volume:state.volume,outputVolume:state.volume*sleepFactor,view:state.view,immersive:!immersive.hidden,favorites:[...state.favorites],motion:state.motion,mode:state.mode,trackCount:tracks.length,scannedAt:state.scannedAt,focus:focusMode,instrumental:sceneInstrumental,atmosphere:meteors?.getStats()||null,queue:[...queueIds],listening:listening?.snapshot()||null,filters:{artist:state.artist,album:state.album,scope:state.scope,sort:state.sort,query:state.query}});
  if(document.modelContext?.registerTool){const lifecycle=new AbortController(),tools=[{name:'get_music_state',title:'读取播放状态',description:'读取当前曲目、进度和页面状态，不改变播放。',inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true,untrustedContentHint:true},execute:readState},{name:'select_music_track',title:'选择歌曲',description:'根据曲目 ID 选择歌曲并打开播放页，保持暂停，不自动播放。',inputSchema:{type:'object',properties:{trackId:{type:'string'}},required:['trackId'],additionalProperties:false},annotations:{readOnlyHint:false,untrustedContentHint:true},async execute(input){if(!input||typeof input!=='object'||Object.keys(input).some(key=>key!=='trackId'))throw new Error('参数无效');const track=trackById.get(input.trackId);if(!track)throw new Error('歌曲不存在');await selectTrack(track.index,{play:false,open:true});return readState();}}];tools.forEach(tool=>{try{Promise.resolve(document.modelContext.registerTool(tool,{signal:lifecycle.signal})).catch(()=>{});}catch{}});window.addEventListener('pagehide',()=>lifecycle.abort(),{once:true});}
  window.Nightwave={openImmersiveCollection,getState:readState,refresh:()=>loadLibrary(false),notify};
  let libraryNetworkReady=false;
  void window.NightwaveLibraryCache?.load().then(payload=>{
    if(libraryNetworkReady||!['loading','error'].includes(state.mode)||!payload||payload.mode!=='library'||!Array.isArray(payload.tracks))return;
    const cached=normalizeTracks(payload.tracks);if(!cached.length)return;
    const cacheWarning=state.mode==='error'?'当前无法连接曲库服务，显示的是上次保存的曲库；播放需要服务器在线。':'已显示本机缓存的曲库，正在同步最新信息。';
    applyLibrary(cached,'library',{...payload,_snapshot:true,warning:cacheWarning});
  });
  void loadLibrary();
  window.NightwaveProfileSync?.connect({snapshot:()=>({favorites:[...state.favorites],recent:[...state.recent],lastPlayback:state.lastPlayback}),apply:payload=>{
    const localDemo=[...state.favorites].filter(id=>!/^[a-f0-9]{32}$/.test(id));
    state.favorites=new Set([...localDemo,...Object.entries(payload.favorites||{}).filter(([,entry])=>entry.value===true).map(([id])=>id)]);
    state.recent=Object.entries(payload.recent||{}).sort((a,b)=>b[1]-a[1]).map(([id])=>id);
    const previousReplay=JSON.stringify(replayTracks().map(track=>[track.id,state.listeningHistory[track.id].count]));
    const discoveryLoaded=!discoveryHistoryReady;discoveryHistoryReady=true;
    if(discoveryLoaded)discoveryKeys=[];
    state.listeningHistory=payload.listening||{};
    if(state.view==='home'&&(discoveryLoaded||previousReplay!==JSON.stringify(replayTracks().map(track=>[track.id,state.listeningHistory[track.id].count]))))renderView(false);
    state.sharedPositions=payload.positions||{};
    for(const [index,row]of renderedRows){const track=tracks[index],button=row.querySelector('[data-favorite]');if(button&&track){button.setAttribute('aria-pressed',String(state.favorites.has(track.id)));button.setAttribute('aria-label',(state.favorites.has(track.id)?'取消收藏':'收藏')+track.title);}}
    const positions=Object.entries(payload.positions||{}).sort((a,b)=>b[1].updatedAt-a[1].updatedAt);
    if(audio.paused&&positions.length&&!positionRestorePending){const [id,position]=positions[0];state.lastPlayback={id,time:position.time};}
    persist();syncFavorites();syncShortcutCounts();if(state.view==='favorites'||state.view==='recent')syncCollectionRows();
  }});
  reduced.addEventListener('change',()=>{if(reduced.matches)setMotion(false);});document.addEventListener('visibilitychange',()=>{document.body.classList.toggle('visuals-hidden',document.hidden);syncAtmosphere();if(document.hidden){rememberPlaybackPosition(true);cancelAnimationFrame(animation);animation=null;clearTimeout(focusIdleTimer);syncPositionState();}else{scheduleFrame();revealFocusControls(true);updateTimeline();if(graph&&!audio.paused&&graph.context.state!=='running'&&graph.context.state!=='closed')void graph.context.resume().catch(()=>notify('音频被系统中断了，点播放按钮恢复。'));}});window.addEventListener('pagehide',()=>rememberPlaybackPosition(true));
})();
