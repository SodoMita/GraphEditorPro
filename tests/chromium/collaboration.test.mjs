import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright';
import {createCollaborationServer} from '../../server/collaboration.mjs';

test('two browser sessions share a graph only after send',async t=>{
  const token='collaboration-browser-test-token';
  const server=await createCollaborationServer({token});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const dir=process.env.BROWSER_DIR;
  const browser=await chromium.launch(dir ? {executablePath:join(dir,'chromium'),env:{...process.env,LD_LIBRARY_PATH:join(dir,'lib'),FONTCONFIG_FILE:join(dir,'fonts.conf')}} : {channel:'chrome'});
  t.after(()=>browser.close());
  const first=await browser.newContext(), second=await browser.newContext();
  const a=await first.newPage(), b=await second.newPage();
  const url=`http://127.0.0.1:${server.address().port}/`;
  await Promise.all([a.goto(pathToFileURL(join(process.cwd(),'index.html')).href),b.goto(pathToFileURL(join(process.cwd(),'index.html')).href)]);
  for(const page of [a,b]){
    await page.click('#btnMenu'); await page.click('#tab-data');
    await page.locator('#panel-data details').first().locator('summary').click();
    await page.fill('#collabAddress',url); await page.fill('#collabToken',token); await page.click('#collabConnect');
    await page.locator('#collabSend:enabled').waitFor();
  }
  await a.fill('#docTitleInput','From browser');
  await a.click('#collabSend');
  await a.getByText('Connected · revision 1').waitFor();
  // The second initial graph is intentionally protected until the user accepts it.
  await b.getByText(/local edits are safe/).waitFor({timeout:10000});
  await b.click('#collabReload'); await b.locator('[data-dialog-ok]').click();
  assert.equal(await b.inputValue('#docTitleInput'),'From browser');
});

test('remote autosave changes cannot disable a different browser autosave',async t=>{
  const token='collaboration-browser-test-token';
  const server=await createCollaborationServer({token}); await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const dir=process.env.BROWSER_DIR;
  const browser=await chromium.launch(dir ? {executablePath:join(dir,'chromium'),env:{...process.env,LD_LIBRARY_PATH:join(dir,'lib'),FONTCONFIG_FILE:join(dir,'fonts.conf')}} : {channel:'chrome'});
  t.after(()=>browser.close());
  const a=await (await browser.newContext()).newPage(), b=await (await browser.newContext()).newPage();
  const url=`http://127.0.0.1:${server.address().port}/`;
  await Promise.all([a.goto(pathToFileURL(join(process.cwd(),'index.html')).href),b.goto(pathToFileURL(join(process.cwd(),'index.html')).href)]);
  for(const page of [a,b]){
    await page.click('#btnMenu'); await page.click('#tab-data');
    await page.locator('#panel-data details').first().locator('summary').click();
    await page.fill('#collabAddress',url); await page.fill('#collabToken',token); await page.click('#collabConnect');
    await page.locator('#collabSend:enabled').waitFor();
  }
  await a.fill('#docTitleInput','Initial'); await a.click('#collabSend');
  await b.getByText(/local edits are safe/).waitFor({timeout:10000});
  await b.click('#collabReload'); await b.locator('[data-dialog-ok]').click();
  assert.equal(await b.locator('#optAutosave').isChecked(),true);
  await a.locator('#optAutosave').evaluate(el=>{ el.checked=false; el.dispatchEvent(new Event('change',{bubbles:true})); });
  await a.fill('#docTitleInput','Remote change'); await a.locator('#collabSend:enabled').click();
  await a.getByText('Connected · revision 2').waitFor();
  await b.getByText('Connected · revision 2').waitFor({timeout:10000});
  assert.equal(await b.locator('#optAutosave').isChecked(),true);
  assert.notEqual(await b.evaluate(()=>localStorage.getItem('graph-editor-pro-autosave')),'false');
  await b.fill('#docTitleInput','Unsent local edit');
  await b.reload();
  assert.equal(await b.inputValue('#docTitleInput'),'Unsent local edit');
  assert.equal(await b.locator('#optAutosave').isChecked(),true);
});

