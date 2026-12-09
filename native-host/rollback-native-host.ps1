param([Parameter(Mandatory = $true)][string]$BackupPath)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'native-host-installer.psm1') -Force
$root = Get-DefaultNativeHostInstallRoot
$result = Rollback-DualAIStudioNativeHost -BackupPath $BackupPath -InstallRoot $root
$result | ConvertTo-Json -Compress -Depth 5
