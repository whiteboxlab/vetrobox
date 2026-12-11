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

function Replace-BinaryAtomically {
    param(
        [Parameter(Mandatory = $true)][string]$TempSource,
        [Parameter(Mandatory = $true)][string]$Destination
    )
    $parent = Split-Path -Parent $Destination
    $stem = [System.IO.Path]::GetFileNameWithoutExtension($Destination)
    $backup = Join-Path $parent (".{0}-{1}.old" -f $stem, [guid]::NewGuid().ToString('N').Substring(0, 8))
    $movedOld = $false

    if (Test-Path $Destination) {
        try {
            $item = Get-Item -Force $Destination
            if ($item.IsReadOnly) { $item.IsReadOnly = $false }
        } catch {}
        try {
            Move-Item -Force -Path $Destination -Destination $backup
            $movedOld = $true
        } catch {
            Remove-Item -Force -Path $Destination
        }
    }
    try {
        Move-Item -Force -Path $TempSource -Destination $Destination
    } catch {
        if ($movedOld -and (Test-Path $backup)) {
            Move-Item -Force -Path $backup -Destination $Destination -ErrorAction SilentlyContinue
        }
        Remove-Item -Force -Path $TempSource -ErrorAction SilentlyContinue
        throw
    }
    if ($movedOld -and (Test-Path $backup)) {
        Remove-Item -Force -Path $backup -ErrorAction SilentlyContinue
    }
}

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

# Clean up stale .old / .tmp files left by previous hot upgrades
Get-ChildItem -Path $InstallDir -Force -ErrorAction SilentlyContinue |
    Where-Object { ($_.Name -like '.vetrobox-*' -or $_.Name -like '.vb-*') -and ($_.Name -like '*.old' -or $_.Name -like '*.tmp') } |
    ForEach-Object { Remove-Item -Force $_.FullName -ErrorAction SilentlyContinue }

$dstExe = Join-Path $InstallDir 'vetrobox.exe'
$tmpExe = Join-Path $InstallDir (".vetrobox-{0}.tmp" -f [guid]::NewGuid().ToString('N').Substring(0, 8))
Copy-Item -Force $srcExe $tmpExe
Replace-BinaryAtomically -TempSource $tmpExe -Destination $dstExe

# Native `vb.exe` alias (NTFS hard link -> copy fallback) avoids cmd.exe `%*` pipe/env corruption on `|`, `&`, `%VAR%`
$dstVb = Join-Path $InstallDir 'vb.exe'
$tmpVb = Join-Path $InstallDir (".vb-{0}.tmp" -f [guid]::NewGuid().ToString('N').Substring(0, 8))
$usedHardLink = $false
try {
    New-Item -ItemType HardLink -Path $tmpVb -Value $dstExe -Force | Out-Null
    $usedHardLink = $true
} catch {
    Copy-Item -Force $dstExe $tmpVb
}
Replace-BinaryAtomically -TempSource $tmpVb -Destination $dstVb

# Purge legacy `vb.cmd` / `vb.bat` shims so `vb` always resolves strictly to native `vb.exe`
foreach ($legacyName in @('vb.cmd', 'vb.bat')) {
    $legacyPath = Join-Path $InstallDir $legacyName
    if (Test-Path $legacyPath) {
        try {
            $item = Get-Item -Force $legacyPath
            if ($item.IsReadOnly) { $item.IsReadOnly = $false }
        } catch {}
        Remove-Item -Force $legacyPath
        Write-Host "Removed legacy $legacyName shim (replaced by native vb.exe)."
    }
}

$normInstall = $InstallDir.Trim().TrimEnd('\', '/')
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
$parts = if ($userPath) { $userPath.Split(';') | Where-Object { $_.Trim() -ne '' } } else { @() }
$alreadyInPath = $parts | Where-Object { $_.Trim().TrimEnd('\', '/') -ieq $normInstall }
if (-not $alreadyInPath) {
    $newPath = ($parts + $InstallDir) -join ';'
    [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
    Write-Host "Added $InstallDir to User PATH. Reopen your terminal to run 'vetrobox' or 'vb'."
} else {
    $linkMode = if ($usedHardLink) { 'hardlink' } else { 'copy' }
    Write-Host "Installed vetrobox.exe + native vb.exe ($linkMode) to $InstallDir (already in User PATH)."
}
Write-Host "Done! Try: vetrobox today  |  vb today --json --compact"
