#Requires -Version 5.1
param(
    [string]$InstallDir = "$env:LOCALAPPDATA\whiteboxlab\VetroBox\data\bin",
    [switch]$Release
)
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$targetRoot = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $repoRoot 'target' }
$profile = if ($Release) { 'release' } else { 'debug' }
$srcExe = Join-Path $targetRoot "$profile\vetrobox.exe"

if (-not (Test-Path $srcExe)) {
    Write-Host "Building vetrobox-cli ($profile)..."
    $cargoArgs = @('build', '-p', 'vetrobox-cli')
    if ($Release) { $cargoArgs += '--release' }
    Push-Location $repoRoot
    try {
        & cargo @cargoArgs
        if ($LASTEXITCODE -ne 0) { throw "cargo build failed with exit code $LASTEXITCODE" }
    } finally {
        Pop-Location
    }
}

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
$dstExe = Join-Path $InstallDir 'vetrobox.exe'
Copy-Item -Force $srcExe $dstExe

# Short alias shim `vb` -> `vetrobox` (avoids colliding with VirtualBox `vbox`)
$shimPath = Join-Path $InstallDir 'vb.cmd'
Set-Content -Path $shimPath -Encoding ASCII -Value "@echo off`r`n`"%~dp0vetrobox.exe`" %*"

$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
$parts = if ($userPath) { $userPath.Split(';') | Where-Object { $_ -ne '' } } else { @() }
if ($parts -notcontains $InstallDir) {
    $newPath = ($parts + $InstallDir) -join ';'
    [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
    Write-Host "Added $InstallDir to User PATH. Reopen your terminal to run 'vetrobox' or 'vb'."
} else {
    Write-Host "Installed to $InstallDir (already in User PATH)."
}
Write-Host "Done! Try: vetrobox today  |  vb today --json --compact"
