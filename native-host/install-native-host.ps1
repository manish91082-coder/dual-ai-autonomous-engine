param([string]$PackageDirectory = $PSScriptRoot)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'native-host-installer.psm1') -Force
$root = Get-DefaultNativeHostInstallRoot
$result = Install-DualAIStudioNativeHost -PackageDirectory $PackageDirectory -InstallRoot $root
$result | ConvertTo-Json -Compress -Depth 5
