import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {CLI} from '../src/core/cli.js';
import {completeCommand,unreadChats} from '../src/core/commands.js';
import {platform as wa} from '../src/providers/whatsapp/index.js';
import {platform as zalo} from '../src/providers/zalo/index.js';

const tick=()=>new Promise(r=>setImmediate(r));
function fixture(platform){
  const store=platform.createStore(':memory:');
  const ids=platform.id==='whatsapp'?['101@s.whatsapp.net','102@g.us','103@s.whatsapp.net']:['user:101','group:102','user:103'];
  for(const [i,id] of ids.entries())store.chat(platform.id==='whatsapp'?{id,name:'Chat '+i,conversationTimestamp:i+1}:{id,name:'Chat '+i,last:i+1});
  const output=new PassThrough(),input=new PassThrough();let log='';output.on('data',c=>log+=c);
  const client=new EventEmitter();client.status='Connected';client.stop=async()=>{};
  const opened=[],sent=[];
  client.openChat=async id=>opened.push(id);
  client.send=async (id,text)=>{sent.push({id,text});return {chat:id,id:'sent-'+sent.length,from_me:1};};
  const cli=new CLI(store,client,{platform,media:false,input,output});cli.colorEnabled=false;
  cli.enterChat(ids[0]);
  let seq=0;
  function receive(id,text,stamp,fromMe=false,notify=true){
    const msgId='m'+(++seq);
    const opts={notify,active:client.active};
    const row=platform.id==='whatsapp'?
      store.message({key:{remoteJid:id,id:msgId,fromMe},message:{conversation:text},messageTimestamp:stamp,pushName:'Sender'},opts):
      store.message({chat:id,id:msgId,from_me:Number(fromMe),participant:'',sender:'Sender',text,stamp,raw:null},opts);
    if(notify&&row)client.emit('message',row);
    return row;
  }
  return {cli,client,store,ids,receive,opened,sent,log:()=>log};
}
test('autocomplete supports /read, /read next, /unread and menu restrictions',()=>{
  assert.deepEqual(completeCommand('/re'),[['/read '],'/re']);
  assert.deepEqual(completeCommand('/read n'),[['/read next'],'/read n']);
  assert.deepEqual(completeCommand('/read '),[['/read next'],'/read ']);
  assert.deepEqual(completeCommand('/un'),[['/unread '],'/un']);
  assert.deepEqual(completeCommand('/read nope'),[[],'/read nope']);
  assert.deepEqual(completeCommand('/im',['/read','/unread']),[[],'/im']);
});
for(const platform of [wa,zalo]){
  test(platform.label+': incoming message gives /read hint, /unread lists live counts, /read opens newest and /read next opens remaining',async()=>{
    const {cli,client,store,ids,receive,sent,opened,log}=fixture(platform);
    try{
      receive(ids[1],'older unread',100);receive(ids[2],'newest unread',200);receive(ids[2],'one more',201);
      assert.equal(cli.active,ids[0]);assert.match(log(),/\[New message\] Chat 2 \(2 unread\) — \/read to open unread chat/);
      assert.deepEqual(unreadChats(store,cli.active).map(c=>c.id),[ids[2],ids[1]]);
      await cli.handle('/unread');assert.match(log(),/Unread chats \(2\)/);assert.match(log(),/Chat 2 \(2 unread\)/);
      assert.equal(store.getChat(ids[2]).unread,2);assert.equal(cli.active,ids[0]);
      await cli.handle('/read');assert.equal(cli.active,ids[2]);assert.equal(client.active,ids[2]);assert.equal(opened.at(-1),ids[2]);assert.equal(store.getChat(ids[2]).unread,0);assert.match(log(),/newest unread/);
      await cli.handle('reply');await tick();assert.deepEqual(sent,[{id:ids[2],text:'reply'}]);
      await cli.handle('/read next');assert.equal(cli.active,ids[1]);assert.equal(store.getChat(ids[1]).unread,0);assert.match(log(),/older unread/);
      await cli.handle('/read');assert.match(log(),/No unread chats/);assert.equal(cli.active,ids[1]);
      await cli.handle('/read bad');await cli.handle('/unread bad');assert.match(log(),/Usage: \/read/);assert.match(log(),/Usage: \/unread/);assert.equal(sent.length,1);
      cli.list(true);assert.equal(cli.view,'list');assert.equal(client.active,null);
    }finally{await cli.exit();}
  });
  test(platform.label+': /read from list ignores filter/snapshot, active, history and self events do not create unread',async()=>{
    const {cli,store,ids,receive,log}=fixture(platform);
    try{
      receive(ids[0],'active',100);
      receive(ids[1],'self',200,true);
      receive(ids[2],'history',300,false,false);
      assert.deepEqual(unreadChats(store),[]);
      cli.search='nonexistent';cli.list();assert.equal(cli.snapshot.length,0);
      receive(ids[2],'unread while list',400);
      await cli.handle('/read');assert.equal(cli.active,ids[2]);assert.match(log(),/unread while list/);assert.equal(store.getChat(ids[2]).unread,0);
    }finally{await cli.exit();}
  });
  test(platform.label+': switching while send is pending retains original recipient and reply targets new chat',async()=>{
    const {cli,client,ids,receive,sent}=fixture(platform);
    let finish;client.send=(id,text)=>{sent.push({id,text});return new Promise(resolve=>{finish=resolve;});};
    try{
      await cli.handle('first');
      receive(ids[1],'unread',100);
      await cli.handle('/read');
      await cli.handle('second');
      assert.deepEqual(sent,[{id:ids[0],text:'first'}]);
      finish({chat:ids[0],id:'first',from_me:1});await tick();
      assert.deepEqual(sent,[{id:ids[0],text:'first'},{id:ids[1],text:'second'}]);
      finish({chat:ids[1],id:'second',from_me:1});await tick();
      assert.equal(cli.outbox.length,0);
    }finally{await cli.exit();}
  });
}

test('Zalo /sync works from chat and list without blocking input, invalid args are local, WhatsApp does not expose the command',async()=>{
  const w=fixture(wa),calls=[];
  const complete=(cli,line)=>new Promise((resolve,reject)=>cli.rl.completer(line,(err,result)=>err?reject(err):resolve(result)));
  const client=new EventEmitter(),store=zalo.createStore(':memory:');
  const input=new PassThrough(),output=new PassThrough();let log='';output.on('data',c=>log+=c);
  client.status='Connected';client.stop=async()=>{};client.openChat=async()=>{};
  client.syncHistory=days=>{calls.push(days);return new Promise(()=>{});};
  const sent=[];client.send=async(id,text)=>{sent.push(text);return {chat:id,id:'sent',from_me:1};};
  store.chat({id:'user:111',name:'Test',last:10});
  const cli=new CLI(store,client,{platform:zalo,media:false,input,output});
  try{
    cli.list();assert.match(log,/\/sync \[days\]/);
    assert.deepEqual(await complete(cli,'/sy'),[['/sync '],'/sy']);
    await cli.handle('/sync 14');await tick();
    await cli.handle('/sync 15');await tick();
    assert.match(log,/Usage: \/sync/);
    cli.enterChat('user:111');
    await cli.handle('/sync');await cli.handle('hello');await tick();
    assert.deepEqual(calls,[14,undefined]);assert.deepEqual(sent,['hello']);
    await w.cli.handle('/help');assert.doesNotMatch(w.log(),/\/sync/);
    assert.deepEqual(await complete(w.cli,'/sy'),[[],'/sy']);
    await w.cli.handle('/sync');assert.match(w.log(),/only available for Zalo/);
  }finally{await cli.exit();await w.cli.exit();}
});
