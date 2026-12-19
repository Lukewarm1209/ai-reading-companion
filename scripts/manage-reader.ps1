param(
    [ValidateSet("launch", "interactive", "start", "stop", "restart", "status", "setup", "open")]
    [string]$Action = "launch",
    [int]$Port = 8765,
    [switch]$AutoShutdown,
    [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
[System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RootDir = Split-Path -Parent $ScriptDir
$ServerScript = Join-Path $RootDir "server.ps1"
$DataDir = Join-Path $RootDir "data"
$PidFile = Join-Path $DataDir "server.pid"
$AuthCacheFile = Join-Path $DataDir "agy_auth_cache.json"
$LogFile = Join-Path $DataDir "server.log"
$ErrLogFile = Join-Path $DataDir "server.err.log"
$BaseUrl = "http://localhost:$Port"
$FastApiUrl = "http://127.0.0.1:$Port"
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

if (-not (Test-Path $DataDir)) {
    New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
}

function Initialize-SystemProxyEnv {
    if (-not [string]::IsNullOrWhiteSpace($env:HTTP_PROXY) -or -not [string]::IsNullOrWhiteSpace($env:HTTPS_PROXY)) {
        return
    }
    try {
        $regPath = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings"
        $settings = Get-ItemProperty -Path $regPath -ErrorAction SilentlyContinue
        if (-not $settings -or $settings.ProxyEnable -ne 1 -or [string]::IsNullOrWhiteSpace([string]$settings.ProxyServer)) {
            return
        }
        $raw = ([string]$settings.ProxyServer).Trim()
        $httpProxy = ""
        $httpsProxy = ""
        if ($raw -match '=') {
            foreach ($part in ($raw -split ';')) {
                $kv = $part -split '=', 2
                if ($kv.Count -ne 2) { continue }
                $k = $kv[0].Trim().ToLowerInvariant()
                $v = $kv[1].Trim()
                if (-not $v) { continue }
                if ($v -notmatch '^https?://') { $v = "http://$v" }
                if ($k -eq "http") { $httpProxy = $v }
                if ($k -eq "https") { $httpsProxy = $v }
            }
        } else {
            $normalized = if ($raw -match '^https?://') { $raw } else { "http://$raw" }
            $httpProxy = $normalized
            $httpsProxy = $normalized
        }
        if (-not $httpProxy -and $httpsProxy) { $httpProxy = $httpsProxy }
        if (-not $httpsProxy -and $httpProxy) { $httpsProxy = $httpProxy }
        if ($httpProxy) { $env:HTTP_PROXY = $httpProxy }
        if ($httpsProxy) { $env:HTTPS_PROXY = $httpsProxy }
    } catch {}
}

function Find-AgyExe {
    $cmd = Get-Command agy -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source -and (Test-Path $cmd.Source -PathType Leaf)) {
        return $cmd.Source
    }
    $candidates = @(
        (Join-Path $env:LOCALAPPDATA "agy\bin\agy.exe"),
        (Join-Path $env:USERPROFILE ".local\bin\agy.exe")
    )
    foreach ($cand in $candidates) {
        if (-not [string]::IsNullOrWhiteSpace($cand) -and (Test-Path $cand -PathType Leaf)) {
            return $cand
        }
    }
    return ""
}

function Test-PortListening([int]$TargetPort) {
    try {
        $listeners = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
        foreach ($ep in $listeners) {
            if ($ep.Port -eq $TargetPort) { return $true }
        }
    } catch {}
    return $false
}

function Read-AgyAuthCache([string]$AgyPath) {
    if ([string]::IsNullOrWhiteSpace($AgyPath) -or -not (Test-Path $AuthCacheFile -PathType Leaf)) {
        return $null
    }
    try {
        $raw = [System.IO.File]::ReadAllText($AuthCacheFile, $Utf8NoBom)
        $obj = $raw | ConvertFrom-Json
        if (-not $obj -or [string]$obj.agyPath -ne $AgyPath) { return $null }
        $checkedUtc = [DateTime]::Parse([string]$obj.checkedAtUtc).ToUniversalTime()
        # Trust cached auth for 24h during fast launch; server.ps1 refreshes it asynchronously in background
        if (([DateTime]::UtcNow - $checkedUtc).TotalHours -lt 24) {
            return [bool]$obj.signedIn
        }
    } catch {}
    return $null
}

function Write-AgyAuthCache([string]$AgyPath, [bool]$SignedIn) {
    try {
        $payload = (@{
            agyPath = $AgyPath
            signedIn = $SignedIn
            checkedAtUtc = [DateTime]::UtcNow.ToString("o")
        } | ConvertTo-Json -Compress)
        [System.IO.File]::WriteAllText($AuthCacheFile, $payload, $Utf8NoBom)
    } catch {}
}

function Test-AgySignedIn([string]$AgyPath) {
    if ([string]::IsNullOrWhiteSpace($AgyPath) -or -not (Test-Path $AgyPath -PathType Leaf)) {
        return $false
    }
    $tmpOut = Join-Path $env:TEMP ("agy_login_chk_" + [Guid]::NewGuid().ToString("N").Substring(0, 8) + ".txt")
    $tmpErr = Join-Path $env:TEMP ("agy_login_chk_" + [Guid]::NewGuid().ToString("N").Substring(0, 8) + ".err")
    try {
        $p = Start-Process -FilePath $AgyPath -ArgumentList @("login", "--status") -RedirectStandardOutput $tmpOut -RedirectStandardError $tmpErr -WindowStyle Hidden -PassThru
        if ($p.WaitForExit(10000)) {
            $outText = if (Test-Path $tmpOut) { [System.IO.File]::ReadAllText($tmpOut, $Utf8NoBom) } else { "" }
            $ok = $false
            if ($outText -match "Signed in") {
                $ok = $true
            } else {
                try { $ok = ($p.ExitCode -eq 0) } catch { $ok = $false }
            }
            Write-AgyAuthCache -AgyPath $AgyPath -SignedIn $ok
            return $ok
        }
        try { $p.Kill() } catch {}
        return $false
    } catch {
        return $false
    } finally {
        Remove-Item $tmpOut -Force -ErrorAction SilentlyContinue
        Remove-Item $tmpErr -Force -ErrorAction SilentlyContinue
    }
}

function Install-AntigravityCli {
    Write-Host "Installing official Antigravity CLI (agy)..." -ForegroundColor Cyan
    $url = "https://antigravity.google/cli/install.ps1"
    $res = if ($env:HTTPS_PROXY) {
        Invoke-WebRequest -Uri $url -Proxy $env:HTTPS_PROXY -UseBasicParsing -TimeoutSec 30
    } else {
        Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 30
    }
    $scriptText = if ($res.Content -is [byte[]]) {
        [System.Text.Encoding]::UTF8.GetString($res.Content)
    } else {
        [string]$res.Content
    }
    $tmpInstaller = Join-Path $env:TEMP ("agy_install_" + [Guid]::NewGuid().ToString("N").Substring(0, 8) + ".ps1")
    try {
        [System.IO.File]::WriteAllText($tmpInstaller, $scriptText, $Utf8NoBom)
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $tmpInstaller
    } finally {
        Remove-Item $tmpInstaller -Force -ErrorAction SilentlyContinue
    }
    return (Find-AgyExe)
}

function Ensure-AntigravityCli([switch]$AllowInteractiveLogin) {
    $hasSession = (-not [string]::IsNullOrEmpty($env:ANTIGRAVITY_LS_ADDRESS)) -and (-not [string]::IsNullOrEmpty($env:ANTIGRAVITY_CSRF_TOKEN))
    $agyPath = Find-AgyExe

    if (-not $agyPath -and -not $hasSession) {
        $agyPath = Install-AntigravityCli
        if (-not $agyPath) {
            Write-Host "Warning: Antigravity CLI could not be installed automatically." -ForegroundColor Yellow
            return @{ ready = $false; mode = "none"; agyPath = "" }
        }
    }

    if ($hasSession) {
        return @{ ready = $true; mode = "conversation_service"; agyPath = $agyPath }
    }

    if (-not $agyPath) {
        return @{ ready = $false; mode = "none"; agyPath = "" }
    }

    if (Test-AgySignedIn $agyPath) {
        return @{ ready = $true; mode = "agy_cli"; agyPath = $agyPath }
    }

    if ($AllowInteractiveLogin) {
        Write-Host ""
        Write-Host "Antigravity CLI is installed but not signed in yet." -ForegroundColor Yellow
        Write-Host "Opening Google sign-in flow so Reader can use your Antigravity account..." -ForegroundColor Cyan
        & $agyPath login
        if (Test-AgySignedIn $agyPath) {
            Write-Host "Antigravity CLI sign-in succeeded!" -ForegroundColor Green
            return @{ ready = $true; mode = "agy_cli"; agyPath = $agyPath }
        }
        Write-Host "Warning: Sign-in was not completed." -ForegroundColor Yellow
    }

    return @{ ready = $false; mode = "agy_cli_unauthenticated"; agyPath = $agyPath }
}

function Get-RecordedPid {
    if (-not (Test-Path $PidFile)) { return 0 }
    try {
        $raw = ([System.IO.File]::ReadAllText($PidFile, $Utf8NoBom)).Trim()
        $val = 0
        if ([int]::TryParse($raw, [ref]$val)) { return $val }
    } catch {}
    return 0
}

function Get-ReaderStatus {
    $recordedPid = Get-RecordedPid
    $health = $null
    # Fast kernel TCP listener check avoids Windows 2-second IPv6/IPv4 localhost connection-refused timeouts
    if (Test-PortListening $Port) {
        try {
            $health = Invoke-RestMethod -Uri "$FastApiUrl/api/health" -Method GET -TimeoutSec 2
        } catch {
            $health = $null
        }
    }
    $running = ($null -ne $health -and $health.ok -eq $true)
    $activePid = if ($running -and $health.pid) { [int]$health.pid } else { $recordedPid }
    $agAvail = if ($running -and $null -ne $health.antigravityAvailable) { [bool]$health.antigravityAvailable } else { $false }
    $agMode = if ($running -and $health.antigravityMode) { [string]$health.antigravityMode } else { "unknown" }
    $autoStop = if ($running -and $null -ne $health.autoShutdown) { [bool]$health.autoShutdown } else { $false }
    return @{
        running = $running
        pid = $activePid
        url = "$BaseUrl/"
        antigravityAvailable = $agAvail
        antigravityMode = $agMode
        autoShutdown = $autoStop
    }
}

function Find-EdgeExe {
    $edgePaths = @(
        "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        "C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        (Join-Path $env:LOCALAPPDATA "Microsoft\Edge\Application\msedge.exe")
    )
    foreach ($ep in $edgePaths) {
        if (-not [string]::IsNullOrWhiteSpace($ep) -and (Test-Path $ep -PathType Leaf)) {
            return $ep
        }
    }
    try {
        $reg = Get-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe" -ErrorAction SilentlyContinue
        $regPath = [string]$reg.'(default)'
        if (-not [string]::IsNullOrWhiteSpace($regPath) -and (Test-Path $regPath -PathType Leaf)) {
            return $regPath
        }
    } catch {}
    $cmd = Get-Command msedge -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source -and (Test-Path $cmd.Source -PathType Leaf)) {
        return $cmd.Source
    }
    return ""
}

function Open-ReaderInBrowser {
    $targetUrl = "$BaseUrl/"
    # Prefer Microsoft Edge for the richest selection of free multilingual neural TTS voices
    $edgeExe = Find-EdgeExe
    if ($edgeExe) {
        Start-Process -FilePath $edgeExe -ArgumentList $targetUrl | Out-Null
        return
    }
    Start-Process $targetUrl | Out-Null
}

function Start-ReaderService([switch]$OpenBrowser, [switch]$EnableAutoShutdown) {
    $st = Get-ReaderStatus
    if ($st.running) {
        Write-Host "Reader is already running at $($st.url) (PID $($st.pid), Antigravity=$($st.antigravityMode))." -ForegroundColor Green
        if ($OpenBrowser) { Open-ReaderInBrowser }
        return $true
    }

    if (-not (Test-Path $ServerScript -PathType Leaf)) {
        Write-Host "Error: server.ps1 not found at $ServerScript" -ForegroundColor Red
        return $false
    }

    Write-Host "Starting AI Reading Companion server on $BaseUrl ..." -ForegroundColor Cyan
    $argsList = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", $ServerScript, "-Port", [string]$Port)
    if ($EnableAutoShutdown) {
        $argsList += "-AutoShutdown"
    }
    if ($OpenBrowser) {
        $argsList += "-OpenBrowser"
    }
    $proc = Start-Process -FilePath "powershell.exe" -ArgumentList $argsList -WorkingDirectory $RootDir -RedirectStandardOutput $LogFile -RedirectStandardError $ErrLogFile -WindowStyle Hidden -PassThru

    $deadline = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $deadline) {
        Start-Sleep -Milliseconds 80
        $check = Get-ReaderStatus
        if ($check.running) {
            Write-Host "Reader started! URL: $($check.url) | PID: $($check.pid) | Antigravity: $($check.antigravityMode) (available=$($check.antigravityAvailable)) | AutoStop: $($check.autoShutdown)" -ForegroundColor Green
            return $true
        }
        if ($proc.HasExited) {
            Write-Host "Error: Server process exited prematurely." -ForegroundColor Red
            if (Test-Path $ErrLogFile) {
                $errTxt = [System.IO.File]::ReadAllText($ErrLogFile, $Utf8NoBom).Trim()
                if ($errTxt) { Write-Host $errTxt -ForegroundColor Red }
            }
            return $false
        }
    }

    Write-Host "Error: Timed out waiting for Reader at $BaseUrl/api/health." -ForegroundColor Red
    return $false
}

