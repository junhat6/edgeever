// 3 人の同時編集を、本物のブラウザで確かめる。使い方: bun run dev → bun ksh/e2e/setup.mjs → node ksh/e2e/collab.mjs [A B …]
import { tmpdir } from "node:os";
// 改造した版の、3 人同時の筋書き。各 1 本ずつ並べて流す: bun lab/collab.mjs [番号...]
import {chromium,NAMES,login,newMemo,getMemo,open,typeAtEnd,until,text,sleep} from "./lib.mjs";
const shots=process.env.KSH_E2E_SHOTS||tmpdir(); const b=await chromium.launch(); const want=process.argv.slice(2);
const md=async(u,id)=>(await getMemo(u,id)).contentMarkdown.trim();
const start=async(name,body)=>{const us=await Promise.all(NAMES.map(n=>login(b,n)));const m=await newMemo(us[0],`試し ${name} ${Date.now()}`,body);await Promise.all(us.map(u=>open(u,m.id,body.split("\n")[0].replace(/^[-# ]+/,""))));await sleep(1200);return{us,m}};
const errs=us=>us.flatMap(u=>u.page.errs); const has=(s,...w)=>w.every(x=>s.includes(x));
const phone={viewport:{width:390,height:844},isMobile:true,hasTouch:true};
const startPhone=async(name,body)=>{const [p,d]=await Promise.all([login(b,"rion",phone),login(b,"mame")]);const m=await newMemo(d,`試し ${name} ${Date.now()}`,body);const mk=body.split("\n")[0];
 await Promise.all([p.page.goto(`/mobile-edit.html#memoId=${m.id}`).then(()=>p.page.locator(".ProseMirror").filter({hasText:mk}).first().waitFor({timeout:20000})),open(d,m.id,mk)]);await sleep(1200);return{p,d,m}};
const S={
 async A(){ // 別の段落を同時に
  const{us:[r,m,j],m:memo}=await start("A","いちばん\n\nにばん\n\nさんばん"); const t=Date.now();
  await Promise.all([typeAtEnd(r,"いちばん"," RION"),typeAtEnd(m,"にばん"," MAME"),typeAtEnd(j,"さんばん"," JUN")]);
  const typed=Date.now()-t;
  const server=await until(async()=>has(await md(r,memo.id),"RION","MAME","JUN"),30000);
  const seen=await until(async()=>(await Promise.all([r,m,j].map(text))).every(x=>has(x,"RION","MAME","JUN")),30000);
  await sleep(4000);
  return {ok:server!==null&&seen!==null&&(await md(r,memo.id))==="いちばん RION\n\nにばん MAME\n\nさんばん JUN",typed,server,画面に出るまで:server+seen,競合:await Promise.all([r,m,j].map(u=>u.page.getByText("どちらを残しますか").count())),err:errs([r,m,j])};
 },
 async B(){ // 同じ段落: 聞かれて、両方のこす
  const{us:[r,m],m:memo}=await start("B","会場は未定です\n\nおわり");
  await Promise.all([typeAtEnd(r,"会場は"," 三宮がいい"),typeAtEnd(m,"会場は"," 元町がいい")]);
  const asked=await until(async()=>(await Promise.all([r,m].map(u=>u.page.getByText("どちらを残しますか").count()))).some(Boolean),20000);
  const u=(await r.page.getByText("どちらを残しますか").count())?r:m;
  await u.page.screenshot({path:`${shots}/conflict.png`});
  await u.page.getByRole("button",{name:"両方のこす"}).click(); await u.page.getByRole("button",{name:"これで保存する"}).click();
  const done=await until(async()=>has(await md(r,memo.id),"三宮","元町"),15000);
  const seen=await until(async()=>(await Promise.all([r,m].map(text))).every(x=>has(x,"三宮","元町")),15000);
  await sleep(3000);
  return {ok:asked!==null&&done!==null&&seen!==null,asked,done,seen,md:await md(r,memo.id),残り:await Promise.all([r,m].map(u=>u.page.getByText("どちらを残しますか").count())),err:errs([r,m])};
 },
 async C(){ // ずっと書き続ける人の画面に、ほかの人の変更が入り、カーソルが飛ばない
  const{us:[r,m,j],m:memo}=await start("C","あたま\n\nまんなか\n\n- りんご\n- みかん\n\nおしり");
  let stop=false; const words=[];
  const writer=(async()=>{await typeAtEnd(r,"まんなか"," ");for(let i=0;i<14;i++){const w=`w${i}。`;words.push(w);await r.page.keyboard.type(w,{delay:40});await sleep(i%3===2?1500:300)}stop=true})();
  await sleep(1500); await typeAtEnd(m,"あたま"," MAME1"); await typeAtEnd(j,"みかん"," JUN1"); await sleep(3500); await typeAtEnd(m,"おしり"," MAME2"); await typeAtEnd(j,"りんご"," JUN2");
  await writer; const line=words.join("");
  const ok=await until(async()=>has(await md(r,memo.id),"MAME1","MAME2","JUN1","JUN2",line),20000);
  const seen=await until(async()=>(await Promise.all([r,m,j].map(text))).every(x=>has(x,"MAME1","MAME2","JUN1","JUN2",line)),20000);
  return {ok:ok!==null&&seen!==null,server:ok,seen,md:await md(r,memo.id),err:errs([r,m,j])};
 },
 async D(){ // AI (API) が書いている間に人も書く / 前回から変わった所
  const{us:[r,m],m:memo}=await start("D","# 予定\n\nいちばん\n\nにばん");
  await sleep(1500); await r.page.goto("/"); await sleep(1500);
  await typeAtEnd(m,"にばん"," まめが足した"); await until(async()=>has(await md(m,memo.id),"まめが足した"),15000);
  await open(r,memo.id,"いちばん");
  const bar=await until(async()=>r.page.getByText("前回から 1 か所変わっています").count(),15000);
  await r.page.screenshot({path:`${shots}/changes-bar.png`});
  if(bar!==null) await r.page.getByRole("button",{name:"見る",exact:true}).click(); await sleep(500);
  await r.page.screenshot({path:`${shots}/changes-panel.png`});
  const panel=await r.page.getByLabel("変更の履歴").innerText().catch(()=>"");
  return {ok:bar!==null&&has(panel,"直した","まめが足した"),bar,panel,err:errs([r,m])};
 },
 async E(){ // つながらない間に書いて、戻ったら合成
  const{us:[r,m],m:memo}=await start("E","いちばん\n\nにばん");
  await r.ctx.setOffline(true); await typeAtEnd(r,"いちばん"," OFFLINE"); await sleep(2500);
  await typeAtEnd(m,"にばん"," MAME"); await until(async()=>has(await md(m,memo.id),"MAME"),15000);
  await r.ctx.setOffline(false);
  const ok=await until(async()=>has(await md(m,memo.id),"OFFLINE","MAME"),25000);
  const seen=await until(async()=>(await Promise.all([r,m].map(text))).every(x=>has(x,"OFFLINE","MAME")),15000);
  return {ok:ok!==null&&seen!==null,server:ok,seen,md:await md(m,memo.id),err:errs([r,m])};
 },
 async F(){ // 書いてすぐ閉じ、その間に相手が保存。開き直しても両方残る
  const{us:[r,m],m:memo}=await start("F","いちばん\n\nにばん");
  await typeAtEnd(r,"いちばん"," TOJIRU"); await sleep(1600); await r.page.close(); 
  await typeAtEnd(m,"にばん"," MAME"); await until(async()=>has(await md(m,memo.id),"MAME"),15000);
  r.page=await r.ctx.newPage(); r.page.errs=[]; await open(r,memo.id,"いちばん");
  const ok=await until(async()=>has(await md(m,memo.id),"TOJIRU","MAME"),20000);
  const seen=await until(async()=>(await Promise.all([r,m].map(text))).every(x=>has(x,"TOJIRU","MAME")),15000);
  return {ok:ok!==null&&seen!==null,server:ok,seen,md:await md(m,memo.id),err:errs([r,m])};
 },
 // ここから、スマホの編集画面とパソコン
 async G(){const{p,d,m}=await startPhone("G","いちばん\n\nにばん\n\nさんばん");
  await Promise.all([typeAtEnd(p,"いちばん"," DENWA"),typeAtEnd(d,"にばん"," MAME")]);
  const server=await until(async()=>has(await md(d,m.id),"DENWA","MAME"),30000);
  const seen=await until(async()=>has(await text(p),"DENWA","MAME")&&has(await text(d),"DENWA","MAME"),20000);
  await typeAtEnd(p,"さんばん"," TSUZUKI");await typeAtEnd(d,"いちばん"," MATA");
  const again=await until(async()=>has(await md(d,m.id),"DENWA","MAME","TSUZUKI","MATA")&&has(await text(p),"MATA")&&has(await text(d),"TSUZUKI"),30000);
  await p.page.screenshot({path:`${shots}/phone.png`});
  return{ok:server!==null&&seen!==null&&again!==null,server,seen,again,md:await md(d,m.id),err:[...p.page.errs,...d.page.errs]}},
 async H(){const{p,d,m}=await startPhone("H","会場は未定です\n\nおわり");
  await Promise.all([typeAtEnd(p,"会場は"," 三宮がいい"),typeAtEnd(d,"会場は"," 元町がいい")]);
  const cnt=u=>u.page.getByText("どちらを残しますか").count();
  const asked=await until(async()=>(await cnt(p))+(await cnt(d))>0,25000); const u=(await cnt(p))?p:d; await p.page.screenshot({path:`${shots}/phone-conflict.png`});
  await u.page.getByRole("button",{name:"両方のこす"}).click();await u.page.getByRole("button",{name:"これで保存する"}).click();
  const done=await until(async()=>has(await md(d,m.id),"三宮","元町"),15000);
  const seen=await until(async()=>has(await text(p),"三宮","元町")&&has(await text(d),"三宮","元町"),15000);
  return{ok:asked!==null&&done!==null&&seen!==null,who:u===p?"スマホ":"PC",asked,done,seen,md:await md(d,m.id),err:[...p.page.errs,...d.page.errs]}},
 async I(){ // スマホで書いてすぐ戻る
  const{p,d,m}=await startPhone("I","いちばん\n\nにばん");
  await typeAtEnd(d,"にばん"," MAME");await typeAtEnd(p,"いちばん"," TOJIRU");await sleep(300);await p.page.goto("/");
  const ok=await until(async()=>has(await md(d,m.id),"TOJIRU","MAME"),30000);
  return{ok:ok!==null,server:ok,md:await md(d,m.id),err:[...p.page.errs,...d.page.errs]}},
};
const keys=want.length?want:Object.keys(S);
const queue=[...keys]; let bad=0;
await Promise.all([0,1].map(async()=>{for(let k;k=queue.shift();){
  let r; for(let tries=0;tries<2&&!r?.ok;tries++){const t=Date.now();r=await S[k]().catch(e=>({ok:false,例外:e.message.slice(0,400)}));if(r.err?.length)r.ok=false;console.log(k,JSON.stringify(r),Date.now()-t)}
  if(!r.ok)bad++;
}}));
await b.close(); process.exit(bad?1:0);
