param(
  [Parameter(Mandatory = $true)][string]$PackageDirectory
)
$ErrorActionPreference = 'Stop'
$modulePath = Join-Path $PSScriptRoot '..\native-host-installer.psm1'
Import-Module $modulePath -Force

function Assert-True {
  param([bool]$Condition, [string]$Message)
  if (-not $Condition) { throw ('ASSERTION_FAILED: ' + $Message) }
}
function Assert-ThrowsCode {
  param([scriptblock]$Action, [string]$ExpectedCode)
  $caught = $false
  try { & $Action }
  catch {
    $caught = $true
    if ($_.Exception.Message -notmatch [regex]::Escape($ExpectedCode)) {
      throw ('ASSERTION_WRONG_ERROR: expected=' + $ExpectedCode + '; actual=' + $_.Exception.Message)
    }
  }
  if (-not $caught) { throw ('ASSERTION_DID_NOT_THROW: ' + $ExpectedCode) }
}
function Set-TestDefaultValue {
  param([string]$RegistryPath, [string]$Value)
  $subPath = $RegistryPath.Substring(6)
  $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($subPath)
  try { $key.SetValue('', $Value, [Microsoft.Win32.RegistryValueKind]::String); $key.Flush() }
  finally { $key.Dispose() }
}
function Get-TestDefaultValue {
  param([string]$RegistryPath)
  $subPath = $RegistryPath.Substring(6)
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($subPath, $false)
  if ($null -eq $key) { return $null }
  try { return [string]$key.GetValue('', $null) }
  finally { $key.Dispose() }
}
function New-TestPackage {
  param([string]$Source, [string]$Destination, [string]$Revision)
  New-Item -ItemType Directory -Path $Destination -Force | Out-Null
  $names = @(
    'dual-ai-studio-native-host.exe',
    'com.dual_ai_studio.native_host.json',
    'build-info.json',
    'native-host-installer.psm1',
    'install-native-host.ps1',
    'uninstall-native-host.ps1',
    'rollback-native-host.ps1'
  )
  foreach ($name in $names) {
    Copy-Item -LiteralPath (Join-Path $Source $name) -Destination (Join-Path $Destination $name)
  }
  $infoPath = Join-Path $Destination 'build-info.json'
  $info = Get-Content -LiteralPath $infoPath -Raw -Encoding utf8 | ConvertFrom-Json
  $info | Add-Member -NotePropertyName packageRevision -NotePropertyValue $Revision -Force
  [System.IO.File]::WriteAllText($infoPath, ($info | ConvertTo-Json -Depth 5), [System.Text.UTF8Encoding]::new($false))
  $sumFiles = @($names)
  $lines = @()
  foreach ($name in $sumFiles) {
    $hash = (Get-FileHash -LiteralPath (Join-Path $Destination $name) -Algorithm SHA256).Hash.ToLowerInvariant()
    $lines += ($hash + '  ' + $name)
  }
  [System.IO.File]::WriteAllLines((Join-Path $Destination 'SHA256SUMS.txt'), [string[]]$lines, [System.Text.ASCIIEncoding]::new())
}

if (-not (Test-Path -LiteralPath $PackageDirectory -PathType Container)) { throw 'TEST_PACKAGE_DIRECTORY_MISSING' }
$testId = [Guid]::NewGuid().ToString()
$testRegistryBase = 'HKCU:\Software\DualAIStudio\TestRuns\' + $testId
$base = Join-Path $env:RUNNER_TEMP ('dual-ai-native-host-installer-' + $testId.Replace('-', ''))
$packageOne = Join-Path $base 'package-one'
$packageTwo = Join-Path $base 'package-two'
$packageTampered = Join-Path $base 'package-tampered'
$installRoot = Join-Path $base 'install'
$installRootFailed = Join-Path $base 'install-failed'
$installRootFailedUpdate = Join-Path $base 'install-failed-update'
$installRootForeign = Join-Path $base 'install-foreign'
$installRootUnowned = Join-Path $base 'install-unowned'
$registryPath = $testRegistryBase + '\NativeHost'
$registryFailed = $testRegistryBase + '\FailedFresh'
$registryFailedUpdate = $testRegistryBase + '\FailedUpdate'
$registryForeign = $testRegistryBase + '\Foreign'
$registryUnowned = $testRegistryBase + '\Unowned'

