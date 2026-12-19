# Zero-dependency automated test runner for Windows.
# Verifies PowerShell/Bash syntax, Windows icon frames, portable Python 3.12 bootstrap,
# and executes the unified cross-platform Python unittest suite (tests/test_backend.py).
param(
    [int]$Port = 8769,
    [switch]$IncludeLiveAI
)

$ErrorActionPreference = "Stop"
$TestsDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RootDir = Split-Path -Parent $TestsDir
$EnsurePythonScript = Join-Path $RootDir "scripts\ensure-python-win.ps1"
$BackendTestScript = Join-Path $TestsDir "test_backend.py"

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  AI Reading Companion - Automated Test Suite (Windows)" -ForegroundColor White
Write-Host "  Root : $RootDir" -ForegroundColor Gray
Write-Host "  Port : $Port | LiveAI: $IncludeLiveAI" -ForegroundColor Gray
Write-Host "============================================================" -ForegroundColor Cyan

# [1/4] TC-001: PowerShell AST syntax validation across all .ps1 files
Write-Host "`n[1/4] TC-001 PowerShell AST syntax validation..." -ForegroundColor Yellow
$psFiles = Get-ChildItem -Path $RootDir -Recurse -Filter "*.ps1" | Where-Object {
    $_.FullName -notmatch "\\(\.git|\.runtime|data|pdfs)\\"
}
if ($psFiles.Count -lt 5) {
    throw "Expected at least 5 PowerShell scripts, found $($psFiles.Count)"
}
foreach ($pf in $psFiles) {
    $tokens = $null
    $errors = $null
    [void][System.Management.Automation.Language.Parser]::ParseFile($pf.FullName, [ref]$tokens, [ref]$errors)
    if ($errors.Count -gt 0) {
        throw "PowerShell syntax error in $($pf.FullName): $($errors[0])"
    }
}
Write-Host ("  [PASS] TC-001 Parsed {0} .ps1 scripts with 0 syntax errors" -f $psFiles.Count) -ForegroundColor Green

# [2/4] TC-002 + Windows ICO multi-size frame validation
Write-Host "`n[2/4] TC-002 Shell script syntax (bash -n) & Windows .ico verification..." -ForegroundColor Yellow
$bashExe = "C:\Program Files\Git\bin\bash.exe"
if (Test-Path $bashExe -PathType Leaf) {
    $shFiles = @(Get-ChildItem -Path (Join-Path $RootDir "scripts\macos") -Filter "*.sh") +
               @(Get-ChildItem -Path $TestsDir -Filter "*.sh")
    foreach ($sf in $shFiles) {
        & $bashExe -n $sf.FullName
        if ($LASTEXITCODE -ne 0) { throw "bash -n failed on $($sf.FullName)" }
    }
    Write-Host ("  [PASS] TC-002 Validated {0} POSIX shell scripts" -f $shFiles.Count) -ForegroundColor Green
} else {
    Write-Host "  [SKIP] TC-002 Git Bash not installed on this host" -ForegroundColor DarkYellow
}

Add-Type -AssemblyName System.Drawing
$icoFull = Join-Path $RootDir "assets\ai-reader.ico"
foreach ($sz in @(16, 32, 48, 256)) {
    $ic = $null
    $bm = $null
    try {
        $ic = New-Object System.Drawing.Icon($icoFull, $sz, $sz)
        $bm = $ic.ToBitmap()
        if ($bm.Width -le 0 -or $bm.Height -le 0) {
            throw "Decoded empty bitmap for ai-reader.ico at ${sz}px"
        }
    } finally {
        if ($bm) { $bm.Dispose() }
        if ($ic) { $ic.Dispose() }
    }
}
Write-Host "  [PASS] TC-004 Verified Windows .ico frames (16/32/48/256px)" -ForegroundColor Green

# [3/4] TC-055: Ensure portable Python 3.12 runtime is ready
Write-Host "`n[3/4] TC-055 Bootstrapping / verifying portable Python runtime..." -ForegroundColor Yellow
. $EnsurePythonScript
$pyExe = Ensure-ReaderPython -Quiet
Write-Host "  [PASS] TC-055 Portable Python ready: $pyExe" -ForegroundColor Green

# [4/4] Unified Python unittest suite (TC-003 .. TC-055)
Write-Host "`n[4/4] Running unified cross-platform test suite (tests/test_backend.py)..." -ForegroundColor Yellow
$env:PYTHONUTF8 = "1"
$env:AI_READER_TEST_PORT = [string]$Port
$env:AI_READER_TEST_LIVE_AI = if ($IncludeLiveAI) { "1" } else { "0" }
& $pyExe $BackendTestScript
$exitCode = $LASTEXITCODE

if ($exitCode -eq 0) {
    $strayAgy = @(Get-Process -Name "agy" -ErrorAction SilentlyContinue).Count
    if ($strayAgy -gt 0) {
        Write-Host "  [WARN] Found $strayAgy agy process(es) still running" -ForegroundColor Yellow
    }
    Write-Host "`n============================================================" -ForegroundColor Cyan
    Write-Host "  ALL WINDOWS & UNIFIED BACKEND TESTS PASSED!" -ForegroundColor Green
    Write-Host "============================================================" -ForegroundColor Cyan
} else {
    Write-Host "`n============================================================" -ForegroundColor Cyan
    Write-Host "  TEST SUITE FAILED (exit code $exitCode)" -ForegroundColor Red
    Write-Host "============================================================" -ForegroundColor Cyan
}
exit $exitCode
