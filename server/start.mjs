import { createCollaborationServer } from './collaboration.mjs';
const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || '127.0.0.1';
const server = await createCollaborationServer({token:process.env.GRAPH_SERVER_TOKEN, file:process.env.GRAPH_SERVER_FILE || 'server-data/graph.json'});
server.listen(port, host, () => console.log(`Graph collaboration server listening on ${host}:${port}`));
