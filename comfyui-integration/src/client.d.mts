export type Workflow = Record<string, { class_type: string; inputs: Record<string, unknown>; _meta?: Record<string, unknown> }>;
export type ImageReference = { filename: string; subfolder?: string; type?: 'output' | 'temp' };
export type JobStatus = { status: 'queued' | 'running' | 'done' | 'error'; images: ImageReference[]; error: string | null; transient?: boolean };
export interface ComfyClient {
  status(signal?: AbortSignal): Promise<{ok: boolean; mode: string; url: string; device?: string; error?: string}>;
  nodes(signal?: AbortSignal): Promise<Record<string, unknown>>;
  catalog(signal?: AbortSignal): Promise<Record<string, unknown>>;
  assets(signal?: AbortSignal): Promise<unknown>;
  upload(images: string[], signal?: AbortSignal): Promise<string[]>;
  queue(workflow: Workflow, signal?: AbortSignal): Promise<string>;
  job(promptId: string, signal?: AbortSignal): Promise<JobStatus>;
  interrupt(signal?: AbortSignal): Promise<{ok: boolean}>;
  imageUrl(image: ImageReference): string;
  workflow(operation: string, data: Record<string, unknown>, signal?: AbortSignal): Promise<any>;
}
export function createComfyClient(options?: {base?: string; fetch?: typeof globalThis.fetch}): ComfyClient;
