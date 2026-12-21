export const COMMANDS={
  '/help':'Show chat commands',
  '/image':'Send an image from a local path',
  '/file':'Send a file from a local path',
  '/paste':'Preview and send a clipboard image',
  '/media':'Preview a received image or sticker by number',
  '/read':'Open the most recent unread chat; /read next opens the next remaining one',
  '/unread':'List unread chats and counts',
  '/sync':'Zalo: sync phone history (default 7 days, /sync 1-14)'
};
export function completeCommand(line,allowed=Object.keys(COMMANDS)){
  const readArg=/^\/read\s+([^\s]*)$/i.exec(line);
  if(allowed.includes('/read')&&readArg&&'next'.startsWith(readArg[1].toLowerCase()))return [['/read next'],line];
  if(!line.startsWith('/')||/\s/.test(line))return [[],line];
  const matches=allowed.filter(cmd=>cmd.startsWith(line.toLowerCase()));
  return [matches.length===1?[matches[0]+' ']:matches,line];
}
export function parseCommand(line){
  if(!line.startsWith('/'))return null;
  const match=/^(\/\S+)(?:\s+([\s\S]*))?$/.exec(line);
  return {name:match?.[1]?.toLowerCase()||line,arg:match?.[2]||''};
}
export function filteredChats(store,platform,mode,search,displayName){
  const normalize=s=>String(s||'').normalize('NFD').replace(/\p{Diacritic}/gu,'').replace(/đ/gi,'d').toLowerCase();
  return store.chats().filter(c=>(platform.id!=='zalo'||search||mode==='contacts'||c.last>0)&&(!search||normalize(displayName(c)).includes(normalize(search))||(platform.id==='zalo'&&normalize(c.title).includes(normalize(search)))));
}

// Both stores track unread counts and order by most recent activity. Do not
// depend on the current menu snapshot, search filter, or pagination.
export function unreadChats(store,active=null){
  const current=active?store.canonical(active):null;
  return store.chats().filter(c=>Number(c.unread)>0&&store.canonical(c.id)!==current)
    .sort((a,b)=>Number(b.last||0)-Number(a.last||0)||String(a.id).localeCompare(String(b.id)));
}
