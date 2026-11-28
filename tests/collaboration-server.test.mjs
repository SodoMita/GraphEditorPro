import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createCollaborationServer} from '../server/collaboration.mjs';

const token='a-secret-token-with-enough-length';
const graph={title:'Shared',nodes:[{id:'a',x:10,y:20,label:'A'}],edges:[],customAttributes:[],settings:{},nextNode:1,nextEdge:1};
async function start(file){
  const server=await createCollaborationServer({token,file});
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
