const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
(async()=>{
const ghosts=[];
const element=()=>({style:{},animations:[],src:'http://localhost/old.jpg',isConnected:true,getBoundingClientRect:()=>({left:0,top:0,width:300,height:300}),closest:()=>null,removeAttribute(){},setAttribute(){},remove(){this.removed=true;},cloneNode:()=>element(),animate(frames){let finish,reject;const job={frames,finished:new Promise((a,b)=>{finish=a;reject=b;}),finish:()=>finish(),cancel:()=>reject(new Error('cancelled'))};this.animations.push(job);return job;}});
const window={addEventListener(){}},document={hidden:false,body:{classList:{contains:()=>false},append:el=>ghosts.push(el)},documentElement:{dataset:{nwTheme:'midnight'},style:{setProperty(){}}},readyState:'loading',addEventListener(){}};
const context={window,document,matchMedia:()=>({matches:false,addEventListener(){}}),localStorage:{getItem:()=>null},getComputedStyle:()=>({opacity:'.62',objectFit:'cover',objectPosition:'50% 50%',borderRadius:'24px'}),Image:class{decode(){return Promise.resolve();}},URL,location:{href:'http://localhost/'}};
vm.runInNewContext(fs.readFileSync('dist/motion.js','utf8'),context);
const img=element(),swapping=window.NightwaveMotion.swap(img,'http://localhost/new.jpg');await new Promise(setImmediate);
assert.equal(ghosts[0].animations[0].frames[0].opacity,'.62','old artwork must retain the theme opacity');
assert.equal(img.animations[0].frames[1].opacity,'.62','incoming artwork must end at the theme opacity');
ghosts[0].animations[0].finish();img.animations[0].finish();await swapping;assert.equal(ghosts[0].removed,true);
console.log('PASS: translucent cover crossfade retains theme opacity and removes its temporary overlay');
})().catch(error=>{console.error(error);process.exitCode=1;});
