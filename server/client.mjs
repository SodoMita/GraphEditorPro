/** Small, transport-only API client; revision and conflict decisions belong to callers. */
export class CollaborationError extends Error {
  constructor(message, status, body) { super(message); this.name='CollaborationError'; this.status=status; this.body=body; }
}
export function createGraphClient({baseUrl, token, fetch: fetchImpl = globalThis.fetch}) {
  if (!baseUrl || typeof token !== 'string' || !token || typeof fetchImpl !== 'function') throw new TypeError('baseUrl, token and fetch are required');
  const endpoint = new URL('api/graph', baseUrl.endsWith('/') ? baseUrl : baseUrl + '/');
  async function request(method, body, signal) {
    const response = await fetchImpl(endpoint, {method, signal, cache:'no-store', redirect:'error',
      headers:{Authorization:`Bearer ${token}`, ...(body ? {'Content-Type':'application/json'} : {})},
      ...(body ? {body:JSON.stringify(body)} : {})});
    const data = await response.json();
    if (!response.ok) throw new CollaborationError(data.error || `HTTP ${response.status}`, response.status, data);
    return data;
  }
  return {
    read: ({signal} = {}) => request('GET', undefined, signal),
    replace: (change, {signal} = {}) => request('PUT', change, signal),
    patch: (change, {signal} = {}) => request('PATCH', change, signal),
  };
}
