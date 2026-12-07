import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ext=path.dirname(fileURLToPath(import.meta.url));
const out=path.resolve(process.argv[2]||path.join(ext,'v2.2.6-working'));
if(fs.existsSync(out)) throw new Error('Refusing to overwrite '+out);
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'dual-ai-v226-'));
let created=false;
const readB64=(dir,names)=>names.map(n=>fs.readFileSync(path.join(dir,n),'ascii')).join('');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
try {
 const sm=JSON.parse(fs.readFileSync(path.join(ext,'package-manifest.json'),'utf8'));
 const sb=readB64(path.join(ext,'source-v2.2.5-public.zip.b64'),sm.archive_parts);
 const zip=Buffer.from(sb,'base64');
 if(zip.toString('base64')!==sb||hash(zip)!==sm.archive_sha256) throw new Error('Original v2.2.5 archive hash mismatch');
 const pd=path.join(ext,'v2.2.6-patch'), pm=JSON.parse(fs.readFileSync(path.join(pd,'manifest.json'),'utf8'));
 const patch64=pm.parts.map(n=>fs.readFileSync(path.join(pd,n),'ascii')).join('');
 const gz=Buffer.from(patch64,'base64');
 if(gz.toString('base64')!==patch64||gz.length!==pm.patch_bytes||hash(gz)!==pm.patch_sha256) throw new Error('v2.2.6 patch hash mismatch');
 console.log('PASS v2.2.6 patch SHA-256 '+pm.patch_sha256);
 const zp=path.join(tmp,'source.zip'); fs.writeFileSync(zp,zip); execFileSync('unzip',['-q',zp,'-d',tmp]);
 const base=path.join(tmp,sm.source_root);
 if(!fs.existsSync(path.join(base,'manifest.json'))) throw new Error('Base source tree missing');
 fs.mkdirSync(out,{recursive:true}); created=true; fs.cpSync(base,out,{recursive:true});
 const r=spawnSync('patch',['--batch','--forward','-p1','-d',out],{input:gunzipSync(gz),encoding:'utf8'});
 if(r.status!==0) throw new Error('Base v2.2.6 patch application failed: '+r.stderr);
 process.stdout.write(r.stdout);
 const od=path.join(ext,'v2.2.6-overlay'), om=JSON.parse(fs.readFileSync(path.join(od,'manifest.json'),'utf8'));
 const overlay64=om.parts.map(n=>fs.readFileSync(path.join(od,n),'ascii')).join('');
 const overlay=Buffer.from(overlay64,'base64');
 if(overlay.toString('base64')!==overlay64||overlay.length!==om.overlay_bytes||hash(overlay)!==om.overlay_sha256) throw new Error('v2.2.6 persistence overlay hash mismatch');
 const applied=spawnSync('patch',['--batch','--forward','-p1','-d',out],{input:gunzipSync(overlay),encoding:'utf8'});
 if(applied.status!==0) throw new Error('v2.2.6 persistence overlay application failed: '+applied.stderr);
 process.stdout.write(applied.stdout);
 console.log('PASS v2.2.5 source, v2.2.6 base patch and persistence overlay hashes; materialized '+out);
} catch(e) {
 if(created) fs.rmSync(out,{recursive:true,force:true});
 throw e;
} finally { fs.rmSync(tmp,{recursive:true,force:true}); }
