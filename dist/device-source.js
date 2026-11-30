(() => {
'use strict';let selected='local';try{selected=localStorage.getItem('nightwave-source')||'local';}catch{}
const valid=id=>id==='local'||/^[a-f0-9]{32}$/.test(id);if(!valid(selected))selected='local';
window.NightwaveDeviceSource={get:()=>selected,set:id=>{if(!valid(id))throw new Error('曲库标识无效');selected=id;try{localStorage.setItem('nightwave-source',id);}catch{}}};
const nativeFetch=window.fetch.bind(window);window.fetch=(input,options)=>{if(typeof input==='string'){const url=new URL(input,location.href);if(url.origin===location.origin&&url.pathname.startsWith('/api/')){if(!url.searchParams.has('source'))url.searchParams.set('source',selected);input=url.href;}}return nativeFetch(input,options);};
let signature='',checking=false;
setInterval(async()=>{if(checking||selected==='local'||document.hidden||!window.Nightwave)return;checking=true;try{const response=await window.fetch('/api/sources');if(!response.ok)return;const payload=await response.json(),source=payload.sources.find(item=>item.id===selected);if(!source){window.NightwaveDeviceSource.set('local');await window.Nightwave.refresh();return;}const next=JSON.stringify([selected,source.status,source.count,source.downloaded,source.metadataProcessed]);if(signature!==next){signature=next;await window.Nightwave.refresh();}}catch{}finally{checking=false;}},4000);
})();
