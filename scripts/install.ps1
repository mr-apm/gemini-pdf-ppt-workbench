#Requires -Version 5.1
param(
    [switch]$SkipPython,
    [switch]$NoStart
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$VenvDir = Join-Path $RepoRoot ".venv"
$ReqFile = Join-Path $RepoRoot "companion-bridge\requirements.txt"
$ExtDir = Join-Path $RepoRoot "extension"
$LayoutsDir = Join-Path $RepoRoot "layouts"

Write-Host "=== Gemini PDF/PPT Workbench Installer (Windows) ===" -ForegroundColor Cyan
Write-Host "Repo root: $RepoRoot"

# 1. Check Node.js
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    Write-Error "Node.js (>=18) is required. Please install from https://nodejs.org/ and retry."
}
$nodeVer = & node -v
Write-Host "[OK] Node.js detected: $nodeVer" -ForegroundColor Green

# 2. Ensure directories
New-Item -ItemType Directory -Force -Path $LayoutsDir | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $RepoRoot "data") | Out-Null

# 3. Optional Python venv for Live Watch (PPT/DOC/PDF rendering) & Layout Thumbnails
if (-not $SkipPython) {
    $pyCmd = Get-Command python -ErrorAction SilentlyContinue
    if (-not $pyCmd) { $pyCmd = Get-Command py -ErrorAction SilentlyContinue }
    if ($pyCmd) {
        $venvPy = Join-Path $VenvDir "Scripts\python.exe"
        if (-not (Test-Path $venvPy)) {
            Write-Host "[..] Creating Python virtual environment at .venv ..."
            if ($pyCmd.Name -eq "py.exe") {
                & py -3 -m venv $VenvDir
            } else {
                & $pyCmd.Source -m venv $VenvDir
            }
        }
        Write-Host "[..] Installing Python dependencies (pymupdf, python-pptx, Pillow) ..."
        & $venvPy -m pip install --upgrade pip --quiet
        & $venvPy -m pip install -r $ReqFile
        Write-Host "[OK] Python environment ready: $venvPy" -ForegroundColor Green
    } else {
        Write-Warning "Python 3 not found. Core Chrome extension & Chat Vault will work, but Live Watch PPT/PDF rendering and layout thumbnails require Python 3.9+."
    }
}

# 4. Syntax check companion-bridge
& node --check (Join-Path $RepoRoot "companion-bridge\companion-bridge.mjs")
Write-Host "[OK] companion-bridge.mjs syntax check passed" -ForegroundColor Green

# 5. Start companion bridge & verify /health
if (-not $NoStart) {
    & (Join-Path $PSScriptRoot "start-bridge.ps1")
}

Write-Host ""
Write-Host "=== Installation Complete ===" -ForegroundColor Cyan
Write-Host "Next step (Chrome):"
Write-Host "  1. Open chrome://extensions/ and enable 'Developer mode' (top right)"
Write-Host "  2. Click 'Load unpacked' and select:"
Write-Host "     $ExtDir" -ForegroundColor Yellow
Write-Host "  3. Open https://gemini.google.com/ and press F5"
