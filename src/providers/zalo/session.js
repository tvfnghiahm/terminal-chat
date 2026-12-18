import { readFileSync,writeFileSync,renameSync,rmSync,chmodSync } from 'node:fs';

export function readSession(path){
  try{
    const s=JSON.parse(readFileSync(path,'utf8'));
    if(!Array.isArray(s.cookie)||typeof s.imei!=='string'||typeof s.userAgent!=='string')return null;
    return s;
  }catch{return null;}
}
export function saveSession(path,api){
  const ctx=api.getContext();
  const jar=api.getCookie();
  const serialized=jar.serializeSync();
  const session={cookie:serialized.cookies,imei:ctx.imei,userAgent:ctx.userAgent,language:ctx.language||'vi',uid:String(api.getOwnId())};
  if(!session.cookie.length||!session.imei||!session.userAgent||!session.uid)throw new Error('Incomplete session');
  const tmp=path+'.tmp';
  try{writeFileSync(tmp,JSON.stringify(session),{mode:0o600});chmodSync(tmp,0o600);renameSync(tmp,path);}
  finally{rmSync(tmp,{force:true});}
  return session;
}
