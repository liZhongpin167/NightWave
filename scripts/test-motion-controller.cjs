const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
(async()=>{
let disabled=false;const events={};
class Dialog{
 constructor(){this.classList={add(){},remove(){},contains(){return false}};this.open=false;this.animations=[];this.closed=0;}
 showModal(){this.open=true;}close(){this.open=false;this.closed++;}
 animate(frames,options){let finish,reject;const animation={finished:new Promise((a,b)=>{finish=a;reject=b;}),cancel(){reject(new Error('cancelled'));},finish(){finish();},frames,options};this.animations.push(animation);return animation;}
}
const context={window:{addEventListener(){}},document:{body:{classList:{contains:name=>name==='motion-disabled'&&disabled}},addEventListener:(name,fn)=>events[name]=fn,readyState:'loading',documentElement:{style:{setProperty(){}}}},HTMLDialogElement:Dialog,matchMedia:()=>({matches:false,addEventListener(){}}),getComputedStyle:()=>({opacity:'1'}),localStorage:{getItem:()=>null},console};
vm.runInNewContext(fs.readFileSync('dist/motion.js','utf8'),context);
const motion=context.window.NightwaveMotion,dialog=new Dialog();
const playerHost={hidden:false,contains:el=>el.parentNode===playerHost,append(el){this.child=el;el.parentNode=this;}};context.document.getElementById=()=>playerHost;
Object.assign(context.document.body,{contains:el=>el.parentNode===playerHost||el.parentNode===context.document.body,append(el){this.child=el;el.parentNode=this;}});

const preferences=new Dialog();preferences.id='listening-dialog';preferences.show=()=>preferences.open=true;motion.open(preferences,{modal:false});
assert.equal(playerHost.child,preferences,'preferences must be a descendant of the fullscreen player');assert.equal(preferences.animations.at(-1).frames[0].filter,'blur(3px)');assert.equal(preferences.animations.at(-1).frames[1].filter,'blur(0px)');preferences.animations.at(-1).finish();await Promise.resolve();
const closePreferences=motion.close(preferences);assert.equal(preferences.animations.at(-1).frames[1].filter,'blur(3px)');preferences.animations.at(-1).finish();assert.equal(await closePreferences,true);
playerHost.hidden=true;motion.open(preferences,{modal:false});
assert.equal(preferences.parentNode,context.document.body,'home settings must move out of the hidden player, even though body contains that descendant');
preferences.animations.at(-1).finish();await Promise.resolve();
playerHost.hidden=false;motion.open(preferences,{modal:false});
assert.equal(preferences.parentNode,playerHost,'returning to the player must mount the same settings panel inside it');
preferences.animations.at(-1).finish();await Promise.resolve();
const modeless=new Dialog();let modelessOpened=0;modeless.show=()=>{modelessOpened++;modeless.open=true;};
motion.open(modeless,{modal:false});assert.equal(modelessOpened,1);assert.equal(modeless.animations.length,1,'nonmodal preferences must animate');modeless.animations.at(-1).finish();await Promise.resolve();
assert.equal(motion.enabled(),true,'paused atmosphere must not suppress interaction animation');
motion.open(dialog);const closing=motion.close(dialog);motion.open(dialog);dialog.animations.at(-1).finish();await Promise.resolve();
assert.equal(await closing,false);assert.equal(dialog.open,true);assert.equal(dialog.closed,0);
const finalClose=motion.close(dialog);dialog.animations.at(-1).finish();assert.equal(await finalClose,true);assert.equal(dialog.open,false);assert.equal(dialog.closed,1);
const surface=new Dialog();context.document.querySelector=()=>surface;let applied='';
const firstTheme=motion.theme(()=>applied='first');const secondTheme=motion.theme(()=>applied='second');surface.animations.at(-1).finish();await secondTheme;await firstTheme;
assert.equal(applied,'second','stale theme callback must not apply after a newer selection');surface.animations.at(-1).finish();await Promise.resolve();
const view=new Dialog();view.firstElementChild={};let rendered='old';
const firstView=motion.replace(view,()=>rendered='first');
const secondView=motion.replace(view,()=>rendered='second');
view.animations.at(-1).finish();await secondView;await firstView;
assert.equal(rendered,'second','latest navigation must win over a cancelled fade');
view.animations.at(-1).finish();await Promise.resolve();
const pendingView=motion.replace(view,()=>rendered='stale');
await motion.replace(view,()=>rendered='fresh',false);await pendingView;
assert.equal(rendered,'fresh','immediate refresh must cancel a pending navigation');
context.innerHeight=720;
const row=(id,top)=>{const item=new Dialog();item.dataset={queueId:id};item.style={};item.getBoundingClientRect=()=>({left:10,top,bottom:top+50,width:300,height:50});item.cloneNode=()=>row(id,top);item.setAttribute=()=>{};item.removeAttribute=()=>{};item.remove=()=>item.removed=true;return item;};
let rows=[row('a',10),row('b',70)],ghosts=[];const list={getClientRects:()=>[{}],querySelectorAll:()=>rows,closest:()=>({append:ghost=>ghosts.push(ghost)})};
motion.list(list,()=>rows=[row('b',10)]);assert.equal(rows[0].animations.length,1);assert.equal(ghosts.length,1);assert.equal(ghosts[0].inert,true);assert.equal(rows[0].animations[0].frames[0].transform,'translateY(60px)');
rows[0].animations[0].finish();ghosts[0].animations[0].finish();await new Promise(setImmediate);assert.equal(ghosts[0].removed,true);
context.document.documentElement.dataset={nwTheme:'flow'};
context.matchMedia=query=>({matches:query==='(min-width:901px)',addEventListener(){}});
const player=new Dialog();player.getBoundingClientRect=()=>({left:0,top:0,width:1200,height:800});
const expand=motion.player(player,true,{left:200,top:700,width:800,height:80});
assert.equal(player.animations.at(-1).frames[0].clipPath,undefined,'player must not crop fixed descendants');
assert.equal(player.animations.at(-1).frames[0].transform,undefined,'opening must not stretch artwork or controls');
player.animations.at(-1).finish();assert.equal(await expand,true);
const collapse=motion.player(player,false);assert.equal(player.animations.at(-1).frames[1].opacity,0);
const reopen=motion.player(player,true,{left:0,top:0,width:0,height:0});player.animations.at(-1).finish();assert.equal(await collapse,false);assert.equal(await reopen,true);
for(const theme of ['original','midnight','flow','roam']){
context.document.documentElement.dataset.nwTheme=theme;
for(const opening of [true,false]){
const fade=motion.player(player,opening),animation=player.animations.at(-1);
assert.equal(animation.options.duration,opening?420:340,`${theme} shares the desktop fade timing`);
assert.equal(animation.frames[0].transform,undefined);assert.equal(animation.frames[1].opacity,opening?1:0);
animation.finish();assert.equal(await fade,true);
}}
disabled=true;assert.equal(await motion.player(player,false),true);motion.open(dialog);assert.equal(dialog.open,true);assert.equal(await motion.close(dialog),true);assert.equal(dialog.open,false);
console.log('PASS: close/reopen interruption preserves the reopened dialog; reduced motion closes deterministically');
})().catch(error=>{console.error(error);process.exitCode=1;});
