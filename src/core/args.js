export const VERSION='0.3.3';
export const HELP=`Terminal Chat ${VERSION}

Usage:
  terminal-chat --app-name whatsapp [--demo] [--no-media]
  terminal-chat --app-name zalo [--demo] [--no-media]

Options:
  --app-name, -a <whatsapp|zalo>  Platform to open (required)
  --demo                       Offline demo, no real account or saved data
  --no-media                   Disable image and sticker previews
  --help, -h                   Show help
  --version, -v                Show version

Chat list: number + Enter, R refresh, S <name> search,
           N/P page, L logout, Q quit; Zalo C contacts/H recent
Unread:    /read [next], /unread (from chat or list)
Zalo:      /sync [days] (1-14, default 7, from chat or list)
Chat:      text + Enter, /help, /image, /file, /paste, /media, Tab, Esc back
`;
export function parseArgs(args) {
  const result={appName:null,demo:false,media:true,help:false,version:false};
  for(let i=0;i<args.length;i++){
    const arg=args[i];
    if(arg==='--help'||arg==='-h')result.help=true;
    else if(arg==='--version'||arg==='-v')result.version=true;
    else if(arg==='--demo')result.demo=true;
    else if(arg==='--no-media')result.media=false;
    else if(arg==='--app-name'||arg==='-a'||arg.startsWith('--app-name=')){
      if(result.appName!==null)throw new Error('Specify only one --app-name.');
      const value=arg.startsWith('--app-name=')?arg.slice('--app-name='.length):args[++i];
      if(!value||!['whatsapp','zalo'].includes(value.toLowerCase()))throw new Error('Supported app names: whatsapp and zalo.');
      result.appName=value.toLowerCase();
    }else throw new Error('Unknown argument: '+arg);
  }
  if(!result.appName&&!result.help&&!result.version)throw new Error('Choose a platform with --app-name whatsapp or --app-name zalo.');
  return result;
}
