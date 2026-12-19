param(
    [string]$ShortcutName = "AI Reader"
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RootDir = Split-Path -Parent $ScriptDir
$VbsPath = Join-Path $ScriptDir "launch-hidden.vbs"
$AssetsDir = Join-Path $RootDir "assets"
$SourceIconPath = Join-Path $AssetsDir "ai-reader.ico"
$IconCacheDir = Join-Path $AssetsDir ".icon-cache"
$ShortcutPath = Join-Path $RootDir ($ShortcutName + ".lnk")
$WscriptExe = Join-Path $env:SystemRoot "System32\wscript.exe"

if (-not (Test-Path $VbsPath -PathType Leaf)) {
    throw "Missing launcher script: $VbsPath"
}

if (-not ("ShellNotify" -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class ShellNotify {
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    public static extern void SHChangeNotify(int wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    public static extern void SHChangeNotify(int wEventId, uint uFlags, string dwItem1, IntPtr dwItem2);
}
"@
}

# Copy the icon under a content-hashed filename so Windows Explorer does not serve a stale cached bitmap for the same path.
$ResolvedIconPath = ""
if (Test-Path $SourceIconPath -PathType Leaf) {
    $hash8 = (Get-FileHash -Path $SourceIconPath -Algorithm SHA256).Hash.Substring(0, 8).ToLowerInvariant()
    if (-not (Test-Path $IconCacheDir -PathType Container)) {
        New-Item -ItemType Directory -Path $IconCacheDir -Force | Out-Null
    }
    try {
        $dirInfo = Get-Item -Path $IconCacheDir -Force
        $dirInfo.Attributes = $dirInfo.Attributes -bor [System.IO.FileAttributes]::Hidden
    } catch {}

    $CachedIconPath = Join-Path $IconCacheDir ("ai-reader-" + $hash8 + ".ico")
    Get-ChildItem -Path $IconCacheDir -Filter "ai-reader-*.ico" -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -ne $CachedIconPath } |
        ForEach-Object { Remove-Item -Path $_.FullName -Force -ErrorAction SilentlyContinue }

    Copy-Item -Path $SourceIconPath -Destination $CachedIconPath -Force
    $ResolvedIconPath = $CachedIconPath
}

# Remove existing shortcut and notify shell before recreating so Explorer drops its cached entry.
if (Test-Path $ShortcutPath -PathType Leaf) {
    Remove-Item -Path $ShortcutPath -Force
    [ShellNotify]::SHChangeNotify(0x00000004, 0x1005, $ShortcutPath, [IntPtr]::Zero) # SHCNE_DELETE | SHCNF_PATHW | SHCNF_FLUSH
}

$wsh = New-Object -ComObject WScript.Shell
$sc = $wsh.CreateShortcut($ShortcutPath)
$sc.TargetPath = $WscriptExe
$sc.Arguments = "//B //Nologo `"$VbsPath`""
$sc.WorkingDirectory = $RootDir
$sc.Description = "AI Reading Companion - Silent Launcher"
$sc.WindowStyle = 7
if ($ResolvedIconPath) {
    $sc.IconLocation = "$ResolvedIconPath,0"
}
$sc.Save()

# Broadcast shell refresh events so open Explorer windows redraw immediately without restarting explorer.exe.
[ShellNotify]::SHChangeNotify(0x00000002, 0x1005, $ShortcutPath, [IntPtr]::Zero) # SHCNE_CREATE
[ShellNotify]::SHChangeNotify(0x00002000, 0x1005, $ShortcutPath, [IntPtr]::Zero) # SHCNE_UPDATEITEM
[ShellNotify]::SHChangeNotify(0x00001000, 0x1005, $RootDir, [IntPtr]::Zero)      # SHCNE_UPDATEDIR
[ShellNotify]::SHChangeNotify(0x08000000, 0x1000, [IntPtr]::Zero, [IntPtr]::Zero) # SHCNE_ASSOCCHANGED | SHCNF_FLUSH

try { & ie4uinit.exe -ClearIconCache 2>$null } catch {}
try { & ie4uinit.exe -show 2>$null } catch {}

Write-Host ("Created shortcut: " + $ShortcutPath) -ForegroundColor Green
Write-Host ("  Target : " + $sc.TargetPath + " " + $sc.Arguments) -ForegroundColor Gray
Write-Host ("  Icon   : " + $sc.IconLocation) -ForegroundColor Gray
