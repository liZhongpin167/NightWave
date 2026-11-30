const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const ctx={setTransform(){},clearRect(){},drawImage(){}};
const canvas={clientWidth:1200,clientHeight:800,width:0,height:0,style:{},setAttribute(){},getContext:()=>ctx,
 getBoundingClientRect(){throw new Error('Transformed visual bounds must not size the meteor simulation');}};
const window={devicePixelRatio:1,document:{hidden:false,addEventListener(){},createElement:()=>({getContext:()=>ctx})},addEventListener(){},matchMedia:()=>({matches:false,addEventListener(){}})};
vm.runInNewContext(fs.readFileSync('dist/meteor-field.js','utf8'),{window});
const field=new window.NightwaveMeteorField(canvas);
assert.equal(field.getStats().width,1200);assert.equal(field.getStats().height,800);
field._meteors=[{x:600,y:400}];field._hasPainted=true;
for(let i=0;i<5;i++)field.resize();
assert.equal(field._meteors[0].x,600);assert.equal(field._meteors[0].y,400);
canvas.clientWidth=900;canvas.clientHeight=600;field.resize();
assert.equal(field.getStats().width,900);assert.equal(field.getStats().height,600);
assert.equal(field._meteors[0].x,450);assert.equal(field._meteors[0].y,300);
canvas.clientWidth=0;canvas.clientHeight=0;field.resize();assert.equal(field.getStats().visible,false);
console.log('PASS: player transforms cannot distort meteor coordinates; real layout resize and hidden canvas remain supported');
