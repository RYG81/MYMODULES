import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useComfyUI } from '@abs-studio/comfyui-integration/react';
import './style.css';
function App() {
 const { client, status, promptId, images, error, run, stopWatching } = useComfyUI();
 const [connection, setConnection] = useState('Checking…'); const [workflow, setWorkflow] = useState(''); const [localError, setLocalError] = useState(''); const [analysis, setAnalysis] = useState(null);
 useEffect(() => { client.status().then(x => setConnection(x.ok ? `Connected${x.device ? ` · ${x.device}` : ''}` : x.error)).catch(e => setConnection(e.message)); }, [client]);
 async function inspect() { try { setLocalError(''); setAnalysis(await client.workflow('analyze', { workflow: JSON.parse(workflow) })); } catch (e) { setLocalError(e.message); } }
 async function generate() { try { setLocalError(''); await run(JSON.parse(workflow)); } catch (e) { setLocalError(e.message); } }
 return <main><h1>ComfyUI integration</h1><p role="status">{connection}</p><label>ComfyUI API workflow JSON<textarea value={workflow} onChange={e => setWorkflow(e.target.value)} placeholder="Paste a workflow exported in API format" rows="12" /></label><div className="actions"><button onClick={inspect}>Inspect workflow</button><button onClick={generate} disabled={['submitting','queued','running'].includes(status)}>Queue workflow</button><button onClick={stopWatching}>Stop watching</button></div><p>Status: {status}{promptId && ` · ${promptId}`}</p>{(error || localError) && <p role="alert">{localError || error}</p>}{analysis && <details><summary>Workflow analysis</summary><pre>{JSON.stringify(analysis,null,2)}</pre></details>}<div className="images">{images.map(image => <img key={`${image.subfolder}/${image.filename}`} src={client.imageUrl(image)} alt="ComfyUI output" />)}</div></main>;
}
createRoot(document.getElementById('root')).render(<App />);
