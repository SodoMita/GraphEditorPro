import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createCollaborationServer} from '../server/collaboration.mjs';

const token='a-secret-token-with-enough-length';
const graph={title:'Shared',nodes:[{id:'a',x:10,y:20,label:'A'}],edges:[],customAttributes:[],settings:{},nextNode:1,nextEdge:1};
async function start(file){
  const server=await createCollaborationServer({token,file,allowedOrigins:['https://allowed.example','null']});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url=`http://127.0.0.1:${server.address().port}`;
  const call=async (method,body,headers={})=>{
    const r=await fetch(url+'/api/graph',{method,headers:{authorization:`Bearer ${token}`,...headers,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
    return {status:r.status,body:await r.json()};
  };
  return {server,url,call,close:()=>new Promise(resolve=>server.close(resolve))};
}

test('shared documents use authenticated, durable compare-and-swap writes and idempotent changes',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'graph-collab-')); const file=join(dir,'data.json'); let a;
  try {
    a=await start(file);
    assert.equal((await a.call('GET',null,{authorization:'Bearer wrong'})).status,401);
    assert.equal((await a.call('GET',null,{origin:'https://evil.example'})).status,403);
    assert.deepEqual((await a.call('GET')).body,{revision:0,graph:null});
    const init={baseRevision:0,changeId:'initial',graph};
    assert.deepEqual((await a.call('PUT',init)).body,{revision:1});
    assert.deepEqual((await a.call('PUT',init)).body,{revision:1,duplicate:true});
    assert.equal((await a.call('PUT',{...init,graph:{...graph,title:'other'}})).status,409);
    const [one,two]=await Promise.all([
      a.call('PATCH',{baseRevision:1,changeId:'one',patch:{nodes:[{id:'a',label:'One'}]}}),
      a.call('PATCH',{baseRevision:1,changeId:'two',patch:{nodes:[{id:'a',label:'Two'}]}}),
    ]);
    assert.deepEqual([one.status,two.status].sort(),[200,409]);
    const current=(await a.call('GET')).body;
    assert.equal(current.revision,2); assert.ok(['One','Two'].includes(current.graph.nodes[0].label));
    const bad=await a.call('PATCH',{baseRevision:2,changeId:'bad',patch:{edges:[{id:'e',from:'a',to:'missing'}]}});
    assert.equal(bad.status,400); assert.equal((await a.call('GET')).body.revision,2);
    const replacement={...current.graph,nodes:[],edges:[],title:'Deleted'};
    assert.equal((await a.call('PUT',{baseRevision:2,changeId:'delete',graph:replacement})).status,200);
    await a.close(); a=await start(file);
    assert.deepEqual((await a.call('GET')).body,{revision:3,graph:replacement});
    assert.deepEqual((await a.call('PUT',{baseRevision:2,changeId:'delete',graph:replacement})).body,{revision:3,duplicate:true});
  } finally { if(a) await a.close(); await rm(dir,{recursive:true,force:true}); }
});

test('server rejects malformed graphs and refuses short or missing tokens',async()=>{
  await assert.rejects(createCollaborationServer({token:'short'}),/token/);
  const a=await start(); try {
    for(const invalid of [{nodes:[{id:'a'},{id:'a'}],edges:[]}, {nodes:[],edges:[{id:'e',from:'x',to:'y'}]}, {nodes:[],edges:[],settings:[]}]){
      assert.equal((await a.call('PUT',{baseRevision:0,changeId:'invalid',graph:invalid})).status,400);
    }
    assert.equal((await a.call('GET')).body.revision,0);
  } finally { await a.close(); }
});

test('reusable API client reports revision conflicts and can retry a change id', async()=>{
  const {createGraphClient,CollaborationError}=await import('../server/client.mjs');
  const a=await start();
  try {
    const client=createGraphClient({baseUrl:a.url,token});
    assert.equal((await client.read()).revision,0);
    const change={baseRevision:0,changeId:'client-initial',graph};
    assert.equal((await client.replace(change)).revision,1);
    assert.equal((await client.replace(change)).duplicate,true);
    await assert.rejects(client.patch({baseRevision:0,changeId:'stale',patch:{nodes:[]}}), error => error instanceof CollaborationError && error.status===409 && error.body.revision===1);
    await client.patch({baseRevision:1,changeId:'patch',patch:{nodes:[{id:'a',x:25}]}});
    assert.equal((await client.read()).graph.nodes[0].x,25);
  } finally {await a.close();}
});

test('wire identities are strings and autosave is not stored as shared data',async()=>{
  const a=await start();
  try {
    for(const id of [0,false,1,true]) {
      const invalid={nodes:[{id}],edges:[{id:'e',from:id,to:id}]};
      const result=await a.call('PUT',{baseRevision:0,changeId:'bad-'+String(id),graph:invalid});
      assert.equal(result.status,400); assert.match(result.body.error,/must be a string/);
    }
    const valid={nodes:[{id:'0'}],edges:[{id:'0',from:'0',to:'0'}],settings:{autosave:false,snap:true}};
    assert.equal((await a.call('PUT',{baseRevision:0,changeId:'valid',graph:valid})).status,200);
    const stored=(await a.call('GET')).body.graph;
    assert.deepEqual(stored.settings,{snap:true}); assert.equal(stored.nodes[0].id,'0');
    assert.equal((await a.call('PATCH',{baseRevision:1,changeId:'bad-patch',patch:{edges:[{id:'0',from:0}]}})).status,400);
    assert.deepEqual((await a.call('GET')).body.graph,stored);
  } finally {await a.close();}
});

