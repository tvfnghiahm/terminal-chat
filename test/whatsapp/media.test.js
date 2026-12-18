import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { demoMedia, renderAnsi, rgbaToAnsi,  palette, readBounded, MAX_MEDIA_BYTES } from '../../src/core/media.js';
import { mediaKind } from '../../src/providers/whatsapp/media-kind.js';
import { WhatsApp } from '../../src/providers/whatsapp/whatsapp.js';
import { Store } from '../../src/providers/whatsapp/store.js';

test('render WebP image and sticker as bounded 256-color character rows',async()=>{
  for(const kind of ['Image','Sticker']){
    const data=await demoMedia(kind);
    const rows=await renderAnsi(data,{columns:20,rows:8});
    assert.ok(rows.length>0&&rows.length<=8);
    assert.ok(rows.some(row=>row.includes('▀')));
    for(const row of rows){
      assert.ok(row.endsWith('\x1b[0m'));
      assert.ok(row.replace(/\x1b\[[\d;]*m/g,'').length<=20);
    }
  }
});
test('transparent stickers use default terminal background and palette bounds',()=>{
  const data=Buffer.from([0,0,0,0,255,0,0,255]);
  const rows=rgbaToAnsi(data,1,2);
  assert.equal(rows[0],'\x1b[38;5;196;49m▄\x1b[0m');
  assert.equal(palette(0,0,0),16);
  assert.equal(palette(255,255,255),231);
});
test('decode rejects oversized or invalid image data',async()=>{
  await assert.rejects(renderAnsi(Buffer.alloc(MAX_MEDIA_BYTES+1)));
  await assert.rejects(renderAnsi(Buffer.from('garbage')));
  const png=await sharp({create:{width:4,height:4,channels:3,background:'#ff0000'}}).png().toBuffer();
  assert.ok((await renderAnsi(png)).length);
});
test('media classification rejects ordinary, view-once and disappearing messages',()=>{
  assert.equal(mediaKind('{"conversation":"[Image]"}'),null);
  assert.equal(mediaKind({imageMessage:{}}),'Image');
  assert.equal(mediaKind({stickerMessage:{}}),'Sticker');
  assert.equal(mediaKind({imageMessage:{viewOnce:true}}),null);
  assert.equal(mediaKind({viewOnceMessage:{message:{imageMessage:{}}}}),null);
  assert.equal(mediaKind({ephemeralMessage:{message:{imageMessage:{}}}}),null);
});
test('bounded media download stops on size limit and accepts small streams',async()=>{
  assert.deepEqual(await readBounded(Readable.from([Buffer.from('hi'),Buffer.from('!')]),3),Buffer.from('hi!'));
  await assert.rejects(readBounded(Readable.from([Buffer.alloc(4)]),3));
});
test('adapter requests normal media from the socket and rejects view-once',async()=>{
  const s=new Store(),client=new WhatsApp(s,'unused');
  const png=await demoMedia('Sticker');
  client.wa={BufferJSON:{reviver:(_k,v)=>v}};
  client.status='Connected';
  let called=0;
  client.socket={downloadMediaMessage:async(msg,type,options)=>{
    called++;assert.equal(type,'stream');assert.equal(msg.key.remoteJid,'123@s.whatsapp.net');
    assert.equal(msg.message.stickerMessage.url,'https://example.invalid');
    assert.ok(options.options.signal);
    return Readable.from([png]);
  }};
  const row={chat:'123@s.whatsapp.net',id:'a',from_me:0,participant:'',raw:JSON.stringify({stickerMessage:{url:'https://example.invalid'}})};
  assert.deepEqual(await client.downloadPreview(row),png);
  assert.equal(called,1);
  await assert.rejects(client.downloadPreview({...row,raw:JSON.stringify({imageMessage:{viewOnce:true}})}));
  assert.equal(called,1);
  s.close();
});
