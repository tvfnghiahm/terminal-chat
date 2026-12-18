export function mediaKind(raw) {
  if (!raw) return null;
  try {
    const message=typeof raw==='string'?JSON.parse(raw):raw;
    if(message?.imageMessage&&!message.imageMessage.viewOnce) return 'Image';
    if(message?.stickerMessage&&!message.stickerMessage.viewOnce) return 'Sticker';
  } catch {}
  return null;
}
