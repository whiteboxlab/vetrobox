#Requires -Version 5.1
param(
    [switch]$SkipInstaller
)
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$targetRoot = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $repoRoot 'target' }
$localPacks = Join-Path $repoRoot 'public\local-packs'
$stashDir = Join-Path $env:TEMP ("vetrobox-local-packs-stash-" + [guid]::NewGuid().ToString('N'))
$stashed = $false

Push-Location $repoRoot
try {
    # 1. Guarantee zero local/private packs enter dist/ or the public installer
    if (Test-Path $localPacks) {
        Write-Host "Temporarily stashing public\local-packs so the MIT bundle stays 100% clean..."
        Move-Item -Path $localPacks -Destination $stashDir
        $stashed = $true
    }

    # 2. Build vetrobox CLI (release) and stage sidecar binary for in-app one-click AI setup
    Write-Host "Building vetrobox-cli (release)..."
    & cargo build --release -p vetrobox-cli
    if ($LASTEXITCODE -ne 0) { throw "cargo build -p vetrobox-cli failed" }

    $cliExe = Join-Path $targetRoot 'release\vetrobox.exe'
    if (-not (Test-Path $cliExe)) { throw "Expected CLI binary not found: $cliExe" }
    $binDir = Join-Path $repoRoot 'src-tauri\binaries'
    New-Item -ItemType Directory -Force -Path $binDir | Out-Null
    Copy-Item -Force $cliExe (Join-Path $binDir 'vetrobox.exe')

    # 3. Build clean frontend + Tauri NSIS installer bundling binaries/vetrobox.exe
    if (-not $SkipInstaller) {
        Write-Host "Building VetroBox desktop installer (MIT + bundled vetrobox CLI)..."
        & pnpm tauri build --config src-tauri/tauri.release.conf.json
        if ($LASTEXITCODE -ne 0) { throw "pnpm tauri build failed" }
    } else {
        Write-Host "SkipInstaller set: running frontend build check only..."
        & pnpm build
        if ($LASTEXITCODE -ne 0) { throw "pnpm build failed" }
    }

    # Verify dist/local-packs never slipped in
    if (Test-Path (Join-Path $repoRoot 'dist\local-packs')) {
        throw "ABORT: dist\local-packs detected in release output!"
    }
    Write-Host "Clean MIT release build succeeded!"
} finally {
    if ($stashed -and (Test-Path $stashDir)) {
        Move-Item -Path $stashDir -Destination $localPacks
        Write-Host "Restored local development packs to public\local-packs."
    }
    Pop-Location
}
