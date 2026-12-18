import { open, mkdtemp, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, extname, resolve, join } from 'node:path';
import { homedir, tmpdir, platform } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sharp from 'sharp';

export const MAX_UPLOAD_BYTES=25*1024*1024;
const run=promisify(execFile);
const MIME={'.pdf':'application/pdf','.txt':'text/plain','.csv':'text/csv','.json':'application/json','.zip':'application/zip','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.mp4':'video/mp4','.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document','.xlsx':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'};
export function localPath(value){
  let path=value.trim();
  if((path.startsWith('"')&&path.endsWith('"'))||(path.startsWith("'")&&path.endsWith("'")))path=path.slice(1,-1);
  else if(path.startsWith('"')||path.startsWith("'"))throw new Error('Close the quoted path.');
  if(!path)throw new Error('Specify a local file path.');
  return resolve(path.startsWith('~/')?join(homedir(),path.slice(2)):path);
}
async function readLocal(path){
  const file=await open(path,constants.O_RDONLY|constants.O_NONBLOCK);
  try{
    const stat=await file.stat();
    if(!stat.isFile())throw new Error('Select a regular file.');
    if(stat.size===0||stat.size>MAX_UPLOAD_BYTES)throw new Error('File must be nonempty and at most 25 MiB.');
    const data=Buffer.alloc(stat.size+1);
    let length=0;
    while(length<data.length){
      const {bytesRead}=await file.read(data,length,data.length-length,null);
      if(!bytesRead)break;
      length+=bytesRead;
    }
    if(length!==stat.size)throw new Error('File changed while reading; try again.');
    return data.subarray(0,length);
  }finally{await file.close();}
}
export async function prepareImage(data,filename='clipboard.png'){
  if(!Buffer.isBuffer(data)||!data.length||data.length>MAX_UPLOAD_BYTES)throw new Error('Image must be nonempty and at most 25 MiB.');
  const image=sharp(data,{animated:false,limitInputPixels:25_000_000,failOn:'error'});
  const meta=await image.metadata();
  if(!['png','jpeg','webp','gif','avif','heif','tiff'].includes(meta.format))throw new Error('Unsupported image format.');
  // Strip metadata and normalize to a supported provider format.
  const result=await image.rotate().resize(4096,4096,{fit:'inside',withoutEnlargement:true}).png().toBuffer({resolveWithObject:true});
  if(result.data.length>MAX_UPLOAD_BYTES)throw new Error('Converted image exceeds 25 MiB.');
  return {kind:'image',filename:basename(filename,extname(filename))+'.png',data:result.data,mimetype:'image/png',width:result.info.width,height:result.info.height};
}
export async function prepareAttachment(kind,value){
  const path=localPath(value),data=await readLocal(path),filename=basename(path);
  if(kind==='image')return prepareImage(data,filename);
  return {kind:'file',filename,data,mimetype:MIME[extname(filename).toLowerCase()]||'application/octet-stream'};
}
export async function clipboardImage({os=platform(),runner=run,env=process.env}={}){
  let data;
  const opts={encoding:'buffer',maxBuffer:MAX_UPLOAD_BYTES,timeout:10000,windowsHide:true};
  if(os==='darwin'){
    const dir=await mkdtemp(join(tmpdir(),'terminal-chat-'));
    try{
      const path=join(dir,'clipboard.png');
      try{await runner('pngpaste',[path],opts);}
      catch(e){throw new Error(e.code==='ENOENT'?'Install pngpaste first: brew install pngpaste':'Clipboard has no readable image (or pngpaste failed).');}
      data=await readLocal(path);
    }finally{await rm(dir,{recursive:true,force:true});}
  }else if(os==='linux'){
    const candidates=env.WAYLAND_DISPLAY?[['wl-paste',['--type','image/png','--no-newline']],['xclip',['-selection','clipboard','-t','image/png','-o']]]:[['xclip',['-selection','clipboard','-t','image/png','-o']],['wl-paste',['--type','image/png','--no-newline']]];
    for(const [cmd,args] of candidates){
      try{const result=await runner(cmd,args,opts);if(result.stdout?.length){data=result.stdout;break;}}catch{}
    }
    if(!data)throw new Error('No readable clipboard PNG. Install wl-clipboard (Wayland) or xclip (X11), and copy an image.');
  }else throw new Error('Clipboard images are supported on macOS and Linux. Use /image <path> instead.');
  return prepareImage(data);
}
export function attachmentLabel(a){return '['+(a.kind==='image'?'Image':'File')+'] '+a.filename;}
