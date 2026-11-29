import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM, VirtualConsole} from 'jsdom';
import {createCollaborationServer} from '../server/collaboration.mjs';

const token='a-secret-token-with-enough-length';
const html=await readFile('index.html','utf8');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn, message){ for(let i=0;i<100;i++){if(fn()) return; await wait(50);} assert.fail(message); }
function editor(url, savedGraph){
  const errors=[], requests=[]; const virtualConsole=new VirtualConsole();
  virtualConsole.on('jsdomError',error=>errors.push(error));
  const dom=new JSDOM(html,{url,runScripts:'dangerously',pretendToBeVisual:true,virtualConsole,beforeParse(window){
    if(savedGraph) window.localStorage.setItem('graph-editor-pro-v2', JSON.stringify(savedGraph));
    window.matchMedia=()=>({matches:false,addListener(){},removeListener(){},addEventListener(){},removeEventListener(){}});
    window.fetch=(path,options)=>{requests.push(options.method); return fetch(new URL(path,url),options);};
    window.URL.createObjectURL=()=> 'blob:test'; window.URL.revokeObjectURL=()=>{};
  }});
  return {dom,window:dom.window,document:dom.window.document,errors,requests};
}
function editTitle(client,value){const input=client.document.querySelector('#docTitleInput'); input.value=value; input.dispatchEvent(new client.window.Event('input',{bubbles:true}));}
async function connect(client, confirm=false){
  client.document.querySelector('#collabAddress').value=client.window.location.origin;
  client.document.querySelector('#collabToken').value=token;
  client.document.querySelector('#collabConnect').click();
  if(confirm){await until(()=>client.document.querySelector('[data-dialog-ok]'),'connect dialog'); client.document.querySelector('form.app-dialog-card').dispatchEvent(new client.window.Event('submit',{bubbles:true,cancelable:true}));}
  await until(()=>!client.document.querySelector('#collabSend').disabled, 'connection');
}

test('two editors send explicitly, receive automatically and retain unsent edits on conflict',async()=>{
  const server=await createCollaborationServer({token}); await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url=`http://127.0.0.1:${server.address().port}/`;
  const a=editor(url), b=editor(url);
  try {
    await wait(100); assert.deepEqual(a.requests,[]); assert.deepEqual(b.requests,[]);
    await connect(a); editTitle(a,'First version'); a.document.querySelector('#btnMatrixAddNode').click();
    a.document.querySelector('#collabSend').click();
    await until(()=>a.document.querySelector('#collabStatus').textContent.includes('revision 1'),'first send');
    await connect(b,true);
    assert.equal(b.document.querySelector('#docTitleInput').value,'First version');
    editTitle(a,'Second version'); a.document.querySelector('#collabSend').click();
    await until(()=>a.document.querySelector('#collabStatus').textContent.includes('revision 2'),'second send');
    await until(()=>b.document.querySelector('#docTitleInput').value==='Second version','automatic receive');
    editTitle(b,'My unsent edits'); editTitle(a,'Third version'); await until(()=>!a.document.querySelector('#collabSend').disabled,'send available'); a.document.querySelector('#collabSend').click();
    await until(()=>a.document.querySelector('#collabStatus').textContent.includes('revision 3'),'third send');
    await until(()=>b.document.querySelector('#collabStatus').textContent.includes('local edits are safe'),'conflict');
    assert.equal(b.document.querySelector('#docTitleInput').value,'My unsent edits');
    b.document.querySelector('#collabSend').click(); await until(()=>!b.document.querySelector('#collabSend').disabled,'conflicting send');
    assert.equal(b.document.querySelector('#docTitleInput').value,'My unsent edits');
    b.document.querySelector('#collabReload').click();
    await until(()=>b.document.querySelector('[data-dialog-ok]'),'reload dialog');
    b.document.querySelector('form.app-dialog-card').dispatchEvent(new b.window.Event('submit',{bubbles:true,cancelable:true}));
    await until(()=>b.document.querySelector('#docTitleInput').value==='Third version','reload');
    assert.deepEqual(a.errors.map(e=>e.message),[]); assert.deepEqual(b.errors.map(e=>e.message),[]);
  } finally {a.dom.window.close();b.dom.window.close();await new Promise(resolve=>server.close(resolve));}
});

test('an unsent initial local graph is not replaced when another user initializes the server',async()=>{
  const server=await createCollaborationServer({token}); await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url=`http://127.0.0.1:${server.address().port}/`, a=editor(url), b=editor(url);
  try {
    await wait(100); editTitle(b,'Keep my initial graph');
    await connect(a); await connect(b);
    editTitle(a,'Server graph'); a.document.querySelector('#collabSend').click();
    await until(()=>a.document.querySelector('#collabStatus').textContent.includes('revision 1'),'send');
    await until(()=>b.document.querySelector('#collabStatus').textContent.includes('local edits are safe'),'initial conflict');
    assert.equal(b.document.querySelector('#docTitleInput').value,'Keep my initial graph');
  } finally {a.dom.window.close();b.dom.window.close();await new Promise(resolve=>server.close(resolve));}
});

