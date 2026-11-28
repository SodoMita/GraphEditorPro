/** Optional, single-process collaboration server. No network listener is started on import. */
import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { GraphPatchCore } from '../dist/core/graph-patch.js';

const MAX_BYTES = 16 * 1024 * 1024;
const clone = value => JSON.parse(JSON.stringify(value));
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const hash = value => createHash('sha256').update(value).digest('hex');

// The loader treats falsy numeric/boolean node IDs as missing, unlike the
// patch core. Require the loader's wire spelling everywhere instead.
function identityProblem(patch) {
  if (!record(patch)) return null; // the patch core reports malformed shapes
  for (const [group, fields] of [['nodes',['id']], ['edges',['id','from','to']]]) {
    if (!Array.isArray(patch[group])) continue;
    for (const entity of patch[group]) {
      if (!record(entity)) continue;
      for (const field of fields) {
        if (Object.hasOwn(entity, field) && typeof entity[field] !== 'string') return `${group}.${field} must be a string`;
      }
    }
  }
  return null;
}
function stripLocalPreferences(graph) {
  if (record(graph.settings)) delete graph.settings.autosave;
  return graph;
}

/** Validate a complete document using the same transactional patch core as paste. */
export function validateGraph(graph) {
  if (!record(graph) || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) return 'graph must contain nodes and edges arrays';
  if (graph.nodes.length > GraphPatchCore.MAX_GRAPH_NODES || graph.edges.length > GraphPatchCore.MAX_GRAPH_EDGES) return 'graph exceeds entity limits';
  for (const name of ['settings', 'graphCustom']) if (graph[name] !== undefined && !record(graph[name])) return `invalid ${name}`;
  if (graph.customAttributes !== undefined && !Array.isArray(graph.customAttributes)) return 'invalid customAttributes';
  const identities = identityProblem(graph);
  if (identities) return identities;
  try {
    const target = {nodes: [], edges: [], nextNode: 1, nextEdge: 1, customAttributes: graph.customAttributes || []};
    const result = GraphPatchCore.applyServerChange(target, {id:'validate', revision:1, patch:{nodes:graph.nodes, edges:graph.edges}});
    if (result.status !== 'applied') return result.reason || 'graph contains invalid or dangling entities';
    return null;
  } catch { return 'invalid graph data'; }
}

