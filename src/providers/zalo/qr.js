import sharp from 'sharp';
import jsQR from 'jsqr';
import qrcode from 'qrcode-terminal';

/** Decode Zalo's server-provided QR PNG; do not assume its "code" field is the QR payload. */
export async function qrTerminal(image){
  const bytes=Buffer.from(String(image??'').replace(/^data:image\/png;base64,/,''),'base64');
  if(!bytes.length||bytes.length>2_000_000)throw new Error('Invalid QR image');
  const {data,info}=await sharp(bytes,{limitInputPixels:4_000_000}).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  const qr=jsQR(new Uint8ClampedArray(data),info.width,info.height,{inversionAttempts:'attemptBoth'});
  if(!qr?.data)throw new Error('Could not decode QR');
  return new Promise(resolve=>qrcode.generate(qr.data,{small:true},resolve));
}
