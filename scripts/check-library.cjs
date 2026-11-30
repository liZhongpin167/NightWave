const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const baseUrl = process.env.NIGHTWAVE_QA_URL || 'http://127.0.0.1:52832';
const output = process.env.NIGHTWAVE_QA_OUTPUT || path.resolve(__dirname, '../.qa/music-library-qa');
require('node:fs').mkdirSync(output, {recursive:true});

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, colorScheme: 'dark' });
    const errors = [], streamResponses = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => {
      if (response.url().includes('/api/audio/')) streamResponses.push({ status: response.status(), range: response.headers()['content-range'] });
    });
    await page.goto(`${baseUrl}/#home`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.Nightwave?.getState().trackCount === 3);
    assert.equal(await page.locator('#library-mode').innerText(), 'NAS 曲库');
    assert.equal(await page.locator('.album-card').count(), 2);
    assert.equal(await page.locator('.track-row:not(.list-head)').count(), 3);
    assert.equal(await page.evaluate(() => Boolean(window.__tagXss)), false);
    assert.equal(await page.locator('#audio').evaluate(audio => audio.paused), true);
    await page.screenshot({ path: path.join(output, 'library-real.png'), fullPage: true });

    const payload = await (await page.request.get(`${baseUrl}/api/library`)).json();
    const flacIndex = payload.tracks.findIndex(track => track.format === 'FLAC');
    const oggIndex = payload.tracks.findIndex(track => track.format === 'OGG');
    const flacId = payload.tracks[flacIndex].id;
    await page.locator(`.track-select[data-track="${flacIndex}"]`).click();
    await page.waitForFunction(() => !document.querySelector('#audio').paused && document.querySelector('#audio').currentTime > .5);
    await page.locator('#dock-song').click();
    assert.equal(await page.locator('#player-title').innerText(), '测试夜航');
    await page.waitForFunction(() => document.querySelector('#big-cover').complete && document.querySelector('#big-cover').naturalWidth === 900);
    const energy = await page.evaluate(() => Number(getComputedStyle(document.documentElement).getPropertyValue('--energy')));
    assert.ok(energy > 0);
    await page.locator('#immersive [data-action="toggle"]').click();
    const pausedAt = await page.locator('#audio').evaluate(audio => audio.currentTime);
    await page.waitForTimeout(350);
    assert.ok(Math.abs(await page.locator('#audio').evaluate(audio => audio.currentTime) - pausedAt) < .02);
    await page.locator('#immersive .seek').evaluate(input => {
      input.value = '8'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitForFunction(() => Math.abs(document.querySelector('#audio').currentTime - 8) < .15);
    assert.ok((await page.locator('.lyric-line[aria-current="true"]').getAttribute('aria-label')).includes('测试歌词第二行'));
    await page.locator('#immersive [data-action="favorite"]').click();
    await page.screenshot({ path: path.join(output, 'library-flac-player.png') });
    await page.locator('#close-player').click();
    await page.locator('#refresh-library').click();
    await page.waitForFunction(() => document.querySelector('#refresh-library').getAttribute('aria-busy') === 'false');
    assert.equal(await page.evaluate(() => window.Nightwave.getState().id), flacId);
    assert.ok((await page.evaluate(() => window.Nightwave.getState().favorites)).includes(flacId));
    assert.ok(Math.abs(await page.locator('#audio').evaluate(audio => audio.currentTime) - 8) < .15);

    await page.locator(`.track-select[data-track="${oggIndex}"]`).click();
    await page.waitForFunction(() => !document.querySelector('#audio').paused && document.querySelector('#audio').currentTime > .5);
    await page.locator('#dock-song').click();
    assert.equal(await page.locator('#player-title').innerText(), '潮汐测试');
    assert.ok((await page.locator('.lyric-empty').innerText()).includes('暂无歌词'));
    await page.waitForFunction(() => document.querySelector('#big-cover').complete && document.querySelector('#big-cover').naturalWidth === 900);
    await page.locator('#immersive .seek').evaluate(input => {
      input.value = '12'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitForFunction(() => document.querySelector('#audio').currentTime >= 12);
    await page.locator('#immersive [data-action="toggle"]').click();
    await page.locator('#close-player').click();

    await page.locator('[data-nav="favorites"]').click();
    await page.waitForFunction(() => window.Nightwave.getState().view === 'favorites');
    assert.equal(await page.locator('.track-row:not(.list-head)').count(), 1);
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await page.locator('.track-row:not(.list-head)').count(), 1);
    await page.locator('[data-nav="home"]').click();
    await page.waitForFunction(() => window.Nightwave.getState().view === 'home');
    await page.locator('#search').fill('另一位歌手');
    assert.equal(await page.locator('.track-row:not(.list-head)').count(), 1);
    await page.locator('#search').fill('');
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: path.join(output, 'library-mobile.png'), fullPage: true });
    await page.locator(`.track-select[data-track="${flacIndex}"]`).click();
    await page.locator('#dock-song').click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(() => !window.Nightwave.getState().motion);
    await page.locator('#close-player').click();
    await page.locator('#dock [data-action="toggle"]').click();

    await page.route('**/api/library', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ mode: 'library', tracks: [] }) }));
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await page.evaluate(() => window.Nightwave.getState().trackCount), 0);
    assert.equal(await page.evaluate(() => window.Nightwave.getState().mode), 'library');
    assert.equal(await page.locator('#dock [data-action="toggle"]').isDisabled(), true);
    assert.equal(await page.locator('#audio').getAttribute('src'), null);
    await page.unroute('**/api/library');
    await page.route('**/api/library', route => route.fulfill({ status: 503, body: 'temporarily unavailable' }));
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await page.evaluate(() => window.Nightwave.getState().mode), 'error');
    assert.equal(await page.evaluate(() => window.Nightwave.getState().trackCount), 0);
    assert.ok((await page.locator('#main-content .empty-state').innerText()).includes('暂时没有连上'));
    assert.equal(errors.length, 0);
    assert.ok(streamResponses.some(response => response.status === 206));
    console.log(JSON.stringify({ realTracks: 3, albums: 2, flacPlayback: true, oggPlayback: true, embeddedCovers: true, lyricsAfterSeek: true, favoritesStable: true, mobileOverflow: false, truthfulEmptyAndError: true, metadataXss: false, energy, streamResponses, pageErrors: errors }));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
