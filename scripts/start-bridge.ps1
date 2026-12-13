#Requires -Version 5.1
$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$DataDir = Join-Path $RepoRoot "data"
$BridgeJs = Join-Path $RepoRoot "companion-bridge\companion-bridge.mjs"
$PidFile = Join-Path $DataDir "bridge.pid"
$OutLog = Join-Path $DataDir "bridge.out.log"
$ErrLog = Join-Path $DataDir "bridge.err.log"
$Port = if ($env:GEMINI_COMPANION_PORT) { $env:GEMINI_COMPANION_PORT } else { "28797" }

New-Item -ItemType Directory -Force -Path $DataDir | Out-Null

# Stop existing tracked process if alive
if (Test-Path $PidFile) {
    $oldPid = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1).Trim()
    if ($oldPid -match '^\d+$') {
        Stop-Process -Id ([int]$oldPid) -Force -ErrorAction SilentlyContinue
        Start-Sleep -Milliseconds 300
    }
}

$nodeExe = (Get-Command node -ErrorAction Stop).Source
$proc = Start-Process -FilePath $nodeExe `
    -ArgumentList "`"$BridgeJs`"" `
    -WorkingDirectory $RepoRoot `
    -WindowStyle Hidden `
    -RedirectStandardOutput $OutLog `
    -RedirectStandardError $ErrLog `
    -PassThru

Set-Content -Path $PidFile -Value $proc.Id -Encoding ASCII

# Wait for /health
$healthUrl = "http://127.0.0.1:$Port/health"
$ok = $false
for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Milliseconds 300
    try {
        $resp = Invoke-RestMethod -Uri $healthUrl -TimeoutSec 2
        if ($resp.ok -eq $true) {
            $ok = $true
            Write-Host "[OK] Companion Bridge running (PID=$($proc.Id), v$($resp.version)) at $healthUrl" -ForegroundColor Green
            break
        }
    } catch {}
}

if (-not $ok) {
    Write-Warning "Bridge process started (PID=$($proc.Id)) but $healthUrl did not respond yet. Check $ErrLog"
}