try {
  New-Item -ItemType Directory -Path $base -Force | Out-Null
  New-TestPackage -Source $PackageDirectory -Destination $packageOne -Revision 'baseline'
  New-TestPackage -Source $PackageDirectory -Destination $packageTwo -Revision 'revision-two'

  $fresh = Install-DualAIStudioNativeHost -PackageDirectory $packageOne -InstallRoot $installRoot -RegistryPath $registryPath -TestMode
  Assert-True ($fresh.status -eq 'INSTALLED') 'fresh install status'
  $expectedManifest = [System.IO.Path]::GetFullPath((Join-Path $installRoot 'com.dual_ai_studio.native_host.json'))
  Assert-True ((Get-TestDefaultValue $registryPath) -eq $expectedManifest) 'exact HKCU test registration'
  Assert-True (Test-Path -LiteralPath (Join-Path $installRoot 'install-owner.json')) 'owner marker created'

  $idempotent = Install-DualAIStudioNativeHost -PackageDirectory $packageOne -InstallRoot $installRoot -RegistryPath $registryPath -TestMode
  Assert-True ($idempotent.status -eq 'ALREADY_CURRENT') 'idempotent install'

  $updated = Install-DualAIStudioNativeHost -PackageDirectory $packageTwo -InstallRoot $installRoot -RegistryPath $registryPath -TestMode
  Assert-True ($updated.status -eq 'UPDATED') 'update status'
  Assert-True (-not [string]::IsNullOrWhiteSpace($updated.backupPath)) 'update produced backup path'
  Assert-True (Test-Path -LiteralPath $updated.backupPath) 'old install backed up'
  $currentInfo = Get-Content -LiteralPath (Join-Path $installRoot 'build-info.json') -Raw -Encoding utf8 | ConvertFrom-Json
  Assert-True ($currentInfo.packageRevision -eq 'revision-two') 'updated package active'

  $rolledBack = Rollback-DualAIStudioNativeHost -BackupPath $updated.backupPath -InstallRoot $installRoot -RegistryPath $registryPath -TestMode
  Assert-True ($rolledBack.status -eq 'ROLLED_BACK') 'rollback status'
  $restoredInfo = Get-Content -LiteralPath (Join-Path $installRoot 'build-info.json') -Raw -Encoding utf8 | ConvertFrom-Json
  Assert-True ($restoredInfo.packageRevision -eq 'baseline') 'previous package restored'
  Assert-True (Test-Path -LiteralPath $rolledBack.preservedCurrentPath) 'replaced installation preserved for recovery'
  Assert-True ((Get-TestDefaultValue $registryPath) -eq $expectedManifest) 'registry still targets restored manifest'

  $hookState = @{ calls = 0 }
  $failOnce = {
    param($Operation, $SubPath, $Value)
    if ($Operation -eq 'set') {
      $hookState.calls++
      if ($hookState.calls -eq 1) { throw 'TEST_REGISTRY_WRITE_FAILURE' }
    }
  }
  Assert-ThrowsCode {
    Install-DualAIStudioNativeHost -PackageDirectory $packageOne -InstallRoot $installRootFailed -RegistryPath $registryFailed -TestMode -RegistryWriteAction $failOnce
  } 'INSTALL_TRANSACTION_FAILED'
  Assert-True (-not (Test-Path -LiteralPath $installRootFailed)) 'fresh install failure removed staged install'
  Assert-True ($null -eq (Get-TestDefaultValue $registryFailed)) 'fresh install failure left no registry value'

  $baseInstall = Install-DualAIStudioNativeHost -PackageDirectory $packageOne -InstallRoot $installRootFailedUpdate -RegistryPath $registryFailedUpdate -TestMode
  $hookState2 = @{ calls = 0 }
  $failUpgradeOnce = {
    param($Operation, $SubPath, $Value)
    if ($Operation -eq 'set') {
      $hookState2.calls++
      if ($hookState2.calls -eq 1) { throw 'TEST_REGISTRY_WRITE_FAILURE' }
    }
  }
  Assert-ThrowsCode {
    Install-DualAIStudioNativeHost -PackageDirectory $packageTwo -InstallRoot $installRootFailedUpdate -RegistryPath $registryFailedUpdate -TestMode -RegistryWriteAction $failUpgradeOnce
  } 'INSTALL_TRANSACTION_FAILED'
  $failedUpdateInfo = Get-Content -LiteralPath (Join-Path $installRootFailedUpdate 'build-info.json') -Raw -Encoding utf8 | ConvertFrom-Json
  Assert-True ($failedUpdateInfo.packageRevision -eq 'baseline') 'failed upgrade restored old install'
  Assert-True ((Get-TestDefaultValue $registryFailedUpdate) -eq [System.IO.Path]::GetFullPath((Join-Path $installRootFailedUpdate 'com.dual_ai_studio.native_host.json'))) 'failed upgrade restored registration'

  New-Item -ItemType Directory -Path $installRootUnowned -Force | Out-Null
  Set-Content -LiteralPath (Join-Path $installRootUnowned 'keep.txt') -Value 'user data'
  Assert-ThrowsCode {
    Install-DualAIStudioNativeHost -PackageDirectory $packageOne -InstallRoot $installRootUnowned -RegistryPath $registryUnowned -TestMode
  } 'INSTALL_OWNERSHIP_MISMATCH'
  Assert-True (Test-Path -LiteralPath (Join-Path $installRootUnowned 'keep.txt')) 'unowned directory untouched'

  Set-TestDefaultValue -RegistryPath $registryForeign -Value 'C:\Foreign\com.dual_ai_studio.native_host.json'
  Assert-ThrowsCode {
    Install-DualAIStudioNativeHost -PackageDirectory $packageOne -InstallRoot $installRootForeign -RegistryPath $registryForeign -TestMode
  } 'FOREIGN_REGISTRATION_CONFLICT'
  Assert-True ((Get-TestDefaultValue $registryForeign) -eq 'C:\Foreign\com.dual_ai_studio.native_host.json') 'foreign registration untouched'
  Assert-True (-not (Test-Path -LiteralPath $installRootForeign)) 'foreign registration created no files'

  New-TestPackage -Source $PackageDirectory -Destination $packageTampered -Revision 'tampered'
  Add-Content -LiteralPath (Join-Path $packageTampered 'dual-ai-studio-native-host.exe') -Value 'tamper'
  Assert-ThrowsCode {
    Install-DualAIStudioNativeHost -PackageDirectory $packageTampered -InstallRoot (Join-Path $base 'install-tampered') -RegistryPath ($testRegistryBase + '\Tampered') -TestMode
  } 'PACKAGE_CHECKSUM_MISMATCH'

  Set-TestDefaultValue -RegistryPath $registryPath -Value 'C:\Foreign\com.dual_ai_studio.native_host.json'
  Assert-ThrowsCode {
    Uninstall-DualAIStudioNativeHost -InstallRoot $installRoot -RegistryPath $registryPath -TestMode
  } 'FOREIGN_REGISTRATION_CONFLICT'
  Assert-True (Test-Path -LiteralPath $installRoot) 'uninstall refused ownership mismatch'

  Set-TestDefaultValue -RegistryPath $registryPath -Value $expectedManifest
  $uninstalled = Uninstall-DualAIStudioNativeHost -InstallRoot $installRoot -RegistryPath $registryPath -TestMode
  Assert-True ($uninstalled.status -eq 'UNINSTALLED') 'uninstall status'
  Assert-True (-not (Test-Path -LiteralPath $installRoot)) 'only owned install directory removed'
  Assert-True ($null -eq (Get-TestDefaultValue $registryPath)) 'owned registry default removed'
  Assert-True (Test-Path -LiteralPath $rolledBack.preservedCurrentPath) 'uninstall preserved separate recovery directory'

  $absent = Uninstall-DualAIStudioNativeHost -InstallRoot $installRoot -RegistryPath $registryPath -TestMode
  Assert-True ($absent.status -eq 'ALREADY_ABSENT') 'uninstall idempotency'

  $unownedRegistryKey = 'Software\DualAIStudio\TestRuns\' + $testId + '\Unowned'
  $unownedKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($unownedRegistryKey, $false)
  Assert-True ($null -eq $unownedKey) 'unowned registry key was not created by test path'
  Write-Output 'WINDOWS_NATIVE_HOST_INSTALLER_TESTS_PASS'
}
finally {
  try {
    if (Test-Path -LiteralPath $testRegistryBase) { Remove-Item -LiteralPath $testRegistryBase -Recurse -Force }
  } catch {}
  try {
    if (Test-Path -LiteralPath $base) { Remove-Item -LiteralPath $base -Recurse -Force }
  } catch {}
}
