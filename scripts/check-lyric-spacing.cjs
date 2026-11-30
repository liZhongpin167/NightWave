'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const playwright=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const output=path.resolve('.qa/rendering-v42');fs.mkdirSync(output,{recursive:true});
const name=process.env.QA_BROWSER||'chromium';
(async()=>{
  const browser=await playwright[name].launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:960}}),errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/api/{library,rescan}',route=>route.fulfill({json:{mode:'library',tracks:[
      {id:'pair',title:'Midnight station',artist:'NightWave QA',album:'Spacing',duration:48,audioUrl:'/assets/night.wav',coverUrl:'/assets/night.jpg',lyrics:[{time:0,text:'Across the midnight station our conversations linger'},{time:.2,text:'午夜站台还有我们未说完的话'},{time:24,text:'Keep a little room for tomorrow'},{time:24.2,text:'为明天留一点空隙'}]},
      {id:'instrumental',title:'Instrumental',artist:'NightWave QA',album:'Tides',duration:48,audioUrl:'/assets/tides.wav',coverUrl:'/assets/tides.jpg',instrumental:true},
      {id:'empty',title:'No lyrics',artist:'NightWave QA',album:'Echoes',duration:48,audioUrl:'/assets/echoes.wav',coverUrl:'/assets/echoes.jpg'}
    ]}}));
    await page.goto('http://127.0.0.1:52842');await page.waitForFunction(()=>window.Nightwave?.getState().trackCount===3);await page.locator('#dock-song').click();await page.waitForTimeout(700);
    for(const layout of ['focus','flow']){
      await page.locator('#immersive [data-listening="settings"]').click();await page.locator('#lyric-layout').selectOption(layout);await page.locator('#device-font').selectOption('ubuntu');await page.locator('[data-listening="close-settings"]').click();
      await page.evaluate(()=>{document.querySelector('#audio').currentTime=16;});await page.waitForTimeout(900);
      const spacing=await page.evaluate(()=>{
        const active=[...document.querySelectorAll('.lyric-line.active')],origin=active[0],translation=active[1],progress=translation.querySelector('.lyric-progress').getBoundingClientRect(),ink=translation.querySelector('.lyric-text').getBoundingClientRect();
        const overlaps=[...origin.querySelectorAll('.lyric-token')].filter(word=>{const outer=word.getBoundingClientRect(),inner=word.querySelector('.lyric-token-ink').getBoundingClientRect();return inner.left<outer.left-.5||inner.right>outer.right+.5;}).map(word=>({text:word.textContent,outer:word.getBoundingClientRect().toJSON(),ink:word.querySelector('.lyric-token-ink').getBoundingClientRect().toJSON(),before:getComputedStyle(word,'::before').fontSize}));
        return {count:active.length,overlaps,gap:progress.top-ink.bottom,originalProgress:getComputedStyle(origin.querySelector('.lyric-progress')).display};
      });
      assert.equal(spacing.count,2,'source and translation stay active together');assert.deepEqual(spacing.overlaps,[],'scaled ink remains inside reserved word width');assert.ok(spacing.gap>=29,'translation and sentence progress have breathing room');assert.equal(spacing.originalProgress,'none','one progress line below the pair');
      await page.screenshot({path:path.join(output,`${name}-bilingual-${layout}.png`)});
    }
    await page.setViewportSize({width:390,height:844});await page.waitForTimeout(500);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:path.join(output,`${name}-bilingual-mobile.png`)});
    for(const layout of ['focus','flow']){
      await page.locator('#immersive [data-listening="settings"]').click();await page.locator('#lyric-layout').selectOption(layout);await page.locator('#lyric-size').fill('130');await page.locator('#lyric-size').dispatchEvent('input');await page.locator('[data-listening="close-settings"]').click();await page.waitForTimeout(900);
      const geometry=await page.evaluate(()=>{const window=document.querySelector('#lyric-window').getBoundingClientRect(),active=[...document.querySelectorAll('.lyric-line.active')],start=active[0].querySelector('.lyric-text').getBoundingClientRect(),end=active.at(-1).querySelector('.lyric-progress').getBoundingClientRect(),controls=document.querySelector('.full-controls').getBoundingClientRect();return {top:start.top-window.top,bottom:window.bottom-end.bottom,controlsRight:controls.right,width:innerWidth};});
      assert.ok(geometry.top>=0&&geometry.bottom>=0,JSON.stringify(geometry));assert.ok(geometry.controlsRight<=geometry.width,'mobile controls fit inside viewport');
      await page.locator('#immersive').evaluate(el=>{el.scrollTop=el.scrollHeight;});await page.waitForTimeout(300);
      assert.ok(await page.evaluate(()=>{const line=document.querySelector('.lyric-line.active.paired-translation .lyric-text').getBoundingClientRect(),controls=document.querySelector('.full-controls').getBoundingClientRect();return line.bottom<=controls.top-12;}),'long translation can scroll clear of the fixed controls');
      await page.screenshot({path:path.join(output,`${name}-bilingual-mobile-large-${layout}.png`)});
    }
    await page.setViewportSize({width:1440,height:960});
    await page.locator('.full-controls [data-action="next"]').click();await page.waitForFunction(()=>window.Nightwave.getState().instrumental);await page.waitForTimeout(700);assert.equal(await page.locator('#instrumental-view').isVisible(),true);
    await page.locator('#fullscreen-player').click();await page.waitForFunction(()=>document.fullscreenElement);await page.waitForTimeout(500);await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.fullscreenElement);
    await page.locator('.full-controls [data-action="next"]').click();await page.waitForFunction(()=>window.Nightwave.getState().id==='empty');assert.ok(await page.locator('.lyric-empty').isVisible());
    await page.locator('#close-player').click();await page.waitForTimeout(400);await page.locator('#refresh-library').click();await page.waitForTimeout(700);assert.equal(await page.evaluate(()=>window.Nightwave.getState().id),'empty','refresh retains current track');
    assert.deepEqual(errors,[]);console.log(`${name}: bilingual layouts, reserved word widths, progress spacing, mobile, instrumental, no lyrics and library refresh passed`);
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
