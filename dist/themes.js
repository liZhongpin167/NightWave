(() => {
'use strict';
const themes=[['original','原有夜航'],['midnight','午夜玻璃'],['flow','流彩玻璃'],['roam','夜间漫游']];
const panel=document.createElement('section');panel.className='preference-section theme-settings';
const title=document.createElement('h3');title.textContent='全站主题与状态';panel.append(title);
const label=document.createElement('label');label.className='preference-select';label.textContent='氛围主题 ';
const select=document.createElement('select');select.setAttribute('aria-label','氛围主题');
for(const [id,name] of themes)select.add(new Option(name,id));
let saved='midnight';try{saved=localStorage.getItem('nightwave-theme')||saved;}catch{}
select.value=themes.some(([id])=>id===saved)?saved:'midnight';
const apply=()=>{document.documentElement.dataset.nwTheme=select.value;window.dispatchEvent(new Event('nightwave-theme-change'));try{localStorage.setItem('nightwave-theme',select.value);}catch{}};
select.addEventListener('change',()=>window.NightwaveMotion.theme(apply));label.append(select);panel.append(label);
const extensionLabel=document.createElement('label');extensionLabel.className='preference-select midnight-extension-setting';extensionLabel.textContent='午夜封面延展';const extension=document.createElement('input');extension.type='range';extension.min='0';extension.max='45';extension.step='1';extension.setAttribute('aria-label','午夜封面延展强度');let extensionValue=18;try{const stored=localStorage.getItem('nightwave-midnight-extension');if(stored!==null&&Number.isFinite(Number(stored)))extensionValue=Math.min(45,Math.max(0,Number(stored)));}catch{}extension.value=String(extensionValue);const extensionOutput=document.createElement('output');const setExtension=()=>{document.documentElement.style.setProperty('--midnight-extension-opacity',String(Number(extension.value)/100));extensionOutput.textContent=extension.value+'%';};extension.oninput=setExtension;extension.onchange=()=>{try{localStorage.setItem('nightwave-midnight-extension',extension.value);}catch{}};setExtension();extensionLabel.append(extension,extensionOutput);panel.append(extensionLabel);
const diagnostics=document.createElement('button');diagnostics.type='button';diagnostics.className='soft-button';diagnostics.textContent='查看版本与连接状态';diagnostics.addEventListener('click',async()=>{const dialog=document.createElement('dialog');dialog.className='listening-dialog';const heading=document.createElement('h2');heading.textContent='NightWave 状态';const output=document.createElement('pre');output.style.whiteSpace='pre-wrap';output.textContent='网页 6.0.0 · 正在检查 API…';const close=document.createElement('button');close.textContent='关闭';close.onclick=()=>{void window.NightwaveMotion.close(dialog).then(closed=>{if(closed)dialog.remove();});};dialog.append(heading,output,close);document.body.append(dialog);window.NightwaveMotion.open(dialog);try{const response=await fetch('/api/version');if(!response.ok)throw new Error('后端未提供版本接口，可能尚未更新');const version=await response.json();const sourcesResponse=await fetch('/api/sources');if(!sourcesResponse.ok)throw new Error('无法读取曲库状态');const sources=await sourcesResponse.json();output.textContent='网页 6.0.0\nAPI '+version.apiVersion+'\n'+(version.protocolVersion===2?'接口兼容':'接口版本不匹配')+'\n当前来源 '+sources.active+'\n'+sources.sources.map(source=>source.name+'：'+source.status+(source.error?' · '+source.error:'')).join('\n');}catch(error){output.textContent='网页 6.0.0\n'+error.message;}});panel.append(diagnostics);
const preferences=document.querySelector('#listening-dialog');
function appearanceRange(name,key,min,max,fallback,unit,applyValue,flowOnly=false){
 const row=document.createElement('label');row.className='preference-select desktop-glass-setting'+(flowOnly?' flow-background-setting':'');row.append(document.createTextNode(name));
 const input=document.createElement('input');input.type='range';input.min=String(min);input.max=String(max);input.step='1';input.setAttribute('aria-label',name);
 let value=fallback;try{const stored=localStorage.getItem(key);if(stored!==null&&Number.isFinite(Number(stored)))value=Math.max(min,Math.min(max,Number(stored)));}catch{}input.value=String(value);
 const output=document.createElement('output');const update=()=>{const next=Number(input.value);output.textContent=next+unit;applyValue(next);};input.oninput=update;input.onchange=()=>{update();try{localStorage.setItem(key,input.value);}catch{}};update();row.append(input,output);panel.append(row);
}
appearanceRange('流彩播放页背景亮度','nightwave-flow-brightness',0,100,60,'%',value=>document.documentElement.style.setProperty('--flow-background-shade',String(1-value/100)),true);
appearanceRange('流彩播放页背景模糊','nightwave-flow-blur',0,24,0,'px',value=>document.documentElement.style.setProperty('--flow-background-blur',value+'px'),true);
appearanceRange('底部播放栏模糊强度','nightwave-dock-blur',0,40,28,'px',value=>document.documentElement.style.setProperty('--dock-blur',value+'px'));
for(const [name,key,max,fallback,unit,variable,convert] of [
 ['午夜面板雾化','nightwave-midnight-mist',100,20,'%', '--midnight-mist',value=>value+'%'],
 ['午夜封面虚化','nightwave-midnight-art-blur',24,0,'px','--midnight-art-blur',value=>value+'px'],
 ['午夜边缘羽化','nightwave-midnight-edge',100,12,'px','--midnight-edge',value=>value+'px']
]){
 appearanceRange(name,key,0,max,fallback,unit,value=>{document.documentElement.style.setProperty(variable,convert(value));if(variable==='--midnight-mist')document.documentElement.style.setProperty('--midnight-mist-blur',(value*.16)+'px');if(variable==='--midnight-edge')document.documentElement.style.setProperty('--midnight-edge-opacity',String(value>0?1:0));});
 panel.lastElementChild.classList.add('midnight-material-setting');
}

if(preferences){preferences.querySelector('.preference-section').before(panel);}else{const anchor=document.querySelector('.preference-section');anchor?.parentElement.append(panel);}
apply();

const player=document.querySelector('#immersive');
if(player){
 const nav=document.createElement('nav');nav.className='midnight-nav';nav.setAttribute('aria-label','午夜播放器导航');
 const brand=document.createElement('strong');brand.innerHTML='<svg class="icon" aria-hidden="true"><use href="#i-wave"/></svg>';brand.className='midnight-brand';brand.setAttribute('aria-label','夜航');nav.append(brand);
 for(const [name,view,symbol] of [['首页','home','home'],['曲库','albums','disc'],['收藏','favorites','heart']]){const item=document.createElement('button');item.type='button';item.title=name;item.innerHTML='<svg class="icon" aria-hidden="true"><use href="#i-'+symbol+'"/></svg>';const caption=document.createElement('small');caption.textContent=name;item.append(caption);item.onclick=()=>window.Nightwave?.openImmersiveCollection(view);nav.append(item);}player.append(nav);
 const tools=document.createElement('div');tools.className='midnight-tools';
 const mute=document.createElement('button');mute.type='button';mute.className='icon-button';mute.setAttribute('aria-label','静音');mute.innerHTML='<svg class="icon"><use href="#i-volume"/></svg>';mute.dataset.action='mute';tools.append(mute);
 const volume=document.createElement('input');volume.type='range';volume.min='0';volume.max='1';volume.step='.01';volume.value=document.querySelector('#volume').value;volume.setAttribute('aria-label','播放器音量');volume.oninput=()=>{const original=document.querySelector('#volume');original.value=volume.value;original.dispatchEvent(new Event('input',{bubbles:true}));};tools.append(volume);
 const lyrics=document.createElement('button');lyrics.type='button';lyrics.className='soft-button';player.classList.add('midnight-show-lyrics');tools.append(lyrics);
 const settings=document.createElement('button');settings.type='button';settings.className='soft-button midnight-preferences';settings.title='听歌偏好与睡眠定时';settings.dataset.listening='settings';settings.setAttribute('aria-label','听歌偏好与睡眠定时');settings.innerHTML='<svg class="icon" aria-hidden="true"><use href="#i-sliders"/></svg><span>偏好</span>';tools.append(settings);
 const grid=document.querySelector('.immersive-grid');
 const lyricsToggle=document.createElement('button');lyricsToggle.type='button';lyricsToggle.className='soft-button theme-lyrics-toggle';
 const lyricsLabel=document.createElement('label');lyricsLabel.className='theme-lyrics-setting';const lyricsCheck=document.createElement('input');lyricsCheck.type='checkbox';const lyricsCaption=document.createTextNode('');lyricsLabel.append(lyricsCheck,lyricsCaption);panel.append(lyricsLabel);
 const lyricsKey=()=>`nightwave-${document.documentElement.dataset.nwTheme||'original'}-lyrics`;
 const lyricsVisible=()=>{try{return localStorage.getItem(lyricsKey())!=='hidden';}catch{return !player.classList.contains('theme-hide-lyrics');}};
 const syncLyrics=()=>{const visible=lyricsVisible(),name=themes.find(([id])=>id===document.documentElement.dataset.nwTheme)?.[1]||'当前主题';player.classList.add('midnight-show-lyrics');player.classList.toggle('theme-hide-lyrics',!visible);player.classList.remove('flow-hide-lyrics');for(const button of [lyricsToggle,lyrics]){button.setAttribute('aria-pressed',String(visible));button.setAttribute('aria-label',visible?'隐藏歌词':'显示歌词');button.textContent=visible?'隐藏歌词':'显示歌词';}lyricsCheck.checked=visible;lyricsCheck.setAttribute('aria-label',`${name}显示歌词`);lyricsCaption.textContent=`${name}显示歌词`;window.dispatchEvent(new Event('nightwave-lyrics-change'));};
 const setLyrics=visible=>{player.classList.toggle('theme-hide-lyrics',!visible);try{localStorage.setItem(lyricsKey(),visible?'visible':'hidden');}catch{}syncLyrics();};
 lyricsToggle.onclick=lyrics.onclick=()=>setLyrics(!lyricsVisible());lyricsCheck.onchange=()=>setLyrics(lyricsCheck.checked);window.addEventListener('nightwave-theme-change',syncLyrics);syncLyrics();player.querySelector('.immersive-actions')?.prepend(lyricsToggle);
 for(let index=0;index<2;index++){const art=document.createElement('div');art.className='midnight-panel-art';art.setAttribute('aria-hidden','true');grid.prepend(art);}
 const edgeHalo=document.createElement('div');edgeHalo.className='midnight-edge-halo';edgeHalo.setAttribute('aria-hidden','true');player.insertBefore(edgeHalo,grid);
 grid.append(tools);
 const strip=document.createElement('nav');strip.id='flow-track-strip';strip.className='flow-track-strip';strip.setAttribute('aria-label','流彩播放队列快捷选歌');grid.append(strip);
 const capsule=document.createElement('div');capsule.className='flow-capsule-glass';capsule.setAttribute('aria-hidden','true');grid.append(capsule);
 const capsuleFormat=document.createElement('span');capsuleFormat.className='flow-capsule-format';tools.prepend(capsuleFormat);
 const capsuleQueue=document.createElement('button');capsuleQueue.type='button';capsuleQueue.className='icon-button flow-capsule-queue';capsuleQueue.setAttribute('aria-label','播放队列');capsuleQueue.innerHTML='<svg class="icon" aria-hidden="true"><use href="#i-list"/></svg>';capsuleQueue.onclick=()=>player.querySelector('.immersive-actions [data-action="queue"]')?.click();tools.append(capsuleQueue);
 const upcoming=document.createElement('div');upcoming.id='flow-upcoming';upcoming.className='flow-upcoming';upcoming.setAttribute('role','status');upcoming.setAttribute('aria-live','polite');upcoming.setAttribute('aria-hidden','true');
 const upcomingLabel=document.createElement('span');upcomingLabel.textContent='接下来';const upcomingTitle=document.createElement('strong');upcoming.append(upcomingLabel,upcomingTitle);player.querySelector('.player-seek').append(upcoming);
}
})();
