import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import { demoMedia,renderAnsi,readBounded,MAX_MEDIA_BYTES } from '../../src/core/media.js';
import { mediaKind } from '../../src/providers/zalo/media-kind.js';
import { safeMediaUrl,downloadZaloMedia } from '../../src/providers/zalo/zalo.js';
import { qrTerminal } from '../../src/providers/zalo/qr.js';

test('character previews support both WebP variants and fit terminal',async()=>{
  for(const kind of ['Image','Sticker']){
    const rows=await renderAnsi(await demoMedia(kind),{columns:20,rows:8});
    assert.ok(rows.length>0&&rows.length<=8);
    assert.ok(rows.some(x=>x.includes('▀')));
    assert.ok(rows.every(x=>x.replace(/\x1b\[[\d;]*m/g,'').length<=20));
  }
  assert.equal(mediaKind('{"kind":"Sticker"}'),'Sticker');
  assert.equal(mediaKind('{"kind":"Video"}'),null);
  await assert.rejects(renderAnsi(Buffer.alloc(MAX_MEDIA_BYTES+1)));
  await assert.rejects(readBounded(Readable.from([Buffer.alloc(5)]),4));
});
test('media fetch only from approved HTTPS domains, bounded redirect and no credentials',async()=>{
  for(const url of ['http://a.zdn.vn/img','https://zdn.vn.evil.example/a','https://127.0.0.1/a','https://user:pw@zdn.vn/a','https://zdn.vn:1234/a'])assert.equal(safeMediaUrl(url),null);
  assert.ok(safeMediaUrl('https://f1.zdn.vn/photo.jpg'));
  let calls=0;
  const fetcher=async(url,opts)=>{
    calls++;assert.equal(opts.redirect,'manual');assert.equal(new Headers(opts.headers).get('cookie'),null);
    return new Response(Buffer.from('img'));
  };
  assert.deepEqual(await downloadZaloMedia('https://f1.zdn.vn/a',fetcher),Buffer.from('img'));
  assert.equal(calls,1);
  await assert.rejects(downloadZaloMedia('https://f1.zdn.vn/a',async()=>new Response(null,{status:302,headers:{location:'https://evil.example/a'}})));
});
test('decode server QR PNG into actual terminal QR, not the login code field',async()=>{
  const require=createRequire(import.meta.url);
  const QRCode=require('qrcode-terminal/vendor/QRCode');
  const Level=require('qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel');
  const qr=new QRCode(-1,Level.L);qr.addData('https://example.invalid/test-qr');qr.make();
  const n=qr.getModuleCount(),scale=8,size=(n+8)*scale;
  const buf=Buffer.alloc(size*size*3,255);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++)if(qr.isDark(y,x)){
    for(let j=0;j<scale;j++)for(let i=0;i<scale;i++){
      const off=(((y+4)*scale+j)*size+(x+4)*scale+i)*3;
      buf.fill(0,off,off+3);
    }
  }
  const png=await sharp(buf,{raw:{width:size,height:size,channels:3}}).png().toBuffer();
  assert.match(await qrTerminal(png.toString('base64')),/[█▀▄]/);
  await assert.rejects(qrTerminal('garbage'));
});
