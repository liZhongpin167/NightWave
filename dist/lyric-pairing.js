((root, factory) => {
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.NightWaveLyrics=api;
})(typeof globalThis==='object'?globalThis:this,()=>{
  'use strict';
  function lyricScript(text) {
    const hasLatin=/\p{Script=Latin}/u.test(text);
    const hasCjk=/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text);
    return hasLatin===hasCjk?'':hasCjk?'cjk':'latin';
  }
  function groupLyricLines(lyrics) {
    const groups=[],byLine=Array(lyrics.length);
    for(let index=0;index<lyrics.length;){
      const first=lyrics[index],next=lyrics[index+1],gap=next?next.time-first.time:Infinity;
      const firstScript=lyricScript(first.text),nextScript=next?lyricScript(next.text):'';
      const previousScript=index>0?lyricScript(lyrics[index-1].text):'';
      const followingScript=lyrics[index+2]?lyricScript(lyrics[index+2].text):'';
      const alternatingPattern=previousScript===nextScript||followingScript===firstScript;
      // Simultaneous timestamps are strong evidence of translation. For
      // staggered lines require a repeating language pattern; a lone language
      // switch can instead be a bilingual singer, so leave it unpaired.
      const paired=Boolean(next&&gap>=0&&gap<=2&&firstScript&&nextScript&&firstScript!==nextScript&&(gap<=.05||alternatingPattern));
      const indices=paired?[index,index+1]:[index],groupIndex=groups.length;
      groups.push(indices);indices.forEach(lineIndex=>{byLine[lineIndex]=groupIndex;});index+=indices.length;
    }
    return {groups,byLine};
  }
  function shiftedLyricTime(audioTime, offset) {
    const time=Number.isFinite(audioTime)?Math.max(0,audioTime):0;
    const shift=Number.isFinite(offset)?Math.min(10,Math.max(-10,offset)):0;
    return Math.max(0,time+shift);
  }
  function audioTimeForLyric(lyricTime, offset) {
    const time=Number.isFinite(lyricTime)?Math.max(0,lyricTime):0;
    const shift=Number.isFinite(offset)?Math.min(10,Math.max(-10,offset)):0;
    return Math.max(0,time-shift);
  }
  function visibleLyricLines(groups,mode) {
    const visible=new Set();
    for(const group of groups){
      if(!group.length)continue;
      if(group.length===1||mode==='both'||!['original','translation'].includes(mode))group.forEach(index=>visible.add(index));
      else visible.add(mode==='original'?group[0]:group[group.length-1]);
    }
    return visible;
  }
  function resolveLyricOffset(preferences,trackId) {
    const clamp=value=>Number.isFinite(value)?Math.min(5,Math.max(-5,value)):0;
    const offsets=preferences?.trackOffsets;
    const perTrack=trackId&&offsets&&Object.hasOwn(offsets,trackId)?offsets[trackId]:0;
    return clamp(preferences?.lyricOffset)+clamp(perTrack);
  }
  return {groupLyricLines,shiftedLyricTime,audioTimeForLyric,visibleLyricLines,resolveLyricOffset};
});