test('node-only changes are sent as sparse paste-style patches',async()=>{
  const server=await createCollaborationServer({token}); await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url=`http://127.0.0.1:${server.address().port}/`, a=editor(url);
  try {
    await wait(100); await connect(a); a.document.querySelector('#btnMatrixAddNode').click();
    await until(()=>a.document.querySelector('#selNodeLabel'),'selected node panel');
    a.document.querySelector('#collabSend').click();
    await until(()=>a.document.querySelector('#collabStatus').textContent.includes('revision 1'),'initialize');
    const label=a.document.querySelector('#selNodeLabel'); label.value='Changed';
    label.dispatchEvent(new a.window.Event('input',{bubbles:true})); label.dispatchEvent(new a.window.Event('change',{bubbles:true}));
    await until(()=>!a.document.querySelector('#collabSend').disabled,'send available');
    a.document.querySelector('#collabSend').click();
    await until(()=>a.document.querySelector('#collabStatus').textContent.includes('revision 2'),'patch');
    assert.equal(a.requests.at(-1),'PATCH');
    const response=await fetch(url+'api/graph',{headers:{Authorization:`Bearer ${token}`}});
    assert.equal((await response.json()).graph.nodes[0].label,'Changed');
    assert.deepEqual(a.errors.map(e=>e.message),[]);
  } finally {a.dom.window.close();await new Promise(resolve=>server.close(resolve));}
});

test('automatic receive waits while an input has focus',async()=>{
  const server=await createCollaborationServer({token}); await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url=`http://127.0.0.1:${server.address().port}/`, a=editor(url), b=editor(url);
  try {
    await wait(100); await connect(a); editTitle(a,'Original'); a.document.querySelector('#collabSend').click();
    await until(()=>a.document.querySelector('#collabStatus').textContent.includes('revision 1'),'initialize'); await connect(b,true);
    const field=b.document.querySelector('#nodeLabel'); field.focus(); field.value='draft';
    editTitle(a,'Remote change'); a.document.querySelector('#collabSend').click();
    await until(()=>a.document.querySelector('#collabStatus').textContent.includes('revision 2'),'remote send');
    await until(()=>b.document.querySelector('#collabStatus').textContent.includes('waiting until you finish'),'deferred update');
    assert.equal(b.document.querySelector('#docTitleInput').value,'Original'); assert.equal(field.value,'draft');
    field.blur(); await until(()=>b.document.querySelector('#docTitleInput').value==='Remote change','update after blur');
  } finally {a.dom.window.close();b.dom.window.close();await new Promise(resolve=>server.close(resolve));}
});

test('minimal server documents replace old document metadata and preserve local preferences',async()=>{
  const server=await createCollaborationServer({token}); await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url=`http://127.0.0.1:${server.address().port}/`;
  const graph={nodes:[{id:'0',label:'Zero'}],edges:[{id:'loop',from:'0',to:'0'}]};
  const res=await fetch(url+'api/graph',{method:'PUT',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({baseRevision:0,changeId:'minimal',graph})});
  assert.equal(res.status,200);
  const makeSaved=(title,autosave)=>({title,nodes:[],edges:[],settings:{autosave,snap:true},customAttributes:[{id:'old',scope:'node',type:'string'}],graphCustom:{old:'value'}});
  const a=editor(url,makeSaved('First old title',true)), b=editor(url,makeSaved('Second old title',false));
  try {
    await wait(100); await connect(a,true); await connect(b,true);
    for(const client of [a,b]){
      assert.equal(client.document.querySelector('#docTitleInput').value,'untitled');
      assert.equal(client.document.querySelector('#optAutosave').checked,client===a);
      assert.equal(client.document.querySelector('#optSnap').checked,false);
      client.document.querySelector('#btnExportJson').click();
      const out=JSON.parse(client.document.querySelector('.export-modal textarea').value);
      client.document.querySelector('.export-modal').remove();
      assert.deepEqual(out.customAttributes,[]); assert.deepEqual(out.graphCustom,{});
      assert.deepEqual(out.nodes.map(n=>n.id),['0']);
      assert.deepEqual(out.edges.map(e=>[e.from,e.to]),[['0','0']]);
    }
  } finally {a.dom.window.close();b.dom.window.close();await new Promise(resolve=>server.close(resolve));}
});

test('connect requires a valid explicit server address and never sends a token to an invalid URL',async()=>{
  const server=await createCollaborationServer({token}); await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url=`http://127.0.0.1:${server.address().port}/`, a=editor(url);
  try {
    await wait(100); a.document.querySelector('#collabToken').value=token;
    for(const bad of ['', '/relative', 'javascript:alert(1)', 'https://user:pass@example.test', 'https://example.test/?secret=1', 'https://example.test/#frag']){
      a.document.querySelector('#collabAddress').value=bad;
      a.document.querySelector('#collabConnect').click(); await wait(30);
      assert.match(a.document.querySelector('#collabStatus').textContent,/absolute HTTP or HTTPS/);
      assert.deepEqual(a.requests,[]);
    }
    a.document.querySelector('#collabAddress').value=url;
    a.document.querySelector('#collabConnect').click();
    await until(()=>!a.document.querySelector('#collabSend').disabled,'valid connection');
    assert.deepEqual(a.requests,['GET']);
    assert.equal(a.document.querySelector('#collabAddress').disabled,true);
    a.document.querySelector('#collabDisconnect').click();
    assert.equal(a.document.querySelector('#collabAddress').disabled,false);
    assert.equal(a.document.querySelector('#collabAddress').value,url);
  } finally {a.dom.window.close();await new Promise(resolve=>server.close(resolve));}
});
