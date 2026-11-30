(() => {
'use strict';
let bridge=null,running=false,ready=false,timer=0,pending=[];
try{const saved=JSON.parse(localStorage.getItem('nightwave-profile-pending')||'[]');if(Array.isArray(saved))pending=saved.slice(-1000);}catch{}
const save=()=>{try{localStorage.setItem('nightwave-profile-pending',JSON.stringify(pending));}catch{}};
const request=async(operations,migration=false)=>{const response=await fetch('/api/profile',{cache:'no-store',...(operations?{method:'POST',headers:{'Content-Type':'application/json','X-Nightwave-Action':'profile'},body:JSON.stringify({operations,migration})}:{})});if(!response.ok)throw new Error('共享资料暂时无法同步');return response.json();};
async function sync(){if(running||!bridge||document.hidden)return;running=true;try{
if(!ready){let migrated=false;try{migrated=localStorage.getItem('nightwave-profile-migrated')==='1';}catch{}
if(!migrated){const snapshot=bridge.snapshot(),operations=[...snapshot.favorites.filter(id=>/^[a-f0-9]{32}$/.test(id)).map(id=>({kind:'favorite',id,value:true})),...snapshot.recent.filter(id=>/^[a-f0-9]{32}$/.test(id)).reverse().map(id=>({kind:'recent',id}))];if(snapshot.lastPlayback&&/^[a-f0-9]{32}$/.test(snapshot.lastPlayback.id))operations.push({kind:'position',id:snapshot.lastPlayback.id,value:snapshot.lastPlayback.time});for(let offset=0;offset<operations.length;offset+=1000)await request(operations.slice(offset,offset+1000),true);try{localStorage.setItem('nightwave-profile-migrated','1');}catch{}}
ready=true;}
const batch=pending.slice(0,1000),payload=await request(batch.length?batch:null);if(batch.length){pending=pending.filter(item=>!batch.includes(item));save();}
// Apply server data only after local operations have been acknowledged.
window.NightwaveProfileSync.lastError='';if(!pending.length)bridge.apply(payload);
}catch(error){window.NightwaveProfileSync.lastError=error.message;}finally{running=false;clearTimeout(timer);timer=setTimeout(sync,10000);}}
window.NightwaveProfileSync={lastError:'',connect:value=>{bridge=value;void sync();},push:operation=>{if(!/^[a-f0-9]{32}$/.test(operation.id||''))return;pending=pending.filter(item=>item.kind!==operation.kind||item.id!==operation.id||(operation.kind==='listen'&&item.eventId!==operation.eventId));pending.push(operation);save();clearTimeout(timer);timer=setTimeout(sync,500);}};
window.addEventListener('online',sync);document.addEventListener('visibilitychange',()=>{if(!document.hidden)void sync();});
})();
