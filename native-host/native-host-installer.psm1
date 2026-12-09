Set-StrictMode -Version Latest

$script:NativeHostName = 'com.dual_ai_studio.native_host'
$script:ExtensionOrigin = 'chrome-extension://bblogjmaoligcidaldejplhjnodplnmm/'
$script:ProductionRegistryPath = 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.dual_ai_studio.native_host'
$script:TestRegistryPrefix = 'HKCU:\Software\DualAIStudio\TestRuns\'
$script:PackageFiles = @(
  'dual-ai-studio-native-host.exe',
  'com.dual_ai_studio.native_host.json',
  'build-info.json',
  'SHA256SUMS.txt',
  'native-host-installer.psm1',
  'install-native-host.ps1',
  'uninstall-native-host.ps1',
  'rollback-native-host.ps1'
)
$script:MarkerName = 'install-owner.json'

function Stop-NativeInstaller {
  param([Parameter(Mandatory = $true)][string]$Code)
  throw [System.InvalidOperationException]::new($Code)
}

function Get-DefaultNativeHostInstallRoot {
  if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) { Stop-NativeInstaller 'LOCAL_APP_DATA_UNAVAILABLE' }
  return [System.IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Programs\Dual AI Studio\Native Host'))
}

function ConvertTo-NativeRegistrySubPath {
  param([Parameter(Mandatory = $true)][string]$RegistryPath, [switch]$TestMode)
  if (-not $RegistryPath.StartsWith('HKCU:\', [System.StringComparison]::OrdinalIgnoreCase)) { Stop-NativeInstaller 'REGISTRY_SCOPE_REJECTED' }
  $subPath = $RegistryPath.Substring(6)
  if ($RegistryPath.Equals($script:ProductionRegistryPath, [System.StringComparison]::OrdinalIgnoreCase)) { return $subPath }
  if ($TestMode -and $RegistryPath.StartsWith($script:TestRegistryPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
    $suffix = $RegistryPath.Substring($script:TestRegistryPrefix.Length)
    if ($suffix -match '^[A-Fa-f0-9-]{36}(\\[A-Za-z0-9_-]{1,48})?$') { return $subPath }
  }
  Stop-NativeInstaller 'REGISTRY_PATH_NOT_ALLOWED'
}

function Get-NativeRegistryDefault {
  param([Parameter(Mandatory = $true)][string]$SubPath)
  $key = $null
  try {
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($SubPath, $false)
    if ($null -eq $key) { return $null }
    $value = $key.GetValue('', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    if ($null -eq $value) { return $null }
    return [string]$value
  } catch { Stop-NativeInstaller 'REGISTRY_READ_FAILED' }
  finally { if ($null -ne $key) { $key.Dispose() } }
}

function Set-NativeRegistryDefault {
  param(
    [Parameter(Mandatory = $true)][string]$SubPath,
    [Parameter(Mandatory = $true)][string]$Value,
    [scriptblock]$RegistryWriteAction
  )
  if ($null -ne $RegistryWriteAction) { & $RegistryWriteAction 'set' $SubPath $Value }
  $key = $null
  try {
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($SubPath)
    if ($null -eq $key) { Stop-NativeInstaller 'REGISTRY_CREATE_FAILED' }
    $key.SetValue('', $Value, [Microsoft.Win32.RegistryValueKind]::String)
    $key.Flush()
  } catch {
    if ($_.Exception.Message -match '^TEST_REGISTRY_WRITE_FAILURE$') { throw }
    Stop-NativeInstaller 'REGISTRY_WRITE_FAILED'
  } finally { if ($null -ne $key) { $key.Dispose() } }
}

function Remove-NativeRegistryDefault {
  param([Parameter(Mandatory = $true)][string]$SubPath)
  $key = $null
  try {
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($SubPath, $true)
    if ($null -eq $key) { return }
    $key.DeleteValue('', $false)
    $key.Flush()
    $canDeleteKey = (@($key.GetValueNames()).Count -eq 0 -and @($key.GetSubKeyNames()).Count -eq 0)
  } catch { Stop-NativeInstaller 'REGISTRY_DELETE_FAILED' }
  finally { if ($null -ne $key) { $key.Dispose() } }
  if ($canDeleteKey) {
    try { [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKey($SubPath, $false) }
    catch { Stop-NativeInstaller 'REGISTRY_KEY_CLEANUP_FAILED' }
  }
}

function Assert-PlainFile {
  param([Parameter(Mandatory = $true)][string]$Path)
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { Stop-NativeInstaller 'PACKAGE_FILE_MISSING' }
  $item = Get-Item -LiteralPath $Path -Force
  if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { Stop-NativeInstaller 'PACKAGE_REPARSE_POINT_REJECTED' }
}

function Get-FileSha256 {
  param([Parameter(Mandatory = $true)][string]$Path)
  Assert-PlainFile -Path $Path
  return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Get-PackageFileHashes {
  param([Parameter(Mandatory = $true)][string]$PackageDirectory)
  $hashes = @{}
  foreach ($name in $script:PackageFiles) { $hashes[$name] = Get-FileSha256 -Path (Join-Path $PackageDirectory $name) }
  return $hashes
}

function Get-PackageDigest {
  param([Parameter(Mandatory = $true)][hashtable]$FileHashes)
  $canonical = @()
  foreach ($name in ($script:PackageFiles | Sort-Object -CaseSensitive)) { $canonical += ($name + ':' + $FileHashes[$name]) }
  $bytes = [System.Text.Encoding]::UTF8.GetBytes(($canonical -join ([string][char]10)))
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try { return ([System.BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-', '').ToLowerInvariant() }
  finally { $sha.Dispose() }
}

function Test-NativeHostPackage {
  param([Parameter(Mandatory = $true)][string]$PackageDirectory)
  if (-not (Test-Path -LiteralPath $PackageDirectory -PathType Container)) { Stop-NativeInstaller 'PACKAGE_DIRECTORY_MISSING' }
  $package = [System.IO.Path]::GetFullPath($PackageDirectory)
  $items = @(Get-ChildItem -LiteralPath $package -Force)
  if (@($items | Where-Object { $_.PSIsContainer }).Count -gt 0) { Stop-NativeInstaller 'PACKAGE_DIRECTORY_LAYOUT_INVALID' }
  $actualNames = @($items | ForEach-Object { $_.Name } | Sort-Object -CaseSensitive)
  $expectedNames = @($script:PackageFiles | Sort-Object -CaseSensitive)
  if ($actualNames.Count -ne $expectedNames.Count) { Stop-NativeInstaller 'PACKAGE_DIRECTORY_LAYOUT_INVALID' }
  for ($i = 0; $i -lt $expectedNames.Count; $i++) {
    if ($actualNames[$i] -cne $expectedNames[$i]) { Stop-NativeInstaller 'PACKAGE_DIRECTORY_LAYOUT_INVALID' }
  }
  $hashes = Get-PackageFileHashes -PackageDirectory $package
  $sumText = Get-Content -LiteralPath (Join-Path $package 'SHA256SUMS.txt') -Raw -Encoding ascii
  $sumMap = @{}
  foreach ($line in ($sumText -split '\r?\n')) {
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    if ($line -notmatch '^([0-9a-fA-F]{64})  ([A-Za-z0-9._-]+)$') { Stop-NativeInstaller 'PACKAGE_CHECKSUM_FORMAT_INVALID' }
    $sumName = $Matches[2]
    if ($sumMap.ContainsKey($sumName)) { Stop-NativeInstaller 'PACKAGE_CHECKSUM_DUPLICATE' }
    $sumMap[$sumName] = $Matches[1].ToLowerInvariant()
  }
  $expectedSumNames = @($script:PackageFiles | Where-Object { $_ -ne 'SHA256SUMS.txt' } | Sort-Object -CaseSensitive)
  $actualSumNames = @($sumMap.Keys | Sort-Object -CaseSensitive)
  if ($actualSumNames.Count -ne $expectedSumNames.Count) { Stop-NativeInstaller 'PACKAGE_CHECKSUM_SET_INVALID' }
  for ($i = 0; $i -lt $expectedSumNames.Count; $i++) {
    if ($actualSumNames[$i] -cne $expectedSumNames[$i]) { Stop-NativeInstaller 'PACKAGE_CHECKSUM_SET_INVALID' }
    if ($sumMap[$expectedSumNames[$i]] -ne $hashes[$expectedSumNames[$i]]) { Stop-NativeInstaller 'PACKAGE_CHECKSUM_MISMATCH' }
  }
  try {
    $manifest = Get-Content -LiteralPath (Join-Path $package 'com.dual_ai_studio.native_host.json') -Raw -Encoding utf8 | ConvertFrom-Json
    $buildInfo = Get-Content -LiteralPath (Join-Path $package 'build-info.json') -Raw -Encoding utf8 | ConvertFrom-Json
  } catch { Stop-NativeInstaller 'PACKAGE_METADATA_INVALID' }
  if ($manifest.name -cne $script:NativeHostName -or
      $manifest.type -cne 'stdio' -or
      $manifest.path -cne 'dual-ai-studio-native-host.exe' -or
      @($manifest.allowed_origins).Count -ne 1 -or
      $manifest.allowed_origins[0] -cne $script:ExtensionOrigin) { Stop-NativeInstaller 'PACKAGE_MANIFEST_POLICY_REJECTED' }
  if ($buildInfo.nativeHostName -cne $script:NativeHostName -or
      $buildInfo.extensionOrigin -cne $script:ExtensionOrigin -or
      $buildInfo.installState -cne 'NOT_REGISTERED' -or
      $buildInfo.hostExeSha256 -cne $hashes['dual-ai-studio-native-host.exe'] -or
      $buildInfo.nodeVersion -cne '24.24.0') { Stop-NativeInstaller 'PACKAGE_BUILD_INFO_REJECTED' }
  $exeStream = $null
  try {
    $exeStream = [System.IO.File]::OpenRead((Join-Path $package 'dual-ai-studio-native-host.exe'))
    $signature = New-Object byte[] 2
    if ($exeStream.Read($signature, 0, 2) -ne 2 -or $signature[0] -ne 0x4D -or $signature[1] -ne 0x5A) {
      Stop-NativeInstaller 'PACKAGE_EXECUTABLE_FORMAT_INVALID'
    }
  } finally { if ($null -ne $exeStream) { $exeStream.Dispose() } }
  if ($buildInfo.PSObject.Properties.Name -contains 'packageRevision') {
    if ([string]$buildInfo.packageRevision -cnotmatch '^[a-zA-Z0-9._-]{1,48}$') { Stop-NativeInstaller 'PACKAGE_REVISION_INVALID' }
  }
  return [pscustomobject]@{
    PackageDirectory = $package
    FileHashes = $hashes
    PackageDigest = Get-PackageDigest -FileHashes $hashes
    BuildInfo = $buildInfo
  }
}

function Resolve-NativeInstallRoot {
  param([Parameter(Mandatory = $true)][string]$InstallRoot, [string]$PackageDirectory, [switch]$TestMode)
  $root = [System.IO.Path]::GetFullPath($InstallRoot)
  $driveRoot = [System.IO.Path]::GetPathRoot($root)
  if ($root.TrimEnd('\') -eq $driveRoot.TrimEnd('\')) { Stop-NativeInstaller 'INSTALL_PATH_REJECTED' }
  if (-not $TestMode -and $root -cne (Get-DefaultNativeHostInstallRoot)) { Stop-NativeInstaller 'INSTALL_PATH_NOT_ALLOWED' }
  if (-not [string]::IsNullOrWhiteSpace($PackageDirectory)) {
    $package = [System.IO.Path]::GetFullPath($PackageDirectory).TrimEnd('\') + '\'
    if ($root.Equals($package.TrimEnd('\'), [System.StringComparison]::OrdinalIgnoreCase) -or
        $root.StartsWith($package, [System.StringComparison]::OrdinalIgnoreCase) -or
        $package.StartsWith($root.TrimEnd('\') + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) { Stop-NativeInstaller 'INSTALL_PATH_OVERLAPS_PACKAGE' }
  }
  if (Test-Path -LiteralPath $root) {
    $item = Get-Item -LiteralPath $root -Force
    if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { Stop-NativeInstaller 'INSTALL_REPARSE_POINT_REJECTED' }
  }
  return $root
}

function New-NativeOwnerMarker {
  param([string]$InstallRoot, [hashtable]$FileHashes, [string]$PackageDigest)
  $files = @()
  foreach ($name in $script:PackageFiles) { $files += [ordered]@{ name = $name; sha256 = $FileHashes[$name] } }
  return [ordered]@{
    schemaVersion = 1
    nativeHostName = $script:NativeHostName
    extensionOrigin = $script:ExtensionOrigin
    installRoot = $InstallRoot
    installedAtUtc = [DateTime]::UtcNow.ToString('o')
    packageDigest = $PackageDigest
    files = $files
  }
}

function Test-OwnedNativeInstall {
  param([Parameter(Mandatory = $true)][string]$InstallRoot, [string]$ExpectedRecordedRoot = '')
  if (-not (Test-Path -LiteralPath $InstallRoot -PathType Container)) { Stop-NativeInstaller 'OWNED_INSTALL_NOT_FOUND' }
  $rootItem = Get-Item -LiteralPath $InstallRoot -Force
  if (($rootItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { Stop-NativeInstaller 'INSTALL_REPARSE_POINT_REJECTED' }
  $children = @(Get-ChildItem -LiteralPath $InstallRoot -Force)
  if (@($children | Where-Object { $_.PSIsContainer }).Count -gt 0) { Stop-NativeInstaller 'INSTALL_OWNERSHIP_MISMATCH' }
  $expectedNames = @(($script:PackageFiles + $script:MarkerName) | Sort-Object -CaseSensitive)
  $actualNames = @($children | ForEach-Object { $_.Name } | Sort-Object -CaseSensitive)
  if ($actualNames.Count -ne $expectedNames.Count) { Stop-NativeInstaller 'INSTALL_OWNERSHIP_MISMATCH' }
  for ($i = 0; $i -lt $expectedNames.Count; $i++) {
    if ($actualNames[$i] -cne $expectedNames[$i]) { Stop-NativeInstaller 'INSTALL_OWNERSHIP_MISMATCH' }
  }
  foreach ($child in $children) {
    if (($child.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { Stop-NativeInstaller 'INSTALL_REPARSE_POINT_REJECTED' }
  }
  try { $marker = Get-Content -LiteralPath (Join-Path $InstallRoot $script:MarkerName) -Raw -Encoding utf8 | ConvertFrom-Json }
  catch { Stop-NativeInstaller 'INSTALL_OWNERSHIP_MARKER_INVALID' }
  $recordedRoot = if ([string]::IsNullOrWhiteSpace($ExpectedRecordedRoot)) { $InstallRoot } else { $ExpectedRecordedRoot }
  if ($marker.schemaVersion -ne 1 -or
      $marker.nativeHostName -cne $script:NativeHostName -or
      $marker.extensionOrigin -cne $script:ExtensionOrigin -or
      [System.IO.Path]::GetFullPath([string]$marker.installRoot) -cne [System.IO.Path]::GetFullPath($recordedRoot)) {
    Stop-NativeInstaller 'INSTALL_OWNERSHIP_MISMATCH'
  }
  $hashes = Get-PackageFileHashes -PackageDirectory $InstallRoot
  if (@($marker.files).Count -ne $script:PackageFiles.Count) { Stop-NativeInstaller 'INSTALL_OWNERSHIP_MISMATCH' }
  $markerMap = @{}
  foreach ($entry in $marker.files) {
    $entryName = [string]$entry.name
    if ([string]::IsNullOrWhiteSpace($entryName) -or
        $markerMap.ContainsKey($entryName) -or
        -not $hashes.ContainsKey($entryName) -or
        ([string]$entry.sha256) -cnotmatch '^[0-9a-f]{64}$') {
      Stop-NativeInstaller 'INSTALL_OWNERSHIP_MISMATCH'
    }
    $markerMap[$entryName] = [string]$entry.sha256
  }
  foreach ($requiredName in $script:PackageFiles) {
    if (-not $markerMap.ContainsKey($requiredName)) { Stop-NativeInstaller 'INSTALL_OWNERSHIP_MISMATCH' }
    if ($hashes[$requiredName] -ne $markerMap[$requiredName]) { Stop-NativeInstaller 'INSTALL_CONTENT_HASH_MISMATCH' }
  }
  $digest = Get-PackageDigest -FileHashes $hashes
  if ($digest -ne [string]$marker.packageDigest) { Stop-NativeInstaller 'INSTALL_CONTENT_HASH_MISMATCH' }
  return [pscustomobject]@{ Marker = $marker; PackageDigest = $digest; FileHashes = $hashes }
}

function Copy-NativePackageToStage {
  param([string]$PackageDirectory, [string]$StageDirectory, [string]$InstallRoot, $Package)
  New-Item -ItemType Directory -Path $StageDirectory -ErrorAction Stop | Out-Null
  foreach ($name in $script:PackageFiles) {
    Copy-Item -LiteralPath (Join-Path $PackageDirectory $name) -Destination (Join-Path $StageDirectory $name) -ErrorAction Stop
  }
  $marker = New-NativeOwnerMarker -InstallRoot $InstallRoot -FileHashes $Package.FileHashes -PackageDigest $Package.PackageDigest
  $json = $marker | ConvertTo-Json -Depth 6
  [System.IO.File]::WriteAllText((Join-Path $StageDirectory $script:MarkerName), $json, [System.Text.UTF8Encoding]::new($false))
  $null = Test-OwnedNativeInstall -InstallRoot $StageDirectory -ExpectedRecordedRoot $InstallRoot
}

function Install-DualAIStudioNativeHost {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory = $true)][string]$PackageDirectory,
    [string]$InstallRoot = (Get-DefaultNativeHostInstallRoot),
    [string]$RegistryPath = $script:ProductionRegistryPath,
    [switch]$TestMode,
    [scriptblock]$RegistryWriteAction
  )
  if ($null -ne $RegistryWriteAction -and -not $TestMode) { Stop-NativeInstaller 'TEST_HOOK_NOT_ALLOWED' }
  $registrySubPath = ConvertTo-NativeRegistrySubPath -RegistryPath $RegistryPath -TestMode:$TestMode
  $package = Test-NativeHostPackage -PackageDirectory $PackageDirectory
  $root = Resolve-NativeInstallRoot -InstallRoot $InstallRoot -PackageDirectory $package.PackageDirectory -TestMode:$TestMode
  $manifestPath = [System.IO.Path]::GetFullPath((Join-Path $root 'com.dual_ai_studio.native_host.json'))
  $registeredValue = Get-NativeRegistryDefault -SubPath $registrySubPath
  if ($null -ne $registeredValue -and
      -not $registeredValue.Equals($manifestPath, [System.StringComparison]::OrdinalIgnoreCase)) { Stop-NativeInstaller 'FOREIGN_REGISTRATION_CONFLICT' }

  $rootExists = Test-Path -LiteralPath $root -PathType Container
  $currentOwned = $null
  if ($rootExists) { $currentOwned = Test-OwnedNativeInstall -InstallRoot $root }
  if ($null -ne $registeredValue -and -not $rootExists) { Stop-NativeInstaller 'REGISTERED_INSTALL_MISSING' }

  if ($rootExists -and $currentOwned.PackageDigest -eq $package.PackageDigest) {
    if ($null -eq $registeredValue) {
      Set-NativeRegistryDefault -SubPath $registrySubPath -Value $manifestPath -RegistryWriteAction $RegistryWriteAction
      return [pscustomobject]@{ status = 'REGISTERED_REPAIRED'; installRoot = $root; manifestPath = $manifestPath; backupPath = $null }
    }
    return [pscustomobject]@{ status = 'ALREADY_CURRENT'; installRoot = $root; manifestPath = $manifestPath; backupPath = $null }
  }

  $parent = Split-Path -Parent $root
  if (-not (Test-Path -LiteralPath $parent -PathType Container)) { New-Item -ItemType Directory -Path $parent -Force -ErrorAction Stop | Out-Null }
  $id = [Guid]::NewGuid().ToString('N')
  $stage = $root + '.stage.' + $id
  $backup = $null
  $backupMetadata = $null
  $oldRegistryValue = $registeredValue
  $movedOld = $false
  $movedNew = $false
  try {
    Copy-NativePackageToStage -PackageDirectory $package.PackageDirectory -StageDirectory $stage -InstallRoot $root -Package $package
    if ($rootExists) {
      $backup = $root + '.backup.' + $id
      $backupMetadata = $backup + '.rollback.json'
      $metadata = [ordered]@{
        schemaVersion = 1
        state = 'READY'
        installRoot = $root
        backupPath = $backup
        registryPath = $RegistryPath
        previousRegistryValue = $oldRegistryValue
        packageDigest = [string]$currentOwned.Marker.packageDigest
        createdAtUtc = [DateTime]::UtcNow.ToString('o')
      }
      [System.IO.File]::WriteAllText($backupMetadata, ($metadata | ConvertTo-Json -Depth 5), [System.Text.UTF8Encoding]::new($false))
      Move-Item -LiteralPath $root -Destination $backup -ErrorAction Stop
      $movedOld = $true
    }
    Move-Item -LiteralPath $stage -Destination $root -ErrorAction Stop
    $movedNew = $true
    Set-NativeRegistryDefault -SubPath $registrySubPath -Value $manifestPath -RegistryWriteAction $RegistryWriteAction
    $status = if ($movedOld) { 'UPDATED' } else { 'INSTALLED' }
    return [pscustomobject]@{ status = $status; installRoot = $root; manifestPath = $manifestPath; backupPath = $backup }
  } catch {
    try {
      if ($movedNew -and (Test-Path -LiteralPath $root -PathType Container)) {
        $null = Test-OwnedNativeInstall -InstallRoot $root
        Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction Stop
      }
      if ($movedOld -and (Test-Path -LiteralPath $backup -PathType Container)) {
        Move-Item -LiteralPath $backup -Destination $root -ErrorAction Stop
      }
      if ($null -ne $oldRegistryValue) { Set-NativeRegistryDefault -SubPath $registrySubPath -Value $oldRegistryValue }
      else { Remove-NativeRegistryDefault -SubPath $registrySubPath }
      if ($null -ne $backupMetadata -and (Test-Path -LiteralPath $backupMetadata)) {
        Remove-Item -LiteralPath $backupMetadata -Force -ErrorAction SilentlyContinue
      }
    } catch { Stop-NativeInstaller 'INSTALL_ROLLBACK_FAILED' }
    Stop-NativeInstaller 'INSTALL_TRANSACTION_FAILED'
  } finally {
    if (Test-Path -LiteralPath $stage -PathType Container) {
      Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
}

function Uninstall-DualAIStudioNativeHost {
  [CmdletBinding()]
  param(
    [string]$InstallRoot = (Get-DefaultNativeHostInstallRoot),
    [string]$RegistryPath = $script:ProductionRegistryPath,
    [switch]$TestMode
  )
  $registrySubPath = ConvertTo-NativeRegistrySubPath -RegistryPath $RegistryPath -TestMode:$TestMode
  $root = Resolve-NativeInstallRoot -InstallRoot $InstallRoot -TestMode:$TestMode
  $manifestPath = [System.IO.Path]::GetFullPath((Join-Path $root 'com.dual_ai_studio.native_host.json'))
  $registeredValue = Get-NativeRegistryDefault -SubPath $registrySubPath
  $rootExists = Test-Path -LiteralPath $root -PathType Container
  if (-not $rootExists -and $null -eq $registeredValue) { return [pscustomobject]@{ status = 'ALREADY_ABSENT'; installRoot = $root } }
  if ($null -ne $registeredValue -and
      -not $registeredValue.Equals($manifestPath, [System.StringComparison]::OrdinalIgnoreCase)) { Stop-NativeInstaller 'FOREIGN_REGISTRATION_CONFLICT' }
  if (-not $rootExists) { Stop-NativeInstaller 'REGISTERED_INSTALL_MISSING' }
  $null = Test-OwnedNativeInstall -InstallRoot $root
  $hold = $root + '.uninstall.' + [Guid]::NewGuid().ToString('N')
  $moved = $false
  try {
    Move-Item -LiteralPath $root -Destination $hold -ErrorAction Stop
    $moved = $true
    if ($null -ne $registeredValue) { Remove-NativeRegistryDefault -SubPath $registrySubPath }
    Remove-Item -LiteralPath $hold -Recurse -Force -ErrorAction Stop
    return [pscustomobject]@{ status = 'UNINSTALLED'; installRoot = $root }
  } catch {
    try {
      if ($moved -and (Test-Path -LiteralPath $hold -PathType Container) -and -not (Test-Path -LiteralPath $root)) {
        Move-Item -LiteralPath $hold -Destination $root -ErrorAction Stop
      }
      if ($null -ne $registeredValue) { Set-NativeRegistryDefault -SubPath $registrySubPath -Value $registeredValue }
    } catch { Stop-NativeInstaller 'UNINSTALL_ROLLBACK_FAILED' }
    Stop-NativeInstaller 'UNINSTALL_TRANSACTION_FAILED'
  }
}

function Rollback-DualAIStudioNativeHost {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory = $true)][string]$BackupPath,
    [string]$InstallRoot = (Get-DefaultNativeHostInstallRoot),
    [string]$RegistryPath = $script:ProductionRegistryPath,
    [switch]$TestMode,
    [scriptblock]$RegistryWriteAction
  )
  if ($null -ne $RegistryWriteAction -and -not $TestMode) { Stop-NativeInstaller 'TEST_HOOK_NOT_ALLOWED' }
  $registrySubPath = ConvertTo-NativeRegistrySubPath -RegistryPath $RegistryPath -TestMode:$TestMode
  $root = Resolve-NativeInstallRoot -InstallRoot $InstallRoot -TestMode:$TestMode
  $backup = [System.IO.Path]::GetFullPath($BackupPath)
  $expectedParent = Split-Path -Parent $root
  if ((Split-Path -Parent $backup) -cne $expectedParent -or
      -not $backup.StartsWith($root + '.backup.', [System.StringComparison]::OrdinalIgnoreCase)) { Stop-NativeInstaller 'ROLLBACK_BACKUP_PATH_REJECTED' }
  $metadataPath = $backup + '.rollback.json'
  if (-not (Test-Path -LiteralPath $metadataPath -PathType Leaf) -or
      -not (Test-Path -LiteralPath $backup -PathType Container)) { Stop-NativeInstaller 'ROLLBACK_BACKUP_NOT_FOUND' }
  try { $metadata = Get-Content -LiteralPath $metadataPath -Raw -Encoding utf8 | ConvertFrom-Json }
  catch { Stop-NativeInstaller 'ROLLBACK_METADATA_INVALID' }
  if ($metadata.schemaVersion -ne 1 -or $metadata.state -cne 'READY' -or
      [System.IO.Path]::GetFullPath([string]$metadata.installRoot) -cne $root -or
      [System.IO.Path]::GetFullPath([string]$metadata.backupPath) -cne $backup -or
      [string]$metadata.registryPath -cne $RegistryPath) { Stop-NativeInstaller 'ROLLBACK_METADATA_INVALID' }
  $backupOwned = Test-OwnedNativeInstall -InstallRoot $backup -ExpectedRecordedRoot $root
  if ($backupOwned.PackageDigest -ne [string]$metadata.packageDigest) { Stop-NativeInstaller 'ROLLBACK_BACKUP_HASH_MISMATCH' }
  $currentRegistryValue = Get-NativeRegistryDefault -SubPath $registrySubPath
  $currentManifest = [System.IO.Path]::GetFullPath((Join-Path $root 'com.dual_ai_studio.native_host.json'))
  if ($currentRegistryValue -cne $currentManifest) { Stop-NativeInstaller 'ROLLBACK_CURRENT_REGISTRATION_MISMATCH' }
  $null = Test-OwnedNativeInstall -InstallRoot $root
  $hold = $root + '.rollback-current.' + [Guid]::NewGuid().ToString('N')
  $movedCurrent = $false
  $movedBackup = $false
  try {
    Move-Item -LiteralPath $root -Destination $hold -ErrorAction Stop
    $movedCurrent = $true
    Move-Item -LiteralPath $backup -Destination $root -ErrorAction Stop
    $movedBackup = $true
    if ($null -eq $metadata.previousRegistryValue) { Remove-NativeRegistryDefault -SubPath $registrySubPath }
    return [pscustomobject]@{ status = 'ROLLED_BACK'; installRoot = $root; preservedCurrentPath = $hold }
  } catch {
    try {
      if ($movedBackup -and (Test-Path -LiteralPath $root -PathType Container)) { Move-Item -LiteralPath $root -Destination $backup -ErrorAction Stop }
      if ($movedCurrent -and (Test-Path -LiteralPath $hold -PathType Container) -and -not (Test-Path -LiteralPath $root)) {
        Move-Item -LiteralPath $hold -Destination $root -ErrorAction Stop
      }
      Set-NativeRegistryDefault -SubPath $registrySubPath -Value $currentManifest
    } catch { Stop-NativeInstaller 'ROLLBACK_TRANSACTION_RESTORE_FAILED' }
    Stop-NativeInstaller 'ROLLBACK_TRANSACTION_FAILED'
  }
}

Export-ModuleMember -Function Get-DefaultNativeHostInstallRoot, Install-DualAIStudioNativeHost, Uninstall-DualAIStudioNativeHost, Rollback-DualAIStudioNativeHost
) {
      Stop-NativeInstaller 'INSTALL_OWNERSHIP_MISMATCH'
    }
    $markerMap[$entryName] = [string]$entry.sha256
  }
  foreach ($requiredName in $script:PackageFiles) {
    if (-not $markerMap.ContainsKey($requiredName)) { Stop-NativeInstaller 'INSTALL_OWNERSHIP_MISMATCH' }
    if ($hashes[$requiredName] -ne $markerMap[$requiredName]) { Stop-NativeInstaller 'INSTALL_CONTENT_HASH_MISMATCH' }
  }
  $digest = Get-PackageDigest -FileHashes $hashes
  if ($digest -ne [string]$marker.packageDigest) { Stop-NativeInstaller 'INSTALL_CONTENT_HASH_MISMATCH' }
  return [pscustomobject]@{ Marker = $marker; PackageDigest = $digest; FileHashes = $hashes }
}

function Copy-NativePackageToStage {
  param([string]$PackageDirectory, [string]$StageDirectory, [string]$InstallRoot, $Package)
  New-Item -ItemType Directory -Path $StageDirectory -ErrorAction Stop | Out-Null
  foreach ($name in $script:PackageFiles) {
    Copy-Item -LiteralPath (Join-Path $PackageDirectory $name) -Destination (Join-Path $StageDirectory $name) -ErrorAction Stop
  }
  $marker = New-NativeOwnerMarker -InstallRoot $InstallRoot -FileHashes $Package.FileHashes -PackageDigest $Package.PackageDigest
  $json = $marker | ConvertTo-Json -Depth 6
  [System.IO.File]::WriteAllText((Join-Path $StageDirectory $script:MarkerName), $json, [System.Text.UTF8Encoding]::new($false))
  $null = Test-OwnedNativeInstall -InstallRoot $StageDirectory -ExpectedRecordedRoot $InstallRoot
}

function Install-DualAIStudioNativeHost {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory = $true)][string]$PackageDirectory,
    [string]$InstallRoot = (Get-DefaultNativeHostInstallRoot),
    [string]$RegistryPath = $script:ProductionRegistryPath,
    [switch]$TestMode,
    [scriptblock]$RegistryWriteAction
  )
  if ($null -ne $RegistryWriteAction -and -not $TestMode) { Stop-NativeInstaller 'TEST_HOOK_NOT_ALLOWED' }
  $registrySubPath = ConvertTo-NativeRegistrySubPath -RegistryPath $RegistryPath -TestMode:$TestMode
  $package = Test-NativeHostPackage -PackageDirectory $PackageDirectory
  $root = Resolve-NativeInstallRoot -InstallRoot $InstallRoot -PackageDirectory $package.PackageDirectory -TestMode:$TestMode
  $manifestPath = [System.IO.Path]::GetFullPath((Join-Path $root 'com.dual_ai_studio.native_host.json'))
  $registeredValue = Get-NativeRegistryDefault -SubPath $registrySubPath
  if ($null -ne $registeredValue -and
      -not $registeredValue.Equals($manifestPath, [System.StringComparison]::OrdinalIgnoreCase)) { Stop-NativeInstaller 'FOREIGN_REGISTRATION_CONFLICT' }

  $rootExists = Test-Path -LiteralPath $root -PathType Container
  $currentOwned = $null
  if ($rootExists) { $currentOwned = Test-OwnedNativeInstall -InstallRoot $root }
  if ($null -ne $registeredValue -and -not $rootExists) { Stop-NativeInstaller 'REGISTERED_INSTALL_MISSING' }

  if ($rootExists -and $currentOwned.PackageDigest -eq $package.PackageDigest) {
    if ($null -eq $registeredValue) {
      Set-NativeRegistryDefault -SubPath $registrySubPath -Value $manifestPath -RegistryWriteAction $RegistryWriteAction
      return [pscustomobject]@{ status = 'REGISTERED_REPAIRED'; installRoot = $root; manifestPath = $manifestPath; backupPath = $null }
    }
    return [pscustomobject]@{ status = 'ALREADY_CURRENT'; installRoot = $root; manifestPath = $manifestPath; backupPath = $null }
  }

  $parent = Split-Path -Parent $root
  if (-not (Test-Path -LiteralPath $parent -PathType Container)) { New-Item -ItemType Directory -Path $parent -Force -ErrorAction Stop | Out-Null }
  $id = [Guid]::NewGuid().ToString('N')
  $stage = $root + '.stage.' + $id
  $backup = $null
  $backupMetadata = $null
  $oldRegistryValue = $registeredValue
  $movedOld = $false
  $movedNew = $false
  try {
    Copy-NativePackageToStage -PackageDirectory $package.PackageDirectory -StageDirectory $stage -InstallRoot $root -Package $package
    if ($rootExists) {
      $backup = $root + '.backup.' + $id
      $backupMetadata = $backup + '.rollback.json'
      $metadata = [ordered]@{
        schemaVersion = 1
        state = 'READY'
        installRoot = $root
        backupPath = $backup
        registryPath = $RegistryPath
        previousRegistryValue = $oldRegistryValue
        packageDigest = [string]$currentOwned.Marker.packageDigest
        createdAtUtc = [DateTime]::UtcNow.ToString('o')
      }
      [System.IO.File]::WriteAllText($backupMetadata, ($metadata | ConvertTo-Json -Depth 5), [System.Text.UTF8Encoding]::new($false))
      Move-Item -LiteralPath $root -Destination $backup -ErrorAction Stop
      $movedOld = $true
    }
    Move-Item -LiteralPath $stage -Destination $root -ErrorAction Stop
    $movedNew = $true
    Set-NativeRegistryDefault -SubPath $registrySubPath -Value $manifestPath -RegistryWriteAction $RegistryWriteAction
    $status = if ($movedOld) { 'UPDATED' } else { 'INSTALLED' }
    return [pscustomobject]@{ status = $status; installRoot = $root; manifestPath = $manifestPath; backupPath = $backup }
  } catch {
    try {
      if ($movedNew -and (Test-Path -LiteralPath $root -PathType Container)) {
        $null = Test-OwnedNativeInstall -InstallRoot $root
        Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction Stop
      }
      if ($movedOld -and (Test-Path -LiteralPath $backup -PathType Container)) {
        Move-Item -LiteralPath $backup -Destination $root -ErrorAction Stop
      }
      if ($null -ne $oldRegistryValue) { Set-NativeRegistryDefault -SubPath $registrySubPath -Value $oldRegistryValue }
      else { Remove-NativeRegistryDefault -SubPath $registrySubPath }
      if ($null -ne $backupMetadata -and (Test-Path -LiteralPath $backupMetadata)) {
        Remove-Item -LiteralPath $backupMetadata -Force -ErrorAction SilentlyContinue
      }
    } catch { Stop-NativeInstaller 'INSTALL_ROLLBACK_FAILED' }
    Stop-NativeInstaller 'INSTALL_TRANSACTION_FAILED'
  } finally {
    if (Test-Path -LiteralPath $stage -PathType Container) {
      Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
}

function Uninstall-DualAIStudioNativeHost {
  [CmdletBinding()]
  param(
    [string]$InstallRoot = (Get-DefaultNativeHostInstallRoot),
    [string]$RegistryPath = $script:ProductionRegistryPath,
    [switch]$TestMode
  )
  $registrySubPath = ConvertTo-NativeRegistrySubPath -RegistryPath $RegistryPath -TestMode:$TestMode
  $root = Resolve-NativeInstallRoot -InstallRoot $InstallRoot -TestMode:$TestMode
  $manifestPath = [System.IO.Path]::GetFullPath((Join-Path $root 'com.dual_ai_studio.native_host.json'))
  $registeredValue = Get-NativeRegistryDefault -SubPath $registrySubPath
  $rootExists = Test-Path -LiteralPath $root -PathType Container
  if (-not $rootExists -and $null -eq $registeredValue) { return [pscustomobject]@{ status = 'ALREADY_ABSENT'; installRoot = $root } }
  if ($null -ne $registeredValue -and
      -not $registeredValue.Equals($manifestPath, [System.StringComparison]::OrdinalIgnoreCase)) { Stop-NativeInstaller 'FOREIGN_REGISTRATION_CONFLICT' }
  if (-not $rootExists) { Stop-NativeInstaller 'REGISTERED_INSTALL_MISSING' }
  $null = Test-OwnedNativeInstall -InstallRoot $root
  $hold = $root + '.uninstall.' + [Guid]::NewGuid().ToString('N')
  $moved = $false
  try {
    Move-Item -LiteralPath $root -Destination $hold -ErrorAction Stop
    $moved = $true
    if ($null -ne $registeredValue) { Remove-NativeRegistryDefault -SubPath $registrySubPath }
    Remove-Item -LiteralPath $hold -Recurse -Force -ErrorAction Stop
    return [pscustomobject]@{ status = 'UNINSTALLED'; installRoot = $root }
  } catch {
    try {
      if ($moved -and (Test-Path -LiteralPath $hold -PathType Container) -and -not (Test-Path -LiteralPath $root)) {
        Move-Item -LiteralPath $hold -Destination $root -ErrorAction Stop
      }
      if ($null -ne $registeredValue) { Set-NativeRegistryDefault -SubPath $registrySubPath -Value $registeredValue }
    } catch { Stop-NativeInstaller 'UNINSTALL_ROLLBACK_FAILED' }
    Stop-NativeInstaller 'UNINSTALL_TRANSACTION_FAILED'
  }
}

function Rollback-DualAIStudioNativeHost {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory = $true)][string]$BackupPath,
    [string]$InstallRoot = (Get-DefaultNativeHostInstallRoot),
    [string]$RegistryPath = $script:ProductionRegistryPath,
    [switch]$TestMode,
    [scriptblock]$RegistryWriteAction
  )
  if ($null -ne $RegistryWriteAction -and -not $TestMode) { Stop-NativeInstaller 'TEST_HOOK_NOT_ALLOWED' }
  $registrySubPath = ConvertTo-NativeRegistrySubPath -RegistryPath $RegistryPath -TestMode:$TestMode
  $root = Resolve-NativeInstallRoot -InstallRoot $InstallRoot -TestMode:$TestMode
  $backup = [System.IO.Path]::GetFullPath($BackupPath)
  $expectedParent = Split-Path -Parent $root
  if ((Split-Path -Parent $backup) -cne $expectedParent -or
      -not $backup.StartsWith($root + '.backup.', [System.StringComparison]::OrdinalIgnoreCase)) { Stop-NativeInstaller 'ROLLBACK_BACKUP_PATH_REJECTED' }
  $metadataPath = $backup + '.rollback.json'
  if (-not (Test-Path -LiteralPath $metadataPath -PathType Leaf) -or
      -not (Test-Path -LiteralPath $backup -PathType Container)) { Stop-NativeInstaller 'ROLLBACK_BACKUP_NOT_FOUND' }
  try { $metadata = Get-Content -LiteralPath $metadataPath -Raw -Encoding utf8 | ConvertFrom-Json }
  catch { Stop-NativeInstaller 'ROLLBACK_METADATA_INVALID' }
  if ($metadata.schemaVersion -ne 1 -or $metadata.state -cne 'READY' -or
      [System.IO.Path]::GetFullPath([string]$metadata.installRoot) -cne $root -or
      [System.IO.Path]::GetFullPath([string]$metadata.backupPath) -cne $backup -or
      [string]$metadata.registryPath -cne $RegistryPath) { Stop-NativeInstaller 'ROLLBACK_METADATA_INVALID' }
  $backupOwned = Test-OwnedNativeInstall -InstallRoot $backup -ExpectedRecordedRoot $root
  if ($backupOwned.PackageDigest -ne [string]$metadata.packageDigest) { Stop-NativeInstaller 'ROLLBACK_BACKUP_HASH_MISMATCH' }
  $currentRegistryValue = Get-NativeRegistryDefault -SubPath $registrySubPath
  $currentManifest = [System.IO.Path]::GetFullPath((Join-Path $root 'com.dual_ai_studio.native_host.json'))
  if ($currentRegistryValue -cne $currentManifest) { Stop-NativeInstaller 'ROLLBACK_CURRENT_REGISTRATION_MISMATCH' }
  $null = Test-OwnedNativeInstall -InstallRoot $root
  $hold = $root + '.rollback-current.' + [Guid]::NewGuid().ToString('N')
  $movedCurrent = $false
  $movedBackup = $false
  try {
    Move-Item -LiteralPath $root -Destination $hold -ErrorAction Stop
    $movedCurrent = $true
    Move-Item -LiteralPath $backup -Destination $root -ErrorAction Stop
    $movedBackup = $true
    if ($null -eq $metadata.previousRegistryValue) { Remove-NativeRegistryDefault -SubPath $registrySubPath }
    return [pscustomobject]@{ status = 'ROLLED_BACK'; installRoot = $root; preservedCurrentPath = $hold }
  } catch {
    try {
      if ($movedBackup -and (Test-Path -LiteralPath $root -PathType Container)) { Move-Item -LiteralPath $root -Destination $backup -ErrorAction Stop }
      if ($movedCurrent -and (Test-Path -LiteralPath $hold -PathType Container) -and -not (Test-Path -LiteralPath $root)) {
        Move-Item -LiteralPath $hold -Destination $root -ErrorAction Stop
      }
      Set-NativeRegistryDefault -SubPath $registrySubPath -Value $currentManifest
    } catch { Stop-NativeInstaller 'ROLLBACK_TRANSACTION_RESTORE_FAILED' }
    Stop-NativeInstaller 'ROLLBACK_TRANSACTION_FAILED'
  }
}

Export-ModuleMember -Function Get-DefaultNativeHostInstallRoot, Install-DualAIStudioNativeHost, Uninstall-DualAIStudioNativeHost, Rollback-DualAIStudioNativeHost
) {
      Stop-NativeInstaller 'INSTALL_OWNERSHIP_MISMATCH'
    }
    $markerMap[$entryName] = [string]$entry.sha256
  }
  foreach ($requiredName in $script:PackageFiles) {
    if (-not $markerMap.ContainsKey($requiredName)) { Stop-NativeInstaller 'INSTALL_OWNERSHIP_MISMATCH' }
    if ($hashes[$requiredName] -ne $markerMap[$requiredName]) { Stop-NativeInstaller 'INSTALL_CONTENT_HASH_MISMATCH' }
  }
  $digest = Get-PackageDigest -FileHashes $hashes
  if ($digest -ne [string]$marker.packageDigest) { Stop-NativeInstaller 'INSTALL_CONTENT_HASH_MISMATCH' }
  return [pscustomobject]@{ Marker = $marker; PackageDigest = $digest; FileHashes = $hashes }
}

function Copy-NativePackageToStage {
  param([string]$PackageDirectory, [string]$StageDirectory, [string]$InstallRoot, $Package)
  New-Item -ItemType Directory -Path $StageDirectory -ErrorAction Stop | Out-Null
  foreach ($name in $script:PackageFiles) {
    Copy-Item -LiteralPath (Join-Path $PackageDirectory $name) -Destination (Join-Path $StageDirectory $name) -ErrorAction Stop
  }
  $marker = New-NativeOwnerMarker -InstallRoot $InstallRoot -FileHashes $Package.FileHashes -PackageDigest $Package.PackageDigest
  $json = $marker | ConvertTo-Json -Depth 6
  [System.IO.File]::WriteAllText((Join-Path $StageDirectory $script:MarkerName), $json, [System.Text.UTF8Encoding]::new($false))
  $null = Test-OwnedNativeInstall -InstallRoot $StageDirectory -ExpectedRecordedRoot $InstallRoot
}

function Install-DualAIStudioNativeHost {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory = $true)][string]$PackageDirectory,
    [string]$InstallRoot = (Get-DefaultNativeHostInstallRoot),
    [string]$RegistryPath = $script:ProductionRegistryPath,
    [switch]$TestMode,
    [scriptblock]$RegistryWriteAction
  )
  if ($null -ne $RegistryWriteAction -and -not $TestMode) { Stop-NativeInstaller 'TEST_HOOK_NOT_ALLOWED' }
  $registrySubPath = ConvertTo-NativeRegistrySubPath -RegistryPath $RegistryPath -TestMode:$TestMode
  $package = Test-NativeHostPackage -PackageDirectory $PackageDirectory
  $root = Resolve-NativeInstallRoot -InstallRoot $InstallRoot -PackageDirectory $package.PackageDirectory -TestMode:$TestMode
  $manifestPath = [System.IO.Path]::GetFullPath((Join-Path $root 'com.dual_ai_studio.native_host.json'))
  $registeredValue = Get-NativeRegistryDefault -SubPath $registrySubPath
  if ($null -ne $registeredValue -and
      -not $registeredValue.Equals($manifestPath, [System.StringComparison]::OrdinalIgnoreCase)) { Stop-NativeInstaller 'FOREIGN_REGISTRATION_CONFLICT' }

  $rootExists = Test-Path -LiteralPath $root -PathType Container
  $currentOwned = $null
  if ($rootExists) { $currentOwned = Test-OwnedNativeInstall -InstallRoot $root }
  if ($null -ne $registeredValue -and -not $rootExists) { Stop-NativeInstaller 'REGISTERED_INSTALL_MISSING' }

  if ($rootExists -and $currentOwned.PackageDigest -eq $package.PackageDigest) {
    if ($null -eq $registeredValue) {
      Set-NativeRegistryDefault -SubPath $registrySubPath -Value $manifestPath -RegistryWriteAction $RegistryWriteAction
      return [pscustomobject]@{ status = 'REGISTERED_REPAIRED'; installRoot = $root; manifestPath = $manifestPath; backupPath = $null }
    }
    return [pscustomobject]@{ status = 'ALREADY_CURRENT'; installRoot = $root; manifestPath = $manifestPath; backupPath = $null }
  }

  $parent = Split-Path -Parent $root
  if (-not (Test-Path -LiteralPath $parent -PathType Container)) { New-Item -ItemType Directory -Path $parent -Force -ErrorAction Stop | Out-Null }
  $id = [Guid]::NewGuid().ToString('N')
  $stage = $root + '.stage.' + $id
  $backup = $null
  $backupMetadata = $null
  $oldRegistryValue = $registeredValue
  $movedOld = $false
  $movedNew = $false
  try {
    Copy-NativePackageToStage -PackageDirectory $package.PackageDirectory -StageDirectory $stage -InstallRoot $root -Package $package
    if ($rootExists) {
      $backup = $root + '.backup.' + $id
      $backupMetadata = $backup + '.rollback.json'
      $metadata = [ordered]@{
        schemaVersion = 1
        state = 'READY'
        installRoot = $root
        backupPath = $backup
        registryPath = $RegistryPath
        previousRegistryValue = $oldRegistryValue
        packageDigest = [string]$currentOwned.Marker.packageDigest
        createdAtUtc = [DateTime]::UtcNow.ToString('o')
      }
      [System.IO.File]::WriteAllText($backupMetadata, ($metadata | ConvertTo-Json -Depth 5), [System.Text.UTF8Encoding]::new($false))
      Move-Item -LiteralPath $root -Destination $backup -ErrorAction Stop
      $movedOld = $true
    }
    Move-Item -LiteralPath $stage -Destination $root -ErrorAction Stop
    $movedNew = $true
    Set-NativeRegistryDefault -SubPath $registrySubPath -Value $manifestPath -RegistryWriteAction $RegistryWriteAction
    $status = if ($movedOld) { 'UPDATED' } else { 'INSTALLED' }
    return [pscustomobject]@{ status = $status; installRoot = $root; manifestPath = $manifestPath; backupPath = $backup }
  } catch {
    try {
      if ($movedNew -and (Test-Path -LiteralPath $root -PathType Container)) {
        $null = Test-OwnedNativeInstall -InstallRoot $root
        Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction Stop
      }
      if ($movedOld -and (Test-Path -LiteralPath $backup -PathType Container)) {
        Move-Item -LiteralPath $backup -Destination $root -ErrorAction Stop
      }
      if ($null -ne $oldRegistryValue) { Set-NativeRegistryDefault -SubPath $registrySubPath -Value $oldRegistryValue }
      else { Remove-NativeRegistryDefault -SubPath $registrySubPath }
      if ($null -ne $backupMetadata -and (Test-Path -LiteralPath $backupMetadata)) {
        Remove-Item -LiteralPath $backupMetadata -Force -ErrorAction SilentlyContinue
      }
    } catch { Stop-NativeInstaller 'INSTALL_ROLLBACK_FAILED' }
    Stop-NativeInstaller 'INSTALL_TRANSACTION_FAILED'
  } finally {
    if (Test-Path -LiteralPath $stage -PathType Container) {
      Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
}

function Uninstall-DualAIStudioNativeHost {
  [CmdletBinding()]
  param(
    [string]$InstallRoot = (Get-DefaultNativeHostInstallRoot),
    [string]$RegistryPath = $script:ProductionRegistryPath,
    [switch]$TestMode
  )
  $registrySubPath = ConvertTo-NativeRegistrySubPath -RegistryPath $RegistryPath -TestMode:$TestMode
  $root = Resolve-NativeInstallRoot -InstallRoot $InstallRoot -TestMode:$TestMode
  $manifestPath = [System.IO.Path]::GetFullPath((Join-Path $root 'com.dual_ai_studio.native_host.json'))
  $registeredValue = Get-NativeRegistryDefault -SubPath $registrySubPath
  $rootExists = Test-Path -LiteralPath $root -PathType Container
  if (-not $rootExists -and $null -eq $registeredValue) { return [pscustomobject]@{ status = 'ALREADY_ABSENT'; installRoot = $root } }
  if ($null -ne $registeredValue -and
      -not $registeredValue.Equals($manifestPath, [System.StringComparison]::OrdinalIgnoreCase)) { Stop-NativeInstaller 'FOREIGN_REGISTRATION_CONFLICT' }
  if (-not $rootExists) { Stop-NativeInstaller 'REGISTERED_INSTALL_MISSING' }
  $null = Test-OwnedNativeInstall -InstallRoot $root
  $hold = $root + '.uninstall.' + [Guid]::NewGuid().ToString('N')
  $moved = $false
  try {
    Move-Item -LiteralPath $root -Destination $hold -ErrorAction Stop
    $moved = $true
    if ($null -ne $registeredValue) { Remove-NativeRegistryDefault -SubPath $registrySubPath }
    Remove-Item -LiteralPath $hold -Recurse -Force -ErrorAction Stop
    return [pscustomobject]@{ status = 'UNINSTALLED'; installRoot = $root }
  } catch {
    try {
      if ($moved -and (Test-Path -LiteralPath $hold -PathType Container) -and -not (Test-Path -LiteralPath $root)) {
        Move-Item -LiteralPath $hold -Destination $root -ErrorAction Stop
      }
      if ($null -ne $registeredValue) { Set-NativeRegistryDefault -SubPath $registrySubPath -Value $registeredValue }
    } catch { Stop-NativeInstaller 'UNINSTALL_ROLLBACK_FAILED' }
    Stop-NativeInstaller 'UNINSTALL_TRANSACTION_FAILED'
  }
}

function Rollback-DualAIStudioNativeHost {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory = $true)][string]$BackupPath,
    [string]$InstallRoot = (Get-DefaultNativeHostInstallRoot),
    [string]$RegistryPath = $script:ProductionRegistryPath,
    [switch]$TestMode,
    [scriptblock]$RegistryWriteAction
  )
  if ($null -ne $RegistryWriteAction -and -not $TestMode) { Stop-NativeInstaller 'TEST_HOOK_NOT_ALLOWED' }
  $registrySubPath = ConvertTo-NativeRegistrySubPath -RegistryPath $RegistryPath -TestMode:$TestMode
  $root = Resolve-NativeInstallRoot -InstallRoot $InstallRoot -TestMode:$TestMode
  $backup = [System.IO.Path]::GetFullPath($BackupPath)
  $expectedParent = Split-Path -Parent $root
  if ((Split-Path -Parent $backup) -cne $expectedParent -or
      -not $backup.StartsWith($root + '.backup.', [System.StringComparison]::OrdinalIgnoreCase)) { Stop-NativeInstaller 'ROLLBACK_BACKUP_PATH_REJECTED' }
  $metadataPath = $backup + '.rollback.json'
  if (-not (Test-Path -LiteralPath $metadataPath -PathType Leaf) -or
      -not (Test-Path -LiteralPath $backup -PathType Container)) { Stop-NativeInstaller 'ROLLBACK_BACKUP_NOT_FOUND' }
  try { $metadata = Get-Content -LiteralPath $metadataPath -Raw -Encoding utf8 | ConvertFrom-Json }
  catch { Stop-NativeInstaller 'ROLLBACK_METADATA_INVALID' }
  if ($metadata.schemaVersion -ne 1 -or $metadata.state -cne 'READY' -or
      [System.IO.Path]::GetFullPath([string]$metadata.installRoot) -cne $root -or
      [System.IO.Path]::GetFullPath([string]$metadata.backupPath) -cne $backup -or
      [string]$metadata.registryPath -cne $RegistryPath) { Stop-NativeInstaller 'ROLLBACK_METADATA_INVALID' }
  $backupOwned = Test-OwnedNativeInstall -InstallRoot $backup -ExpectedRecordedRoot $root
  if ($backupOwned.PackageDigest -ne [string]$metadata.packageDigest) { Stop-NativeInstaller 'ROLLBACK_BACKUP_HASH_MISMATCH' }
  $currentRegistryValue = Get-NativeRegistryDefault -SubPath $registrySubPath
  $currentManifest = [System.IO.Path]::GetFullPath((Join-Path $root 'com.dual_ai_studio.native_host.json'))
  if ($currentRegistryValue -cne $currentManifest) { Stop-NativeInstaller 'ROLLBACK_CURRENT_REGISTRATION_MISMATCH' }
  $null = Test-OwnedNativeInstall -InstallRoot $root
  $hold = $root + '.rollback-current.' + [Guid]::NewGuid().ToString('N')
  $movedCurrent = $false
  $movedBackup = $false
  try {
    Move-Item -LiteralPath $root -Destination $hold -ErrorAction Stop
    $movedCurrent = $true
    Move-Item -LiteralPath $backup -Destination $root -ErrorAction Stop
    $movedBackup = $true
    if ($null -eq $metadata.previousRegistryValue) { Remove-NativeRegistryDefault -SubPath $registrySubPath }
    return [pscustomobject]@{ status = 'ROLLED_BACK'; installRoot = $root; preservedCurrentPath = $hold }
  } catch {
    try {
      if ($movedBackup -and (Test-Path -LiteralPath $root -PathType Container)) { Move-Item -LiteralPath $root -Destination $backup -ErrorAction Stop }
      if ($movedCurrent -and (Test-Path -LiteralPath $hold -PathType Container) -and -not (Test-Path -LiteralPath $root)) {
        Move-Item -LiteralPath $hold -Destination $root -ErrorAction Stop
      }
      Set-NativeRegistryDefault -SubPath $registrySubPath -Value $currentManifest
    } catch { Stop-NativeInstaller 'ROLLBACK_TRANSACTION_RESTORE_FAILED' }
    Stop-NativeInstaller 'ROLLBACK_TRANSACTION_FAILED'
  }
}

Export-ModuleMember -Function Get-DefaultNativeHostInstallRoot, Install-DualAIStudioNativeHost, Uninstall-DualAIStudioNativeHost, Rollback-DualAIStudioNativeHost
) {
      Stop-NativeInstaller 'INSTALL_OWNERSHIP_MISMATCH'
    }
    $markerMap[$entryName] = [string]$entry.sha256
  }
  foreach ($requiredName in $script:PackageFiles) {
    if (-not $markerMap.ContainsKey($requiredName)) { Stop-NativeInstaller 'INSTALL_OWNERSHIP_MISMATCH' }
    if ($hashes[$requiredName] -ne $markerMap[$requiredName]) { Stop-NativeInstaller 'INSTALL_CONTENT_HASH_MISMATCH' }
  }
  $digest = Get-PackageDigest -FileHashes $hashes
  if ($digest -ne [string]$marker.packageDigest) { Stop-NativeInstaller 'INSTALL_CONTENT_HASH_MISMATCH' }
  return [pscustomobject]@{ Marker = $marker; PackageDigest = $digest; FileHashes = $hashes }
}

