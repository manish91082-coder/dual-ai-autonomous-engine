'use strict';

const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const CREDENTIAL_TARGET = 'DualAIStudio/GitHubAppPrivateKey';
const MAX_CREDENTIAL_BYTES = 2560;
const DEFAULT_TIMEOUT_MS = 5000;

class WindowsCredentialStoreError extends Error {
  constructor(code) { super(code); this.name = 'WindowsCredentialStoreError'; this.code = code; }
}
function fail(code) { throw new WindowsCredentialStoreError(code); }

const CREDENTIAL_NATIVE_SOURCE = String.raw\`
using System;
using System.Runtime.InteropServices;
public static class DualAIStudioCredentialNative {
    [StructLayout(LayoutKind.Sequential)]
    public struct FILETIME { public UInt32 Low; public UInt32 High; }
    [StructLayout(LayoutKind.Sequential)]
    public struct CREDENTIAL {
        public UInt32 Flags;
        public UInt32 Type;
        public IntPtr TargetName;
        public IntPtr Comment;
        public FILETIME LastWritten;
        public UInt32 CredentialBlobSize;
        public IntPtr CredentialBlob;
        public UInt32 Persist;
        public UInt32 AttributeCount;
        public IntPtr Attributes;
        public IntPtr TargetAlias;
        public IntPtr UserName;
    }
    [DllImport("Advapi32.dll", EntryPoint="CredReadW", CharSet=CharSet.Unicode, SetLastError=true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CredReadW(string TargetName, UInt32 Type, UInt32 Flags, out IntPtr CredentialPtr);
    [DllImport("Advapi32.dll", EntryPoint="CredWriteW", CharSet=CharSet.Unicode, SetLastError=true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CredWriteW(ref CREDENTIAL Credential, UInt32 Flags);
    [DllImport("Advapi32.dll", EntryPoint="CredDeleteW", CharSet=CharSet.Unicode, SetLastError=true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CredDeleteW(string TargetName, UInt32 Type, UInt32 Flags);
    [DllImport("Advapi32.dll", EntryPoint="CredFree")]
    private static extern void CredFree(IntPtr Buffer);

    public static string ReadBase64(string target) {
        IntPtr ptr;
        if (!CredReadW(target, 1, 0, out ptr)) {
            int error = Marshal.GetLastWin32Error();
            if (error == 1168) throw new InvalidOperationException("CREDENTIAL_NOT_FOUND");
            throw new InvalidOperationException("CREDENTIAL_READ_FAILED");
        }
        try {
            CREDENTIAL credential = Marshal.PtrToStructure<CREDENTIAL>(ptr);
            if (credential.CredentialBlobSize == 0 || credential.CredentialBlobSize > 2560 || credential.CredentialBlob == IntPtr.Zero)
                throw new InvalidOperationException("CREDENTIAL_BLOB_INVALID");
            byte[] bytes = new byte[(int)credential.CredentialBlobSize];
            Marshal.Copy(credential.CredentialBlob, bytes, 0, bytes.Length);
            return Convert.ToBase64String(bytes);
        } finally { CredFree(ptr); }
    }

    public static void WriteBase64(string target, string encoded) {
        byte[] bytes;
        try { bytes = Convert.FromBase64String(encoded); }
        catch { throw new InvalidOperationException("CREDENTIAL_INPUT_INVALID"); }
        if (bytes.Length == 0 || bytes.Length > 2560) throw new InvalidOperationException("CREDENTIAL_BLOB_INVALID");
        IntPtr targetPtr = IntPtr.Zero, commentPtr = IntPtr.Zero, blobPtr = IntPtr.Zero;
        try {
            targetPtr = Marshal.StringToHGlobalUni(target);
            commentPtr = Marshal.StringToHGlobalUni("Dual AI Studio GitHub App private key");
            blobPtr = Marshal.AllocHGlobal(bytes.Length);
            Marshal.Copy(bytes, 0, blobPtr, bytes.Length);
            CREDENTIAL credential = new CREDENTIAL {
                Flags = 0, Type = 1, TargetName = targetPtr, Comment = commentPtr,
                CredentialBlobSize = (UInt32)bytes.Length, CredentialBlob = blobPtr,
                Persist = 2, AttributeCount = 0, Attributes = IntPtr.Zero,
                TargetAlias = IntPtr.Zero, UserName = IntPtr.Zero
            };
            if (!CredWriteW(ref credential, 0)) throw new InvalidOperationException("CREDENTIAL_WRITE_FAILED");
        } finally {
            if (targetPtr != IntPtr.Zero) Marshal.FreeHGlobal(targetPtr);
            if (commentPtr != IntPtr.Zero) Marshal.FreeHGlobal(commentPtr);
            if (blobPtr != IntPtr.Zero) Marshal.FreeHGlobal(blobPtr);
            Array.Clear(bytes, 0, bytes.Length);
        }
    }

    public static void Delete(string target) {
        if (!CredDeleteW(target, 1, 0)) {
            int error = Marshal.GetLastWin32Error();
            if (error != 1168) throw new InvalidOperationException("CREDENTIAL_DELETE_FAILED");
        }
    }
}
\`;

function encodePowerShell(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}
function readScript(target) {
  return \`$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
\${CREDENTIAL_NATIVE_SOURCE}
'@
try {
  $value = [DualAIStudioCredentialNative]::ReadBase64('\${target}')
  [Console]::Out.Write($value)
  exit 0
} catch {
  if ($_.Exception.Message -eq 'CREDENTIAL_NOT_FOUND') { [Console]::Error.Write('CREDENTIAL_NOT_FOUND'); exit 30 }
  [Console]::Error.Write('CREDENTIAL_STORE_READ_FAILED')
  exit 31
}\`;
}
function writeScript(target) {
  return \`$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
\${CREDENTIAL_NATIVE_SOURCE}
'@
try {
  $encoded = [Console]::In.ReadToEnd().Trim()
  [DualAIStudioCredentialNative]::WriteBase64('\${target}', $encoded)
  [Console]::Out.Write('OK')
  exit 0
} catch {
  [Console]::Error.Write('CREDENTIAL_STORE_WRITE_FAILED')
  exit 32
}\`;
}
function deleteScript(target) {
  return \`$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
\${CREDENTIAL_NATIVE_SOURCE}
'@
try {
  [DualAIStudioCredentialNative]::Delete('\${target}')
  [Console]::Out.Write('OK')
  exit 0
} catch {
  [Console]::Error.Write('CREDENTIAL_STORE_DELETE_FAILED')
  exit 33
}\`;
}
function validatePrivateKey(pem) {
  if (typeof pem !== 'string' || pem.length < 100 || Buffer.byteLength(pem, 'utf8') > MAX_CREDENTIAL_BYTES) fail('GITHUB_APP_PRIVATE_KEY_INVALID');
  try {
    const key = crypto.createPrivateKey(pem);
    if (key.type !== 'private' || key.asymmetricKeyType !== 'rsa') fail('GITHUB_APP_PRIVATE_KEY_INVALID');
  } catch { fail('GITHUB_APP_PRIVATE_KEY_INVALID'); }
  return pem;
}

function createWindowsCredentialStore({
  platform = process.platform,
  spawnSyncImpl = spawnSync,
  powershellPath = 'powershell.exe',
  timeoutMs = DEFAULT_TIMEOUT_MS,
  target = CREDENTIAL_TARGET,
} = {}) {
  if (platform !== 'win32') fail('WINDOWS_CREDENTIAL_STORE_UNAVAILABLE');
  if (typeof target !== 'string' || target.length > 120 ||
      !(/^[A-Za-z0-9._-]+\\/[A-Za-z0-9._/-]+$/.test(target)) ||
      (target !== CREDENTIAL_TARGET && !target.startsWith('DualAIStudio/CI/'))) fail('CREDENTIAL_TARGET_NOT_ALLOWED');
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1000 || timeoutMs > 30000) fail('CREDENTIAL_TIMEOUT_INVALID');

  function runScript(script, input = undefined) {
    let result;
    try {
      result = spawnSyncImpl(powershellPath, [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShell(script),
      ], {
        input, encoding: 'utf8', windowsHide: true, timeout: timeoutMs,
        maxBuffer: 16 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch { fail('WINDOWS_CREDENTIAL_STORE_PROCESS_FAILED'); }
    if (result?.error?.code === 'ETIMEDOUT') fail('WINDOWS_CREDENTIAL_STORE_TIMEOUT');
    if (result?.error || result?.status !== 0) {
      if (result?.status === 30) fail('WINDOWS_CREDENTIAL_NOT_FOUND');
      fail('WINDOWS_CREDENTIAL_STORE_OPERATION_FAILED');
    }
    return String(result.stdout || '').trim();
  }

  function readPrivateKey() {
    let output;
    try { output = runScript(readScript(target)); }
    catch (error) {
      if (error instanceof WindowsCredentialStoreError && error.code === 'WINDOWS_CREDENTIAL_NOT_FOUND')
        fail('GITHUB_APP_PRIVATE_KEY_UNAVAILABLE');
      throw error;
    }
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(output)) fail('GITHUB_APP_PRIVATE_KEY_UNAVAILABLE');
    let pem;
    try { pem = Buffer.from(output, 'base64').toString('utf8'); }
    catch { fail('GITHUB_APP_PRIVATE_KEY_INVALID'); }
    return validatePrivateKey(pem);
  }

  function storePrivateKey(pem) {
    const validated = validatePrivateKey(pem);
    const input = Buffer.from(validated, 'utf8').toString('base64');
    const output = runScript(writeScript(target), input);
    if (output !== 'OK') fail('WINDOWS_CREDENTIAL_STORE_WRITE_FAILED');
    return { stored: true, target };
  }

  function deletePrivateKey() {
    const output = runScript(deleteScript(target));
    if (output !== 'OK') fail('WINDOWS_CREDENTIAL_STORE_DELETE_FAILED');
    return { deleted: true, target };
  }

  return Object.freeze({ readPrivateKey, storePrivateKey, deletePrivateKey });
}

module.exports = {
  CREDENTIAL_TARGET, WindowsCredentialStoreError, createWindowsCredentialStore,
  validatePrivateKey, encodePowerShell, readScript, writeScript, deleteScript,
};
