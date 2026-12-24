export { chromium } from "@playwright/test";
export const WEB=process.env.KSH_E2E_URL||"http://127.0.0.1:5173";
export const NAMES=["rion","mame","jun"];
export const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const states=new Map(); let chain=Promise.resolve();
const stateOf=(browser,n)=>{ if(!states.has(n)) states.set(n,chain=chain.then(async()=>{
  const ctx=await browser.newContext({baseURL:WEB});
  const r=await ctx.request.post("/api/v1/auth/login",{data:{username:n,password:`lab-${n}-password-1`,locale:"ja",deviceId:"lab-device-0123456789-"+n}});
  if(!r.ok()) throw new Error("login "+n+" "+r.status()+" "+await r.text());
  const s=await ctx.storageState(); await ctx.close(); return s;})); return states.get(n); };
export async function login(browser,n,options={}){
  const ctx=await browser.newContext({locale:"ja-JP",viewport:{width:1300,height:850},...options,baseURL:WEB,storageState:await stateOf(browser,n)});
  const page=await ctx.newPage(); page.errs=[]; page.on("pageerror",e=>page.errs.push(e.message));
  return {n,ctx,page,api:ctx.request};
}
export async function newMemo(u,title,md){
  const nb=(await (await u.api.get("/api/v1/notebooks")).json()).notebooks[0].id;
  const r=await u.api.post("/api/v1/memos",{data:{notebookId:nb,title,contentMarkdown:md}});
  return (await r.json()).memo;
}
export const getMemo=async(u,id)=>(await (await u.api.get("/api/v1/memos/"+id)).json()).memo;
export async function open(u,id,marker){ await u.page.goto(`/notes/${id}`); await u.page.locator(".ProseMirror").filter({hasText:marker}).first().waitFor({timeout:15000}); }
export async function typeAtEnd(u,text,add,delay=25){
  const p=u.page.locator(".ProseMirror p, .ProseMirror li p, .ProseMirror h2").filter({hasText:text}).first();
  await p.click();
  await p.evaluate(el=>{const r=document.createRange();r.selectNodeContents(el);r.collapse(false);const s=getSelection();s.removeAllRanges();s.addRange(r)});
  await u.page.keyboard.type(add,{delay});
}
export async function until(fn,ms,step=250){const t=Date.now();while(Date.now()-t<ms){if(await fn())return Date.now()-t;await sleep(step)}return null}
export const text=u=>u.page.locator(".ProseMirror").first().innerText();
