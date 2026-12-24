// 手元の試し用だけ。作り物の 3 アカウントを作り、同じ置き場 (workspace) につなぐ。使い方: bun ksh/e2e/setup.mjs
import { Database } from "bun:sqlite";
import { readdirSync } from "node:fs";
const B="http://127.0.0.1:8787", dir=".wrangler/state/v3/d1/miniflare-D1DatabaseObject/";
const f=readdirSync(dir).filter(x=>x.endsWith(".sqlite")&&x!=="metadata.sqlite");
const db=new Database(dir+f[0]);
db.exec("PRAGMA busy_timeout=5000");
const {createLocalDevelopmentSession}=await import("../../scripts/local-dev-auth.mjs");
const {token}=await createLocalDevelopmentSession(db);
const H={authorization:`Bearer ${token}`,"content-type":"application/json"};
const call=async(m,p,b,h=H)=>{const r=await fetch(B+p,{method:m,headers:h,body:b&&JSON.stringify(b)});return{s:r.status,j:await r.json().catch(()=>null)}};
const names=["rion","mame","jun"]; const ids={};
for(const n of names){const r=await call("POST","/api/v1/users",{username:n,password:`lab-${n}-password-1`,displayName:n}); console.log(n,r.s); ids[n]=db.query("select id from users where username=?").get(n).id;}
const ws=db.query("select workspace_id w from workspace_members where user_id=?").get(ids.jun).w;
for(const n of ["rion","mame"]) db.query("update workspace_members set workspace_id=? where user_id=?").run(ws,ids[n]);
console.log(db.query("select workspace_id,count(*) c from workspace_members group by 1").all());
