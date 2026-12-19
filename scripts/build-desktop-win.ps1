# Zero-admin Windows native Tauri v2 desktop builder for AI Reading Companion.
# Bootstraps user-space Rust + llvm-tools-preview + xwin MSVC/Windows SDK when VS Build Tools are absent.
param(
    [switch]$DebugBuild,
    [switch]$SkipShortcutRefresh
)

$ErrorActionPreference = "Stop"
[System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RootDir = Split-Path -Parent $ScriptDir
$EnsurePythonScript = Join-Path $ScriptDir "ensure-python-win.ps1"
$IconGenScript = Join-Path $ScriptDir "generate-tauri-icons.py"
$CargoToml = Join-Path $RootDir "src-tauri\Cargo.toml"
$RuntimeDir = Join-Path $RootDir ".runtime"
$XwinDir = Join-Path $RuntimeDir "xwin"
$DesktopOutDir = Join-Path $RuntimeDir "desktop"
$DesktopExeOut = Join-Path $DesktopOutDir "AI Reader.exe"

. $EnsurePythonScript
Initialize-SystemProxyEnv

$pyExe = Ensure-ReaderPython -Quiet
Write-Host "[1/5] Generating Tauri v2 RGBA icons..." -ForegroundColor Cyan
& $pyExe $IconGenScript
if ($LASTEXITCODE -ne 0) {
    throw "Icon generation failed with exit code $LASTEXITCODE"
}

$cargoBinDir = Join-Path $env:USERPROFILE ".cargo\bin"
if (Test-Path $cargoBinDir -PathType Container) {
    $env:PATH = "$cargoBinDir;$env:PATH"
}

$cargoExe = (Get-Command cargo -ErrorAction SilentlyContinue).Source
if (-not $cargoExe) {
    Write-Host "[2/5] Bootstrapping user-space Rust stable toolchain (zero-admin)..." -ForegroundColor Cyan
    $rustupUrl = "https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe"
    $rustupTmp = Join-Path $env:TEMP ("rustup-init-" + [Guid]::NewGuid().ToString("N").Substring(0, 8) + ".exe")
    try {
        if (-not [string]::IsNullOrWhiteSpace($env:HTTPS_PROXY)) {
            Invoke-WebRequest -Uri $rustupUrl -OutFile $rustupTmp -Proxy $env:HTTPS_PROXY -UseBasicParsing -TimeoutSec 120
        } else {
            Invoke-WebRequest -Uri $rustupUrl -OutFile $rustupTmp -UseBasicParsing -TimeoutSec 120
        }
        & $rustupTmp -y --default-toolchain stable-x86_64-pc-windows-msvc --profile minimal --no-modify-path
        if ($LASTEXITCODE -ne 0) {
            throw "rustup-init failed with exit code $LASTEXITCODE"
        }
    } finally {
        Remove-Item $rustupTmp -Force -ErrorAction SilentlyContinue
    }
    $env:PATH = "$cargoBinDir;$env:PATH"
    $cargoExe = (Get-Command cargo -ErrorAction Stop).Source
} else {
    Write-Host "[2/5] Found Cargo: $cargoExe" -ForegroundColor Green
}

function Test-NativeMsvcSdkPresent {
    $linkCmd = Get-Command link.exe -ErrorAction SilentlyContinue
    if ($linkCmd -and $linkCmd.Source -and ($linkCmd.Source -match '(?i)\\VC\\Tools\\MSVC\\')) {
        return $true
    }
    $vswhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio\Installer\vswhere.exe"
    if ($vswhere -and (Test-Path $vswhere -PathType Leaf)) {
        try {
            $vcPath = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath 2>$null
            if (-not [string]::IsNullOrWhiteSpace($vcPath)) { return $true }
        } catch {}
    }
    return $false
}

if (-not (Test-NativeMsvcSdkPresent)) {
    Write-Host "[3/5] Visual Studio C++ Build Tools absent; configuring zero-admin rust-lld + xwin SDK + portable LLVM..." -ForegroundColor Cyan
    & rustup component add llvm-tools-preview
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to install rustup llvm-tools-preview component"
    }

    $sysroot = (& rustc --print sysroot).Trim()
    $llvmBinDir = Join-Path $sysroot "lib\rustlib\x86_64-pc-windows-msvc\bin"
    $rustLld = Join-Path $llvmBinDir "rust-lld.exe"
    if (-not (Test-Path $rustLld -PathType Leaf)) {
        $foundLld = Get-ChildItem -Path $sysroot -Recurse -Filter "rust-lld.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($foundLld) { $rustLld = $foundLld.FullName }
    }
    if (-not (Test-Path $rustLld -PathType Leaf)) {
        throw "Could not locate rust-lld.exe inside Rust sysroot: $sysroot"
    }

    New-Item -ItemType Directory -Force -Path $XwinDir | Out-Null
    $xwinExe = Join-Path $XwinDir "xwin.exe"
    $xwinSplat = Join-Path $XwinDir "splat"
    $xwinCache = Join-Path $XwinDir "cache"
    $kernel32Lib = Join-Path $xwinSplat "sdk\lib\um\x86_64\kernel32.lib"

    if (-not (Test-Path $xwinExe -PathType Leaf)) {
        $xwinVer = "0.10.0"
        $xwinUrl = "https://github.com/Jake-Shadle/xwin/releases/download/$xwinVer/xwin-$xwinVer-x86_64-pc-windows-msvc.tar.gz"
        $xwinSha = "96E83665EF5C1406AABD0BE603A8D08E67E604F36FDA630B6807EE948A614E26"
        $xwinTgz = Join-Path $XwinDir "xwin.tar.gz"
        Write-Host "  Downloading xwin $xwinVer (user-space Windows SDK/CRT fetcher)..." -ForegroundColor Gray
        if (-not [string]::IsNullOrWhiteSpace($env:HTTPS_PROXY)) {
            Invoke-WebRequest -Uri $xwinUrl -OutFile $xwinTgz -Proxy $env:HTTPS_PROXY -UseBasicParsing -TimeoutSec 120
        } else {
            Invoke-WebRequest -Uri $xwinUrl -OutFile $xwinTgz -UseBasicParsing -TimeoutSec 120
        }
        $actualSha = (Get-FileHash -Path $xwinTgz -Algorithm SHA256).Hash.ToUpperInvariant()
        if ($actualSha -ne $xwinSha) {
            Remove-Item $xwinTgz -Force -ErrorAction SilentlyContinue
            throw "xwin SHA-256 mismatch (expected $xwinSha, got $actualSha)"
        }
        & $pyExe -c "import pathlib, tarfile; tf = tarfile.open(r'$xwinTgz', 'r:gz'); m = [x for x in tf.getmembers() if x.name.endswith('xwin.exe')][0]; pathlib.Path(r'$xwinExe').write_bytes(tf.extractfile(m).read()); tf.close()"
        Remove-Item $xwinTgz -Force -ErrorAction SilentlyContinue
    }

    $ucrtLib = Join-Path $xwinSplat "sdk\lib\ucrt\x86_64\ucrt.lib"
    $msvcrtLib = Join-Path $xwinSplat "crt\lib\x86_64\msvcrt.lib"
    $winHeader = Join-Path $xwinSplat "sdk\include\um\windows.h"

    if (-not ((Test-Path $kernel32Lib -PathType Leaf) -and (Test-Path $ucrtLib -PathType Leaf) -and (Test-Path $msvcrtLib -PathType Leaf) -and (Test-Path $winHeader -PathType Leaf))) {
        Write-Host "  Downloading MSVC CRT + Windows SDK headers/libs via xwin splat (cached in .runtime\xwin)..." -ForegroundColor Gray
        $prevPref = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        & $xwinExe --accept-license --cache-dir $xwinCache splat --disable-symlinks --output $xwinSplat
        $ErrorActionPreference = $prevPref
        if (-not ((Test-Path $kernel32Lib -PathType Leaf) -and (Test-Path $ucrtLib -PathType Leaf) -and (Test-Path $msvcrtLib -PathType Leaf) -and (Test-Path $winHeader -PathType Leaf))) {
            throw "xwin splat failed to materialize required Windows SDK and CRT libraries"
        }
    }

    # Bootstrap portable llvm-mingw in user space for llvm-rc.exe, clang-cl.exe, and llvm-lib.exe
    $llvmBaseDir = Join-Path $RuntimeDir "llvm-mingw"
    $llvmRoot = Join-Path $llvmBaseDir "llvm-mingw-20261215-ucrt-x86_64"
    $llvmMingwBin = Join-Path $llvmRoot "bin"
    $llvmRcPath = Join-Path $llvmMingwBin "llvm-rc.exe"
    $clangClPath = Join-Path $llvmMingwBin "clang-cl.exe"
    $llvmLibPath = Join-Path $llvmMingwBin "llvm-lib.exe"

    if (-not ((Test-Path $llvmRcPath -PathType Leaf) -and (Test-Path $llvmLibPath -PathType Leaf))) {
        $llvmUrl = "https://github.com/mstorsjo/llvm-mingw/releases/download/20261215/llvm-mingw-20261215-ucrt-x86_64.zip"
        $llvmSha = "3A8A99A53BA23F48E8F9C41214E3170A97AEB1B0B7D9DD2EB4E2C514669A2797"
        $llvmZip = Join-Path $RuntimeDir "llvm-mingw.zip"
        New-Item -ItemType Directory -Force -Path $llvmBaseDir | Out-Null
        Write-Host "  Downloading portable llvm-mingw 20261215 (cached in .runtime\llvm-mingw)..." -ForegroundColor Gray
        if (-not [string]::IsNullOrWhiteSpace($env:HTTPS_PROXY)) {
            Invoke-WebRequest -Uri $llvmUrl -OutFile $llvmZip -Proxy $env:HTTPS_PROXY -UseBasicParsing -TimeoutSec 300
        } else {
            Invoke-WebRequest -Uri $llvmUrl -OutFile $llvmZip -UseBasicParsing -TimeoutSec 300
        }
        $actualLlvmSha = (Get-FileHash -Path $llvmZip -Algorithm SHA256).Hash.ToUpperInvariant()
        if ($actualLlvmSha -ne $llvmSha) {
            Remove-Item $llvmZip -Force -ErrorAction SilentlyContinue
            throw "llvm-mingw SHA-256 mismatch (expected $llvmSha, got $actualLlvmSha)"
        }
        Write-Host "  Extracting portable llvm-mingw..." -ForegroundColor Gray
        & $pyExe -c "import zipfile; zf = zipfile.ZipFile(r'$llvmZip', 'r'); zf.extractall(r'$llvmBaseDir'); zf.close()"
        Remove-Item $llvmZip -Force -ErrorAction SilentlyContinue
    }

    if (-not (Test-Path $clangClPath -PathType Leaf)) {
        $rawClang = Get-ChildItem -Path $llvmMingwBin -Filter "clang-*.exe" -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -match '^clang-\d+\.exe$' } |
            Select-Object -First 1
        if ($rawClang) {
            Copy-Item -Path $rawClang.FullName -Destination $clangClPath -Force
        } elseif (Test-Path (Join-Path $llvmMingwBin "clang.exe") -PathType Leaf) {
            Copy-Item -Path (Join-Path $llvmMingwBin "clang.exe") -Destination $clangClPath -Force
        }
    }
    if (-not ((Test-Path $llvmRcPath -PathType Leaf) -and (Test-Path $clangClPath -PathType Leaf) -and (Test-Path $llvmLibPath -PathType Leaf))) {
        throw "Portable llvm-mingw extraction missing expected binaries in $llvmMingwBin"
    }

    $env:PATH = "$env:PATH;$llvmMingwBin"
    $env:CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER = $rustLld
    $env:RC = $llvmRcPath
    $env:RC_x86_64_pc_windows_msvc = $llvmRcPath
    $env:CC_x86_64_pc_windows_msvc = $clangClPath
    $env:CXX_x86_64_pc_windows_msvc = $clangClPath
    $env:CFLAGS_x86_64_pc_windows_msvc = "--target=x86_64-pc-windows-msvc"
    $env:CXXFLAGS_x86_64_pc_windows_msvc = "--target=x86_64-pc-windows-msvc"
    $env:AR_x86_64_pc_windows_msvc = $llvmLibPath
    $env:LIB = (Join-Path $xwinSplat "crt\lib\x86_64") + ";" + (Join-Path $xwinSplat "sdk\lib\um\x86_64") + ";" + (Join-Path $xwinSplat "sdk\lib\ucrt\x86_64")
    $env:INCLUDE = (Join-Path $xwinSplat "crt\include") + ";" + (Join-Path $xwinSplat "sdk\include\ucrt") + ";" + (Join-Path $xwinSplat "sdk\include\um") + ";" + (Join-Path $xwinSplat "sdk\include\shared") + ";" + (Join-Path $xwinSplat "sdk\include\winrt")
} else {
    Write-Host "[3/5] Native Visual Studio C++ Build Tools detected." -ForegroundColor Green
}

