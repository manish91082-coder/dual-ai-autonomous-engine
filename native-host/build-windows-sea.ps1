param(
  [string]$OutputDirectory = ""
)

$ErrorActionPreference = "Stop"
$NodeVersion = "24.24.0"
$NodeExeSha256 = "48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e"
$EsbuildVersion = "0.28.2"
$PostjectVersion = "1.0.0-alpha.6"
$SeaFuse = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2"

if ($env:OS -ne "Windows_NT") { throw "WINDOWS_ONLY_BUILD" }

$ScriptDirectory = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = (Resolve-Path (Join-Path $ScriptDirectory "..")).Path
if ([string]::IsNullOrWhiteSpace($OutputDirectory)) {
  $OutputDirectory = Join-Path $RepoRoot "dist\native-host-windows-x64"
}
$OutputDirectory = [System.IO.Path]::GetFullPath($OutputDirectory)
New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null
$PackageFiles = @(
  "dual-ai-studio-native-host.exe",
  "com.dual_ai_studio.native_host.json",
  "build-info.json",
  "SHA256SUMS.txt",
  "native-host-installer.psm1",
  "install-native-host.ps1",
  "uninstall-native-host.ps1",
  "rollback-native-host.ps1"
)
$UnexpectedOutput = @(Get-ChildItem -LiteralPath $OutputDirectory -Force | Where-Object { $PackageFiles -notcontains $_.Name })
if ($UnexpectedOutput.Count -gt 0) { throw "OUTPUT_DIRECTORY_CONTAINS_UNOWNED_FILES" }
foreach ($PackageFile in $PackageFiles) {
  $Existing = Join-Path $OutputDirectory $PackageFile
  if (Test-Path -LiteralPath $Existing) { Remove-Item -LiteralPath $Existing -Force }
}

$BuildRoot = Join-Path ([System.IO.Path]::GetTempPath()) "dual-ai-studio-sea-$NodeVersion"
New-Item -ItemType Directory -Force -Path $BuildRoot | Out-Null
$NodeExe = Join-Path $BuildRoot "node.exe"
$NodeUrl = "https://nodejs.org/dist/v$NodeVersion/win-x64/node.exe"

Invoke-WebRequest -Uri $NodeUrl -OutFile $NodeExe
$ActualNodeHash = (Get-FileHash -Path $NodeExe -Algorithm SHA256).Hash.ToLowerInvariant()
if ($ActualNodeHash -ne $NodeExeSha256) { throw "NODE_BINARY_SHA256_MISMATCH" }
$ActualVersion = (& $NodeExe --version | Out-String).Trim()
if ($ActualVersion -ne "v$NodeVersion") { throw "NODE_BINARY_VERSION_MISMATCH" }

$BundlePath = Join-Path $BuildRoot "native-host.bundle.cjs"
$EntryPath = Join-Path $ScriptDirectory "sea-entrypoint.cjs"
& npm exec --yes --package="esbuild@$EsbuildVersion" -- esbuild $EntryPath --bundle --platform=node --format=cjs --target=node24 --legal-comments=none "--outfile=$BundlePath"
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $BundlePath)) { throw "ESBUILD_BUNDLE_FAILED" }

$BlobPath = Join-Path $BuildRoot "sea-prep.blob"
$SeaConfigPath = Join-Path $BuildRoot "sea-config.json"
$SeaConfig = @{
  main = $BundlePath
  output = $BlobPath
  disableExperimentalSEAWarning = $true
  useSnapshot = $false
  useCodeCache = $false
  execArgv = @("--no-warnings")
  execArgvExtension = "none"
}
$SeaConfig | ConvertTo-Json -Depth 5 | Set-Content -Path $SeaConfigPath -Encoding utf8
& $NodeExe --experimental-sea-config $SeaConfigPath
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $BlobPath)) { throw "SEA_PREPARATION_FAILED" }

$HostExe = Join-Path $OutputDirectory "dual-ai-studio-native-host.exe"
Copy-Item -Path $NodeExe -Destination $HostExe -Force

