param(
    [string]$ShortcutName = "AI Reader"
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RootDir = Split-Path -Parent $ScriptDir
$VbsPath = Join-Path $ScriptDir "launch-hidden.vbs"
$IconPath = Join-Path (Join-Path $RootDir "assets") "ai-reader.ico"
$ShortcutPath = Join-Path $RootDir ($ShortcutName + ".lnk")
$WscriptExe = Join-Path $env:SystemRoot "System32\wscript.exe"

if (-not (Test-Path $VbsPath -PathType Leaf)) {
    throw "Missing launcher script: $VbsPath"
}

$wsh = New-Object -ComObject WScript.Shell
$sc = $wsh.CreateShortcut($ShortcutPath)
$sc.TargetPath = $WscriptExe
$sc.Arguments = "//B //Nologo `"$VbsPath`""
$sc.WorkingDirectory = $RootDir
$sc.Description = "AI Reading Companion - Silent Launcher"
$sc.WindowStyle = 7
if (Test-Path $IconPath -PathType Leaf) {
    $sc.IconLocation = "$IconPath,0"
}
$sc.Save()

Write-Host ("Created shortcut: " + $ShortcutPath) -ForegroundColor Green
Write-Host ("  Target : " + $sc.TargetPath + " " + $sc.Arguments) -ForegroundColor Gray
Write-Host ("  Icon   : " + $sc.IconLocation) -ForegroundColor Gray
