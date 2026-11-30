const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../dist/listening.js'), 'utf8');
const values = new Map();
const elements = new Map();
function element(selector) {
  if (!elements.has(selector)) {
    elements.set(selector, {
      value: '', textContent: '', innerHTML: '', hidden: false, checked: false, open: false,
      dataset: {}, style: {setProperty() {}},
      classList: {toggle() {}, add() {}, remove() {}},
      addEventListener() {}, setAttribute() {}, showModal() {}, close() {},
      querySelectorAll() { return []; },
      getBoundingClientRect() { return {left: 0, right: 0, top: 0, bottom: 0}; }
    });
  }
  return elements.get(selector);
}

const document = {
  querySelector: element,
  querySelectorAll() { return []; },
  addEventListener() {},
  documentElement: {style: {setProperty() {}}}
};
const storage = {
  getItem(key) { return values.has(key) ? values.get(key) : null; },
  setItem(key, value) { values.set(key, String(value)); },
  removeItem(key) { values.delete(key); }
};
const responses = [
  {status: 503, payload: {error: 'unavailable'}},
  {status: 200, payload: {revision: 4, playlists: [{id: 'shared-list', name: '服务器歌单', trackIds: []}]}}
];
const context = {
  document,
  window: {addEventListener() {}},
  localStorage: storage,
  crypto: require('node:crypto').webcrypto,
  AbortController,
  structuredClone,
  setTimeout,
  clearTimeout,
  requestAnimationFrame() {},
  fetch: async () => {
    const response = responses.shift();
    return {ok: response.status >= 200 && response.status < 300, status: response.status, json: async () => response.payload};
  }
};
vm.runInNewContext(source, context, {filename: 'listening.js'});

async function main() {
  let renders = 0;
  const bridge = {
    appearance() {}, updateLyrics() {}, render() { renders++; },
    audio: {addEventListener() {}}, tracks() { return []; }, query() { return ''; },
    visible(items) { return items; }, current() { return null; }, notify() {}, reveal() {},
    fadeSupported() { return false; }, sleepGain() {}, pause() {}, playQueue() {},
    moveQueue() {}, reorderQueue() {}
  };
  const listening = new context.window.NightwaveListening(bridge);
  await listening.setMode('library');
  assert.equal(listening.storage, 'browser');
  assert.match(listening.notice, /不同设备之间不会同步/);

  const created = await listening.mutate({action: 'create', name: '临时歌单'});
  listening.selected = created.createdId;
  assert.equal(listening.selectedList().name, '临时歌单');
  assert.match(listening.view(items => items.join('')) , /临时歌单/);

  await listening.loadLists(true);
  assert.equal(listening.storage, 'browser');
  assert.equal(listening.data.playlists.length, 2);
  assert.equal(listening.selectedList().name, '临时歌单');
  listening.selected = '';
  assert.match(listening.view(items => items.join('')), /服务器歌单/);
  assert.match(listening.view(items => items.join('')), /临时歌单/);
  assert.ok(values.has('nightwave-playlists-library-local-only'));
  assert.ok(renders >= 2);
  console.log('playlist offline fallback checks passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
