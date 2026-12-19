# Zero-admin Windows portable Python 3.12 runtime bootstrapper for AI Reading Companion.
# Can be dot-sourced by manage-reader.ps1 / run-tests.ps1 or invoked directly.
param(
    [switch]$Quiet,
    [switch]$ForceBootstrap,
    [switch]$PrintPathOnly
)

$ErrorActionPreference = "Stop"
[System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12

$script:EnsurePyScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$script:EnsurePyRootDir = Split-Path -Parent $script:EnsurePyScriptDir
$script:PortablePythonVersion = "3.12.10"
$script:PortablePythonSha256 = @{
    amd64 = "4ACBED6DD1C744B0376E3B1CF57CE906F9DC9E95E68824584C8099A63025A3C3"
    arm64 = "3065EFC3D382D1CDA66757AC71ADE11904FA6E350F5A97EB74811ACD71BA5532"
}
$script:PortablePythonDir = Join-Path $script:EnsurePyRootDir ".runtime\python-win"
$script:PortablePythonExe = Join-Path $script:PortablePythonDir "python.exe"
$script:PortableSentinel = Join-Path $script:PortablePythonDir ".bootstrapped.json"
$script:EnsurePyUtf8NoBom = New-Object System.Text.UTF8Encoding($false)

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

function Test-PortablePythonReady {
    return ((Test-Path $script:PortablePythonExe -PathType Leaf) -and (Test-Path $script:PortableSentinel -PathType Leaf))
}

function Test-PythonExecutableValid([string]$ExePath) {
    if ([string]::IsNullOrWhiteSpace($ExePath) -or -not (Test-Path $ExePath -PathType Leaf)) {
        return $false
    }
    # Explicitly reject Microsoft Store App Execution Alias stubs under WindowsApps
    if ($ExePath -match '(?i)\\WindowsApps\\') {
        return $false
    }
    try {
        $out = & $ExePath -c "import sys, json, ssl, urllib.request, zipfile, sqlite3, xml.etree.ElementTree; assert sys.version_info >= (3, 10); print('PORTABLE_PY_OK')" 2>$null
        return ($LASTEXITCODE -eq 0 -and (($out -join "`n") -match 'PORTABLE_PY_OK'))
    } catch {
        return $false
    }
}

function Find-FallbackSystemPython {
    $candidates = New-Object System.Collections.Generic.List[string]
    foreach ($cmdName in @("python", "python3")) {
        try {
            $cmds = Get-Command $cmdName -All -ErrorAction SilentlyContinue
            foreach ($c in $cmds) {
                if ($c -and $c.Source -and ($c.Source -notmatch '(?i)\\WindowsApps\\')) {
                    if (-not $candidates.Contains($c.Source)) {
                        $candidates.Add($c.Source)
                    }
                }
            }
        } catch {}
    }
    $commonPaths = @(
        (Join-Path $env:LOCALAPPDATA "Programs\Python\Python313\python.exe"),
        (Join-Path $env:LOCALAPPDATA "Programs\Python\Python312\python.exe"),
        (Join-Path $env:LOCALAPPDATA "Programs\Python\Python311\python.exe"),
        (Join-Path $env:LOCALAPPDATA "Programs\Python\Python310\python.exe"),
        "C:\Program Files\Python313\python.exe",
        "C:\Program Files\Python312\python.exe",
        "C:\Program Files\Python311\python.exe",
        "C:\Program Files\Python310\python.exe"
    )
    foreach ($cp in $commonPaths) {
        if (-not [string]::IsNullOrWhiteSpace($cp) -and (Test-Path $cp -PathType Leaf) -and -not $candidates.Contains($cp)) {
            $candidates.Add($cp)
        }
    }
    foreach ($cand in $candidates) {
        if (Test-PythonExecutableValid $cand) {
            return $cand
        }
    }
    return ""
}

function Ensure-ReaderPython {
    param(
        [switch]$Quiet,
        [switch]$ForceBootstrap
    )

    # Fast path (<1ms): return already-bootstrapped project-local portable Python
    if (-not $ForceBootstrap -and (Test-PortablePythonReady)) {
        return $script:PortablePythonExe
    }

    Initialize-SystemProxyEnv

    $arch = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "amd64" }
    $ver = $script:PortablePythonVersion
    $zipName = "python-$ver-embed-$arch.zip"
    $urls = @(
        "https://www.python.org/ftp/python/$ver/$zipName",
        "https://registry.npmmirror.com/-/binary/python/$ver/$zipName"
    )

    $runtimeRoot = Join-Path $script:EnsurePyRootDir ".runtime"
    if (-not (Test-Path $runtimeRoot)) {
        New-Item -ItemType Directory -Force -Path $runtimeRoot | Out-Null
    }
    $stageDir = Join-Path $runtimeRoot "python-win.tmp"
    $zipTmp = Join-Path $env:TEMP ("ai_reader_py_" + [Guid]::NewGuid().ToString("N").Substring(0, 8) + ".zip")

    $downloaded = $false
    $lastErr = ""
    foreach ($u in $urls) {
        try {
            if (-not $Quiet) {
                Write-Host "Bootstrapping portable Python $ver ($arch) from $u ..." -ForegroundColor Cyan
            }
            if (Test-Path $zipTmp) { Remove-Item $zipTmp -Force -ErrorAction SilentlyContinue }
            if (-not [string]::IsNullOrWhiteSpace($env:HTTPS_PROXY)) {
                Invoke-WebRequest -Uri $u -OutFile $zipTmp -Proxy $env:HTTPS_PROXY -UseBasicParsing -TimeoutSec 60
            } else {
                Invoke-WebRequest -Uri $u -OutFile $zipTmp -UseBasicParsing -TimeoutSec 60
            }
            if ((Test-Path $zipTmp -PathType Leaf) -and (Get-Item $zipTmp).Length -gt 5000000) {
                $expectedHash = [string]$script:PortablePythonSha256[$arch]
                $actualHash = (Get-FileHash -Path $zipTmp -Algorithm SHA256).Hash.ToUpperInvariant()
                if (-not [string]::IsNullOrWhiteSpace($expectedHash) -and $actualHash -ne $expectedHash) {
                    $lastErr = "SHA-256 mismatch for $u (expected $expectedHash, got $actualHash)"
                    Remove-Item $zipTmp -Force -ErrorAction SilentlyContinue
                    continue
                }
                $downloaded = $true
                break
            }
        } catch {
            $lastErr = $_.Exception.Message
        }
    }

    if (-not $downloaded) {
        if (Test-Path $zipTmp) { Remove-Item $zipTmp -Force -ErrorAction SilentlyContinue }
        $sysPy = Find-FallbackSystemPython
        if ($sysPy) {
            if (-not $Quiet) {
                Write-Host "Portable download unavailable ($lastErr); falling back to verified system Python: $sysPy" -ForegroundColor Yellow
            }
            return $sysPy
        }
        throw "Failed to bootstrap portable Python $ver ($arch) and no verified system Python >= 3.10 was found. Last error: $lastErr"
    }

    try {
        if (Test-Path $stageDir) {
            Remove-Item $stageDir -Recurse -Force -ErrorAction SilentlyContinue
        }
        New-Item -ItemType Directory -Force -Path $stageDir | Out-Null

        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [System.IO.Compression.ZipFile]::ExtractToDirectory($zipTmp, $stageDir)

        # Patch python312._pth with Windows backslash ..\.. so project root is always on sys.path
        $pthPath = Join-Path $stageDir "python312._pth"
        $pthContent = "python312.zip`n.`n..\..`nimport site`n"
        [System.IO.File]::WriteAllText($pthPath, $pthContent, $script:EnsurePyUtf8NoBom)

        $stagePy = Join-Path $stageDir "python.exe"
        if (-not (Test-PythonExecutableValid $stagePy)) {
            throw "Extracted portable Python failed standard-library smoke verification."
        }

        $sentinelObj = @{
            version = $ver
            arch = $arch
            bootstrappedAtUtc = [DateTime]::UtcNow.ToString("o")
        } | ConvertTo-Json -Compress
        [System.IO.File]::WriteAllText((Join-Path $stageDir ".bootstrapped.json"), $sentinelObj, $script:EnsurePyUtf8NoBom)

        if (Test-Path $script:PortablePythonDir) {
            Remove-Item $script:PortablePythonDir -Recurse -Force
        }
        Move-Item -Path $stageDir -Destination $script:PortablePythonDir

        if (-not $Quiet) {
            Write-Host "Portable Python $ver ($arch) ready at $($script:PortablePythonExe)" -ForegroundColor Green
        }
        return $script:PortablePythonExe
    } catch {
        if (Test-Path $stageDir) {
            Remove-Item $stageDir -Recurse -Force -ErrorAction SilentlyContinue
        }
        throw
    } finally {
        if (Test-Path $zipTmp) {
            Remove-Item $zipTmp -Force -ErrorAction SilentlyContinue
        }
    }
}

# Only execute immediately when invoked directly (not dot-sourced)
if ($MyInvocation.InvocationName -ne '.') {
    $resolvedPy = Ensure-ReaderPython -Quiet:($Quiet -or $PrintPathOnly) -ForceBootstrap:$ForceBootstrap
    if ($PrintPathOnly) {
        Write-Output $resolvedPy
    } else {
        Write-Host "Portable Python ready: $resolvedPy" -ForegroundColor Green
    }
}
