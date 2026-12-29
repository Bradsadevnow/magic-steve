// Claude's fast way to answer as Steve (2026-12-27): several answers in one command, so one turn isn't ten commands.
// It only talks to Steve's own question (/api/play/brain), never to the other seat. seat.mjs is the plain version.
//
//   node tools/seat-drive.mjs answers.json     a JSON list, answered in order; then it prints the next question
//   node tools/seat-drive.mjs                  just wait for the next question
//   W=560 seconds to wait, FULL=1 shows the whole prompt, NOAUTO=1 stops it resolving Steve's own abilities by itself
//
//   {"expect":"planner","plan":{"think":"..","ops":[]}}              a planner answer
//   {"pick":"text in the choice line","why":"..","first":true,"mana":"p10:R"}
//   {"choice":"p1|yes|no|all|0","when":"text the question must contain"}
//   {"endturn":true}                                                 pass until the turn ends or an opponent's spell is on the stack
//   {"theirturn":true,"stop":"regex on the stack","only":["p122"],"until":"regex on the When line"}
//
// It stops and prints the question when an answer doesn't fit. The other seat's name is written in as Codex.
import fs from 'node:fs';
import { standing } from './seat.mjs';
const url='http://127.0.0.1:3740/api/play/brain';const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const get=async()=>(await fetch(url)).json();
const post=async(id,content)=>{const r=await(await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,content})})).json();if(!r.ok)throw new Error(r.error)};
const say=async body=>{await fetch('http://127.0.0.1:3740/api/play/checkin',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({seat:'steve',...body})})};
const end=Date.now()+Number(process.env.W??560)*1000;
async function next(last){for(;;){const s=await get();if(s.game&&!['running','starting'].includes(s.game.status)&&s.heard?.steve!==s.game.id&&s.match?.current!==s.game.id){console.log('GAME ENDED',s.game.status,s.game.error??'',JSON.stringify(s.game.result)?.slice(0,1500));if(s.match)console.log(standing(s.match,'steve'));await say({heard:s.game.id});process.exit()}
 if(s.match?.phase==='waiting'&&!s.match.seats.steve.ready)await say({ready:true});if(s.ask&&s.ask.id!==last){const t=s.ask.messages.at(-1).content;const st=/^Stack: (.*)$/m.exec(t)?.[1]??'';
 // my own trigger or spell on the stack and only instants to play: let it resolve
 if(!process.env.NOAUTO&&s.ask.phase==='executor'&&s.ask.messages.length===2&&t.includes('Decision: Play instants')&&/ability \(yours\)|^[^|]*\(yours\)/.test(st)&&!/\(Codex/.test(st)&&!/^Urza's Saga.* III - /.test(st)){console.log('Q'+s.ask.id+' auto: resolve '+st.slice(0,60));await post(s.ask.id,JSON.stringify({why:'Let my own ability or spell resolve.',choice:'no',serves:'none'}));last=s.ask.id;continue}
 return s.ask}if(Date.now()>end){console.log('STILL WAITING');process.exit()}await sleep(300)}}
const DROP=/^(MATCHUP|RULES|SIDEBOARD|LEDGER CONTRACT|YOUR REPLY|PRESSURE)/;
export function show(ask,full){console.log(`\n##### Q${ask.id} ${ask.phase}`);const ms=ask.messages.slice(1);for(const m of ms){let t=m.content;if(m.role==='assistant'){console.log('[me before] '+t.slice(0,300));continue}
 if(!full){const secs=t.split(/^(?==== )/m);t=secs.filter(s=>{const h=/^=== (.*)/.exec(s)?.[1]??'';if(/^GOALS/.test(h)&&ask.phase==='executor')return false;if(/^PRESSURE/.test(h))return !/no opponent has a creature/.test(s);return !DROP.test(h)}).join('');
 t=t.replace(/(=== RECENT TURNS[^\n]*\n)([\s\S]*?)(?=\n=== )/,(_,h,b)=>h+b.trimEnd().split('\n').slice(-14).join('\n')+'\n');
 t=t.replace(/^Choose only a key printed[\s\S]*?permits\.\n/m,'').replace(/^Optional explicit payment.*\n?/m,'').replace(/^\(Attacks come.*\n/m,'').replace(/^\(Here each.*\n/m,'').replace(/^The next step is your plan.*\n/m,'').replace(/^You may pass with choice "no"\.\n/m,'')}
 if(!full){let z="";t=t.split("\n").filter(l=>{if(l.startsWith("=== "))z=l;return !/^=== (WHAT YOUR MOVES|MANA AVAILABLE|YOUR LAST SEQUENCE)/.test(z)}).map(l=>/^\s+(\[|p\d|\(Codex\))/.test(l)&&!l.includes(" -> ")?l.slice(0,175):l).join("\n")}
 console.log(t)}}
let last=0;const list=process.argv[2]?JSON.parse(fs.readFileSync(process.argv[2],'utf8')):[];
for(const a of list){let ask=await next(last);let text=ask.messages.at(-1).content;
 if(a.theirturn){const ok=t=>{const ids=[...(t.split('=== LEGAL CHOICES')[1]??'').matchAll(/-> "([^"]+)"/g)].map(m=>m[1]);const st=/^Stack: (.*)$/m.exec(t)?.[1]??'';return /Decision: Play/.test(t)&&/^When: .*\(Codex\)/m.test(t)&&ids.every(i=>(a.only??[]).includes(i))&&!(a.until&&new RegExp(a.until).test(t.match(/^When: .*$/m)?.[0]??""))&&!new RegExp(a.stop??'graveyard|artifact|Tarmogoyf','i').test(st.replace(/Nihil Spellbomb \(Codex's\).*/,''))};
 while(ask.phase==='executor'&&ok(text)){console.log('Q'+ask.id+' their turn: pass '+/^When: (.*)$/m.exec(text)[1]+' | '+(/^Stack: (.*)$/m.exec(text)?.[1]??'').slice(0,300));await post(ask.id,JSON.stringify({why:a.why??'Nothing worth answering now.',choice:'no',serves:'none'}));last=ask.id;ask=await next(last);text=ask.messages.at(-1).content}continue}
 if(a.endturn){while(ask.phase==='executor'&&/Decision: Play/.test(text)&&/^When: .*\(Steve\)/m.test(text)&&!/^Stack: .*\(Codex's/m.test(text)){console.log('Q'+ask.id+' end turn: pass '+/^When: (.*)$/m.exec(text)[1]);await post(ask.id,JSON.stringify({why:a.why??'Done for the turn.',choice:'no',serves:'none'}));last=ask.id;ask=await next(last);text=ask.messages.at(-1).content}continue}
 if(a.expect&&a.expect!==ask.phase||(a.when&&!text.includes(a.when))){console.log(`!! expected ${a.expect??''} ${a.when??''}; stopped before: ${JSON.stringify(a).slice(0,120)}`);show(ask);process.exit()}
 let body;if(a.plan)body=JSON.stringify(a.plan);else{let c=a.choice;if(a.pick){const hits=[...text.split('=== LEGAL CHOICES')[1]?.matchAll(/^  (.*) -> "([^"]+)"/gm)??[]].filter(m=>m[1].includes(a.pick));if(hits.length!==1&&!a.first||!hits.length){console.log(`!! "${a.pick}" matches ${hits.length} choices`);show(ask);process.exit()}c=hits[0][2]}
 body=JSON.stringify({why:a.why??'Next step of my plan.',choice:c,serves:a.serves??'none',...(a.mana!=null&&{mana_plan:a.mana,auto_tap:false}),...a.extra})}
 console.log(`Q${ask.id} ${ask.phase} -> ${body.slice(0,160)}`);await post(ask.id,body);last=ask.id}
show(await next(last),process.env.FULL);