function Copy-NativePackageToStage {
  param([string]$PackageDirectory, [string]$StageDirectory, [string]$InstallRoot, $Package)
  New-Item -ItemType Directory -Path $StageDirectory -ErrorAction Stop | Out-Null
  foreach ($name in $script:PackageFiles) {
    Copy-Item -LiteralPath (Join-Path $PackageDirectory $name) -Destination (Join-Path $StageDirectory $name) -ErrorAction Stop
  }
  $marker = New-NativeOwnerMarker -InstallRoot $InstallRoot -FileHashes $Package.FileHashes -PackageDigest $Package.PackageDigest
  $json = $marker | ConvertTo-Json -Depth 6
  [System.IO.File]::WriteAllText((Join-Path $StageDirectory $script:MarkerName), $json, [System.Text.UTF8Encoding]::new($false))
  $null = Test-OwnedNativeInstall -InstallRoot $StageDirectory -ExpectedRecordedRoot $InstallRoot
}

function Install-DualAIStudioNativeHost {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory = $true)][string]$PackageDirectory,
    [string]$InstallRoot = (Get-DefaultNativeHostInstallRoot),
    [string]$RegistryPath = $script:ProductionRegistryPath,
    [switch]$TestMode,
    [scriptblock]$RegistryWriteAction
  )
  if ($null -ne $RegistryWriteAction -and -not $TestMode) { Stop-NativeInstaller 'TEST_HOOK_NOT_ALLOWED' }
  $registrySubPath = ConvertTo-NativeRegistrySubPath -RegistryPath $RegistryPath -TestMode:$TestMode
  $package = Test-NativeHostPackage -PackageDirectory $PackageDirectory
  $root = Resolve-NativeInstallRoot -InstallRoot $InstallRoot -PackageDirectory $package.PackageDirectory -TestMode:$TestMode
  $manifestPath = [System.IO.Path]::GetFullPath((Join-Path $root 'com.dual_ai_studio.native_host.json'))
  $registeredValue = Get-NativeRegistryDefault -SubPath $registrySubPath
  if ($null -ne $registeredValue -and
      -not $registeredValue.Equals($manifestPath, [System.StringComparison]::OrdinalIgnoreCase)) { Stop-NativeInstaller 'FOREIGN_REGISTRATION_CONFLICT' }

  $rootExists = Test-Path -LiteralPath $root -PathType Container
  $currentOwned = $null
  if ($rootExists) { $currentOwned = Test-OwnedNativeInstall -InstallRoot $root }
  if ($null -ne $registeredValue -and -not $rootExists) { Stop-NativeInstaller 'REGISTERED_INSTALL_MISSING' }

  if ($rootExists -and $currentOwned.PackageDigest -eq $package.PackageDigest) {
    if ($null -eq $registeredValue) {
      Set-NativeRegistryDefault -SubPath $registrySubPath -Value $manifestPath -RegistryWriteAction $RegistryWriteAction
      return [pscustomobject]@{ status = 'REGISTERED_REPAIRED'; installRoot = $root; manifestPath = $manifestPath; backupPath = $null }
    }
    return [pscustomobject]@{ status = 'ALREADY_CURRENT'; installRoot = $root; manifestPath = $manifestPath; backupPath = $null }
  }

  $parent = Split-Path -Parent $root
  if (-not (Test-Path -LiteralPath $parent -PathType Container)) { New-Item -ItemType Directory -Path $parent -Force -ErrorAction Stop | Out-Null }
  $id = [Guid]::NewGuid().ToString('N')
  $stage = $root + '.stage.' + $id
  $backup = $null
  $backupMetadata = $null
  $oldRegistryValue = $registeredValue
  $movedOld = $false
  $movedNew = $false
  try {
    Copy-NativePackageToStage -PackageDirectory $package.PackageDirectory -StageDirectory $stage -InstallRoot $root -Package $package
    if ($rootExists) {
      $backup = $root + '.backup.' + $id
      $backupMetadata = $backup + '.rollback.json'
      $metadata = [ordered]@{
        schemaVersion = 1
        state = 'READY'
        installRoot = $root
        backupPath = $backup
        registryPath = $RegistryPath
        previousRegistryValue = $oldRegistryValue
        packageDigest = [string]$currentOwned.Marker.packageDigest
        createdAtUtc = [DateTime]::UtcNow.ToString('o')
      }
      [System.IO.File]::WriteAllText($backupMetadata, ($metadata | ConvertTo-Json -Depth 5), [System.Text.UTF8Encoding]::new($false))
      Move-Item -LiteralPath $root -Destination $backup -ErrorAction Stop
      $movedOld = $true
    }
    Move-Item -LiteralPath $stage -Destination $root -ErrorAction Stop
    $movedNew = $true
    Set-NativeRegistryDefault -SubPath $registrySubPath -Value $manifestPath -RegistryWriteAction $RegistryWriteAction
    $status = if ($movedOld) { 'UPDATED' } else { 'INSTALLED' }
    return [pscustomobject]@{ status = $status; installRoot = $root; manifestPath = $manifestPath; backupPath = $backup }
  } catch {
    try {
      if ($movedNew -and (Test-Path -LiteralPath $root -PathType Container)) {
        $null = Test-OwnedNativeInstall -InstallRoot $root
        Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction Stop
      }
      if ($movedOld -and (Test-Path -LiteralPath $backup -PathType Container)) {
        Move-Item -LiteralPath $backup -Destination $root -ErrorAction Stop
      }
      if ($null -ne $oldRegistryValue) { Set-NativeRegistryDefault -SubPath $registrySubPath -Value $oldRegistryValue }
      else { Remove-NativeRegistryDefault -SubPath $registrySubPath }
      if ($null -ne $backupMetadata -and (Test-Path -LiteralPath $backupMetadata)) {
        Remove-Item -LiteralPath $backupMetadata -Force -ErrorAction SilentlyContinue
      }
    } catch { Stop-NativeInstaller 'INSTALL_ROLLBACK_FAILED' }
    Stop-NativeInstaller 'INSTALL_TRANSACTION_FAILED'
  } finally {
    if (Test-Path -LiteralPath $stage -PathType Container) {
      Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
}

function Uninstall-DualAIStudioNativeHost {
  [CmdletBinding()]
  param(
    [string]$InstallRoot = (Get-DefaultNativeHostInstallRoot),
    [string]$RegistryPath = $script:ProductionRegistryPath,
    [switch]$TestMode
  )
  $registrySubPath = ConvertTo-NativeRegistrySubPath -RegistryPath $RegistryPath -TestMode:$TestMode
  $root = Resolve-NativeInstallRoot -InstallRoot $InstallRoot -TestMode:$TestMode
  $manifestPath = [System.IO.Path]::GetFullPath((Join-Path $root 'com.dual_ai_studio.native_host.json'))
  $registeredValue = Get-NativeRegistryDefault -SubPath $registrySubPath
  $rootExists = Test-Path -LiteralPath $root -PathType Container
  if (-not $rootExists -and $null -eq $registeredValue) { return [pscustomobject]@{ status = 'ALREADY_ABSENT'; installRoot = $root } }
  if ($null -ne $registeredValue -and
      -not $registeredValue.Equals($manifestPath, [System.StringComparison]::OrdinalIgnoreCase)) { Stop-NativeInstaller 'FOREIGN_REGISTRATION_CONFLICT' }
  if (-not $rootExists) { Stop-NativeInstaller 'REGISTERED_INSTALL_MISSING' }
  $null = Test-OwnedNativeInstall -InstallRoot $root
  $hold = $root + '.uninstall.' + [Guid]::NewGuid().ToString('N')
  $moved = $false
  try {
    Move-Item -LiteralPath $root -Destination $hold -ErrorAction Stop
    $moved = $true
    if ($null -ne $registeredValue) { Remove-NativeRegistryDefault -SubPath $registrySubPath }
    Remove-Item -LiteralPath $hold -Recurse -Force -ErrorAction Stop
    return [pscustomobject]@{ status = 'UNINSTALLED'; installRoot = $root }
  } catch {
    try {
      if ($moved -and (Test-Path -LiteralPath $hold -PathType Container) -and -not (Test-Path -LiteralPath $root)) {
        Move-Item -LiteralPath $hold -Destination $root -ErrorAction Stop
      }
      if ($null -ne $registeredValue) { Set-NativeRegistryDefault -SubPath $registrySubPath -Value $registeredValue }
    } catch { Stop-NativeInstaller 'UNINSTALL_ROLLBACK_FAILED' }
    Stop-NativeInstaller 'UNINSTALL_TRANSACTION_FAILED'
  }
}

function Rollback-DualAIStudioNativeHost {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory = $true)][string]$BackupPath,
    [string]$InstallRoot = (Get-DefaultNativeHostInstallRoot),
    [string]$RegistryPath = $script:ProductionRegistryPath,
    [switch]$TestMode,
    [scriptblock]$RegistryWriteAction
  )
  if ($null -ne $RegistryWriteAction -and -not $TestMode) { Stop-NativeInstaller 'TEST_HOOK_NOT_ALLOWED' }
  $registrySubPath = ConvertTo-NativeRegistrySubPath -RegistryPath $RegistryPath -TestMode:$TestMode
  $root = Resolve-NativeInstallRoot -InstallRoot $InstallRoot -TestMode:$TestMode
  $backup = [System.IO.Path]::GetFullPath($BackupPath)
  $expectedParent = Split-Path -Parent $root
  if ((Split-Path -Parent $backup) -cne $expectedParent -or
      -not $backup.StartsWith($root + '.backup.', [System.StringComparison]::OrdinalIgnoreCase)) { Stop-NativeInstaller 'ROLLBACK_BACKUP_PATH_REJECTED' }
  $metadataPath = $backup + '.rollback.json'
  if (-not (Test-Path -LiteralPath $metadataPath -PathType Leaf) -or
      -not (Test-Path -LiteralPath $backup -PathType Container)) { Stop-NativeInstaller 'ROLLBACK_BACKUP_NOT_FOUND' }
  try { $metadata = Get-Content -LiteralPath $metadataPath -Raw -Encoding utf8 | ConvertFrom-Json }
  catch { Stop-NativeInstaller 'ROLLBACK_METADATA_INVALID' }
  if ($metadata.schemaVersion -ne 1 -or $metadata.state -cne 'READY' -or
      [System.IO.Path]::GetFullPath([string]$metadata.installRoot) -cne $root -or
      [System.IO.Path]::GetFullPath([string]$metadata.backupPath) -cne $backup -or
      [string]$metadata.registryPath -cne $RegistryPath) { Stop-NativeInstaller 'ROLLBACK_METADATA_INVALID' }
  $backupOwned = Test-OwnedNativeInstall -InstallRoot $backup -ExpectedRecordedRoot $root
  if ($backupOwned.PackageDigest -ne [string]$metadata.packageDigest) { Stop-NativeInstaller 'ROLLBACK_BACKUP_HASH_MISMATCH' }
  $currentRegistryValue = Get-NativeRegistryDefault -SubPath $registrySubPath
  $currentManifest = [System.IO.Path]::GetFullPath((Join-Path $root 'com.dual_ai_studio.native_host.json'))
  if ($currentRegistryValue -cne $currentManifest) { Stop-NativeInstaller 'ROLLBACK_CURRENT_REGISTRATION_MISMATCH' }
  $null = Test-OwnedNativeInstall -InstallRoot $root
  $hold = $root + '.rollback-current.' + [Guid]::NewGuid().ToString('N')
  $movedCurrent = $false
  $movedBackup = $false
  try {
    Move-Item -LiteralPath $root -Destination $hold -ErrorAction Stop
    $movedCurrent = $true
    Move-Item -LiteralPath $backup -Destination $root -ErrorAction Stop
    $movedBackup = $true
    if ($null -eq $metadata.previousRegistryValue) { Remove-NativeRegistryDefault -SubPath $registrySubPath }
    return [pscustomobject]@{ status = 'ROLLED_BACK'; installRoot = $root; preservedCurrentPath = $hold }
  } catch {
    try {
      if ($movedBackup -and (Test-Path -LiteralPath $root -PathType Container)) { Move-Item -LiteralPath $root -Destination $backup -ErrorAction Stop }
      if ($movedCurrent -and (Test-Path -LiteralPath $hold -PathType Container) -and -not (Test-Path -LiteralPath $root)) {
        Move-Item -LiteralPath $hold -Destination $root -ErrorAction Stop
      }
      Set-NativeRegistryDefault -SubPath $registrySubPath -Value $currentManifest
    } catch { Stop-NativeInstaller 'ROLLBACK_TRANSACTION_RESTORE_FAILED' }
    Stop-NativeInstaller 'ROLLBACK_TRANSACTION_FAILED'
  }
}

Export-ModuleMember -Function Get-DefaultNativeHostInstallRoot, Install-DualAIStudioNativeHost, Uninstall-DualAIStudioNativeHost, Rollback-DualAIStudioNativeHost