Write-Host "[4/5] Compiling native Tauri v2 desktop binary..." -ForegroundColor Cyan
$cargoArgs = @("build", "--manifest-path", $CargoToml)
if (-not $DebugBuild) {
    $cargoArgs += "--release"
}
& cargo @cargoArgs
if ($LASTEXITCODE -ne 0) {
    throw "cargo build failed with exit code $LASTEXITCODE"
}

$profileDir = if ($DebugBuild) { "debug" } else { "release" }
$builtExe = Join-Path $RootDir "src-tauri\target\$profileDir\ai-reader-desktop.exe"
if (-not (Test-Path $builtExe -PathType Leaf)) {
    throw "Compiled binary missing at $builtExe"
}

New-Item -ItemType Directory -Force -Path $DesktopOutDir | Out-Null
Copy-Item -Path $builtExe -Destination $DesktopExeOut -Force
$sizeMb = [Math]::Round((Get-Item $DesktopExeOut).Length / 1MB, 2)

if (-not $SkipShortcutRefresh) {
    $shortcutScript = Join-Path $ScriptDir "create-shortcut.ps1"
    if (Test-Path $shortcutScript -PathType Leaf) {
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $shortcutScript | Out-Null
    }
}

Write-Host "[5/5] DESKTOP_BUILD_OK path=$DesktopExeOut sizeMB=$sizeMb" -ForegroundColor Green