test('CORS supports explicitly allowed origins and local files without bypassing authentication',async()=>{
  const a=await start();
  try {
    for(const origin of ['https://allowed.example','null']){
      const preflight=await fetch(a.url+'/api/graph',{method:'OPTIONS',headers:{Origin:origin,'Access-Control-Request-Method':'PUT','Access-Control-Request-Headers':'authorization,content-type','Access-Control-Request-Private-Network':'true'}});
      assert.equal(preflight.status,204); assert.equal(preflight.headers.get('access-control-allow-origin'),origin);
      assert.match(preflight.headers.get('access-control-allow-headers'),/Authorization/i);
      assert.equal(preflight.headers.get('access-control-allow-private-network'),'true');
      const forbidden=await fetch(a.url+'/api/graph',{headers:{Origin:origin}});
      assert.equal(forbidden.status,401); assert.equal(forbidden.headers.get('access-control-allow-origin'),origin);
      const authorized=await fetch(a.url+'/api/graph',{headers:{Origin:origin,Authorization:`Bearer ${token}`}});
      assert.equal(authorized.status,200); assert.equal(authorized.headers.get('access-control-allow-origin'),origin);
    }
    const bad=await fetch(a.url+'/api/graph',{method:'OPTIONS',headers:{Origin:'https://evil.example','Access-Control-Request-Method':'GET'}});
    assert.equal(bad.status,403); assert.equal(bad.headers.get('access-control-allow-origin'),null);
    assert.equal((await fetch(a.url+'/')).status,404,'server no longer hosts editor');
  } finally {await a.close();}
});

test('default server permits cross-origin requests but still requires the token',async()=>{
  const server=await createCollaborationServer({token}); await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url=`http://127.0.0.1:${server.address().port}/api/graph`;
  try {
    const preflight=await fetch(url,{method:'OPTIONS',headers:{Origin:'null','Access-Control-Request-Method':'GET','Access-Control-Request-Headers':'authorization'}});
    assert.equal(preflight.status,204); assert.equal(preflight.headers.get('access-control-allow-origin'),'*');
    const request=await fetch(url,{headers:{Origin:'https://editor.example'}});
    assert.equal(request.status,401); assert.equal(request.headers.get('access-control-allow-origin'),'*');
  } finally {await new Promise(resolve=>server.close(resolve));}
});

test('same-origin requests work with an empty origin allowlist without trusting forwarded headers',async()=>{
  const server=await createCollaborationServer({token,allowedOrigins:[]});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`, url=base+'/api/graph';
  try {
    assert.equal((await fetch(url,{headers:{Authorization:`Bearer ${token}`}})).status,200);
    const put=await fetch(url,{method:'PUT',headers:{Origin:base,Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({baseRevision:0,changeId:'same',graph})});
    assert.equal(put.status,200);
    const differentScheme=await fetch(url,{headers:{Origin:base.replace('http:','https:'),'X-Forwarded-Proto':'https',Authorization:`Bearer ${token}`}});
    assert.equal(differentScheme.status,403, 'untrusted forwarded protocol cannot establish same origin');
    const differentPort=await fetch(url,{headers:{Origin:'http://127.0.0.1:9',Authorization:`Bearer ${token}`}});
    assert.equal(differentPort.status,403);
    const nullOrigin=await fetch(url,{headers:{Origin:'null',Authorization:`Bearer ${token}`}});
    assert.equal(nullOrigin.status,403);
    const noAuth=await fetch(url,{headers:{Origin:base}}); assert.equal(noAuth.status,401);
  } finally {await new Promise(resolve=>server.close(resolve));}
});

test('a configured public origin supports TLS-terminating proxies without trusting forwarded headers',async()=>{
  for(const invalid of ['*','null','https://example.com/path','https://u:p@example.com','not-a-url'])
    await assert.rejects(createCollaborationServer({token,allowedOrigins:[],publicOrigin:invalid}),/publicOrigin/);
  const server=await createCollaborationServer({token,allowedOrigins:[],publicOrigin:'https://graphs.example.com'});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url=`http://127.0.0.1:${server.address().port}/api/graph`;
  try {
    const headers={Origin:'https://graphs.example.com',Authorization:`Bearer ${token}`,'Content-Type':'application/json'};
    const put=await fetch(url,{method:'PUT',headers,body:JSON.stringify({baseRevision:0,changeId:'proxied',graph})});
    assert.equal(put.status,200);
    const reject=await fetch(url,{headers:{Origin:'https://evil.example','X-Forwarded-Host':'evil.example','X-Forwarded-Proto':'https',Authorization:`Bearer ${token}`}});
    assert.equal(reject.status,403);
  } finally {await new Promise(resolve=>server.close(resolve));}
});
