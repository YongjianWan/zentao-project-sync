/** Packaged service and real desktop Project, loopback-only test site and non-interactive picker stub.
 * No credentials, working files, registry, network address or URL from the user's profile are used.
 */
import http from 'node:http';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {ROOT} from '../scripts/config.js';
import {managerProfile} from './mock-site.js';

const exe=path.join(ROOT,process.argv.includes('--verify')?'dist/verify':'dist','desktop/engine/Hexu.Service.exe');
const base=path.join(ROOT,'dist/qa');
fs.mkdirSync(base,{recursive:true});
const root=fs.mkdtempSync(path.join(base,'compiled-'));
const target=path.join(root,'模拟目录联调.mpp');
const token=randomUUID(), password=randomUUID();
const users=Array.from({length:1147},(_,i)=>({
  id:i+1,type:'inside',account:i===0?'demo':('fake'+i),realname:'模拟人员'+(i%655)
}));
let pages=0,posts=0;
const site=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1');
  const key=url.pathname.replace(/^\/api.php\/v[12]\//,'');
  const send=(data,code=200)=>{res.writeHead(code,{'content-type':'application/json'});res.end(JSON.stringify(data));};
  if (key==='tokens') {
    const parts=[];
    for await(const b of req)parts.push(b);
    const input=JSON.parse(Buffer.concat(parts).toString());
    if(input.account==='demo' && input.password===password)return send({token});
    return send({},401);
  }
  if(req.headers.token!==token)return send({},401);
  if(req.method!=='GET'){posts++;return send({},403);}
  if(key==='user' && url.searchParams.get('fields')==='rights')return send(managerProfile('demo'));
  if(key==='projects')return send({projects:[]});
  if(key==='users'){
    pages++;
    const at=Number(url.searchParams.get('pageID')),size=Number(url.searchParams.get('recPerPage'));
    return send({pager:{pageID:at,recTotal:users.length,recPerPage:size},users:users.slice((at-1)*size,at*size)});
  }
  return send({},404);
});
site.listen(0,'127.0.0.1');
await once(site,'listening');
const endpoint='http://127.0.0.1:'+site.address().port;
const child=spawn(exe,[],{cwd:root,windowsHide:true,env:{...process.env,ZENTAO_SYNC_DATA:root},stdio:'pipe'});
const done=once(child,'exit');
const send=msg=>child.stdin.write(JSON.stringify(msg)+'\n');
const parser=createInterface({input:child.stdout});
let home,session,started,saveCount=0,opens=0;
const stages=[];
const status=async()=>{
  const p=(await (await fetch(home+'progress')).json()).progress;
  if(p?.message && stages.at(-1)?.message!==p.message)stages.push({...p,ms:Math.round(performance.now()-started)});
};
async function call(key,body){
  const resp=await fetch(home+key,body?{
    method:'POST',headers:{Origin:new URL(home).origin,'Content-Type':'application/json'},body:JSON.stringify({...body,session})
  }:{});
  const v=await resp.json();
  assert.ok(v.ok,v.error);
  if(v.session)session=v.session;
  return v;
}
try{
  send({type:'start'});
  const [ready]=await once(parser,'line');
  home=JSON.parse(ready).url;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{64}\/$/.test(home));
  parser.on('line',line=>{
    const cmd=JSON.parse(line);
    if (cmd.type==='savePlan') {
      saveCount++;
      send({type:'reply',id:cmd.id,value:saveCount===1?null:target});
    } else if (cmd.type==='open') {
      assert.equal(cmd.file,target);
      opens++;
      send({type:'reply',id:cmd.id,value:opens>1,error:opens===1?'模拟窗口未能置前':undefined});
    } else if(cmd.type==='file') send({type:'reply',id:cmd.id,value:null});
    else if(cmd.type!=='stopped') throw new Error('unexpected command');
  });
  const initial=await call('state');
  assert.ok(!initial.loggedIn && initial.capabilities.desktopShell);
  const login=await call('login',{account:'demo',password,server:endpoint,remember:false});
  assert.equal(login.account,'demo');
  assert.equal((await call('plan/create',{confirm:true})).cancelled,true);
  assert.equal(pages,0);
  assert.ok(!fs.existsSync(target));
  started=performance.now();
  let ended=false;
  const creating=call('plan/create',{confirm:true}).finally(()=>{ended=true;});
  while(!ended){await status();await delay(250);}
  const plan=await creating;
  assert.equal(plan.directoryCount,1147);
  assert.equal(pages,6);
  assert.equal(plan.opened,false);
  assert.match(plan.issue,/已保存.*模拟窗口未能置前/);
  assert.ok(fs.existsSync(target));
  assert.equal((await call('file',{discover:true})).cancelled,true);
  assert.equal((await call('state')).selectedPlan.fileName,path.basename(target));
  await call('open',{});
  assert.equal(opens,2);
  assert.equal((await call('inspect',{})).rows.length,0);
  assert.equal(posts,0);
  assert.ok(stages.some(p=>p.message.includes('写入人员')&&p.done>0&&p.done<1147));
  assert.ok(stages.some(p=>p.message.includes('回读人员')&&p.done>0&&p.done<1147));
  console.log('PASS packaged backend, synthetic site, real MPP, 6 pages, cancel, save, focus error, retry, zero writes; observed progress messages:',stages.length);
}finally{
  fs.writeFileSync(path.join(root,'progress.json'),JSON.stringify({synthetic:true,pages,posts,stages},null,2));
  child.stdin.end();
  await done;
  site.close();
  site.closeAllConnections();
}
