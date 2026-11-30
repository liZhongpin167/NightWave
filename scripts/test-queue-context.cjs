const fs=require('fs'),vm=require('vm'),assert=require('assert');
const source=fs.readFileSync('dist/app.js','utf8');
const section=source.slice(source.indexOf('  let queueOrderedIds=[];'),source.indexOf('  function reorderQueue('));
const context={state:{shuffle:false},queueIds:['old'],queueSource:'collection',trackById:new Map(),currentTrack:()=>({id:'b'}),notify:()=>{},$$:()=>[]};
const items=['a','b','c','d'].map(id=>({id}));for(const t of items)context.trackById.set(t.id,t);
context.setQueue=(tracks,source)=>{context.queueIds=tracks.map(t=>t.id);context.queueSource=source;};context.queuedTracks=()=>context.queueIds.map(id=>context.trackById.get(id));
vm.createContext(context);vm.runInContext(section,context);context.startCollection(items,'b');assert.deepEqual([...context.queueIds],['a','b','c','d']);
context.toggleShuffle();assert.equal(context.queueIds[0],'b');assert.equal(new Set(context.queueIds).size,4);assert.deepEqual([...context.queueIds].sort(),['a','b','c','d']);
context.toggleShuffle();assert.deepEqual([...context.queueIds],['a','b','c','d']);
context.state.shuffle=true;context.startCollection(items.slice(1,3),'c');assert.deepEqual([...context.queueIds],['c','b']);
assert(!source.includes('next=(Math.max(0,position)+1+Math.floor(Math.random()'));
console.log('PASS: list replaces stale queue; shuffle anchors selected song; disabling restores order; filtered collection stays scoped');

assert(source.includes('function openQueue()'),'queue button requires its dialog entry point');

context.state.shuffle=false;context.startCollection(items,'b','album');context.toggleShuffle();assert.equal(context.queueSource,'album');context.toggleShuffle();assert.equal(context.queueSource,'album');
