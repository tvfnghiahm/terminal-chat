import { mkdirSync, chmodSync, openSync, writeFileSync, readFileSync, closeSync, unlinkSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

export function prepareData(platform,home=homedir()){
  const dir=join(home,platform.directory);
  mkdirSync(dir,{recursive:true,mode:0o700});chmodSync(dir,0o700);
  const lock=join(dir,'running.lock');
  const acquire=()=>{
    const fd=openSync(lock,'wx',0o600);
    try{writeFileSync(fd,String(process.pid));}finally{closeSync(fd);}
  };
  try{acquire();}catch(err){
    if(err.code!=='EEXIST')throw err;
    const pid=Number(readFileSync(lock,'utf8'));
    if(!Number.isInteger(pid)||pid<=0)throw new Error('Lock file exists. Check no '+platform.label+' instance is running before removing '+lock+'.');
    try{process.kill(pid,0);throw new Error(platform.label+' is already running (PID '+pid+'). Close it first.');}
    catch(e){if(e.code!=='ESRCH')throw e;}
    unlinkSync(lock);acquire();
  }
  let released=false;
  const release=()=>{
    if(released)return;
    released=true;
    try{if(readFileSync(lock,'utf8')===String(process.pid))unlinkSync(lock);}catch{}
  };
  const db=join(dir,'chat.sqlite');
  try{
    // A previous session is reused only when its credentials still exist.
    // This keeps compatibility with the standalone WA/Zalo applications.
    if(!existsSync(platform.sessionPath(dir))&&existsSync(db))rmSync(db,{force:true});
    return {dir,db,release};
  }catch(e){release();throw e;}
}
