#Requires -Version 5.1
param(
    [Parameter(Mandatory = $true)][string]$InputPath,
    [Parameter(Mandatory = $true)][string]$OutputPath
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path -LiteralPath $InputPath -PathType Leaf)) {
    throw "Input file not found: $InputPath"
}

$ext = [System.IO.Path]::GetExtension($InputPath).ToLowerInvariant()
$outDir = Split-Path -Parent $OutputPath
if ($outDir) { New-Item -ItemType Directory -Force -Path $outDir | Out-Null }

if ($ext -in @(".pptx", ".ppt")) {
    $existingPpt = @(Get-Process -Name "POWERPNT" -ErrorAction SilentlyContinue).Count -gt 0
    $pptApp = $null
    $pres = $null
    try {
        $pptApp = New-Object -ComObject PowerPoint.Application
        $pres = $pptApp.Presentations.Open($InputPath, -1, 0, 0)
        $pres.SaveAs($OutputPath, 32) # ppSaveAsPDF
    } finally {
        if ($null -ne $pres) {
            try { $pres.Close() } catch {}
            try { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($pres) | Out-Null } catch {}
        }
        if ($null -ne $pptApp) {
            if (-not $existingPpt) { try { $pptApp.Quit() } catch {} }
            try { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($pptApp) | Out-Null } catch {}
        }
        [GC]::Collect()
        [GC]::WaitForPendingFinalizers()
    }
} elseif ($ext -in @(".docx", ".doc")) {
    $existingWord = @(Get-Process -Name "WINWORD" -ErrorAction SilentlyContinue).Count -gt 0
    $wordApp = $null
    $doc = $null
    try {
        $wordApp = New-Object -ComObject Word.Application
        $wordApp.Visible = $false
        $wordApp.DisplayAlerts = 0
        $doc = $wordApp.Documents.Open($InputPath, $false, $true)
        $doc.SaveAs([ref]$OutputPath, [ref]17) # wdFormatPDF
    } finally {
        if ($null -ne $doc) {
            try { $doc.Close($false) } catch {}
            try { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($doc) | Out-Null } catch {}
        }
        if ($null -ne $wordApp) {
            if (-not $existingWord) { try { $wordApp.Quit() } catch {} }
            try { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($wordApp) | Out-Null } catch {}
        }
        [GC]::Collect()
        [GC]::WaitForPendingFinalizers()
    }
} else {
    throw "Unsupported office extension: $ext"
}

if (-not (Test-Path -LiteralPath $OutputPath -PathType Leaf)) {
    throw "PDF output was not created: $OutputPath"
}
Write-Output "OK:$OutputPath"