function Stop-ReaderService {
    $st = Get-ReaderStatus
    $targetPid = $st.pid
    if ($st.running) {
        Write-Host "Stopping Reader server (PID $targetPid)..." -ForegroundColor Cyan
        try {
            $null = Invoke-RestMethod -Uri "$FastApiUrl/api/shutdown" -Method POST -TimeoutSec 3
        } catch {}
        $deadline = (Get-Date).AddSeconds(3)
        while ((Get-Date) -lt $deadline) {
            Start-Sleep -Milliseconds 100
            $check = Get-ReaderStatus
            if (-not $check.running) { break }
        }
    }

    if ($targetPid -gt 0) {
        $alive = Get-Process -Id $targetPid -ErrorAction SilentlyContinue
        if ($alive) {
            try { Stop-Process -Id $targetPid -Force -ErrorAction SilentlyContinue } catch {}
        }
    }

    if (Test-Path $PidFile) {
        Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
    }

    $after = Get-ReaderStatus
    if (-not $after.running) {
        Write-Host "Reader server stopped." -ForegroundColor Green
        return $true
    }
    Write-Host "Warning: Reader may still be listening on port $Port." -ForegroundColor Yellow
    return $false
}

function Show-StatusSummary {
    $st = Get-ReaderStatus
    $agyPath = Find-AgyExe
    Write-Host ""
    Write-Host "======================================================" -ForegroundColor Cyan
    Write-Host "  AI Reading Companion - Service Manager" -ForegroundColor White
    Write-Host "======================================================" -ForegroundColor Cyan
    if ($st.running) {
        Write-Host ("  Reader Server   : RUNNING  (PID {0}, AutoStop={1})  {2}" -f $st.pid, $st.autoShutdown, $st.url) -ForegroundColor Green
    } else {
        Write-Host "  Reader Server   : STOPPED" -ForegroundColor Yellow
    }
    if ($st.running) {
        $agColor = if ($st.antigravityAvailable) { "Green" } else { "Yellow" }
        Write-Host ("  Antigravity Svc : {0}  (available={1})" -f $st.antigravityMode, $st.antigravityAvailable) -ForegroundColor $agColor
    } else {
        $cliLabel = if ($agyPath) { "Installed ($agyPath)" } else { "Not installed" }
        Write-Host ("  Antigravity CLI : {0}" -f $cliLabel) -ForegroundColor Gray
    }
    $proxyLabel = if ($env:HTTPS_PROXY) { $env:HTTPS_PROXY } else { "(direct / none)" }
    Write-Host ("  System Proxy    : {0}" -f $proxyLabel) -ForegroundColor Gray
    Write-Host "======================================================" -ForegroundColor Cyan
}

