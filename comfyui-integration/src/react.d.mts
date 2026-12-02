import type { ComfyClient, ImageReference, Workflow } from './client.mjs';
export function useComfyUI(options?: {base?: string; pollInterval?: number}): {
  client: ComfyClient;
  status: 'idle' | 'submitting' | 'queued' | 'running' | 'done' | 'error' | 'stopped';
  promptId: string | null;
  images: ImageReference[];
  error: string | null;
  run(workflow: Workflow): Promise<string | null>;
  stopWatching(): void;
};