test('a separately hosted editor connects to the address supplied by the user',async t=>{
  const {createServer}=await import('node:http');
  const {readFile}=await import('node:fs/promises');
  const html=await readFile('index.html');
  const token='collaboration-browser-test-token';
  const graphServer=await createCollaborationServer({token});
  await new Promise(resolve=>graphServer.listen(0,'127.0.0.1',resolve));
  const editorServer=createServer((_req,res)=>{res.writeHead(200,{'Content-Type':'text/html'});res.end(html);});
  await new Promise(resolve=>editorServer.listen(0,'127.0.0.1',resolve));
  t.after(()=>Promise.all([new Promise(resolve=>graphServer.close(resolve)),new Promise(resolve=>editorServer.close(resolve))]));
  const dir=process.env.BROWSER_DIR;
  const browser=await chromium.launch(dir ? {executablePath:join(dir,'chromium'),env:{...process.env,LD_LIBRARY_PATH:join(dir,'lib'),FONTCONFIG_FILE:join(dir,'fonts.conf')}} : {channel:'chrome'});
  t.after(()=>browser.close());
  const page=await browser.newPage(); const editorUrl=`http://127.0.0.1:${editorServer.address().port}/`;
  const address=`http://127.0.0.1:${graphServer.address().port}`; assert.notEqual(editorUrl,address+'/');
  await page.goto(editorUrl); await page.click('#btnMenu'); await page.click('#tab-data');
  await page.locator('#panel-data details').first().locator('summary').click();
  await page.fill('#collabAddress',address); await page.fill('#collabToken',token); await page.click('#collabConnect');
  await page.locator('#collabSend:enabled').waitFor();
  await page.fill('#docTitleInput','Cross origin document'); await page.click('#collabSend');
  await page.getByText('Connected · revision 1').waitFor();
  const response=await fetch(address+'/api/graph',{headers:{Authorization:`Bearer ${token}`}});
  assert.equal((await response.json()).graph.title,'Cross origin document');
});

test('same-origin editor can send through a proxy with an empty CORS allowlist',async t=>{
  const {createServer,request}=await import('node:http');
  const {readFile}=await import('node:fs/promises');
  const html=await readFile('index.html'), token='collaboration-browser-test-token';
  const backend=await createCollaborationServer({token,allowedOrigins:[]});
  await new Promise(resolve=>backend.listen(0,'127.0.0.1',resolve));
  const proxy=createServer((req,res)=>{
    if(req.url !== '/api/graph'){res.writeHead(200,{'Content-Type':'text/html'});res.end(html);return;}
    const upstream=request({host:'127.0.0.1',port:backend.address().port,path:req.url,method:req.method,headers:req.headers}, response=>{
      res.writeHead(response.statusCode,response.headers); response.pipe(res);
    });
    upstream.on('error',()=>{res.writeHead(502);res.end();}); req.pipe(upstream);
  });
  await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));
  t.after(()=>Promise.all([new Promise(resolve=>proxy.close(resolve)),new Promise(resolve=>backend.close(resolve))]));
  const dir=process.env.BROWSER_DIR;
  const browser=await chromium.launch(dir ? {executablePath:join(dir,'chromium'),env:{...process.env,LD_LIBRARY_PATH:join(dir,'lib'),FONTCONFIG_FILE:join(dir,'fonts.conf')}} : {channel:'chrome'});
  t.after(()=>browser.close());
  const page=await browser.newPage(), origin=`http://127.0.0.1:${proxy.address().port}`;
  await page.goto(origin+'/'); await page.click('#btnMenu'); await page.click('#tab-data');
  await page.locator('#panel-data details').first().locator('summary').click();
  await page.fill('#collabAddress',origin); await page.fill('#collabToken',token); await page.click('#collabConnect');
  await page.locator('#collabSend:enabled').waitFor();
  await page.fill('#docTitleInput','Same origin'); await page.click('#collabSend');
  await page.getByText('Connected · revision 1').waitFor();
  const result=await fetch(origin+'/api/graph',{headers:{Authorization:`Bearer ${token}`}});
  assert.equal((await result.json()).graph.title,'Same origin');
});
