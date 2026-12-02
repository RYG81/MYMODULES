import { createServer } from 'node:http';
import { createComfyHandler } from '@abs-studio/comfyui-integration/server';
const handler = createComfyHandler();
createServer((req, res) => handler(req, res, () => { res.writeHead(404); res.end('Not found'); })).listen(3001, '127.0.0.1', () => console.log('ComfyUI integration backend: http://127.0.0.1:3001'));
