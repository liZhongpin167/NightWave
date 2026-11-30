'use strict';
// Local UI/CPU comparison. This does not measure hardware GPU utilization.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium,firefox}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const output=path.resolve(process.env.QA_OUTPUT||'.qa/rendering-v42');fs.mkdirSync(output,{recursive:true});
const browserName=process.env.QA_BROWSER||'chromium';
async function instrumentation(page){
  await page.addInitScript(()=>{
    window.renderProbe={raf:0,lyricOffsets:0,styles:{}};
    const raf=window.requestAnimationFrame;window.requestAnimationFrame=callback=>raf.call(window,time=>{window.renderProbe.raf++;callback(time);});
    const offset=Object.getOwnPropertyDescriptor(HTMLElement.prototype,'offsetTop');
    Object.defineProperty(HTMLElement.prototype,'offsetTop',{...offset,get(){if(this.classList.contains('lyric-line'))window.renderProbe.lyricOffsets++;return offset.get.call(this);}});
    const set=CSSStyleDeclaration.prototype.setProperty;CSSStyleDeclaration.prototype.setProperty=function(name,...args){window.renderProbe.styles[name]=(window.renderProbe.styles[name]||0)+1;return set.call(this,name,...args);};
    localStorage.clear();
  });
}
async function measure(page,label,client){
  await page.evaluate(()=>{window.renderProbe={raf:0,lyricOffsets:0,styles:{}};});
  const before=client?await client.send('Performance.getMetrics'):null;
  await page.waitForTimeout(2400);
  const counters=await page.evaluate(()=>window.renderProbe);
  if(client){const after=await client.send('Performance.getMetrics'),b=Object.fromEntries(before.metrics.map(m=>[m.name,m.value])),a=Object.fromEntries(after.metrics.map(m=>[m.name,m.value]));counters.cpu={};for(const name of ['TaskDuration','ScriptDuration','LayoutDuration','RecalcStyleDuration','LayoutCount','RecalcStyleCount'])counters.cpu[name]=a[name]-b[name];}
  return {label,...counters};
}
(async()=>{
  const browser=await ({chromium,firefox}[browserName]).launch({headless:process.env.QA_HEADED!=='1'}),reports=[];
  try{
    const urls=process.env.QA_BASELINE==='0'?[['after','http://127.0.0.1:52842']]:[['before','http://127.0.0.1:52841'],['after','http://127.0.0.1:52842']];
    for(const [version,url] of urls){
      const context=await browser.newContext({viewport:{width:1440,height:960},deviceScaleFactor:1}),page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
      await instrumentation(page);
      if(version==='before')await page.route('**/app.js',async route=>{const response=await route.fetch(),source=await response.text();await route.fulfill({response,body:source.replace('const unchanged=retained&&retained.audioUrl===oldUrl;','const retained=trackById.get(oldId),unchanged=retained&&retained.audioUrl===oldUrl;')});});
      await page.goto(url);await page.waitForFunction(()=>window.Nightwave?.getState().trackCount===3);
      await page.locator('#dock-song').click();await page.waitForTimeout(1000);
      const client=browserName==='chromium'?await context.newCDPSession(page):null;if(client)await client.send('Performance.enable');
      const paused=await measure(page,'paused',client);
      await page.locator('.full-controls [data-action="toggle"]').click();await page.waitForFunction(()=>window.Nightwave.getState().currentTime>1);
      const playing=await measure(page,'player-playing',client);
      await page.locator('.full-controls [data-action="toggle"]').click();
      await page.evaluate(()=>{document.querySelector('#audio').currentTime=18;});await page.waitForTimeout(900);
      await page.screenshot({path:path.join(output,`${browserName}-${version}-player.png`)});
      if(version==='after'){
        assert.equal(paused.raf,0,'paused player must not keep a drawing loop');
        assert.equal(playing.lyricOffsets,0,'steady playback must use cached lyric positions');
        assert.equal(await page.locator('#immersive').evaluate(el=>getComputedStyle(el).backdropFilter),'none');
        assert.equal(await page.locator('.immersive-art').first().evaluate(el=>getComputedStyle(el).filter),'none');
        await page.locator('#fullscreen-player').click();await page.waitForFunction(()=>document.fullscreenElement?.id==='immersive');
        assert.equal(await page.locator('#close-player').isVisible(),false,'fullscreen hides toolbar');
        await page.waitForTimeout(800);await page.screenshot({path:path.join(output,`${browserName}-fullscreen.png`)});
        await page.keyboard.press('Escape');
        // In headless Firefox Escape may not be handled by browser chrome; app handler covers it.
        await page.waitForFunction(()=>!document.fullscreenElement&&!window.Nightwave.getState().focus);
        assert.equal(await page.locator('#close-player').isVisible(),true);assert.equal(await page.locator('#immersive').isVisible(),true);
        await page.locator('[data-listening="settings"]').filter({visible:true}).first().click();
        await page.locator('#lyric-word-highlight').uncheck();await page.locator('#lyric-progress-enabled').uncheck();await page.locator('#visualizer-enabled').uncheck();
        await page.locator('#lyric-size').fill('130');await page.locator('#device-font').selectOption('ubuntu');await page.locator('[data-listening="close-settings"]').click();
        await page.locator('.full-controls [data-action="toggle"]').click();await page.waitForTimeout(800);
        const off=await measure(page,'word-progress-spectrum-off',client);assert.equal(off.styles['--line-progress']||0,0);assert.equal(off.styles['--energy']||0,0);
        const seek=page.locator('.player-seek input');await seek.fill('30');await seek.dispatchEvent('input');await seek.dispatchEvent('change');
        await page.waitForFunction(()=>document.querySelector('#audio').currentTime>=30);
        assert.ok(await page.locator('.player-seek .seek-fill').evaluate(el=>getComputedStyle(el).transform!=='none'));
        await page.locator('#close-player').click();await page.waitForTimeout(700);
        const dock=await measure(page,'dock-playing',client);assert.equal(dock.lyricOffsets,0);assert.equal(dock.styles['--energy']||0,0);
        const time=await page.evaluate(()=>window.Nightwave.getState().currentTime);assert.ok(time>20,'playback continues across fullscreen/settings');
        await page.locator('#dock [data-action="toggle"]').click();
        await page.setViewportSize({width:390,height:844});await page.locator('#dock-song').click();await page.waitForTimeout(600);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'mobile has no horizontal overflow');
        await page.screenshot({path:path.join(output,`${browserName}-mobile.png`)});
        reports.push({version,paused,playing,off,dock,errors});
      }else reports.push({version,paused,playing,errors});
      assert.deepEqual(errors,[]);await context.close();
    }
    fs.writeFileSync(path.join(output,`${browserName}-metrics.json`),JSON.stringify(reports,null,2));console.log(JSON.stringify(reports,null,2));
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
