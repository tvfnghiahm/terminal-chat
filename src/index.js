#!/usr/bin/env node
import { chmodSync } from 'node:fs';
import { parseArgs,HELP,VERSION } from './core/args.js';

let args;
try{args=parseArgs(process.argv.slice(2));}
catch(err){console.error(err.message+'\n\n'+HELP);process.exit(1);}
if(args.help){console.log(HELP);process.exit(0);}
if(args.version){console.log(VERSION);process.exit(0);}
if(!process.stdin.isTTY||!process.stdout.isTTY){console.error('Please run in an interactive terminal (SSH: use ssh -t).');process.exit(1);}
if(process.env.TERM==='dumb'){console.error('An ANSI-compatible terminal is required. Try TERM=xterm-256color terminal-chat --app-name '+args.appName+'.');process.exit(1);}
process.umask(0o077);
let release=()=>{};
let cli;
try{
  // Lazy import only the selected platform and its dependencies.
  const {platform}=args.appName==='whatsapp'?await import('./providers/whatsapp/index.js'):await import('./providers/zalo/index.js');
  const {CLI}=await import('./core/cli.js');
  let store,client;
  if(args.demo){store=platform.createStore(':memory:');client=platform.createDemo(store);}
  else{
    const {prepareData}=await import('./core/data-dir.js');
    const data=prepareData(platform);
    release=data.release;process.once('exit',release);
    store=platform.createStore(data.db);chmodSync(data.db,0o600);
    client=platform.createClient(store,data.dir);
  }
  cli=new CLI(store,client,{platform,demo:args.demo,media:args.media,onClose:()=>{release();if(client.historySyncBusy)setImmediate(()=>process.exit(0));}});
  process.on('SIGTERM',()=>cli.exit());
  process.on('SIGHUP',()=>cli.exit());
  await cli.start();
}catch(err){
  console.error('Unable to start Terminal Chat: '+String(err.message||err));
  if(cli)await cli.exit();else release();
  process.exitCode=1;
}
