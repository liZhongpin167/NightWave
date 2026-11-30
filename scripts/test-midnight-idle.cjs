const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('dist/app.js', 'utf8');
const start = source.indexOf('  function revealFocusControls(');
const end = source.indexOf('  function setFocusMode(', start);
assert(start >= 0 && end > start);
const revealSource = source.slice(start, end);

function fixture({ theme = 'midnight', desktop = true, paused = true, focus = true } = {}) {
  const classes = new Set();
  let dialogOpen = false, keyboardFocus = false, nextTimer = 0;
  const timers = new Map();
  const context = {
    immersive: {
      hidden: false,
      classList: { contains: name => classes.has(name), add: name => classes.add(name), remove: name => classes.delete(name) },
      querySelector: () => keyboardFocus ? {} : null,
    },
    focusMode: focus,
    audio: { paused },
    focusIdleTimer: null,
    midnightNavTimer: null,
    lastFocusActivity: 0,
    midnightControlsHovered: false,
    performance: { now: () => 1000 },
    document: { hidden: false, documentElement: { dataset: { nwTheme: theme } }, querySelector: () => dialogOpen ? {} : null },
    matchMedia: () => ({ matches: desktop }),
    clearTimeout: id => timers.delete(id),
    setTimeout: callback => { const id = ++nextTimer; timers.set(id, callback); return id; },
    updateTimeline() {},
  };
  vm.createContext(context);
  vm.runInContext(revealSource, context);
  return { context, classes, timers, setDialog: value => dialogOpen = value, setKeyboardFocus: value => keyboardFocus = value,
    idle() { const tasks = [...timers.values()]; timers.clear(); for (const task of tasks) task(); } };
}

for (const paused of [true, false]) {
  const app = fixture({ paused });
  app.context.revealFocusControls(true);
  app.idle();
  assert(app.classes.has('focus-idle'), `midnight desktop should hide controls when paused=${paused}`);
  app.context.revealFocusControls(true);
  assert(!app.classes.has('focus-idle'), 'activity restores controls without leaving focus mode');
  assert.equal(app.context.focusMode, true);
  app.setDialog(true);app.idle();
  assert(!app.classes.has('focus-idle'), 'open collection/settings must retain controls');
  app.setDialog(false);app.context.revealFocusControls(true);app.setKeyboardFocus(true);app.idle();
  assert(!app.classes.has('focus-idle'), 'keyboard-focused controls remain accessible');
}
for (const options of [{ theme: 'original' }, { desktop: false }, { focus: false }]) {
  const app = fixture(options);app.context.revealFocusControls(true);app.idle();
  assert(!app.classes.has('focus-idle'), 'paused behavior outside midnight desktop focus stays unchanged');
}
console.log('PASS: midnight desktop focus idles while playing or paused, activity restores it, and other layouts stay unchanged');

const hovered=fixture();hovered.context.midnightControlsHovered=true;hovered.context.revealFocusControls(true);hovered.idle();assert(!hovered.classes.has('focus-idle'),'hovering the controls keeps them visible');hovered.context.midnightControlsHovered=false;hovered.context.revealFocusControls(true);hovered.idle();assert(hovered.classes.has('focus-idle'),'leaving controls restores idle hiding');
const hoverCode=source.slice(source.indexOf('function updateControlHover(event){'),source.indexOf("  immersive.addEventListener('pointermove',updateControlHover"));
let wakes=0;const hoverState={focusMode:true,midnightControlsHovered:false,document:{documentElement:{dataset:{nwTheme:'midnight'}}},matchMedia:()=>({matches:true}),immersive:{classList:{contains:()=>true},querySelector:selector=>({getBoundingClientRect:()=>({left:500,right:1000,top:selector==='.player-seek'?400:500,bottom:selector==='.midnight-tools'?650:550,width:500,height:50})})},revealFocusControls(){wakes++}};
vm.createContext(hoverState);vm.runInContext(hoverCode,hoverState);hoverState.updateControlHover({clientX:700,clientY:470});assert(hoverState.midnightControlsHovered,'gaps between hidden controls belong to the hover zone');hoverState.updateControlHover({clientX:200,clientY:470});assert(!hoverState.midnightControlsHovered,'cover area must not pin controls');

const priorWakes=wakes;hoverState.updateControlHover({clientX:200,clientY:100});assert.equal(wakes,priorWakes,'moving outside control area must not wake idle controls');hoverState.updateControlHover({clientX:700,clientY:470});assert.equal(wakes,priorWakes+1,'entering control area wakes idle controls');
