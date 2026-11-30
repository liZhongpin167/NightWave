'use strict';
const assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname,'../dist');
const track={id:'a'.repeat(32),title:'Demo',artist:'Artist',album:'Album',duration:10,coverUrl:'/fixture.svg',audioUrl:'/fixture.wav',format:'WAV'};
let active='local',lastAdded=null;
const sources=()=>({sources:[{id:'local',name:'本机曲库',protocol:'local',status:'ready',active:active==='local'},...(lastAdded?[{...lastAdded,id:'b'.repeat(32),password:undefined,username:undefined,status:'ready',active:active!=='local'}]:[])],active});
const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  const json=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));};
  if(url.pathname==='/api/library')return json({mode:'library',tracks:[track]});
  if(url.pathname==='/api/sources'){
    if(req.method==='POST'){let body='';for await(const c of req)body+=c;lastAdded=JSON.parse(body);assert.equal(req.headers['x-nightwave-action'],'sources');}
    return json(sources());
  }
  if(url.pathname.endsWith('/activate')){active=url.pathname.split('/')[3];return json(sources());}
  if(url.pathname==='/api/playlists'){res.statusCode=501;return json({error:'disabled in fixture'});}
  if(url.pathname==='/fixture.svg'){res.setHeader('Content-Type','image/svg+xml');return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640"><rect width="640" height="640" fill="purple"/></svg>');}
  let file=path.resolve(root,'.'+decodeURIComponent(url.pathname));
  if(url.pathname==='/')file=path.join(root,'index.html');
  if(!file.startsWith(root+path.sep)){res.statusCode=403;return res.end();}
  try{res.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'})[path.extname(file)]||'application/octet-stream');res.end(fs.readFileSync(file));}catch{res.statusCode=404;res.end();}
});
(async()=>{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_EXECUTABLE}:{})});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:960}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/#album/Album`);
    await page.waitForSelector('.album-detail-cover');
    for(const width of [1440,768,390]){
      await page.setViewportSize({width,height:960});
      const dimensions=await page.locator('.album-detail-cover').evaluate(e=>{const r=e.getBoundingClientRect();return {width:r.width,height:r.height,fit:getComputedStyle(e).objectFit};});
      assert.ok(Math.abs(dimensions.width-dimensions.height)<1,JSON.stringify(dimensions));assert.equal(dimensions.fit,'contain');
    }
    await page.setViewportSize({width:1440,height:960});
    await page.locator('#library-sources').click();
    await page.locator('#source-form input[name="name"]').fill('SMB NAS');
    await page.locator('#source-form select[name="protocol"]').selectOption('smb');
    assert.equal(await page.locator('#source-form input[name="port"]').inputValue(),'445');
    await page.locator('#source-form input[name="host"]').fill('192.0.2.1');
    await page.locator('#source-form input[name="share"]').fill('Music');
    await page.locator('#source-form input[name="password"]').fill('fixture-password');
    await page.locator('#source-add-submit').click();
    await page.waitForFunction(()=>document.querySelectorAll('.source-card').length===2);
    assert.equal(lastAdded.protocol,'smb');assert.equal(lastAdded.share,'Music');
    assert.equal(await page.locator('#source-form input[name="password"]').inputValue(),'');
    await page.locator('.source-card').nth(1).locator('button').first().click();
    await page.waitForFunction(()=>location.hash==='#home');
    assert.equal(active,'b'.repeat(32));
    const stored=await page.evaluate(()=>JSON.stringify({...localStorage}));assert.ok(!stored.includes('fixture-password'));
    assert.deepEqual(errors,[]);
    console.log('Cover square/contain at 1440,768,390px; visible remote UI; SMB add/default port; switching and password clearing passed.');
  }finally{await browser.close();server.close();}
})().catch(e=>{console.error(e);server.close();process.exitCode=1;});
