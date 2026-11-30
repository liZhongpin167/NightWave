const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
(async()=>{
 const memory=new Map([['nightwave-profile-migrated','1']]);let nextTimer,resolveRequest;let requests=0;
 const context={window:{addEventListener(){}},document:{hidden:false,addEventListener(){}},localStorage:{getItem:key=>memory.get(key)||null,setItem:(key,value)=>memory.set(key,value)},clearTimeout(){},setTimeout(fn){nextTimer=fn;return 1;},fetch:()=>{requests++;return new Promise(resolve=>resolveRequest=resolve);}};
 vm.runInNewContext(fs.readFileSync('dist/profile-sync.js','utf8'),context);
 const sync=context.window.NightwaveProfileSync,empty={favorites:{},recent:{},positions:{}};
 sync.connect({snapshot:()=>({favorites:[],recent:[]}),apply(){}});
 resolveRequest({ok:true,json:async()=>empty});await new Promise(setImmediate);
 sync.push({kind:'favorite',id:'a'.repeat(32),value:true});const send=nextTimer();
 sync.push({kind:'favorite',id:'a'.repeat(32),value:false});
 resolveRequest({ok:true,json:async()=>empty});await send;
 const pending=JSON.parse(memory.get('nightwave-profile-pending'));assert.equal(pending.length,1);assert.equal(pending[0].value,false);
 console.log('PASS: a newer local edit survives an in-flight synchronization response');
})().catch(error=>{console.error(error);process.exitCode=1;});
