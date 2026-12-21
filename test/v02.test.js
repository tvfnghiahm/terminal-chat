import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';
import {EventEmitter} from 'node:events';
import sharp from 'sharp';
import {prepareAttachment,clipboardImage,localPath,MAX_UPLOAD_BYTES} from '../src/core/attachments.js';
import {completeCommand,parseCommand,filteredChats} from '../src/core/commands.js';
import {CLI} from '../src/core/cli.js';
import {platform as zalo} from '../src/providers/zalo/index.js';
import {platform as wa} from '../src/providers/whatsapp/index.js';
import {WhatsApp} from '../src/providers/whatsapp/whatsapp.js';
import {ZaloClient} from '../src/providers/zalo/zalo.js';

const png=()=>sharp({create:{width:8,height:5,channels:3,background:'red'}}).png().toBuffer();
const tick=()=>new Promise(r=>setImmediate(r));
test('slash parsing, autocomplete and quoted/space paths without shell evaluation',()=>{
  assert.deepEqual(completeCommand('/im'),[['/image '],'/im']);
  assert.deepEqual(completeCommand('/'),[['/help','/image','/file','/paste','/media','/read','/unread','/sync'],'/']);
  assert.deepEqual(parseCommand('/FILE "a b.pdf"'),{name:'/file',arg:'"a b.pdf"'});
  assert.equal(parseCommand('hello'),null);
  assert.ok(localPath('"a b.pdf"').endsWith('/a b.pdf'));
  assert.ok(localPath('$(touch sentinel)').endsWith('/$(touch sentinel)'));
  assert.throws(()=>localPath('"bad'));
});
test('local files, actual image bytes and validation',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'tc-test-'));
  try{
    const path=join(dir,'my picture.png');const bytes=await png();await writeFile(path,bytes);
    const a=await prepareAttachment('image','"'+path+'"');
    assert.equal(a.kind,'image');assert.equal(a.filename,'my picture.png');assert.equal(a.width,8);assert.equal(a.height,5);
    const f=await prepareAttachment('file',path);assert.deepEqual(f.data,bytes);
    await writeFile(join(dir,'broken.txt'),'no image');
    await assert.rejects(prepareAttachment('image',join(dir,'broken.txt')));
    await assert.rejects(prepareAttachment('file',dir),/regular file/);
    await writeFile(join(dir,'large'),Buffer.alloc(MAX_UPLOAD_BYTES+1));
    await assert.rejects(prepareAttachment('file',join(dir,'large')),/25 MiB/);
  }finally{await rm(dir,{recursive:true,force:true});}
});
test('clipboard capture on macOS and Wayland with mock native commands, no leftover temp path',async()=>{
  let captured;const bytes=await png();
  const result=await clipboardImage({os:'darwin',runner:async(cmd,args)=>{assert.equal(cmd,'pngpaste');captured=args[0];await writeFile(captured,bytes);}});
  assert.equal(result.filename,'clipboard.png');
  await assert.rejects(import('node:fs/promises').then(fs=>fs.stat(captured)),{code:'ENOENT'});
  const wayland=await clipboardImage({os:'linux',env:{WAYLAND_DISPLAY:'wayland-0'},runner:async(cmd,args)=>{assert.equal(cmd,'wl-paste');assert.ok(args.includes('--no-newline'));return {stdout:bytes};}});
  assert.equal(wayland.width,8);
  await assert.rejects(clipboardImage({os:'darwin',runner:async()=>{throw Object.assign(new Error('missing'),{code:'ENOENT'});}}),/brew install pngpaste/);
});
test('Zalo recent hides directory-only entries; contacts and accent-insensitive search still find them',()=>{
  const store=zalo.createStore(':memory:');
  try{
    store.chat({id:'user:1',name:'Đồng',last:100});store.chat({id:'group:2',name:'Group',last:200});store.chat({id:'user:3',name:'Huyền'});
    const pick=(mode,search='')=>filteredChats(store,zalo,mode,search,c=>c.name).map(c=>c.id);
    assert.deepEqual(pick('recent'),['group:2','user:1']);
    assert.deepEqual(pick('contacts'),['group:2','user:1','user:3']);
    assert.deepEqual(pick('recent','huyen'),['user:3']);
    assert.deepEqual(pick('recent','dong'),['user:1']);
  }finally{store.close();}
});
function mockCLI(){
  const store=zalo.createStore(':memory:');store.chat({id:'user:1',name:'Minh',last:1});
  const input=new PassThrough(),output=new PassThrough();let log='';output.on('data',x=>log+=x);
  const client=new EventEmitter();client.status='Connected';client.openChat=async()=>{};client.stop=async()=>{};
  const cli=new CLI(store,client,{input,output,platform:zalo,media:false});cli.colorEnabled=false;cli.enterChat('user:1');
  return {cli,client,store,log:()=>log};
}
const row=(id,text)=>({chat:'user:1',id,from_me:1,participant:'',text,stamp:1700000000,raw:null});
test('optimistic send immediate, queues rapid messages, suppresses exact echo ID only',async()=>{
  const {cli,client,store,log}=mockCLI();let finish;const calls=[];
  client.send=(id,text)=>{calls.push(text);return new Promise(r=>finish=r);};
  try{
    await cli.handle('hello');assert.match(log(),/You: hello/);
    await cli.handle('second');assert.deepEqual(calls,['hello']);
    const sent=row('sent','hello'),remote=row('remote','hello');store.message(sent);store.message(remote);
    client.emit('message',sent);client.emit('message',remote);finish(sent);await tick();
    assert.deepEqual(calls,['hello','second']);
    assert.equal((log().match(/You: hello/g)||[]).length,2); // optimistic + genuine other-device message
    const next=row('next','second');finish(next);await tick();client.emit('message',next);
    assert.equal((log().match(/You: second/g)||[]).length,1);
    assert.doesNotMatch(log(),/Submitted|Success/);
  }finally{await cli.exit();}
});
test('send failures show error; cancel attachment does not upload',async()=>{
  const {cli,client,log}=mockCLI();let sent=0;
  client.send=async()=>{throw new Error('offline');};
  client.sendAttachment=async()=>{sent++;};
  try{
    await cli.handle('oops');await tick();assert.match(log(),/Send failed \(Minh\): offline/);
    cli.view='confirm';cli.capture={kind:'image',filename:'a.png',data:await png()};
    await cli.handle('n');assert.equal(sent,0);
    cli.view='confirm';cli.capture={kind:'image',filename:'a.png',data:await png()};
    await cli.handle('');await tick();assert.equal(sent,1);
  }finally{await cli.exit();}
});
test('WhatsApp sends real image/document payload and returns matching ID',async()=>{
  const store=wa.createStore(':memory:');const client=new WhatsApp(store,'unused');client.status='Connected';client.encode=JSON.stringify;
  const calls=[];client.socket={sendMessage:async(id,content)=>{calls.push(content);const i=calls.length;return {key:{remoteJid:id,id:String(i),fromMe:true},message:content.image?{imageMessage:{}}:{documentMessage:{fileName:content.fileName}},messageTimestamp:1};}};
  try{
    const data=await png(),id='123@s.whatsapp.net';
    const a=await client.sendAttachment(id,{kind:'image',data,filename:'a.png',mimetype:'image/png'});
    assert.equal(a.id,'1');assert.deepEqual(calls[0],{image:data});
    const b=await client.sendAttachment(id,{kind:'file',data,filename:'a.pdf',mimetype:'application/pdf'});
    assert.equal(b.id,'2');assert.deepEqual(calls[1],{document:data,fileName:'a.pdf',mimetype:'application/pdf'});
    assert.equal(store.history(id)[1].text,'[File] a.pdf');
  }finally{await client.stop();store.close();}
});
test('Zalo sends actual attachment buffers with metadata and enriches cache from echo',async()=>{
  const store=zalo.createStore(':memory:');const client=new ZaloClient(store,'unused');client.status='Connected';client.ownId='99';
  const calls=[];client.api={sendMessage:async(...args)=>{calls.push(args);return {attachment:[{msgId:calls.length}]};}};
  try{
    const data=await png(),id='group:123';
    const receipts=await client.sendAttachment(id,{kind:'image',data,filename:'a.png',width:8,height:5});
    assert.equal(receipts[0].id,'1');assert.deepEqual(calls[0],[{msg:'',attachments:[{data,filename:'a.png',metadata:{totalSize:data.length,width:8,height:5}}]},'123',1]);
    await client.sendAttachment(id,{kind:'file',data,filename:'a.pdf'});
    assert.equal(calls[1][0].attachments[0].filename,'a.pdf');
    assert.equal(store.history(id).length,2);
    const meta=JSON.stringify({kind:'Image',url:'https://example.zdn.vn/image'});
    store.message({...row('1','[Image]'),chat:id,raw:meta});
    assert.equal(store.history(id).find(m=>m.id==='1').raw,meta);
    assert.equal(store.history(id).length,2);
  }finally{await client.stop();store.close();}
});
