const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const source=fs.readFileSync('dist/app.js','utf8');
const section=source.slice(source.indexOf('function startLibraryRoam(){'),source.indexOf("  audio.addEventListener('ended',handleTrackEnded)"));
const tracks=['a','b','c'].map((id,index)=>({id,index}));let selected,advanced=0,synced=0,sourceSaved;
const ctx={tracks,state:{shuffle:false,repeat:true},queueIds:['a'],queueSource:'album',currentTrack:()=>tracks[0],sleepStopped:false,listening:{tickSleep:()=>false},$$:()=>[{setAttribute(){}}],startCollection(items,id,source){ctx.queueIds=[id,...items.filter(t=>t.id!==id).map(t=>t.id)];sourceSaved=source;ctx.queueSource=source;},selectTrack(index,options){selected={index,options}},adjacent(){advanced++},syncPlayback(){synced++}};
vm.createContext(ctx);vm.runInContext(section,ctx);
ctx.handleTrackEnded();assert.notEqual(selected.index,0);assert.equal(sourceSaved,'library');assert.equal(ctx.state.shuffle,true);assert.equal(ctx.queueIds.length,3);assert.equal(selected.options.resume,false);
selected=null;ctx.queueIds=['a','b'];ctx.queueSource='album';ctx.handleTrackEnded();assert.equal(advanced,1);assert.equal(selected,null,'do not leave album before its last track');
ctx.queueIds=['a'];ctx.queueSource='collection';ctx.state.shuffle=false;ctx.state.repeat=false;ctx.handleTrackEnded();assert.equal(synced,1);assert.equal(selected,null,'ordinary collection stop remains unchanged');
ctx.queueSource='album';ctx.sleepStopped=true;ctx.handleTrackEnded();assert.equal(selected,null,'sleep timer must prevent roaming');
ctx.sleepStopped=false;ctx.tracks=[tracks[0]];ctx.handleTrackEnded();assert.equal(selected.index,0,'one-track entire library remains playable');
console.log('PASS: album exhaustion roams library without immediate repeat; intermediate tracks, ordinary collections and sleep stop retain behavior');

ctx.tracks=tracks;ctx.queueIds=['a'];ctx.queueSource='library';ctx.state.shuffle=true;ctx.state.repeat=false;selected=null;ctx.handleTrackEnded();assert.notEqual(selected.index,0,'roaming continues after a shuffled round even without list repeat');
ctx.queueSource='album';ctx.queueIds=['a'];selected=null;ctx.listening.tickSleep=()=>true;ctx.handleTrackEnded();assert.equal(selected,null,'timer expiring on ended prevents roaming');
