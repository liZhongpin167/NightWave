(function(root){
  'use strict';
  function pick(albums,{history={},recent=[],previous=[],random=Math.random,limit=6}={}){
    const recentIds=new Set(recent.slice(0,30)),previousKeys=new Set(previous);
    return albums.map(album=>{
      const count=album.tracks.reduce((sum,track)=>sum+Math.max(0,Number(history[track.id]?.count)||0),0)/Math.max(1,album.tracks.length);
      const recentShare=album.tracks.filter(track=>recentIds.has(track.id)).length/Math.max(1,album.tracks.length);
      const weight=1/(1+count*4+recentShare*5+(previousKeys.has(album.key)?4:0));
      return {album,score:-Math.log(Math.max(.000001,random()))/weight};
    }).sort((a,b)=>a.score-b.score).slice(0,limit).map(item=>item.album);
  }
  if(typeof module==='object'&&module.exports)module.exports=pick;
  else root.NightwaveAlbumDiscovery=pick;
})(typeof window==='object'?window:globalThis);