$SignTool = Get-Command signtool.exe -ErrorAction SilentlyContinue
$SignToolPath = $null
if ($null -ne $SignTool) {
  $SignToolPath = $SignTool.Source
} else {
  $ProgramFilesX86 = [Environment]::GetFolderPath([Environment+SpecialFolder]::ProgramFilesX86)
  $KitsRoot = Join-Path $ProgramFilesX86 "Windows Kits\10\bin"
  if (Test-Path $KitsRoot) {
    $Candidate = Get-ChildItem -Path $KitsRoot -Filter signtool.exe -Recurse -ErrorAction SilentlyContinue |
      Where-Object { $_.FullName -match '\\x64\\signtool\.exe$' } |
      Sort-Object FullName -Descending |
      Select-Object -First 1
    if ($null -ne $Candidate) { $SignToolPath = $Candidate.FullName }
  }
}
if ([string]::IsNullOrWhiteSpace($SignToolPath)) { throw "WINDOWS_SIGNTOOL_NOT_FOUND" }
& $SignToolPath remove /s $HostExe
if ($LASTEXITCODE -ne 0) { throw "NODE_AUTHENTICODE_SIGNATURE_REMOVE_FAILED" }

& npm exec --yes --package="postject@$PostjectVersion" -- postject $HostExe NODE_SEA_BLOB $BlobPath --sentinel-fuse $SeaFuse
if ($LASTEXITCODE -ne 0) { throw "POSTJECT_INJECTION_FAILED" }

$Manifest = @{
  name = "com.dual_ai_studio.native_host"
  description = "Dual AI Studio Native Messaging Host"
  path = "dual-ai-studio-native-host.exe"
  type = "stdio"
  allowed_origins = @("chrome-extension://bblogjmaoligcidaldejplhjnodplnmm/")
}
$ManifestPath = Join-Path $OutputDirectory "com.dual_ai_studio.native_host.json"
$Manifest | ConvertTo-Json -Depth 5 | Set-Content -Path $ManifestPath -Encoding utf8

$HashExe = (Get-FileHash -Path $HostExe -Algorithm SHA256).Hash.ToLowerInvariant()
$HashManifest = (Get-FileHash -Path $ManifestPath -Algorithm SHA256).Hash.ToLowerInvariant()

$BuildInfo = @{
  nodeVersion = $NodeVersion
  nodeExeSha256 = $NodeExeSha256
  esbuildVersion = $EsbuildVersion
  postjectVersion = $PostjectVersion
  hostExeSha256 = $HashExe
  extensionOrigin = "chrome-extension://bblogjmaoligcidaldejplhjnodplnmm/"
  nativeHostName = "com.dual_ai_studio.native_host"
  installState = "NOT_REGISTERED"
}
$BuildInfo | ConvertTo-Json -Depth 5 | Set-Content -Path (Join-Path $OutputDirectory "build-info.json") -Encoding utf8

$InstallerSourceFiles = @(
  "native-host-installer.psm1",
  "install-native-host.ps1",
  "uninstall-native-host.ps1",
  "rollback-native-host.ps1"
)
foreach ($InstallerFile in $InstallerSourceFiles) {
  $SourcePath = Join-Path $ScriptDirectory $InstallerFile
  if (-not (Test-Path -LiteralPath $SourcePath -PathType Leaf)) { throw "NATIVE_INSTALLER_SOURCE_MISSING" }
  Copy-Item -LiteralPath $SourcePath -Destination (Join-Path $OutputDirectory $InstallerFile) -Force
}

$ChecksumFiles = @(
  "dual-ai-studio-native-host.exe",
  "com.dual_ai_studio.native_host.json",
  "build-info.json",
  "native-host-installer.psm1",
  "install-native-host.ps1",
  "uninstall-native-host.ps1",
  "rollback-native-host.ps1"
)
$ChecksumLines = foreach ($ChecksumFile in $ChecksumFiles) {
  $Hash = (Get-FileHash -LiteralPath (Join-Path $OutputDirectory $ChecksumFile) -Algorithm SHA256).Hash.ToLowerInvariant()
  "$Hash  $ChecksumFile"
}
[System.IO.File]::WriteAllLines(
  (Join-Path $OutputDirectory "SHA256SUMS.txt"),
  [string[]]$ChecksumLines,
  [System.Text.ASCIIEncoding]::new()
)

Write-Output "WINDOWS_SEA_BUILD_PASS"
