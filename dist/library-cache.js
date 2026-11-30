(() => {
  'use strict';
  function database(){return new Promise((resolve,reject)=>{const request=indexedDB.open('nightwave-library-cache',1);request.onupgradeneeded=()=>request.result.createObjectStore('snapshots');request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);request.onblocked=()=>reject(new Error('Cache unavailable'));});}
  async function access(mode,value){let db;try{db=await database();return await new Promise((resolve,reject)=>{const transaction=db.transaction('snapshots',mode),store=transaction.objectStore('snapshots'),request=mode==='readonly'?store.get('library-'+(window.NightwaveDeviceSource?.get()||'local')):store.put(value,'library-'+(window.NightwaveDeviceSource?.get()||'local'));request.onsuccess=()=>{if(mode==='readonly')resolve(request.result)};transaction.oncomplete=()=>resolve(true);transaction.onerror=()=>reject(transaction.error);transaction.onabort=()=>reject(transaction.error);});}catch{return null;}finally{db?.close();}}
  window.NightwaveLibraryCache={load:()=>access('readonly'),save:payload=>access('readwrite',payload)};
})();
