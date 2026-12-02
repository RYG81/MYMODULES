'use strict';
const { test } = require('node:test'); const assert = require('node:assert/strict'); const http = require('node:http');
const { createComfyHandler } = require('../src/server.cjs');
const graph = { '1': { class_type:'KSampler', inputs:{ steps:20, cfg:7, denoise:1 } }, '2': { class_type:'SaveImage', inputs:{ images:['1',0] } } };
const start = server => new Promise(resolve => server.listen(0,'127.0.0.1',()=>resolve(`http://127.0.0.1:${server.address().port}`)));
const close = server => new Promise(resolve => server.close(resolve));
test('portable backend, client and workflow tools operate through same-origin API', async () => {
 let prompts=0; let failQueue=false;
 const mock=http.createServer(async (req,res)=>{res.setHeader('content-type','application/json');if(req.url==='/system_stats')return res.end(JSON.stringify({devices:[{name:'test GPU'}]}));if(req.url==='/object_info')return res.end(JSON.stringify({KSampler:{input:{required:{steps:['INT',{}]}}}}));if(req.url==='/prompt'){prompts++; if(failQueue){req.socket.destroy();return;}return res.end(JSON.stringify({prompt_id:'job-1'}));}if(req.url==='/history/job-1')return res.end(JSON.stringify({'job-1':{status:{completed:true},outputs:{'2':{images:[{filename:'a.png',type:'output'}]}}}}));if(req.url==='/view?filename=a.png&subfolder=&type=output'){res.setHeader('content-type','image/png');return res.end(Buffer.from([1,2,3]));}if(req.url==='/upload/image')return res.end(JSON.stringify({name:'reference.png'}));if(req.url==='/interrupt')return res.end('{}');res.statusCode=404;res.end('{}');});
 const mockUrl=await start(mock);process.env.COMFY_URL=mockUrl;const handler=createComfyHandler();const server=http.createServer((req,res)=>handler(req,res,()=>{res.statusCode=404;res.end();}));const url=await start(server);
 try {
 const { createComfyClient }=await import('../src/client.mjs');const client=createComfyClient({fetch:(path,opts)=>fetch(url+path,opts)});
 assert.equal((await client.status()).device,'test GPU');assert.ok((await client.nodes()).KSampler);assert.ok((await client.catalog()).KSampler);
 assert.ok((await client.workflow('analyze',{workflow:graph})));assert.ok((await client.workflow('layout',{workflow:graph})).nodes);
 const desc=await client.workflow('controls',{workflow:graph});assert.ok(desc.some(x=>x.field==='steps'));
 const changed=await client.workflow('applyControls',{workflow:graph,overrides:[{node:'1',field:'steps',value:30}]});assert.equal(changed['1'].inputs.steps,30);assert.equal(graph['1'].inputs.steps,20);
 assert.deepEqual(await client.upload(['data:image/png;base64,aGVsbG8=']),['reference.png']);
 const id=await client.queue(graph);assert.equal(id,'job-1');assert.equal(prompts,1);const job=await client.job(id);assert.equal(job.status,'done');assert.equal(job.images[0].filename,'a.png');assert.deepEqual(Buffer.from(await (await fetch(url+client.imageUrl(job.images[0]))).arrayBuffer()),Buffer.from([1,2,3]));
 assert.equal((await fetch(url+'/api/comfy/image?filename=..%2Fa.png')).status,400);
 assert.equal((await fetch(url+'/api/comfy/jobs',{method:'POST',headers:{origin:'http://evil.example','content-type':'application/json'},body:'{}'})).status,403);
 assert.equal((await fetch(url+'/api/comfy/jobs',{method:'POST',headers:{'content-type':'text/plain'},body:'{}'})).status,415);
 failQueue=true;await assert.rejects(()=>client.queue(graph),/may already be queued/);assert.equal(prompts,2,'queue is never automatically retried');
 assert.throws(()=>createComfyClient({base:'https://example.com'}),/same-origin/);
 } finally { delete process.env.COMFY_URL;await close(server);await close(mock); }
});