/** Create a server with an optional atomic JSON persistence file. Call .listen() yourself. */
export async function createCollaborationServer({token, file, allowedOrigins = ['*'], publicOrigin} = {}) {
  if (!Array.isArray(allowedOrigins) || allowedOrigins.some(origin => typeof origin !== 'string')) throw new TypeError('allowedOrigins must be an array of strings');
  if (typeof token !== 'string' || token.length < 16) throw new Error('A token of at least 16 characters is required');
  if (publicOrigin !== undefined) {
    let valid = false;
    try { const u = new URL(publicOrigin); valid = ['http:', 'https:'].includes(u.protocol) && u.origin === publicOrigin; } catch {}
    if (!valid) throw new TypeError('publicOrigin must be an exact HTTP or HTTPS origin');
  }
  const expectedToken = Buffer.from(hash(token), 'hex');
  let doc = {revision:0, graph:null, changes:[]};
  if (file) {
    try {
      const loaded = JSON.parse(await readFile(file, 'utf8'));
      if (!record(loaded) || !Number.isSafeInteger(loaded.revision) || loaded.revision < 0 || !Array.isArray(loaded.changes) || (loaded.graph !== null && validateGraph(loaded.graph))) throw new Error('Invalid collaboration data');
      doc = loaded;
      if (doc.graph) stripLocalPreferences(doc.graph);
    } catch (err) { if (err.code !== 'ENOENT') throw err; }
  }
  let queue = Promise.resolve();
  const enqueue = fn => { const result = queue.then(fn); queue = result.catch(() => {}); return result; };
  const persist = async next => {
    if (!file) return;
    const path = resolve(file); await mkdir(dirname(path), {recursive:true});
    const temporary = `${path}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(next), {mode:0o600});
    await rename(temporary, path);
  };
  const respond = (res, status, body) => {
    res.writeHead(status, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff'});
    res.end(JSON.stringify(body));
  };
  const server = createServer(async (req, res) => {
    try {
      const path = new URL(req.url, 'http://local').pathname;
      if (path !== '/api/graph') return respond(res, 404, {error:'not found'});
      // Token authentication applies to every graph operation. CORS is only a
      // browser access policy; no cookies or credentials are accepted here.
      const origin = req.headers.origin;
      if (origin) {
        let valid = origin === 'null';
        if (!valid) { try { const u = new URL(origin); valid = ['http:', 'https:'].includes(u.protocol) && u.origin === origin; } catch {} }
        // Direct connections use the actual socket scheme and Host. An HTTPS
        // reverse proxy can declare its public origin explicitly; never trust
        // client-controlled Forwarded / X-Forwarded-* headers implicitly.
        let directOrigin = '';
        try {
          const requestOrigin = new URL(`${req.socket.encrypted ? 'https' : 'http'}://${req.headers.host}`);
          if (!requestOrigin.username && !requestOrigin.password && requestOrigin.pathname === '/' && !requestOrigin.search && !requestOrigin.hash) directOrigin = requestOrigin.origin;
        } catch {}
        const sameOrigin = origin !== 'null' && (origin === directOrigin || origin === publicOrigin);
        if (!valid || (!sameOrigin && !allowedOrigins.includes('*') && !allowedOrigins.includes(origin))) return respond(res, 403, {error:'cross-origin request denied'});
        res.setHeader('Access-Control-Allow-Origin', allowedOrigins.includes('*') ? '*' : origin);
        res.setHeader('Vary', 'Origin');
      }
      if (req.method === 'OPTIONS') {
        if (!origin) return respond(res, 400, {error:'origin required'});
        res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, PATCH, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
        if (req.headers['access-control-request-private-network'] === 'true') res.setHeader('Access-Control-Allow-Private-Network', 'true');
        res.writeHead(204, {'Cache-Control':'no-store'}); res.end(); return;
      }
      const authorization = req.headers.authorization || '';
      const candidate = Buffer.from(hash(authorization.startsWith('Bearer ') ? authorization.slice(7) : ''), 'hex');
      if (!timingSafeEqual(candidate, expectedToken)) return respond(res, 401, {error:'unauthorized'});
      if (req.method === 'GET') return respond(res, 200, {revision:doc.revision, graph:doc.graph});
      if (req.method !== 'PUT' && req.method !== 'PATCH') return respond(res, 405, {error:'method not allowed'});
      const chunks = []; let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > MAX_BYTES) return respond(res, 413, {error:'request too large'}); chunks.push(chunk); }
      let input; try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return respond(res, 400, {error:'invalid JSON'}); }
      if (!record(input) || !Number.isSafeInteger(input.baseRevision) || input.baseRevision < 0 || typeof input.changeId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.changeId)) return respond(res, 400, {error:'invalid change envelope'});
      const digest = hash(JSON.stringify([req.method, input]));
      const result = await enqueue(async () => {
        const previous = doc.changes.find(c => c.id === input.changeId);
        if (previous) return previous.hash === digest ? {status:200, body:{revision:previous.revision, duplicate:true}} : {status:409, body:{error:'change ID reused', revision:doc.revision}};
        if (input.baseRevision !== doc.revision) return {status:409, body:{error:'revision conflict', revision:doc.revision}};
        let graph;
        if (req.method === 'PUT') {
          graph = input.graph;
          const problem = validateGraph(graph);
          if (problem) return {status:400, body:{error:problem}};
          graph = stripLocalPreferences(clone(graph));
        } else {
          if (!doc.graph) return {status:409, body:{error:'initialize the graph first', revision:doc.revision}};
          const identities = identityProblem(input.patch);
          if (identities) return {status:400, body:{error:identities}};
          graph = clone(doc.graph);
          const applied = GraphPatchCore.applyServerChange(graph, {id:input.changeId, revision:doc.revision+1, patch:input.patch});
          if (applied.status !== 'applied') return {status:400, body:{error:applied.reason || applied.status}};
          const problem = validateGraph(graph);
          if (problem) return {status:400, body:{error:problem}};
        }
        if (doc.revision >= Number.MAX_SAFE_INTEGER) return {status:507, body:{error:'revision limit reached'}};
        const revision = doc.revision + 1;
        const next = {revision, graph, changes:[...doc.changes, {id:input.changeId, hash:digest, revision}].slice(-256)};
        await persist(next); doc = next;
        return {status:200, body:{revision}};
      });
      respond(res, result.status, result.body);
    } catch (error) { console.error('Collaboration server error:', error); if (!res.headersSent) respond(res, 500, {error:'server error'}); else res.destroy(); }
  });
  return server;
}
