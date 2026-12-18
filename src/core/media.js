import sharp from 'sharp';

export const MAX_MEDIA_BYTES = 8 * 1024 * 1024;

// Xterm-compatible 256-color palette (also works in macOS Terminal.app).
const cube=[0,95,135,175,215,255];
export function palette(r,g,b) {
  const nearest=x=>cube.reduce((best,v,i)=>Math.abs(x-v)<Math.abs(x-cube[best])?i:best,0);
  const [ri,gi,bi]=[r,g,b].map(nearest);
  const dist=(a,c,d)=>(r-a)**2+(g-c)**2+(b-d)**2;
  const gray=Math.max(0,Math.min(23,Math.round(((r+g+b)/3-8)/10)));
  const v=8+gray*10;
  return dist(v,v,v)<dist(cube[ri],cube[gi],cube[bi])?232+gray:16+36*ri+6*gi+bi;
}
const ESC='\x1b[';
export function rgbaToAnsi(data,width,height) {
  const lines=[];
  for(let y=0;y<height;y+=2) {
    let line='';
    for(let x=0;x<width;x++) {
      const p=(y*width+x)*4,q=p+width*4;
      const top=data[p+3]>=48,bottom=y+1<height&&data[q+3]>=48;
      const fg=top?palette(data[p],data[p+1],data[p+2]):null;
      const bg=bottom?palette(data[q],data[q+1],data[q+2]):null;
      if(top&&bottom)line+=ESC+'38;5;'+fg+';48;5;'+bg+'m▀';
      else if(top)line+=ESC+'38;5;'+fg+';49m▀';
      else if(bottom)line+=ESC+'38;5;'+bg+';49m▄';
      else line+=ESC+'0m ';
    }
    lines.push(line+ESC+'0m');
  }
  return lines;
}
export async function renderAnsi(buffer,{columns=28,rows=12}={}) {
  if(!Buffer.isBuffer(buffer)||!buffer.length||buffer.length>MAX_MEDIA_BYTES)throw new Error('Media unavailable or too large (8 MiB maximum).');
  const width=Math.max(2,Math.min(60,Math.floor(columns)));
  const height=Math.max(2,Math.min(30,Math.floor(rows)))*2;
  // Decode one frame only; support JPG/PNG/WebP including animated stickers.
  // Metadata/pixel limits and resize bound memory and output.
  const img=sharp(buffer,{animated:false,limitInputPixels:25_000_000,failOn:'error'});
  const meta=await img.metadata();
  if(!['jpeg','png','webp','gif','avif','heif'].includes(meta.format))throw new Error('Unsupported image format.');
  const result=await img.rotate().resize({width,height,fit:'inside',withoutEnlargement:true}).ensureAlpha().toColourspace('srgb').raw().toBuffer({resolveWithObject:true});
  return rgbaToAnsi(result.data,result.info.width,result.info.height);
}
export async function readBounded(stream,max=MAX_MEDIA_BYTES) {
  const chunks=[];let length=0;
  try{
    for await(const chunk of stream) {
      const bytes=Buffer.from(chunk);length+=bytes.length;
      if(length>max)throw new Error('Image exceeds the 8 MiB preview limit.');
      chunks.push(bytes);
    }
    return Buffer.concat(chunks,length);
  }catch(err){stream.destroy?.();throw err;}
}

// Generated offline samples: abstract scenery and a smiley sticker.
export async function demoMedia(kind) {
  const w=112,h=kind==='Sticker'?112:76;
  const pixels=Buffer.alloc(w*h*4);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const pos=(y*w+x)*4;let color;
    if(kind==='Sticker'){
      const d=(x-56)**2+(y-56)**2;
      if(d>48**2)color=[0,0,0,0];
      else if((x-39)**2+(y-44)**2<5**2||(x-73)**2+(y-44)**2<5**2)color=[55,42,35,255];
      else if(x>35&&x<77&&Math.abs(y-(78-(x-56)**2/38))<3)color=[55,42,35,255];
      else color=d>45**2?[230,147,19,255]:[255,214,70,255];
    }else{
      const ridge=36+12*Math.sin(x/13)+7*Math.cos(x/6);
      if((x-87)**2+(y-17)**2<10**2)color=[255,215,92,255];
      else if(y>ridge+9)color=[31,108,72,255];
      else if(y>ridge)color=[73,150,97,255];
      else color=[72+Math.floor(y*1.2),174,229,255];
    }
    pixels.set(color,pos);
  }
  return sharp(pixels,{raw:{width:w,height:h,channels:4}}).webp().toBuffer();
}
