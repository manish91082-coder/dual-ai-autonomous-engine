import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const ext=path.dirname(fileURLToPath(import.meta.url)), src=path.join(ext,'v2.2.6-working');
const fail=m=>{throw new Error(m)};
const run=(args,label)=>{const r=spawnSync(process.execPath,args,{cwd:src,encoding:'utf8'});if(r.status!==0)fail(label+' failed: '+r.stderr);if(r.stdout)process.stdout.write(r.stdout)};
if(!fs.existsSync(src))fail('Run materialize-v2.2.6.mjs first');
const m=JSON.parse(fs.readFileSync(path.join(src,'manifest.json'),'utf8'));
if(m.manifest_version!==3||m.version!=='2.2.6'||m.background?.service_worker!=='background.js')fail('Manifest/service-worker mismatch');
const same=(a,b)=>JSON.stringify([...a].sort())===JSON.stringify([...b].sort());
if(!same(m.permissions||[],['scripting','storage','tabs','unlimitedStorage']))fail('Permission allowlist changed');
if(!same(m.host_permissions||[],['https://api.github.com/*','https://chat.openai.com/*','https://chatgpt.com/*','https://integrate.api.nvidia.com/*']))fail('Host allowlist changed');
console.log('PASS MV3, version, worker and permission allowlists');
for(const f of ['background.js','workspace.js','chatgpt-bridge.js','stream-utils.js']){if(!fs.existsSync(path.join(src,f)))fail('Missing '+f);run(['--check',f],'Syntax '+f)}
console.log('PASS JavaScript syntax 4/4');
const html=fs.readFileSync(path.join(src,'workspace.html'),'utf8'), refs=[...html.matchAll(/<(?:script|link)\b[^>]*(?:src|href)=['"]([^'"]+)['"]/gi)].map(x=>x[1]);
for(const r of refs)if(/^(?:https?:)?\/\//i.test(r)||/^data:/i.test(r)||!fs.existsSync(path.join(src,r)))fail('External/missing asset '+r);
console.log('PASS local workspace assets '+refs.length);
const scan=['background.js','workspace.js','chatgpt-bridge.js','stream-utils.js','tests/background-stream.test.cjs','tests/extension-runtime.test.cjs'];
const patterns=[/nvapi-[A-Za-z0-9_-]{20,}/,/github_pat_[A-Za-z0-9_]{20,}/,/ghp_[A-Za-z0-9]{20,}/,/sk-(?:proj-)?[A-Za-z0-9_-]{24,}/,/Bearer\s+[A-Za-z0-9._~+/-]{20,}/i];
for(const f of scan){const t=fs.readFileSync(path.join(src,f),'utf8');if(patterns.some(p=>p.test(t)))fail('Possible credential in '+f)}
console.log('PASS credential pattern scan');
run(['--test','tests/background-stream.test.cjs','tests/extension-runtime.test.cjs'],'Regression tests');
console.log('Dual AI Studio v2.2.6 source validation: PASS');
console.log('Offline source checks only; live Chrome, NVIDIA inference and GitHub mission remain untested.');
