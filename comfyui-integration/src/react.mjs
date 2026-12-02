import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createComfyClient } from './client.mjs';

/** Polling observes a job; stopping observation never cancels a ComfyUI job. */
export function useComfyUI({ base = '/api/comfy', pollInterval = 1500 } = {}) {
  const client = useMemo(() => createComfyClient({ base }), [base]);
  const [state, setState] = useState({ status: 'idle', promptId: null, images: [], error: null });
  const controller = useRef(null);
  const busy = useRef(false);
  useEffect(() => () => { controller.current?.abort(); }, []);
  const stopWatching = useCallback(() => { if (!controller.current) return; controller.current.abort(); controller.current = null; busy.current = false; setState(s => ({ ...s, status: 'stopped' })); }, []);
  const run = useCallback(async workflow => {
    if (busy.current) throw new Error('A job is already being observed.');
    busy.current = true;
    const current = new AbortController(); controller.current = current;
    setState({ status: 'submitting', promptId: null, images: [], error: null });
    let promptId = null;
    try {
      // Do not attach the observation signal to queue: abort cannot undo acceptance.
      promptId = await client.queue(workflow);
      if (current.signal.aborted) return promptId;
      setState({ status: 'queued', promptId, images: [], error: null });
      while (!current.signal.aborted) {
        const result = await client.job(promptId, current.signal);
        if (current.signal.aborted) break;
        setState({ ...result, promptId });
        if (result.status === 'done' || result.status === 'error') break;
        await new Promise(resolve => { const timer = setTimeout(done, Math.max(250, pollInterval)); function done() { clearTimeout(timer); current.signal.removeEventListener('abort', done); resolve(); } current.signal.addEventListener('abort', done, { once: true }); });
      }
      return promptId;
    } catch (error) {
      if (current.signal.aborted) return promptId;
      if (!current.signal.aborted) setState({ status: 'error', promptId, images: [], error: error.message || String(error) });
      throw error;
    } finally { if (controller.current === current) { controller.current = null; busy.current = false; } }
  }, [client, pollInterval]);
  return { client, ...state, run, stopWatching };
}
