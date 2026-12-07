import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const meta = JSON.parse(fs.readFileSync(path.join(here, 'package-manifest.json'), 'utf8'));
const shardDir = path.join(here, 'source-v2.2.5-public.zip.b64');
const expected = meta.archive_parts;
const actual = fs.readdirSync(shardDir).sort();
if (JSON.stringify(actual) !== JSON.stringify([...expected].sort())) throw new Error('Archive shard inventory mismatch');
const encoded = expected.map((n) => fs.readFileSync(path.join(shardDir, n), 'ascii')).join('');
if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error('Invalid Base64 characters');
const bytes = Buffer.from(encoded, 'base64');
if (bytes.toString('base64') !== encoded) throw new Error('Non-canonical Base64');
const sha = crypto.createHash('sha256').update(bytes).digest('hex');
if (sha !== meta.archive_sha256) throw new Error(`Archive SHA-256 mismatch: ${sha}`);
console.log(`PASS immutable archive SHA-256 ${sha}`);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dual-ai-studio-v225-'));
try {
  const zip = path.join(temp, 'source.zip');
  fs.writeFileSync(zip, bytes);
  const entries = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).trim().split(/\r?\n/).filter(Boolean);
  const files = entries.filter((x) => !x.endsWith('/'));
  if (entries.length !== meta.archive_entries || files.length !== meta.regular_files) throw new Error('ZIP inventory mismatch');
  if (new Set(entries).size !== entries.length || entries.some((x) => x.startsWith('/') || /^[A-Za-z]:/.test(x) || x.replace(/\\/g,'/').split('/').some((p)=>p==='..'||p==='.') || !x.startsWith(meta.source_root))) throw new Error('Unsafe ZIP path or root mismatch');
  execFileSync('unzip', ['-tq', zip], { stdio: 'pipe' });
  console.log(`PASS ZIP integrity and safe paths (${entries.length} entries)`);
  execFileSync('unzip', ['-q', zip, '-d', temp], { stdio: 'pipe' });
  const src = path.join(temp, meta.source_root);
  const expectedFiles = ['CHANGELOG.md','README-HI.md','SECURITY.md','TEST-REPORT.md','UPDATE-NOTES-HI.md','background.js','chatgpt-bridge.js','github-url-tests.json','manifest.json','nvidia-keys.template.txt','workspace.css','workspace.html','workspace.js'].sort();
  const got = fs.readdirSync(src).filter((n)=>fs.statSync(path.join(src,n)).isFile()).sort();
  if (JSON.stringify(got)!==JSON.stringify(expectedFiles)) throw new Error('Source file inventory mismatch');
  console.log('PASS source inventory (13 files)');
  const manifest = JSON.parse(fs.readFileSync(path.join(src,'manifest.json'),'utf8'));
  if (manifest.manifest_version!==3 || manifest.version!==meta.version) throw new Error('Manifest version mismatch');
  const worker = manifest.background?.service_worker;
  if (!worker || !fs.existsSync(path.join(src,worker))) throw new Error('Service worker missing');
  const permissions=['scripting','storage','tabs','unlimitedStorage'].sort();
  if (JSON.stringify([...(manifest.permissions||[])].sort())!==JSON.stringify(permissions)) throw new Error('Permission allowlist mismatch');
  const hosts=['https://api.github.com/*','https://chat.openai.com/*','https://chatgpt.com/*','https://integrate.api.nvidia.com/*'].sort();
  if (JSON.stringify([...(manifest.host_permissions||[])].sort())!==JSON.stringify(hosts)) throw new Error('Host allowlist mismatch');
  console.log('PASS Manifest V3/version, service worker and exact permission allowlists');
  for (const f of ['background.js','workspace.js','chatgpt-bridge.js']) {
    const check=spawnSync(process.execPath,['--check',path.join(src,f)],{encoding:'utf8'});
    if(check.status!==0) throw new Error(`JavaScript syntax failed: ${f}: ${check.stderr}`);
  }
  console.log('PASS JavaScript syntax (3/3)');
  const html=fs.readFileSync(path.join(src,'workspace.html'),'utf8');
  const refs=[...html.matchAll(/<(?:script|link)\b[^>]*(?:src|href)=["']([^"']+)["']/gi)].map(m=>m[1]);
  for(const ref of refs) {
    if(/^(?:https?:)?\/\//i.test(ref)||/^data:/i.test(ref)||!fs.existsSync(path.join(src,ref))) throw new Error(`Unsafe or missing workspace reference: ${ref}`);
  }
  console.log(`PASS workspace local references (${refs.length})`);
  const template=fs.readFileSync(path.join(src,'nvidia-keys.template.txt'),'utf8');
  if(!template.includes('PASTE_NEW_NVIDIA_BUILD_KEY_HERE')||!template.includes('PASTE_GITHUB_FINE_GRAINED_TOKEN_HERE')) throw new Error('Credential template placeholders missing');
  const patterns=[/nvapi-[A-Za-z0-9_-]{20,}/,/github_pat_[A-Za-z0-9_]{20,}/,/ghp_[A-Za-z0-9]{20,}/,/sk-(?:proj-)?[A-Za-z0-9_-]{24,}/];
  for(const f of files) {
    const body=fs.readFileSync(path.join(src,path.basename(f)),'utf8');
    if(patterns.some((p)=>p.test(body))) throw new Error(`Known credential pattern in ${f}`);
  }
  console.log('PASS credential template and known credential-pattern scan');
} finally {
  fs.rmSync(temp,{recursive:true,force:true});
}
console.log('\nDual AI Studio v2.2.5 package validation: PASS');
console.log('Scope: source archive and static checks only; no live Chrome or authenticated network test.');
