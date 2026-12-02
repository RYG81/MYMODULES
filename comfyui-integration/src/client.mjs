/** Same-origin browser client for the Node integration handler. */
export function createComfyClient({ base = '/api/comfy', fetch: fetchImpl = globalThis.fetch } = {}) {
  if (!base.startsWith('/') || base.startsWith('//') || base.includes('?') || base.includes('#')) throw new Error('base must be a same-origin absolute path.');
  base = base.replace(/\/$/, '');
  if (typeof fetchImpl !== 'function') throw new Error('fetch is required.');
  async function request(path, options = {}) {
    const response = await fetchImpl(base + path, options);
    const body = await response.json().catch(() => null);
    if (!response.ok) throw new Error(body?.error || `ComfyUI integration returned HTTP ${response.status}.`);
    return body;
  }
  const post = (path, data, signal) => request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data), signal });
  return {
    status: signal => request('/status', { signal }),
    nodes: signal => request('/nodes', { signal }),
    catalog: signal => request('/catalog', { signal }),
    assets: signal => request('/assets', { signal }),
    upload: async (images, signal) => (await post('/upload', { images }, signal)).images,
    queue: async (workflow, signal) => (await post('/jobs', { workflow }, signal)).promptId,
    job: (id, signal) => request(`/jobs/${encodeURIComponent(id)}`, { signal }),
    interrupt: signal => post('/interrupt', {}, signal),
    imageUrl: image => `${base}/image?${new URLSearchParams({ filename: image.filename, subfolder: image.subfolder || '', type: image.type || 'output' })}`,
    workflow: async (operation, data, signal) => (await post(`/workflow/${encodeURIComponent(operation)}`, data, signal)).result,
  };
}
