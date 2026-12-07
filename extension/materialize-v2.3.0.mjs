import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ext = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(process.argv[2] || path.join(ext, 'v2.3.0-working'));
if (fs.existsSync(out)) throw new Error('Refusing to overwrite existing output directory: ' + out);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dual-ai-v230-'));
let created = false;
const readB64 = (dir, names) => names.map(name => fs.readFileSync(path.join(dir, name), 'ascii')).join('');
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function readCompressedPatch(relativeDir, manifestName, hashField, byteField) {
  const dir = path.join(ext, relativeDir);
  const meta = JSON.parse(fs.readFileSync(path.join(dir, manifestName), 'utf8'));
  const encoded = readB64(dir, meta.parts);
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.toString('base64') !== encoded || bytes.length !== meta[byteField] || sha256(bytes) !== meta[hashField]) {
    throw new Error(`${relativeDir} hash/length verification failed`);
  }
  return { bytes: gunzipSync(bytes), sha: meta[hashField] };
}

try {
  const sourceMeta = JSON.parse(fs.readFileSync(path.join(ext, 'package-manifest.json'), 'utf8'));
  const sourceEncoded = readB64(path.join(ext, 'source-v2.2.5-public.zip.b64'), sourceMeta.archive_parts);
  const sourceZip = Buffer.from(sourceEncoded, 'base64');
  if (sourceZip.toString('base64') !== sourceEncoded || sha256(sourceZip) !== sourceMeta.archive_sha256) {
    throw new Error('Original v2.2.5 archive SHA-256 mismatch');
  }
  console.log('PASS immutable v2.2.5 archive ' + sourceMeta.archive_sha256);

  const basePatch = readCompressedPatch('v2.2.6-patch', 'manifest.json', 'patch_sha256', 'patch_bytes');
  const persistence = readCompressedPatch('v2.2.6-overlay', 'manifest.json', 'overlay_sha256', 'overlay_bytes');
  const control = readCompressedPatch('v2.3.0-overlay', 'manifest.json', 'overlay_sha256', 'overlay_bytes');
  const privacy = readCompressedPatch('v2.3.0-privacy-overlay', 'manifest.json', 'overlay_sha256', 'overlay_bytes');

  const zipPath = path.join(temp, 'source.zip');
  fs.writeFileSync(zipPath, sourceZip);
  execFileSync('unzip', ['-q', zipPath, '-d', temp]);
  const sourceRoot = path.join(temp, sourceMeta.source_root);
  if (!fs.existsSync(path.join(sourceRoot, 'manifest.json'))) throw new Error('Original source root is missing');

  fs.mkdirSync(out, { recursive: true });
  created = true;
  fs.cpSync(sourceRoot, out, { recursive: true });

  for (const [name, patchBytes] of [
    ['v2.2.6 base patch', basePatch.bytes],
    ['v2.2.6 persistence overlay', persistence.bytes],
    ['v2.3.0 control-channel overlay', control.bytes],
    ['v2.3.0 public-consent disclosure overlay', privacy.bytes]
  ]) {
    const result = spawnSync('patch', ['--batch', '--forward', '-p1', '-d', out], {
      input: patchBytes, encoding: 'utf8'
    });
    if (result.status !== 0) throw new Error(`${name} application failed: ${result.stderr}`);
    if (result.stdout) process.stdout.write(result.stdout);
    console.log('PASS applied ' + name);
  }
  const version = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8')).version;
  if (version !== '2.3.0') throw new Error('Expected v2.3.0 manifest after all overlays, found ' + version);
  console.log('PASS clean v2.3.0 source reconstruction at ' + out);
} catch (error) {
  if (created) fs.rmSync(out, { recursive: true, force: true });
  throw error;
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
