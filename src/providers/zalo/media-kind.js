export function mediaKind(raw) {
  if (!raw) return null;
  try {
    const m=typeof raw==='string'?JSON.parse(raw):raw;
    return ['Image','Sticker'].includes(m?.kind)?m.kind:null;
  } catch {return null;}
}
