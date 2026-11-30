/* Bake the expensive artwork blur once per cover, not once per display frame. */
(() => {
  'use strict';
  const size=192,limit=6,cache=new Map();
  const yieldTask=()=>new Promise(resolve=>setTimeout(resolve,0));
  function boxBlur(input,output,radius,horizontal){
    const span=radius*2+1;
    for(let line=0;line<size;line++){
      const sums=[0,0,0];
      const offset=position=>(horizontal?line*size+position:position*size+line)*4;
      for(let k=-radius;k<=radius;k++){const i=offset(Math.max(0,k));for(let c=0;c<3;c++)sums[c]+=input[i+c];}
      for(let position=0;position<size;position++){
        const i=offset(position);for(let c=0;c<3;c++)output[i+c]=sums[c]/span;output[i+3]=255;
        const remove=offset(Math.max(0,position-radius)),add=offset(Math.min(size-1,position+radius+1));
        for(let c=0;c<3;c++)sums[c]+=input[add+c]-input[remove+c];
      }
    }
  }
  async function bake(url){
    const image=new Image();image.decoding='async';image.src=url;await image.decode();
    // Bound both the texture dimensions and retained covers, including very large source art.
    const canvas=document.createElement('canvas');canvas.width=canvas.height=size;
    const context=canvas.getContext('2d',{willReadFrequently:true});if(!context)throw Error('Canvas unavailable');
    const side=Math.min(image.naturalWidth,image.naturalHeight);
    context.drawImage(image,(image.naturalWidth-side)/2,(image.naturalHeight-side)/2,side,side,0,0,size,size);
    const pixels=context.getImageData(0,0,size,size),data=pixels.data,scratch=new Uint8ClampedArray(data.length);
    for(let i=0;i<data.length;i+=4){
      const luminance=data[i]*.2126+data[i+1]*.7152+data[i+2]*.0722;
      for(let c=0;c<3;c++)data[i+c]=((luminance+(data[i+c]-luminance)*1.85)*1.18-128)*1.04+128;
    }
    for(let pass=0;pass<3;pass++){await yieldTask();boxBlur(data,scratch,7,true);boxBlur(scratch,data,7,false);}
    context.putImageData(pixels,0,0);return canvas.toDataURL('image/png');
  }
  function read(url){
    if(cache.has(url)){const hit=cache.get(url);cache.delete(url);cache.set(url,hit);return hit;}
    const pending=bake(url).catch(error=>{if(cache.get(url)===pending)cache.delete(url);throw error;});
    cache.set(url,pending);while(cache.size>limit)cache.delete(cache.keys().next().value);return pending;
  }
  window.NightwaveAmbientTextures={read};
})();
