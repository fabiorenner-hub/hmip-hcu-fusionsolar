# Publish the rolling EXPERIMENTAL OTA prerelease.
#
# Builds the experimental bundle + manifest, then creates/updates the fixed
# `experimental` GitHub prerelease and uploads the assets with --clobber.
# NEVER pushes git, NEVER bumps the version, NEVER touches the stable release.

[CmdletBinding()]
param([string]$Repo = "fabiorenner-hub/hmip-hcu-fusionsolar")

# Native commands (gh) write to stderr on normal, non-error output; under
# "Stop" that would abort the script. Keep Continue and check exit codes.
$ErrorActionPreference = "Continue"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

Write-Host "[*] Building experimental OTA assets..."
node scripts/build-ota.mjs experimental
if ($LASTEXITCODE -ne 0) { Write-Error "build-ota experimental failed"; exit 1 }

$bundle = Join-Path $root "dist/hmip-hcu-fusionsolar-ota-exp.json"
$manifest = Join-Path $root "dist/ota-manifest-exp.json"
foreach ($f in @($bundle, $manifest)) { if (-not (Test-Path $f)) { Write-Error "missing asset: $f"; exit 1 } }

# Create the prerelease once; if it already exists this is a no-op.
gh release view experimental -R $Repo 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) {
    Write-Host "[*] Creating rolling 'experimental' prerelease..."
    gh release create experimental -R $Repo --prerelease --title "Experimental (rolling)" --notes "Rolling experimental OTA build. Not for stable users. Installs only on a loader-capable core (>= 0.8.0) via the Updates tab, channel Experimental." 2>&1 | Out-String | Write-Host
    if ($LASTEXITCODE -ne 0) { Write-Error "gh release create failed"; exit 1 }
}

Write-Host "[*] Uploading experimental assets (--clobber)..."
gh release upload experimental -R $Repo $bundle $manifest --clobber 2>&1 | Out-String | Write-Host
if ($LASTEXITCODE -ne 0) { Write-Error "gh release upload failed"; exit 1 }

Write-Host "[OK] Experimental OTA published to $Repo (tag: experimental)"