Initialize-SystemProxyEnv

switch ($Action) {
    "launch" {
        # Silent double-click flow: avoid double PowerShell boot and skip blocking auth checks when cached
        if (Test-PortListening $Port) {
            $cur = Get-ReaderStatus
            if ($cur.running) {
                if (-not $NoBrowser) { Open-ReaderInBrowser }
                exit 0
            }
        }

        $hasSession = (-not [string]::IsNullOrEmpty($env:ANTIGRAVITY_LS_ADDRESS)) -and (-not [string]::IsNullOrEmpty($env:ANTIGRAVITY_CSRF_TOKEN))
        if (-not $hasSession) {
            $agy = Find-AgyExe
            $cachedSigned = if ($agy) { Read-AgyAuthCache $agy } else { $null }
            $signed = if ($null -ne $cachedSigned) { $cachedSigned } elseif ($agy) { Test-AgySignedIn $agy } else { $false }
            if ((-not $agy -or -not $signed) -and -not $NoBrowser) {
                # Only show a visible setup window if one-time Antigravity CLI install/sign-in is required
                $setupProc = Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $MyInvocation.MyCommand.Path, "-Action", "setup") -WorkingDirectory $RootDir -PassThru
                $setupProc.WaitForExit()
            }
        }

        # Run server.ps1 directly inside this already-hidden PowerShell process to eliminate a second cold boot
        if (-not (Test-Path $ServerScript -PathType Leaf)) {
            exit 1
        }
        & $ServerScript -Port $Port -OpenBrowser:(-not $NoBrowser) -AutoShutdown
        exit $LASTEXITCODE
    }
    "setup" {
        $res = Ensure-AntigravityCli -AllowInteractiveLogin
        Write-Host ("SETUP_DONE ready=" + $res.ready + " mode=" + $res.mode + " agyPath=" + $res.agyPath)
        exit $(if ($res.ready) { 0 } else { 1 })
    }
    "status" {
        $st = Get-ReaderStatus
        Show-StatusSummary
        exit $(if ($st.running) { 0 } else { 1 })
    }
    "open" {
        Open-ReaderInBrowser
        exit 0
    }
    "start" {
        $null = Ensure-AntigravityCli
        $ok = Start-ReaderService -OpenBrowser:(-not $NoBrowser) -EnableAutoShutdown:$AutoShutdown
        exit $(if ($ok) { 0 } else { 1 })
    }
    "stop" {
        $ok = Stop-ReaderService
        exit $(if ($ok) { 0 } else { 1 })
    }
    "restart" {
        $null = Stop-ReaderService
        $null = Ensure-AntigravityCli
        $ok = Start-ReaderService -OpenBrowser:(-not $NoBrowser) -EnableAutoShutdown:$AutoShutdown
        exit $(if ($ok) { 0 } else { 1 })
    }
    "interactive" {
        $null = Ensure-AntigravityCli -AllowInteractiveLogin
        $cur = Get-ReaderStatus
        if (-not $cur.running) {
            $null = Start-ReaderService -OpenBrowser:(-not $NoBrowser) -EnableAutoShutdown:$AutoShutdown
        } elseif (-not $NoBrowser) {
            Open-ReaderInBrowser
        }

        while ($true) {
            Show-StatusSummary
            Write-Host "  [1] Open Reader in Browser"
            Write-Host "  [2] Restart Reader & Refresh Antigravity Status"
            Write-Host "  [3] Stop Reader Service"
            Write-Host "  [4] Antigravity Sign-In / Re-check (agy login)"
            Write-Host "  [5] View Recent Server Logs"
            Write-Host "  [0] Exit Panel"
            Write-Host ""
            $choice = (Read-Host "Select an option [0-5]").Trim()
            switch ($choice) {
                "1" { Open-ReaderInBrowser }
                "2" {
                    $null = Stop-ReaderService
                    $null = Ensure-AntigravityCli
                    $null = Start-ReaderService -EnableAutoShutdown:$AutoShutdown
                    try { $null = Invoke-RestMethod -Uri "$BaseUrl/api/antigravity/status?refresh=1" -Method GET -TimeoutSec 10 } catch {}
                }
                "3" { $null = Stop-ReaderService }
                "4" {
                    $agy = Find-AgyExe
                    if (-not $agy) { $agy = Install-AntigravityCli }
                    if ($agy) {
                        & $agy login
                        try { $null = Invoke-RestMethod -Uri "$BaseUrl/api/antigravity/status?refresh=1" -Method GET -TimeoutSec 10 } catch {}
                    }
                }
                "5" {
                    Write-Host "--- server.log (last 20 lines) ---" -ForegroundColor Gray
                    if (Test-Path $LogFile) { Get-Content $LogFile -Tail 20 } else { Write-Host "(empty)" }
                    Write-Host "--- server.err.log (last 20 lines) ---" -ForegroundColor Gray
                    if (Test-Path $ErrLogFile) { Get-Content $ErrLogFile -Tail 20 } else { Write-Host "(empty)" }
                    Read-Host "Press Enter to continue" | Out-Null
                }
                "0" { exit 0 }
                default { Write-Host "Invalid selection." -ForegroundColor Yellow }
            }
        }
    }
}
