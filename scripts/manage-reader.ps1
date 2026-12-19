param(
    [ValidateSet("launch", "interactive", "start", "stop", "restart", "status", "setup", "open")]
    [string]$Action = "launch",
    [int]$Port = 8765,
    [switch]$AutoShutdown,
    [switch]$NoBrowser,
    [switch]$BrowserMode
)

$ErrorActionPreference = "Stop"
[System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12
$env:PYTHONUTF8 = "1"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RootDir = Split-Path -Parent $ScriptDir
$EnsurePythonScript = Join-Path $ScriptDir "ensure-python-win.ps1"
$ServerScript = Join-Path $RootDir "server.py"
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

# Load portable Python runtime bootstrapper and proxy helpers
. $EnsurePythonScript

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
        # Trust cached auth for 24h during fast launch; server.py refreshes it asynchronously in background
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

function Invoke-LocalJsonRequest([string]$Uri, [string]$Method = "GET", [int]$TimeoutMs = 2000) {
    $req = [System.Net.HttpWebRequest]::Create($Uri)
    $req.Method = $Method
    $req.Timeout = $TimeoutMs
    $req.ReadWriteTimeout = $TimeoutMs
    # Explicitly bypass system HTTP proxy for local 127.0.0.1 control calls
    $req.Proxy = $null
    if ($Method -eq "POST") { $req.ContentLength = 0 }
    $resp = [System.Net.HttpWebResponse]$req.GetResponse()
    try {
        $sr = New-Object System.IO.StreamReader($resp.GetResponseStream(), $Utf8NoBom)
        $txt = $sr.ReadToEnd()
        $sr.Close()
        return ($txt | ConvertFrom-Json)
    } finally {
        $resp.Close()
    }
}

function Get-ReaderStatus {
    $recordedPid = Get-RecordedPid
    $health = $null
    if (Test-PortListening $Port) {
        try {
            $health = Invoke-LocalJsonRequest -Uri "$FastApiUrl/api/health" -Method "GET" -TimeoutMs 2000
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

function Find-DesktopAppExe {
    $candidates = @(
        (Join-Path $RootDir ".runtime\desktop\AI Reader.exe"),
        (Join-Path $RootDir "src-tauri\target\release\ai-reader-desktop.exe")
    )
    foreach ($cand in $candidates) {
        if (-not [string]::IsNullOrWhiteSpace($cand) -and (Test-Path $cand -PathType Leaf)) {
            return $cand
        }
    }
    return ""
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
        Write-Host "Error: server.py not found at $ServerScript" -ForegroundColor Red
        return $false
    }

    $pyExe = Ensure-ReaderPython -Quiet
    Write-Host "Starting AI Reading Companion Python server on $BaseUrl ..." -ForegroundColor Cyan
    $argsList = @("`"$ServerScript`"", "--port", [string]$Port)
    if ($EnableAutoShutdown) {
        $argsList += "--auto-shutdown"
    }
    if ($OpenBrowser) {
        $argsList += "--open-browser"
    }
    $proc = Start-Process -FilePath $pyExe -ArgumentList $argsList -WorkingDirectory $RootDir -RedirectStandardOutput $LogFile -RedirectStandardError $ErrLogFile -WindowStyle Hidden -PassThru

    $deadline = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $deadline) {
        Start-Sleep -Milliseconds 80
        $check = Get-ReaderStatus
        if ($check.running) {
            Write-Host "Reader started! URL: $($check.url) | PID: $($check.pid) | Antigravity: $($check.antigravityMode) (available=$($check.antigravityAvailable)) | AutoStop: $($check.autoShutdown)" -ForegroundColor Green
            return $true
        }
        if ($proc.HasExited) {
            Write-Host "Error: Python server process exited prematurely." -ForegroundColor Red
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
            $null = Invoke-LocalJsonRequest -Uri "$FastApiUrl/api/shutdown" -Method "POST" -TimeoutMs 3000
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
        if ($alive -and $alive.ProcessName -match '(?i)^python') {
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
    $pyLabel = if (Test-PortablePythonReady) {
        "Portable 3.12 ($($script:PortablePythonExe))"
    } else {
        "Not bootstrapped yet (auto-downloads on first start)"
    }
    Write-Host ""
    Write-Host "======================================================" -ForegroundColor Cyan
    Write-Host "  AI Reading Companion - Service Manager" -ForegroundColor White
    Write-Host "======================================================" -ForegroundColor Cyan
    if ($st.running) {
        Write-Host ("  Reader Server   : RUNNING  (PID {0}, AutoStop={1})  {2}" -f $st.pid, $st.autoShutdown, $st.url) -ForegroundColor Green
    } else {
        Write-Host "  Reader Server   : STOPPED" -ForegroundColor Yellow
    }
    Write-Host ("  Python Runtime  : {0}" -f $pyLabel) -ForegroundColor Gray
    $desktopExe = Find-DesktopAppExe
    $desktopLabel = if ($desktopExe) { "READY ($desktopExe)" } else { "Not built yet (run scripts\build-desktop-win.ps1)" }
    Write-Host ("  Desktop App     : {0}" -f $desktopLabel) -ForegroundColor Gray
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
        # Silent double-click flow: spawn lightweight Python server hidden and exit PowerShell immediately
        if (Test-PortListening $Port) {
            $cur = Get-ReaderStatus
            if ($cur.running) {
                if (-not $NoBrowser) {
                    $desktopExe = if (-not $BrowserMode) { Find-DesktopAppExe } else { "" }
                    if ($desktopExe) {
                        $env:AI_READER_PORT = [string]$Port
                        Start-Process -FilePath $desktopExe -WorkingDirectory $RootDir | Out-Null
                    } else {
                        Open-ReaderInBrowser
                    }
                }
                exit 0
            }
        }

        $portableReady = Test-PortablePythonReady
        $hasSession = (-not [string]::IsNullOrEmpty($env:ANTIGRAVITY_LS_ADDRESS)) -and (-not [string]::IsNullOrEmpty($env:ANTIGRAVITY_CSRF_TOKEN))
        $needAgySetup = $false
        if (-not $hasSession) {
            $agy = Find-AgyExe
            $cachedSigned = if ($agy) { Read-AgyAuthCache $agy } else { $null }
            $signed = if ($null -ne $cachedSigned) { $cachedSigned } elseif ($agy) { Test-AgySignedIn $agy } else { $false }
            if (-not $agy -or -not $signed) {
                $needAgySetup = $true
            }
        }

        if (-not $portableReady -or $needAgySetup) {
            if (-not $NoBrowser) {
                # Show visible one-time setup console for portable Python download and/or Antigravity sign-in
                $setupProc = Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$($MyInvocation.MyCommand.Path)`"", "-Action", "setup") -WorkingDirectory $RootDir -PassThru
                $setupProc.WaitForExit()
            } else {
                $null = Ensure-ReaderPython -Quiet
            }
        }

        if (-not $BrowserMode -and -not $NoBrowser) {
            $desktopExe = Find-DesktopAppExe
            if ($desktopExe) {
                $env:AI_READER_PORT = [string]$Port
                Start-Process -FilePath $desktopExe -WorkingDirectory $RootDir | Out-Null
                exit 0
            }
        }

        $ok = Start-ReaderService -OpenBrowser:(-not $NoBrowser) -EnableAutoShutdown
        exit $(if ($ok) { 0 } else { 1 })
    }
    "setup" {
        $pyExe = Ensure-ReaderPython
        Write-Host ("PYTHON_READY path=" + $pyExe) -ForegroundColor Green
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
        $null = Ensure-ReaderPython -Quiet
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
        $null = Ensure-ReaderPython -Quiet
        $null = Ensure-AntigravityCli
        $ok = Start-ReaderService -OpenBrowser:(-not $NoBrowser) -EnableAutoShutdown:$AutoShutdown
        exit $(if ($ok) { 0 } else { 1 })
    }
    "interactive" {
        $null = Ensure-ReaderPython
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
            Write-Host "  [6] Build / Launch Native Desktop App (Tauri v2)"
            Write-Host "  [0] Exit Panel"
            Write-Host ""
            $choice = (Read-Host "Select an option [0-6]").Trim()
            switch ($choice) {
                "1" { Open-ReaderInBrowser }
                "2" {
                    $null = Stop-ReaderService
                    $null = Ensure-AntigravityCli
                    $null = Start-ReaderService -EnableAutoShutdown:$AutoShutdown
                    try { $null = Invoke-LocalJsonRequest -Uri "$FastApiUrl/api/antigravity/status?refresh=1" -Method "GET" -TimeoutMs 10000 } catch {}
                }
                "3" { $null = Stop-ReaderService }
                "4" {
                    $agy = Find-AgyExe
                    if (-not $agy) { $agy = Install-AntigravityCli }
                    if ($agy) {
                        & $agy login
                        try { $null = Invoke-LocalJsonRequest -Uri "$FastApiUrl/api/antigravity/status?refresh=1" -Method "GET" -TimeoutMs 10000 } catch {}
                    }
                }
                "5" {
                    Write-Host "--- server.log (last 20 lines) ---" -ForegroundColor Gray
                    if (Test-Path $LogFile) { Get-Content $LogFile -Tail 20 } else { Write-Host "(empty)" }
                    Write-Host "--- server.err.log (last 20 lines) ---" -ForegroundColor Gray
                    if (Test-Path $ErrLogFile) { Get-Content $ErrLogFile -Tail 20 } else { Write-Host "(empty)" }
                    Read-Host "Press Enter to continue" | Out-Null
                }
                "6" {
                    $desktopExe = Find-DesktopAppExe
                    if (-not $desktopExe) {
                        $buildScript = Join-Path $ScriptDir "build-desktop-win.ps1"
                        if (Test-Path $buildScript -PathType Leaf) {
                            & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $buildScript
                            $desktopExe = Find-DesktopAppExe
                        }
                    }
                    if ($desktopExe) {
                        $env:AI_READER_PORT = [string]$Port
                        Start-Process -FilePath $desktopExe -WorkingDirectory $RootDir | Out-Null
                        Write-Host "Launched native desktop app: $desktopExe" -ForegroundColor Green
                    }
                }
                "0" { exit 0 }
                default { Write-Host "Invalid selection." -ForegroundColor Yellow }
            }
        }
    }
}
