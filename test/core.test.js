import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,dirname } from 'node:path';
import { parseArgs } from '../src/core/args.js';
import { prepareData } from '../src/core/data-dir.js';
import { platform as wa } from '../src/providers/whatsapp/index.js';
import { platform as zalo } from '../src/providers/zalo/index.js';

test('platform selection and flags',()=>{
  assert.deepEqual(parseArgs(['--app-name','whatsapp','--demo']),{appName:'whatsapp',demo:true,media:true,help:false,version:false});
  assert.deepEqual(parseArgs(['--app-name=zalo','--no-media']),{appName:'zalo',demo:false,media:false,help:false,version:false});
  assert.equal(parseArgs(['-a','Zalo']).appName,'zalo');
  assert.ok(parseArgs(['--help']).help);
  assert.ok(parseArgs(['-v']).version);
  assert.throws(()=>parseArgs([]));
  assert.throws(()=>parseArgs(['--app-name','telegram']));
  assert.throws(()=>parseArgs(['--app-name']));
  assert.throws(()=>parseArgs(['--app-name=whatsapp','--app-name=zalo']));
});
test('two platforms have separate data and locks; same platform is excluded',()=>{
  const home=mkdtempSync(join(tmpdir(),'terminal-chat-lock-'));
  let a,b,c;
  try{
    a=prepareData(wa,home);b=prepareData(zalo,home);
    assert.equal(a.dir,join(home,'.wa-chat'));
    assert.equal(b.dir,join(home,'.zalo-chat'));
    assert.notEqual(a.db,b.db);
    assert.throws(()=>prepareData(wa,home),/already running/);
    assert.throws(()=>prepareData(zalo,home),/already running/);
    a.release();c=prepareData(wa,home);
    a.release(); // Older process cleanup is idempotent; doesn't remove a newer session's lock.
    assert.equal(readFileSync(join(c.dir,'running.lock'),'utf8'),String(process.pid));
    assert.ok(existsSync(join(b.dir,'running.lock')));
  }finally{a?.release();b?.release();c?.release();rmSync(home,{recursive:true,force:true});}
});
test('legacy credential paths and existing databases are preserved independently',()=>{
  const home=mkdtempSync(join(tmpdir(),'terminal-chat-data-'));
  try{
    for(const p of [wa,zalo]){
      const dir=join(home,p.directory);
      const creds=p.sessionPath(dir);
      mkdirSync(dirname(creds),{recursive:true});
      // Fake session marker: just checking original paths and existing DB compatibility, not login.
      writeFileSync(creds,'{}');
      const db=join(dir,'chat.sqlite');
      const old=p.createStore(db);
      const id=p.id==='whatsapp'?'123@s.whatsapp.net':'user:123';
      old.chat(p.id==='whatsapp'?{id,name:'Existing',conversationTimestamp:1}:{id,name:'Existing',last:1});
      old.close();
      const data=prepareData(p,home);
      const store=p.createStore(data.db);
      assert.equal(store.getChat(id).name,'Existing');
      assert.equal(readFileSync(creds,'utf8'),'{}');
      store.close();data.release();
    }
  }finally{rmSync(home,{recursive:true,force:true});}
});
test('media classification and group type are platform-specific',()=>{
  assert.ok(wa.isGroup('123@g.us'));
  assert.ok(!wa.isGroup('group:123'));
  assert.ok(zalo.isGroup('group:123'));
  assert.ok(!zalo.isGroup('123@g.us'));
  assert.equal(wa.mediaKind('{"imageMessage":{}}'),'Image');
  assert.equal(zalo.mediaKind('{"kind":"Sticker"}'),'Sticker');
  assert.equal(wa.mediaKind('{"kind":"Sticker"}'),null);
  assert.equal(zalo.mediaKind('{"imageMessage":{}}'),null);
});
