import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../src/providers/whatsapp/store.js';
import { WhatsApp } from '../../src/providers/whatsapp/whatsapp.js';

test('WhatsApp adapter: history, live event, send, cached raw, logout (mock socket)',async()=>{
  const temp=mkdtempSync(join(tmpdir(),'wa-adapter-'));
  const dir=join(temp,'auth');
  const store=new Store();
  const client=new WhatsApp(store,dir);
  const ev=new EventEmitter();
  const id='123@s.whatsapp.net';
  const incoming={key:{remoteJid:id,id:'m1',fromMe:false},message:{conversation:'hi'},messageTimestamp:1};
  let config, loggedOut=false, saves=0;
  const sock={
    ev,
    async sendMessage(jid,{text}) { return {key:{remoteJid:jid,id:'m2',fromMe:true},message:{conversation:text},messageTimestamp:2}; },
    async logout() {loggedOut=true;},
    end(){}
  };
  client.wa={
    default:c=>{config=c;return sock;},
    useMultiFileAuthState:async()=>({state:{},saveCreds:async()=>{saves++;}}),
    Browsers:{macOS:()=>[]},
    DisconnectReason:{loggedOut:401,restartRequired:515},
    BufferJSON:{reviver:(_k,v)=>v}
  };
  client.encode=JSON.stringify;
  client.logger={};
  const live=[];
  client.on('message',msg=>live.push(msg));
  try {
    await client.connect();
    ev.emit('creds.update');
    await client.saveQueue;
    assert.equal(saves,1);
    ev.emit('connection.update',{connection:'open'});
    assert.equal(client.status,'Connected');
    ev.emit('messaging-history.set',{chats:[{id,name:'Alice'}],contacts:[],messages:[incoming]});
    assert.equal(store.chats()[0].name,'Alice');
    assert.equal(live.length,0);
    ev.emit('messages.upsert',{type:'notify',messages:[{...incoming,key:{...incoming.key,id:'m3'},message:{conversation:'live'}}]});
    assert.equal(live[0].text,'live');
    await client.send(id,'hello');
    assert.equal(live[1].text,'hello');
    assert.equal((await config.getMessage({remoteJid:id,id:'m2',fromMe:true})).conversation,'hello');
    assert.equal(await config.getMessage({remoteJid:id,id:'m2',fromMe:false}),undefined);
    await client.logout();
    assert.ok(loggedOut);
    assert.ok(!existsSync(dir));
    assert.equal(store.chats().length,0);
  } finally {await client.stop();store.close();rmSync(temp,{recursive:true,force:true});}
});
