'use strict';
const assert=require('node:assert/strict');
const {groupLyricLines,shiftedLyricTime,audioTimeForLyric,visibleLyricLines,resolveLyricOffset}=require('../dist/lyric-pairing.js');

const bilingual=groupLyricLines([
  {time:10,text:"No it'll never go my way"},
  {time:10.4,text:'命运从未如我所愿展现'},
  {time:13.8,text:'So tell me why it is always coming down'},
  {time:14.1,text:'为何总是一次次跌落'}
]);
assert.deepEqual(bilingual.groups,[[0,1],[2,3]]);
assert.deepEqual(bilingual.byLine,[0,0,1,1]);

const sameLanguage=groupLyricLines([
  {time:0,text:'First English line'},
  {time:1,text:'Another English line'},
  {time:2,text:'第三句中文'}
]);
assert.deepEqual(sameLanguage.groups,[[0],[1],[2]]);

const distantTranslation=groupLyricLines([
  {time:0,text:'English source'},
  {time:2.1,text:'中文译文'}
]);
assert.deepEqual(distantTranslation.groups,[[0],[1]]);

assert.equal(shiftedLyricTime(10,.5),10.5);
assert.equal(shiftedLyricTime(10,-.5),9.5);
assert.equal(shiftedLyricTime(.2,-.5),0);
assert.equal(shiftedLyricTime(10,10),20);
assert.equal(audioTimeForLyric(10,.5),9.5);
assert.equal(audioTimeForLyric(10,-.5),10.5);
assert.equal(audioTimeForLyric(20,10),10);
assert.equal(resolveLyricOffset({lyricOffset:5,trackOffsets:{song:5}},'song'),10);
assert.equal(resolveLyricOffset({lyricOffset:-2,trackOffsets:{song:1}},'song'),-1);
assert.equal(resolveLyricOffset({lyricOffset:1,trackOffsets:{song:'bad'}},'song'),1);
assert.equal(resolveLyricOffset({lyricOffset:1,trackOffsets:{other:3}},'song'),1);
assert.deepEqual([...visibleLyricLines([[0,1],[2],[3,4]],'both')],[0,1,2,3,4]);
assert.deepEqual([...visibleLyricLines([[0,1],[2],[3,4]],'original')],[0,2,3]);
assert.deepEqual([...visibleLyricLines([[0,1],[2],[3,4]],'translation')],[1,2,4]);
assert.deepEqual(groupLyricLines([{time:0,text:'Hello'},{time:.4,text:'你好'},{time:3,text:'下一句'}]).groups,[[0],[1],[2]],'isolated language switches are not automatically paired');
assert.deepEqual(groupLyricLines([{time:0,text:'Hello'},{time:0,text:'你好'}]).groups,[[0,1]],'simultaneous lines can pair');
console.log('lyric pairing checks passed');
