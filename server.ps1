param(
    [int]$Port = 8765,
    [switch]$OpenBrowser,
    [switch]$AutoShutdown,
    [int]$IdleGraceSeconds = 6,
    [string]$CustomDataDir = "",
    [string]$CustomPdfsDir = ""
)

$ErrorActionPreference = "Stop"
[System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.Web.Extensions

# Heavy optional assemblies (Speech, Compression, WinRT PDF) are lazy-loaded on first use for fast cold boot
$script:SpeechLoaded = $false
$script:CompressionLoaded = $false
$script:WinRtLoaded = $false
$script:AsTaskGeneric = $null
$script:AsTaskAction = $null

function Ensure-SpeechAssembly {
    if (-not $script:SpeechLoaded) {
        Add-Type -AssemblyName System.Speech
        $script:SpeechLoaded = $true
    }
}

function Ensure-CompressionAssembly {
    if (-not $script:CompressionLoaded) {
        Add-Type -AssemblyName System.IO.Compression
        $script:CompressionLoaded = $true
    }
}

function Ensure-WinRtPdfAssemblies {
    if (-not $script:WinRtLoaded) {
        Add-Type -AssemblyName System.Runtime.WindowsRuntime
        $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
        $null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
        $null = [Windows.Graphics.Imaging.BitmapEncoder, Windows.Graphics, ContentType = WindowsRuntime]
        $null = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]
        $null = [Windows.Data.Pdf.PdfPageRenderOptions, Windows.Data.Pdf, ContentType = WindowsRuntime]
        $null = [System.IO.WindowsRuntimeStreamExtensions]
        $winRtMethods = [System.WindowsRuntimeSystemExtensions].GetMethods()
        $script:AsTaskGeneric = ($winRtMethods | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
        $script:AsTaskAction  = ($winRtMethods | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' })[0]
        $script:WinRtLoaded = $true
    }
}

$JsonSerializer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
$JsonSerializer.MaxJsonLength = 67108864

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PublicDir = Join-Path $RootDir "public"
$PdfsDir = if (-not [string]::IsNullOrWhiteSpace($CustomPdfsDir)) { [System.IO.Path]::GetFullPath($CustomPdfsDir) } else { Join-Path $RootDir "pdfs" }
$DataDir = if (-not [string]::IsNullOrWhiteSpace($CustomDataDir)) { [System.IO.Path]::GetFullPath($CustomDataDir) } else { Join-Path $RootDir "data" }
$ArticlesDir = Join-Path $DataDir "articles"
$AudioDir = Join-Path $DataDir "audio"
$TmpJobsDir = Join-Path $DataDir "tmp_jobs"
$VocabFile = Join-Path $DataDir "vocab.json"
$PidFile = Join-Path $DataDir "server.pid"
$AuthCacheFile = Join-Path $DataDir "agy_auth_cache.json"
$ShelfIndexFile = Join-Path $DataDir "shelf_index.json"
$AntigravityJobs = @{}
$CancelledAntigravityJobs = @{}
$AgyWorkerPool = New-Object System.Collections.ArrayList
$AgyStatusCache = @{
    checkedAt = [DateTime]::MinValue
    result = $null
}
$AsyncAuthJob = @{
    process = $null
    outFile = ""
    errFile = ""
    agyPath = ""
    startedAt = [DateTime]::MinValue
}
$ShelfIndexCache = @{
    signature = ""
    json = ""
}
$SearchCorpusCache = @{
    signature = ""
    docs = @()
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

Initialize-SystemProxyEnv

foreach ($dir in @($PublicDir, $PdfsDir, $DataDir, $ArticlesDir, $AudioDir, $TmpJobsDir)) {
    if (-not (Test-Path $dir)) {
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
    }
}

$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
if (-not (Test-Path $VocabFile)) {
    [System.IO.File]::WriteAllText($VocabFile, "[]", $Utf8NoBom)
}

function Get-SafeId([string]$raw) {
    return ($raw -replace '[^a-zA-Z0-9_\-\.]', '_')
}

function Await-WinRt($WinRtTask, $ResultType) {
    $t = $script:AsTaskGeneric.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
    $t.Wait(-1) | Out-Null
    return $t.Result
}

function Await-WinRtAction($WinRtAction) {
    $t = $script:AsTaskAction.Invoke($null, @($WinRtAction))
    $t.Wait(-1) | Out-Null
}

function Render-PdfPagesToJpegs([string]$PdfPath, [int[]]$Pages, [string]$OutDir) {
    Ensure-WinRtPdfAssemblies
    if (-not (Test-Path $OutDir)) {
        New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
    }
    $renderedPaths = New-Object System.Collections.Generic.List[string]
    $file = Await-WinRt ([Windows.Storage.StorageFile]::GetFileFromPathAsync($PdfPath)) ([Windows.Storage.StorageFile])
    $pdf = Await-WinRt ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
    $totalPages = [int]$pdf.PageCount

    $targetPages = @()
    if (-not $Pages -or $Pages.Count -eq 0) {
        if ($totalPages -le 1) {
            $targetPages = @(1)
        } else {
            for ($p = 2; $p -le [Math]::Min(5, $totalPages); $p++) { $targetPages += $p }
        }
    } else {
        foreach ($p in $Pages) {
            $pi = [int]$p
            if ($pi -ge 1 -and $pi -le $totalPages) { $targetPages += $pi }
        }
    }
    if ($targetPages.Count -eq 0 -and $totalPages -ge 1) {
        $targetPages = @(1)
    }

    foreach ($pNum in $targetPages) {
        $page = $pdf.GetPage([uint32]($pNum - 1))
        $memStream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
        try {
            $opts = New-Object Windows.Data.Pdf.PdfPageRenderOptions
            # 1100px renders 2.6x faster and cuts vision upload size by ~32% while preserving crisp OCR legibility
            $opts.DestinationWidth = [uint32]1100
            $opts.BitmapEncoderId = [Windows.Graphics.Imaging.BitmapEncoder]::JpegEncoderId
            Await-WinRtAction ($page.RenderToStreamAsync($memStream, $opts))
            $memStream.Seek(0)
            $netStream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($memStream)
            $outPath = Join-Path $OutDir ("page_{0:D2}.jpg" -f $pNum)
            $fs = [System.IO.File]::Create($outPath)
            try {
                $netStream.CopyTo($fs)
            } finally {
                $fs.Close()
                $netStream.Close()
            }
            $renderedPaths.Add($outPath)
        } finally {
            $memStream.Dispose()
            $page.Dispose()
        }
    }
    return $renderedPaths.ToArray()
}

function Test-AntigravityAvailable {
    return (-not [string]::IsNullOrEmpty($env:ANTIGRAVITY_LS_ADDRESS)) -and (-not [string]::IsNullOrEmpty($env:ANTIGRAVITY_CSRF_TOKEN))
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

function Read-AgyAuthCacheFile([string]$AgyPath) {
    if ([string]::IsNullOrWhiteSpace($AgyPath) -or -not (Test-Path $AuthCacheFile -PathType Leaf)) {
        return $null
    }
    try {
        $raw = [System.IO.File]::ReadAllText($AuthCacheFile, $Utf8NoBom)
        $obj = $JsonSerializer.DeserializeObject($raw)
        if (-not $obj -or [string](Get-DictValue $obj "agyPath" "") -ne $AgyPath) { return $null }
        $tsStr = [string](Get-DictValue $obj "checkedAtUtc" "")
        $checkedUtc = [DateTime]::Parse($tsStr).ToUniversalTime()
        if (([DateTime]::UtcNow - $checkedUtc).TotalHours -lt 24) {
            return @{
                signedIn = [bool](Get-DictValue $obj "signedIn" $false)
                checkedAt = $checkedUtc
            }
        }
    } catch {}
    return $null
}

function Write-AgyAuthCacheFile([string]$AgyPath, [bool]$SignedIn) {
    try {
        $payload = (@{
            agyPath = $AgyPath
            signedIn = $SignedIn
            checkedAtUtc = [DateTime]::UtcNow.ToString("o")
        } | ConvertTo-Json -Compress)
        [System.IO.File]::WriteAllText($AuthCacheFile, $payload, $Utf8NoBom)
    } catch {}
}

function Start-AsyncAgyAuthCheck([string]$AgyPath) {
    if ([string]::IsNullOrWhiteSpace($AgyPath)) { return }
    if ($AsyncAuthJob.process -and -not $AsyncAuthJob.process.HasExited) { return }
    $tmpOut = Join-Path $TmpJobsDir ("agy_auth_" + [Guid]::NewGuid().ToString("N").Substring(0, 8) + ".txt")
    $tmpErr = Join-Path $TmpJobsDir ("agy_auth_" + [Guid]::NewGuid().ToString("N").Substring(0, 8) + ".err")
    try {
        $p = Start-Process -FilePath $AgyPath -ArgumentList @("login", "--status") -RedirectStandardOutput $tmpOut -RedirectStandardError $tmpErr -WindowStyle Hidden -PassThru
        $AsyncAuthJob.process = $p
        $AsyncAuthJob.outFile = $tmpOut
        $AsyncAuthJob.errFile = $tmpErr
        $AsyncAuthJob.agyPath = $AgyPath
        $AsyncAuthJob.startedAt = [DateTime]::UtcNow
    } catch {
        Remove-Item $tmpOut -Force -ErrorAction SilentlyContinue
        Remove-Item $tmpErr -Force -ErrorAction SilentlyContinue
    }
}

function Poll-AsyncAgyAuthCheck {
    $p = $AsyncAuthJob.process
    if (-not $p) { return }
    $elapsed = ([DateTime]::UtcNow - $AsyncAuthJob.startedAt).TotalSeconds
    if (-not $p.HasExited -and $elapsed -lt 10) { return }

    $signedIn = $false
    try {
        if (-not $p.HasExited) {
            try { $p.Kill() } catch {}
        } else {
            $outText = if (Test-Path $AsyncAuthJob.outFile) { [System.IO.File]::ReadAllText($AsyncAuthJob.outFile, $Utf8NoBom) } else { "" }
            if ($outText -match "Signed in") {
                $signedIn = $true
            } else {
                try { $signedIn = ($p.ExitCode -eq 0) } catch { $signedIn = $false }
            }
        }
        try { $p.Dispose() } catch {}
    } finally {
        if ($AsyncAuthJob.outFile) { Remove-Item $AsyncAuthJob.outFile -Force -ErrorAction SilentlyContinue }
        if ($AsyncAuthJob.errFile) { Remove-Item $AsyncAuthJob.errFile -Force -ErrorAction SilentlyContinue }
    }
    $agyP = $AsyncAuthJob.agyPath
    $AsyncAuthJob.process = $null
    $AsyncAuthJob.outFile = ""
    $AsyncAuthJob.errFile = ""

    $res = @{
        available = $signedIn
        mode = if ($signedIn) { "agy_cli" } else { "agy_cli_unauthenticated" }
        signedIn = $signedIn
        agyPath = $agyP
    }
    $AgyStatusCache.checkedAt = [DateTime]::UtcNow
    $AgyStatusCache.result = $res
    Write-AgyAuthCacheFile -AgyPath $agyP -SignedIn $signedIn
}

function Get-AntigravityBackendStatus([switch]$ForceRefresh, [switch]$NonBlocking) {
    Poll-AsyncAgyAuthCheck
    $agyPath = Find-AgyExe
    if (Test-AntigravityAvailable) {
        return @{
            available = $true
            mode = "conversation_service"
            signedIn = $true
            agyPath = $agyPath
        }
    }
    if ([string]::IsNullOrWhiteSpace($agyPath)) {
        return @{
            available = $false
            mode = "none"
            signedIn = $false
            agyPath = ""
        }
    }
    $now = [DateTime]::UtcNow
    if (-not $ForceRefresh -and $AgyStatusCache.result -and (($now - $AgyStatusCache.checkedAt).TotalSeconds -lt 120)) {
        return $AgyStatusCache.result
    }
    if (-not $ForceRefresh) {
        $diskCache = Read-AgyAuthCacheFile $agyPath
        if ($diskCache) {
            $res = @{
                available = $diskCache.signedIn
                mode = if ($diskCache.signedIn) { "agy_cli" } else { "agy_cli_unauthenticated" }
                signedIn = $diskCache.signedIn
                agyPath = $agyPath
            }
            $AgyStatusCache.checkedAt = $now
            $AgyStatusCache.result = $res
            if (($now - $diskCache.checkedAt).TotalMinutes -ge 5) {
                Start-AsyncAgyAuthCheck $agyPath
            }
            return $res
        }
        if ($NonBlocking) {
            Start-AsyncAgyAuthCheck $agyPath
            return @{
                available = $true
                mode = "agy_cli"
                signedIn = $true
                agyPath = $agyPath
            }
        }
    }

    $signedIn = $false
    $tmpOut = Join-Path $TmpJobsDir ("agy_status_" + [Guid]::NewGuid().ToString("N").Substring(0, 8) + ".txt")
    $tmpErr = Join-Path $TmpJobsDir ("agy_status_" + [Guid]::NewGuid().ToString("N").Substring(0, 8) + ".err")
    try {
        $p = Start-Process -FilePath $agyPath -ArgumentList @("login", "--status") -RedirectStandardOutput $tmpOut -RedirectStandardError $tmpErr -WindowStyle Hidden -PassThru
        if ($p.WaitForExit(8000)) {
            $outText = if (Test-Path $tmpOut) { [System.IO.File]::ReadAllText($tmpOut, $Utf8NoBom) } else { "" }
            if ($outText -match "Signed in") {
                $signedIn = $true
            } else {
                try { $signedIn = ($p.ExitCode -eq 0) } catch { $signedIn = $false }
            }
        } else {
            try { $p.Kill() } catch {}
        }
        try { $p.Dispose() } catch {}
    } catch {
        $signedIn = $false
    } finally {
        Remove-Item $tmpOut -Force -ErrorAction SilentlyContinue
        Remove-Item $tmpErr -Force -ErrorAction SilentlyContinue
    }
    $res = @{
        available = $signedIn
        mode = if ($signedIn) { "agy_cli" } else { "agy_cli_unauthenticated" }
        signedIn = $signedIn
        agyPath = $agyPath
    }
    $AgyStatusCache.checkedAt = $now
    $AgyStatusCache.result = $res
    Write-AgyAuthCacheFile -AgyPath $agyPath -SignedIn $signedIn
    return $res
}

function Resolve-AgyCliModel([string]$ModelName) {
    $m = if ($ModelName) { $ModelName.Trim() } else { "" }
    switch ($m.ToLowerInvariant()) {
        "" { return "gemini-helium-medium" }
        "flash" { return "gemini-helium-medium" }
        "flash_lite" { return "gemini-helium-low" }
        "pro" { return "gemini-4-neon-high" }
        default { return $m }
    }
}

function Resolve-AgyCliModelForTask([string]$ModelName, [string]$TaskType, [bool]$FastMode = $true) {
    $resolved = Resolve-AgyCliModel $ModelName
    # Lightweight extraction/dictionary tasks run 2-3x faster on -low reasoning within the same model family
    if ($TaskType -in @("lookup_word", "rate_difficulty", "scan_toc")) {
        return ($resolved -replace '-(xhigh|high|medium)$', '-low')
    }
    if ($FastMode -and $TaskType -in @("parse_pdf_text", "parse_text")) {
        return ($resolved -replace '-(xhigh|high|medium)$', '-low')
    }
    if ($FastMode -and $TaskType -eq "parse_pdf") {
        return ($resolved -replace '-(xhigh|high)$', '-medium')
    }
    return $resolved
}

function Decode-Utf8Chunk([System.Text.Decoder]$Decoder, [byte[]]$Bytes, [int]$Count) {
    if ($Count -le 0) { return "" }
    $charCount = $Decoder.GetCharCount($Bytes, 0, $Count, $false)
    if ($charCount -le 0) { return "" }
    $chars = New-Object char[] $charCount
    $written = $Decoder.GetChars($Bytes, 0, $Count, $chars, 0, $false)
    return (New-Object string ($chars, 0, $written))
}

function Dispose-AgyWorker($Worker) {
    if (-not $Worker) { return }
    try { if ($Worker.stdinWriter) { $Worker.stdinWriter.Close() } } catch {}
    try {
        if ($Worker.process) {
            if (-not $Worker.process.HasExited) { $Worker.process.Kill() }
            $Worker.process.Dispose()
        }
    } catch {}
    if ($AgyWorkerPool.Contains($Worker)) {
        [void]$AgyWorkerPool.Remove($Worker)
    }
}

function New-AgyStreamWorker([string]$AgyPath, [string]$CliModel) {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $AgyPath
    $psi.Arguments = "--input-format stream-json --output-format stream-json --model $CliModel --disable-slash-commands --print-timeout 180s"
    $psi.WorkingDirectory = $RootDir
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true

    $proc = [System.Diagnostics.Process]::Start($psi)
    $writer = New-Object System.IO.StreamWriter($proc.StandardInput.BaseStream, $Utf8NoBom)
    $writer.AutoFlush = $true
    $outStream = $proc.StandardOutput.BaseStream
    $errStream = $proc.StandardError.BaseStream
    $outBuf = New-Object byte[] 16384
    $errBuf = New-Object byte[] 4096

    $worker = @{
        id = [Guid]::NewGuid().ToString("N").Substring(0, 8)
        model = $CliModel
        process = $proc
        stdinWriter = $writer
        outStream = $outStream
        outBuf = $outBuf
        outDecoder = $Utf8NoBom.GetDecoder()
        outTask = $outStream.ReadAsync($outBuf, 0, $outBuf.Length)
        errStream = $errStream
        errBuf = $errBuf
        errDecoder = $Utf8NoBom.GetDecoder()
        errTask = $errStream.ReadAsync($errBuf, 0, $errBuf.Length)
        lineCarry = ""
        stderrTail = ""
        busy = $false
        turnsUsed = 0
        lastUsedUtc = [DateTime]::UtcNow
    }
    [void]$AgyWorkerPool.Add($worker)
    return $worker
}

function Ensure-StandbyAgyWorkers([string]$AgyPath, [string]$CliModel, [int]$DesiredIdle = 1) {
    if ([string]::IsNullOrWhiteSpace($AgyPath) -or [string]::IsNullOrWhiteSpace($CliModel)) { return }
    $capped = [Math]::Max(1, [Math]::Min(3, $DesiredIdle))
    $idleForModel = 0
    $totalAlive = 0
    foreach ($w in @($AgyWorkerPool)) {
        if (-not $w.process -or $w.process.HasExited) {
            Dispose-AgyWorker $w
            continue
        }
        $totalAlive++
        if (-not $w.busy -and $w.model -eq $CliModel) {
            $idleForModel++
        }
    }
    while ($idleForModel -lt $capped -and $totalAlive -lt 4) {
        try {
            $null = New-AgyStreamWorker -AgyPath $AgyPath -CliModel $CliModel
            $idleForModel++
            $totalAlive++
        } catch {
            break
        }
    }
}

function Acquire-AgyStreamWorker([string]$AgyPath, [string]$CliModel, [bool]$PreferFresh = $false) {
    $candidate = $null
    foreach ($w in @($AgyWorkerPool)) {
        if (-not $w.process -or $w.process.HasExited) {
            Dispose-AgyWorker $w
            continue
        }
        if (-not $w.busy -and $w.model -eq $CliModel) {
            if ($PreferFresh) {
                if ($w.turnsUsed -eq 0) {
                    $candidate = $w
                    break
                }
            } else {
                if (-not $candidate -or $w.turnsUsed -lt $candidate.turnsUsed) {
                    $candidate = $w
                }
            }
        }
    }
    if (-not $candidate) {
        $candidate = New-AgyStreamWorker -AgyPath $AgyPath -CliModel $CliModel
    }
    $candidate.busy = $true
    $candidate.lastUsedUtc = [DateTime]::UtcNow
    return $candidate
}

function Pump-AgyWorkerOutput($Job) {
    $w = $Job.worker
    if (-not $w) { return }

    # Drain any completed stderr reads without blocking
    while ($w.errTask -and $w.errTask.IsCompleted) {
        $en = 0
        try { $en = $w.errTask.GetAwaiter().GetResult() } catch { $en = 0 }
        if ($en -le 0) {
            $w.errTask = $null
            break
        }
        $chunkErr = Decode-Utf8Chunk $w.errDecoder $w.errBuf $en
        if ($chunkErr) {
            $w.stderrTail = ($w.stderrTail + $chunkErr)
            if ($w.stderrTail.Length -gt 800) {
                $w.stderrTail = $w.stderrTail.Substring($w.stderrTail.Length - 800)
            }
        }
        try {
            $w.errTask = $w.errStream.ReadAsync($w.errBuf, 0, $w.errBuf.Length)
        } catch {
            $w.errTask = $null
            break
        }
    }

    # Drain any completed stdout NDJSON lines incrementally (O(new bytes), zero blocking)
    while ($w.outTask -and $w.outTask.IsCompleted) {
        $n = 0
        try { $n = $w.outTask.GetAwaiter().GetResult() } catch { $n = 0 }
        if ($n -le 0) {
            $w.outTask = $null
            $Job.eof = $true
            break
        }
        $chunk = Decode-Utf8Chunk $w.outDecoder $w.outBuf $n
        if ($chunk) {
            $w.lineCarry += $chunk
            while ($true) {
                $nl = $w.lineCarry.IndexOf("`n")
                if ($nl -lt 0) { break }
                $line = $w.lineCarry.Substring(0, $nl).Trim()
                $w.lineCarry = $w.lineCarry.Substring($nl + 1)
                if ([string]::IsNullOrWhiteSpace($line)) { continue }
                try {
                    $ev = $JsonSerializer.DeserializeObject($line)
                    $evType = [string](Get-DictValue $ev "event" "")
                    if ($evType -eq "step_update") {
                        $su = Get-DictValue $ev "step_update" @{}
                        if ([string](Get-DictValue $su "step_type" "") -eq "agent_response") {
                            $delta = [string](Get-DictValue $su "text_delta" "")
                            if ($delta) { [void]$Job.partialBuilder.Append($delta) }
                        }
                    } elseif ($evType -eq "result") {
                        $ro = Get-DictValue $ev "result" @{}
                        $Job.resultStatus = [string](Get-DictValue $ro "status" "")
                        $Job.reply = [string](Get-DictValue $ro "response" "")
                        $Job.cliError = [string](Get-DictValue $ro "error" "")
                        $Job.turnDone = $true
                    }
                } catch {}
            }
        }
        try {
            $w.outTask = $w.outStream.ReadAsync($w.outBuf, 0, $w.outBuf.Length)
        } catch {
            $w.outTask = $null
            $Job.eof = $true
            break
        }
        if ($Job.turnDone) { break }
    }
}

function Prune-IdleAgyWorkers {
    $now = [DateTime]::UtcNow
    $idleCount = 0
    foreach ($w in @($AgyWorkerPool)) {
        if (-not $w.process -or $w.process.HasExited) {
            Dispose-AgyWorker $w
            continue
        }
        if (-not $w.busy) {
            $idleSec = ($now - $w.lastUsedUtc).TotalSeconds
            # Keep up to 2 standby workers warm (1 fast -low + 1 Tutor model) while active; recycle extras after 90s
            $shouldDrop = ($idleSec -gt 360) -or ($idleCount -ge 2 -and $idleSec -gt 90)
            if ($shouldDrop) {
                Dispose-AgyWorker $w
            } else {
                $idleCount++
            }
        }
    }
}

function Get-ArticlesDirSignature {
    $files = Get-ChildItem -Path $ArticlesDir -Filter "*.json" -File -ErrorAction SilentlyContinue
    if (-not $files -or $files.Count -eq 0) { return "v2|0|0" }
    $maxTicks = [int64]0
    foreach ($f in $files) {
        if ($f.LastWriteTimeUtc.Ticks -gt $maxTicks) { $maxTicks = $f.LastWriteTimeUtc.Ticks }
    }
    return "v2|$($files.Count)|$maxTicks"
}

function Build-ArticleSummaryRecord($Obj) {
    $sentCount = 0
    $wordCount = 0
    $langCode = [string](Get-DictValue $Obj "lang" "")
    $isCjk = ($langCode -match '^(ja|zh|ko)')
    $paras = Get-DictValue $Obj "paragraphs" @()
    $previewEn = ""
    $previewZh = ""
    foreach ($p in $paras) {
        $sArr = Get-DictValue $p "sentences" @()
        foreach ($st in $sArr) {
            $sentCount++
            $enTxt = ([string](Get-DictValue $st "en" "")).Trim()
            $zhTxt = ([string](Get-DictValue $st "zh" "")).Trim()
            if ($enTxt) {
                if ($previewEn.Length -lt 260) {
                    $previewEn = if ($previewEn) { "$previewEn $enTxt" } else { $enTxt }
                }
                if ($zhTxt -and $previewZh.Length -lt 180) {
                    $previewZh = if ($previewZh) { "$previewZh $zhTxt" } else { $zhTxt }
                }
                if ($isCjk) {
                    $wordCount += ($enTxt -replace '\s+', '').Length
                } else {
                    $wordCount += ($enTxt -split '\s+').Count
                }
            }
        }
    }
    if ($previewEn.Length -gt 320) { $previewEn = $previewEn.Substring(0, 320) + "…" }
    if ($previewZh.Length -gt 200) { $previewZh = $previewZh.Substring(0, 200) + "…" }
    $chatHist = Get-DictValue $Obj "chatHistory" @()
    $inlineNoteCnt = 0
    $annObj = Get-DictValue $Obj "annotations" $null
    if ($annObj -is [System.Collections.IDictionary]) {
        foreach ($av in $annObj.Values) {
            if ($av -and [string](Get-DictValue $av "note" "")) { $inlineNoteCnt++ }
        }
    }
    $noteCount = [int][Math]::Floor((@($chatHist).Count) / 2) + $inlineNoteCnt
    $vocabWords = New-Object 'System.Collections.Generic.List[string]'
    $vocabArr = Get-DictValue $Obj "vocabulary" @()
    $vLimit = 0
    foreach ($v in $vocabArr) {
        $vw = [string](Get-DictValue $v "word" "")
        if ($vw) {
            $vocabWords.Add($vw)
            $vLimit++
            if ($vLimit -ge 6) { break }
        }
    }
    $tagsList = New-Object 'System.Collections.Generic.List[string]'
    foreach ($tg in (Get-DictValue $Obj "tags" @())) {
        if ($tg) { $tagsList.Add([string]$tg) }
    }
    $rec = [ordered]@{
        id = [string](Get-DictValue $Obj "id" "")
        sourceFile = [string](Get-DictValue $Obj "sourceFile" "")
        sourceUrl = [string](Get-DictValue $Obj "sourceUrl" "")
        issueTitle = [string](Get-DictValue $Obj "issueTitle" "")
        pageRange = [string](Get-DictValue $Obj "pageRange" "")
        pageNumber = (Get-DictValue $Obj "pageNumber" $null)
        createdAt = [string](Get-DictValue $Obj "createdAt" "")
        lang = $langCode
        category = [string](Get-DictValue $Obj "category" "")
        section = [string](Get-DictValue $Obj "section" "")
        title = [string](Get-DictValue $Obj "title" "")
        subtitle = [string](Get-DictValue $Obj "subtitle" "")
        summary_zh = [string](Get-DictValue $Obj "summary_zh" "")
        difficulty = [int](Get-DictValue $Obj "difficulty" 0)
        difficulty_reason = [string](Get-DictValue $Obj "difficulty_reason" "")
        tags = [string[]]$tagsList.ToArray()
        starred = [bool](Get-DictValue $Obj "starred" $false)
        archived = [bool](Get-DictValue $Obj "archived" $false)
        studyStatus = [string](Get-DictValue $Obj "studyStatus" "")
        progressPct = [int](Get-DictValue $Obj "progressPct" 0)
        lastSentenceIdx = [int](Get-DictValue $Obj "lastSentenceIdx" 0)
        noteCount = $noteCount
        vocabWords = [string[]]$vocabWords.ToArray()
        firstPreviewEn = $previewEn
        firstPreviewZh = $previewZh
        _sentCount = $sentCount
        _wordCount = $wordCount
        _isSummary = $true
    }
    return $rec
}

function Get-ShelfIndexJson {
    $sig = Get-ArticlesDirSignature
    if ($ShelfIndexCache.signature -eq $sig -and -not [string]::IsNullOrWhiteSpace($ShelfIndexCache.json)) {
        return $ShelfIndexCache.json
    }
    # Try warm disk shelf index before reading all full article JSON files
    if (Test-Path $ShelfIndexFile -PathType Leaf) {
        try {
            $diskRaw = [System.IO.File]::ReadAllText($ShelfIndexFile, $Utf8NoBom)
            $diskObj = $JsonSerializer.DeserializeObject($diskRaw)
            if ($diskObj -and [string](Get-DictValue $diskObj "signature" "") -eq $sig) {
                $itemsArr = Get-DictValue $diskObj "items" @()
                $jsonOut = $JsonSerializer.Serialize($itemsArr)
                $ShelfIndexCache.signature = $sig
                $ShelfIndexCache.json = $jsonOut
                return $jsonOut
            }
        } catch {}
    }

    $files = Get-ChildItem -Path $ArticlesDir -Filter "*.json" -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending
    $summaries = New-Object System.Collections.ArrayList
    foreach ($f in $files) {
        try {
            $txt = [System.IO.File]::ReadAllText($f.FullName, $Utf8NoBom).Trim()
            if ($txt.StartsWith("{")) {
                $obj = $JsonSerializer.DeserializeObject($txt)
                if ($obj) {
                    [void]$summaries.Add((Build-ArticleSummaryRecord $obj))
                }
            }
        } catch {}
    }
    $itemsJson = if ($summaries.Count -eq 0) { "[]" } else { $JsonSerializer.Serialize($summaries.ToArray()) }
    $ShelfIndexCache.signature = $sig
    $ShelfIndexCache.json = $itemsJson
    try {
        $wrapper = "{`"signature`":`"$sig`",`"items`":$itemsJson}"
        [System.IO.File]::WriteAllText($ShelfIndexFile, $wrapper, $Utf8NoBom)
    } catch {}
    return $itemsJson
}

function Invalidate-ArticleCaches {
    $ShelfIndexCache.signature = ""
    $SearchCorpusCache.signature = ""
}

function Ensure-SearchCorpusLoaded {
    $sig = Get-ArticlesDirSignature
    if ($SearchCorpusCache.signature -eq $sig -and $null -ne $SearchCorpusCache.docs) {
        return $SearchCorpusCache.docs
    }
    $files = Get-ChildItem -Path $ArticlesDir -Filter "*.json" -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending
    $docList = New-Object System.Collections.ArrayList
    foreach ($f in $files) {
        try {
            $txt = [System.IO.File]::ReadAllText($f.FullName, $Utf8NoBom).Trim()
            if (-not $txt.StartsWith("{")) { continue }
            $obj = $JsonSerializer.DeserializeObject($txt)
            if (-not ($obj -is [System.Collections.IDictionary])) { continue }
            $artId = [string](Get-DictValue $obj "id" ([System.IO.Path]::GetFileNameWithoutExtension($f.Name)))
            $titleBlob = ([string](Get-DictValue $obj "title" "")) + "`n" + ([string](Get-DictValue $obj "subtitle" ""))
            $tagsArr = @((Get-DictValue $obj "tags" @()) | ForEach-Object { [string]$_ })
            $metaBlob = (@(
                [string](Get-DictValue $obj "category" ""),
                [string](Get-DictValue $obj "section" ""),
                [string](Get-DictValue $obj "issueTitle" ""),
                ($tagsArr -join " ")
            ) -join "`n")
            $summaryBlob = [string](Get-DictValue $obj "summary_zh" "")

            $vocabLines = New-Object 'System.Collections.Generic.List[string]'
            foreach ($v in (Get-DictValue $obj "vocabulary" @())) {
                if (-not ($v -is [System.Collections.IDictionary])) { continue }
                $vw = ([string](Get-DictValue $v "word" "")).Trim()
                $vm = ([string](Get-DictValue $v "meaning_zh" "")).Trim()
                $vu = ([string](Get-DictValue $v "economist_usage" "")).Trim()
                if ($vw -or $vm -or $vu) {
                    $line = if ($vm) { "$vw — $vm" } else { $vw }
                    if ($vu) { $line = "$line ($vu)" }
                    $vocabLines.Add($line)
                }
            }

            $annNotes = New-Object 'System.Collections.Generic.List[string]'
            $annObj = Get-DictValue $obj "annotations" $null
            if ($annObj -is [System.Collections.IDictionary]) {
                foreach ($ak in $annObj.Keys) {
                    $av = $annObj[$ak]
                    if ($av -is [System.Collections.IDictionary]) {
                        $nt = ([string](Get-DictValue $av "note" "")).Trim()
                        if ($nt) { $annNotes.Add($nt) }
                    }
                }
            }

            $sentList = New-Object System.Collections.ArrayList
            $sCounter = 0
            foreach ($p in (Get-DictValue $obj "paragraphs" @())) {
                if (-not ($p -is [System.Collections.IDictionary])) { continue }
                foreach ($st in (Get-DictValue $p "sentences" @())) {
                    if (-not ($st -is [System.Collections.IDictionary])) { continue }
                    $enTxt = ([string](Get-DictValue $st "en" "")).Trim()
                    $zhTxt = ([string](Get-DictValue $st "zh" "")).Trim()
                    [void]$sentList.Add(@{
                        idx = [int]$sCounter
                        en = $enTxt
                        zh = $zhTxt
                    })
                    $sCounter++
                }
            }

            [void]$docList.Add(@{
                id = $artId
                titleBlob = $titleBlob
                metaBlob = $metaBlob
                summaryBlob = $summaryBlob
                vocabLines = [string[]]$vocabLines.ToArray()
                noteLines = [string[]]$annNotes.ToArray()
                sentences = [object[]]$sentList.ToArray()
            })
        } catch {}
    }
    $arr = [object[]]$docList.ToArray()
    $SearchCorpusCache.signature = $sig
    $SearchCorpusCache.docs = $arr
    return $arr
}

function Format-SearchSnippet([string]$RawText, [int]$MaxLen = 175) {
    $clean = ($RawText -replace '\s+', ' ').Trim()
    if ($clean.Length -le $MaxLen) { return $clean }
    return ($clean.Substring(0, $MaxLen) + "…")
}

function Search-ArticlesFullText([string]$Query, [int]$Limit = 300) {
    $qTrim = if ($Query) { $Query.Trim() } else { "" }
    if (-not $qTrim) {
        return @{ ok = $true; query = ""; matches = @() }
    }
    $docs = Ensure-SearchCorpusLoaded
    $cmp = [System.StringComparison]::OrdinalIgnoreCase
    $capped = [Math]::Max(1, [Math]::Min(1000, $Limit))
    $matches = New-Object System.Collections.ArrayList

    foreach ($doc in $docs) {
        if ($doc.titleBlob.IndexOf($qTrim, $cmp) -ge 0) {
            [void]$matches.Add(@{ id = $doc.id; matchZone = "标题匹配"; snippet = ""; sentIdx = -1 })
        } elseif ($doc.metaBlob.IndexOf($qTrim, $cmp) -ge 0) {
            [void]$matches.Add(@{ id = $doc.id; matchZone = "分类/标签匹配"; snippet = ""; sentIdx = -1 })
        } elseif ($doc.summaryBlob.IndexOf($qTrim, $cmp) -ge 0) {
            [void]$matches.Add(@{ id = $doc.id; matchZone = "导读匹配"; snippet = (Format-SearchSnippet $doc.summaryBlob 160); sentIdx = -1 })
        } else {
            $hitVocab = ""
            foreach ($vl in $doc.vocabLines) {
                if ($vl.IndexOf($qTrim, $cmp) -ge 0) { $hitVocab = $vl; break }
            }
            if ($hitVocab) {
                [void]$matches.Add(@{ id = $doc.id; matchZone = "核心词汇匹配"; snippet = (Format-SearchSnippet $hitVocab 150); sentIdx = -1 })
            } else {
                $hitNote = ""
                foreach ($nl in $doc.noteLines) {
                    if ($nl.IndexOf($qTrim, $cmp) -ge 0) { $hitNote = $nl; break }
                }
                if ($hitNote) {
                    [void]$matches.Add(@{ id = $doc.id; matchZone = "个人批注匹配"; snippet = (Format-SearchSnippet $hitNote 150); sentIdx = -1 })
                } else {
                    foreach ($s in $doc.sentences) {
                        if ($s.en.IndexOf($qTrim, $cmp) -ge 0 -or $s.zh.IndexOf($qTrim, $cmp) -ge 0) {
                            $comb = if ($s.zh) { "[#$($s.idx + 1)] $($s.en) — $($s.zh)" } else { "[#$($s.idx + 1)] $($s.en)" }
                            [void]$matches.Add(@{
                                id = $doc.id
                                matchZone = "正文原句匹配"
                                snippet = (Format-SearchSnippet $comb 180)
                                sentIdx = [int]$s.idx
                            })
                            break
                        }
                    }
                }
            }
        }
        if ($matches.Count -ge $capped) { break }
    }

    return @{
        ok = $true
        query = $qTrim
        matches = [object[]]$matches.ToArray()
    }
}

function Get-LibraryBackupStats {
    $artFiles = @(Get-ChildItem -Path $ArticlesDir -Filter "*.json" -File -ErrorAction SilentlyContinue)
    $pdfFiles = @(Get-ChildItem -Path $PdfsDir -Filter "*.pdf" -File -ErrorAction SilentlyContinue)
    $pdfBytesTotal = [int64]0
    foreach ($pf in $pdfFiles) { $pdfBytesTotal += $pf.Length }
    $vocabCount = 0
    if (Test-Path $VocabFile -PathType Leaf) {
        try {
            $vArr = $JsonSerializer.DeserializeObject([System.IO.File]::ReadAllText($VocabFile, $Utf8NoBom))
            if ($vArr -is [System.Collections.IEnumerable]) { $vocabCount = @($vArr).Count }
        } catch {}
    }
    return @{
        ok = $true
        articleCount = [int]$artFiles.Count
        vocabCount = [int]$vocabCount
        pdfCount = [int]$pdfFiles.Count
        pdfTotalMB = [Math]::Round(($pdfBytesTotal / 1MB), 2)
    }
}

function Write-ZipTextEntry($ZipArchive, [string]$EntryPath, [string]$ContentText) {
    $entry = $ZipArchive.CreateEntry($EntryPath, [System.IO.Compression.CompressionLevel]::Optimal)
    $stream = $entry.Open()
    try {
        $bytes = $Utf8NoBom.GetBytes($ContentText)
        $stream.Write($bytes, 0, $bytes.Length)
    } finally {
        $stream.Close()
    }
}

function Write-ZipBytesEntry($ZipArchive, [string]$EntryPath, [byte[]]$RawBytes) {
    $entry = $ZipArchive.CreateEntry($EntryPath, [System.IO.Compression.CompressionLevel]::Optimal)
    $stream = $entry.Open()
    try {
        if ($RawBytes -and $RawBytes.Length -gt 0) {
            $stream.Write($RawBytes, 0, $RawBytes.Length)
        }
    } finally {
        $stream.Close()
    }
}

function Export-LibraryBackupZipBytes([bool]$IncludePdfs = $false, $ClientSettings = $null) {
    Ensure-CompressionAssembly
    $artFiles = @(Get-ChildItem -Path $ArticlesDir -Filter "*.json" -File -ErrorAction SilentlyContinue)
    $pdfFiles = if ($IncludePdfs) { @(Get-ChildItem -Path $PdfsDir -Filter "*.pdf" -File -ErrorAction SilentlyContinue) } else { @() }
    $vocabRaw = if (Test-Path $VocabFile -PathType Leaf) { [System.IO.File]::ReadAllText($VocabFile, $Utf8NoBom) } else { "[]" }
    $vocabCnt = 0
    try {
        $va = $JsonSerializer.DeserializeObject($vocabRaw)
        if ($va -is [System.Collections.IEnumerable]) { $vocabCnt = @($va).Count }
    } catch {}

    $ms = New-Object System.IO.MemoryStream
    $zip = New-Object System.IO.Compression.ZipArchive($ms, [System.IO.Compression.ZipArchiveMode]::Create, $true)
    try {
        $manifest = @{
            format = "ai-reading-companion-backup"
            version = 1
            exportedAt = [DateTime]::UtcNow.ToString("o")
            platform = "windows"
            includePdfs = $IncludePdfs
            articleCount = [int]$artFiles.Count
            vocabCount = [int]$vocabCnt
            pdfCount = [int]$pdfFiles.Count
        }
        Write-ZipTextEntry $zip "manifest.json" ($JsonSerializer.Serialize($manifest))
        Write-ZipTextEntry $zip "vocab.json" $vocabRaw
        $settingsToWrite = if ($ClientSettings -is [System.Collections.IDictionary]) { $ClientSettings } else { @{} }
        Write-ZipTextEntry $zip "client_settings.json" ($JsonSerializer.Serialize($settingsToWrite))

        foreach ($af in $artFiles) {
            $txt = [System.IO.File]::ReadAllText($af.FullName, $Utf8NoBom)
            if ($txt.Trim().StartsWith("{")) {
                Write-ZipTextEntry $zip ("articles/" + $af.Name) $txt
            }
        }
        foreach ($pf in $pdfFiles) {
            Write-ZipBytesEntry $zip ("pdfs/" + $pf.Name) ([System.IO.File]::ReadAllBytes($pf.FullName))
        }
    } finally {
        $zip.Dispose()
    }
    $outBytes = $ms.ToArray()
    $ms.Dispose()
    return $outBytes
}

function Import-LibraryBackupZipBytes([byte[]]$ZipBytes, [string]$Mode = "merge") {
    if (-not $ZipBytes -or $ZipBytes.Length -lt 22) {
        throw "Empty or truncated ZIP backup payload"
    }
    if ($ZipBytes[0] -ne 0x50 -or $ZipBytes[1] -ne 0x4B) {
        throw "Uploaded file is not a valid ZIP backup archive"
    }
    Ensure-CompressionAssembly
    $normMode = if ($Mode -and $Mode.Trim().ToLowerInvariant() -eq "overwrite") { "overwrite" } else { "merge" }
    $ms = New-Object System.IO.MemoryStream(,$ZipBytes)
    $zip = $null
    try {
        $zip = New-Object System.IO.Compression.ZipArchive($ms, [System.IO.Compression.ZipArchiveMode]::Read)
    } catch {
        $ms.Dispose()
        throw "Corrupted ZIP archive: $($_.Exception.Message)"
    }

    $sawValidPayload = $false
    $articlesAdded = 0
    $articlesUpdated = 0
    $vocabAdded = 0
    $vocabUpdated = 0
    $pdfsRestored = 0
    $restoredClientSettings = $null

    try {
        foreach ($ent in $zip.Entries) {
            $normPath = ($ent.FullName -replace '\\', '/').TrimStart('/')
            if (-not $normPath -or $normPath.EndsWith("/")) { continue }
            if ($normPath.Split('/') -contains "..") {
                throw "Rejected unsafe path traversal entry in backup ZIP: $normPath"
            }

            if ($normPath -eq "manifest.json") {
                $sr = New-Object System.IO.StreamReader($ent.Open(), $Utf8NoBom)
                $mTxt = $sr.ReadToEnd()
                $sr.Close()
                $mObj = $JsonSerializer.DeserializeObject($mTxt)
                if ($mObj -is [System.Collections.IDictionary]) {
                    $sawValidPayload = $true
                }
                continue
            }

            if ($normPath -eq "client_settings.json") {
                $sr = New-Object System.IO.StreamReader($ent.Open(), $Utf8NoBom)
                $csTxt = $sr.ReadToEnd()
                $sr.Close()
                try {
                    $csObj = $JsonSerializer.DeserializeObject($csTxt)
                    if ($csObj -is [System.Collections.IDictionary]) {
                        $restoredClientSettings = $csObj
                        $sawValidPayload = $true
                    }
                } catch {}
                continue
            }

            if ($normPath -eq "vocab.json") {
                $sr = New-Object System.IO.StreamReader($ent.Open(), $Utf8NoBom)
                $incVocTxt = $sr.ReadToEnd()
                $sr.Close()
                $incArr = $JsonSerializer.DeserializeObject($incVocTxt)
                if ($incArr -is [System.Collections.IEnumerable] -and -not ($incArr -is [string])) {
                    $sawValidPayload = $true
                    if ($normMode -eq "overwrite") {
                        $cleanList = New-Object System.Collections.ArrayList
                        foreach ($it in $incArr) {
                            if ($it -is [System.Collections.IDictionary] -and [string](Get-DictValue $it "word" "")) {
                                [void]$cleanList.Add($it)
                            }
                        }
                        [System.IO.File]::WriteAllText($VocabFile, ($JsonSerializer.Serialize($cleanList.ToArray())), $Utf8NoBom)
                        $vocabUpdated = $cleanList.Count
                    } else {
                        $localTxt = if (Test-Path $VocabFile -PathType Leaf) { [System.IO.File]::ReadAllText($VocabFile, $Utf8NoBom) } else { "[]" }
                        $localArr = try { $JsonSerializer.DeserializeObject($localTxt) } catch { @() }
                        $mergedVocab = New-Object System.Collections.ArrayList
                        $wordIndexMap = @{}
                        foreach ($lv in @($localArr)) {
                            if (-not ($lv -is [System.Collections.IDictionary])) { continue }
                            $wKey = ([string](Get-DictValue $lv "word" "")).Trim().ToLowerInvariant()
                            if (-not $wKey) { continue }
                            $wordIndexMap[$wKey] = $mergedVocab.Count
                            [void]$mergedVocab.Add($lv)
                        }
                        foreach ($iv in @($incArr)) {
                            if (-not ($iv -is [System.Collections.IDictionary])) { continue }
                            $wKey = ([string](Get-DictValue $iv "word" "")).Trim().ToLowerInvariant()
                            if (-not $wKey) { continue }
                            if (-not $wordIndexMap.ContainsKey($wKey)) {
                                $wordIndexMap[$wKey] = $mergedVocab.Count
                                [void]$mergedVocab.Add($iv)
                                $vocabAdded++
                            } else {
                                $existing = $mergedVocab[$wordIndexMap[$wKey]]
                                $locLvl = [int](Get-DictValue $existing "srsLevel" 0)
                                $incLvl = [int](Get-DictValue $iv "srsLevel" 0)
                                $changed = $false
                                if ($incLvl -gt $locLvl) {
                                    $existing["srsLevel"] = $incLvl
                                    if ($iv.ContainsKey("nextReviewAt")) { $existing["nextReviewAt"] = $iv["nextReviewAt"] }
                                    $changed = $true
                                }
                                $locRev = [int](Get-DictValue $existing "reviewCount" 0)
                                $incRev = [int](Get-DictValue $iv "reviewCount" 0)
                                if ($incRev -gt $locRev) { $existing["reviewCount"] = $incRev; $changed = $true }
                                if ([bool](Get-DictValue $iv "known" $false) -and -not [bool](Get-DictValue $existing "known" $false)) {
                                    $existing["known"] = $true
                                    $changed = $true
                                }
                                foreach ($fillKey in @("lemma", "phonetic", "source_sentence", "article_title")) {
                                    if (-not [string](Get-DictValue $existing $fillKey "") -and [string](Get-DictValue $iv $fillKey "")) {
                                        $existing[$fillKey] = $iv[$fillKey]
                                        $changed = $true
                                    }
                                }
                                if ($changed) { $vocabUpdated++ }
                            }
                        }
                        [System.IO.File]::WriteAllText($VocabFile, ($JsonSerializer.Serialize($mergedVocab.ToArray())), $Utf8NoBom)
                    }
                }
                continue
            }

            if ($normPath -match '^articles/([^/]+)\.json$') {
                $stemId = Get-SafeId $Matches[1]
                $sr = New-Object System.IO.StreamReader($ent.Open(), $Utf8NoBom)
                $artTxt = $sr.ReadToEnd().Trim()
                $sr.Close()
                if (-not $artTxt.StartsWith("{")) { continue }
                $incArt = $JsonSerializer.DeserializeObject($artTxt)
                if (-not ($incArt -is [System.Collections.IDictionary])) { continue }
                $sawValidPayload = $true
                $safeArtId = Get-SafeId ([string](Get-DictValue $incArt "id" $stemId))
                if (-not $safeArtId) { continue }
                $incArt["id"] = $safeArtId
                $destPath = Join-Path $ArticlesDir "$safeArtId.json"

                if (-not (Test-Path $destPath -PathType Leaf)) {
                    [System.IO.File]::WriteAllText($destPath, ($JsonSerializer.Serialize($incArt)), $Utf8NoBom)
                    $articlesAdded++
                } elseif ($normMode -eq "overwrite") {
                    [System.IO.File]::WriteAllText($destPath, ($JsonSerializer.Serialize($incArt)), $Utf8NoBom)
                    $articlesUpdated++
                } else {
                    $locArt = $JsonSerializer.DeserializeObject([System.IO.File]::ReadAllText($destPath, $Utf8NoBom))
                    if ($locArt -is [System.Collections.IDictionary]) {
                        $artChanged = $false
                        if ([bool](Get-DictValue $incArt "starred" $false) -and -not [bool](Get-DictValue $locArt "starred" $false)) {
                            $locArt["starred"] = $true
                            $artChanged = $true
                        }
                        if ([string](Get-DictValue $incArt "studyStatus" "") -eq "done" -and [string](Get-DictValue $locArt "studyStatus" "") -ne "done") {
                            $locArt["studyStatus"] = "done"
                            $artChanged = $true
                        }
                        $locPct = [int](Get-DictValue $locArt "progressPct" 0)
                        $incPct = [int](Get-DictValue $incArt "progressPct" 0)
                        if ($incPct -gt $locPct) { $locArt["progressPct"] = $incPct; $artChanged = $true }
                        $locIdx = [int](Get-DictValue $locArt "lastSentenceIdx" 0)
                        $incIdx = [int](Get-DictValue $incArt "lastSentenceIdx" 0)
                        if ($incIdx -gt $locIdx) { $locArt["lastSentenceIdx"] = $incIdx; $artChanged = $true }

                        # Union tags case-insensitively
                        $tagList = New-Object 'System.Collections.Generic.List[string]'
                        foreach ($tg in @(Get-DictValue $locArt "tags" @())) { if ($tg) { $tagList.Add([string]$tg) } }
                        foreach ($itg in @(Get-DictValue $incArt "tags" @())) {
                            $cleanT = ([string]$itg).Trim()
                            if ($cleanT -and -not ($tagList | Where-Object { $_.Equals($cleanT, [System.StringComparison]::OrdinalIgnoreCase) })) {
                                $tagList.Add($cleanT)
                                $artChanged = $true
                            }
                        }
                        $locArt["tags"] = [string[]]$tagList.ToArray()

                        # Merge sentence annotations non-destructively
                        $locAnn = Get-DictValue $locArt "annotations" $null
                        if (-not ($locAnn -is [System.Collections.IDictionary])) { $locAnn = @{} }
                        $incAnn = Get-DictValue $incArt "annotations" $null
                        if ($incAnn -is [System.Collections.IDictionary]) {
                            foreach ($ak in $incAnn.Keys) {
                                if (-not $locAnn.ContainsKey($ak)) {
                                    $locAnn[$ak] = $incAnn[$ak]
                                    $artChanged = $true
                                }
                            }
                        }
                        $locArt["annotations"] = $locAnn

                        $locHist = @(Get-DictValue $locArt "chatHistory" @())
                        $incHist = @(Get-DictValue $incArt "chatHistory" @())
                        if ($incHist.Count -gt $locHist.Count) {
                            $locArt["chatHistory"] = $incHist
                            $artChanged = $true
                        }
                        if ($artChanged) {
                            [System.IO.File]::WriteAllText($destPath, ($JsonSerializer.Serialize($locArt)), $Utf8NoBom)
                            $articlesUpdated++
                        }
                    }
                }
                continue
            }

            if ($normPath -match '^pdfs/([^/]+\.pdf)$') {
                $cleanPdfName = ([System.IO.Path]::GetFileName($Matches[1]) -replace '[\\/:*?"<>|]', '_').Trim()
                if (-not $cleanPdfName) { continue }
                $pMs = New-Object System.IO.MemoryStream
                $es = $ent.Open()
                $es.CopyTo($pMs)
                $es.Close()
                $pdfBytes = $pMs.ToArray()
                $pMs.Dispose()
                if ($pdfBytes.Length -ge 32 -and [System.Text.Encoding]::ASCII.GetString($pdfBytes, 0, 5) -eq "%PDF-") {
                    $sawValidPayload = $true
                    $destPdf = Join-Path $PdfsDir $cleanPdfName
                    if ($normMode -eq "overwrite" -or -not (Test-Path $destPdf -PathType Leaf)) {
                        [System.IO.File]::WriteAllBytes($destPdf, $pdfBytes)
                        $pdfsRestored++
                    }
                }
                continue
            }
        }
    } finally {
        $zip.Dispose()
        $ms.Dispose()
    }

    if (-not $sawValidPayload) {
        throw "ZIP archive does not contain any recognizable AI Reading Companion backup data"
    }
    Invalidate-ArticleCaches
    return @{
        ok = $true
        mode = $normMode
        articlesAdded = [int]$articlesAdded
        articlesUpdated = [int]$articlesUpdated
        vocabAdded = [int]$vocabAdded
        vocabUpdated = [int]$vocabUpdated
        pdfsRestored = [int]$pdfsRestored
        clientSettings = $restoredClientSettings
    }
}

function Invoke-AntigravityService([string]$MethodName, [string]$JsonBody) {
    $url = "http://$($env:ANTIGRAVITY_LS_ADDRESS)/product.v1.ConversationService/$MethodName"
    $webReq = [System.Net.HttpWebRequest]::Create($url)
    $webReq.Method = "POST"
    $webReq.Timeout = 30000
    $webReq.ReadWriteTimeout = 30000
    $webReq.ContentType = "application/json"
    $webReq.Headers.Add("Connect-Protocol-Version", "1")
    $webReq.Headers.Add("x-antigravity-csrf-token", $env:ANTIGRAVITY_CSRF_TOKEN)
    $bodyBytes = $Utf8NoBom.GetBytes($JsonBody)
    $webReq.ContentLength = $bodyBytes.Length
    $reqStream = $webReq.GetRequestStream()
    $reqStream.Write($bodyBytes, 0, $bodyBytes.Length)
    $reqStream.Close()

    try {
        $webRes = [System.Net.HttpWebResponse]$webReq.GetResponse()
        $ms = New-Object System.IO.MemoryStream
        $webRes.GetResponseStream().CopyTo($ms)
        $resText = $Utf8NoBom.GetString($ms.ToArray())
        $ms.Dispose()
        $webRes.Close()
        if ([string]::IsNullOrWhiteSpace($resText)) { return @{} }
        return $JsonSerializer.DeserializeObject($resText)
    } catch [System.Net.WebException] {
        $detail = $_.Exception.Message
        if ($_.Exception.Response) {
            $errRes = [System.Net.HttpWebResponse]$_.Exception.Response
            $ms = New-Object System.IO.MemoryStream
            $errRes.GetResponseStream().CopyTo($ms)
            $errBody = $Utf8NoBom.GetString($ms.ToArray())
            $ms.Dispose()
            $errRes.Close()
            if (-not [string]::IsNullOrWhiteSpace($errBody)) {
                $detail = $errBody
            }
        }
        throw "Antigravity ConversationService.$MethodName failed: $detail"
    }
}

function Read-LinesShared([string]$FilePath) {
    $lines = New-Object System.Collections.Generic.List[string]
    $fs = New-Object System.IO.FileStream($FilePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
    $sr = New-Object System.IO.StreamReader($fs, $Utf8NoBom)
    try {
        while (-not $sr.EndOfStream) {
            $lines.Add($sr.ReadLine())
        }
    } finally {
        $sr.Close()
        $fs.Close()
    }
    return $lines
}

function Get-AntigravityReplyText([string]$ConvId) {
    $brainRoot = Join-Path (Join-Path (Join-Path $env:USERPROFILE ".gemini") "antigravity") "brain"
    $logsDir = Join-Path (Join-Path (Join-Path $brainRoot $ConvId) ".system_generated") "logs"
    $fullPath = Join-Path $logsDir "transcript_full.jsonl"
    $compactPath = Join-Path $logsDir "transcript.jsonl"
    $targetPath = if (Test-Path $fullPath) { $fullPath } elseif (Test-Path $compactPath) { $compactPath } else { $null }
    if (-not $targetPath) { return "" }

    try {
        $lines = Read-LinesShared $targetPath
        for ($i = $lines.Count - 1; $i -ge 0; $i--) {
            $line = $lines[$i]
            if ([string]::IsNullOrWhiteSpace($line)) { continue }
            try {
                $obj = $JsonSerializer.DeserializeObject($line)
                if ($obj -and $obj.ContainsKey("type") -and [string]$obj["type"] -eq "PLANNER_RESPONSE") {
                    if ($obj.ContainsKey("content") -and -not [string]::IsNullOrWhiteSpace([string]$obj["content"])) {
                        return [string]$obj["content"]
                    }
                }
            } catch {}
        }
    } catch {}
    return ""
}

function Extract-JsonPayload([string]$RawText) {
    if ([string]::IsNullOrWhiteSpace($RawText)) { return $null }
    $t = $RawText.Trim()
    if ($t -match '(?s)```(?:json)?\s*(\{.*\})\s*```') {
        $t = $Matches[1].Trim()
    }
    $firstBrace = $t.IndexOf('{')
    $lastBrace = $t.LastIndexOf('}')
    if ($firstBrace -lt 0 -or $lastBrace -le $firstBrace) { return $null }
    $candidate = $t.Substring($firstBrace, ($lastBrace - $firstBrace + 1))
    try {
        $parsed = $JsonSerializer.DeserializeObject($candidate)
        if ($parsed -is [System.Collections.IDictionary]) {
            return $candidate
        }
    } catch {}
    return $null
}

function Get-DictValue($Dict, [string]$Key, $Default = "") {
    if ($Dict -and $Dict.ContainsKey($Key) -and $null -ne $Dict[$Key]) {
        return $Dict[$Key]
    }
    return $Default
}

function Read-RequestBytes($Request) {
    $ms = New-Object System.IO.MemoryStream
    $Request.InputStream.CopyTo($ms)
    $bytes = $ms.ToArray()
    $ms.Dispose()
    return $bytes
}

function Send-Bytes($Response, [byte[]]$Bytes, [string]$ContentType, [int]$StatusCode = 200, [string]$CacheControl = "no-cache", [string]$ETag = "") {
    $Response.StatusCode = $StatusCode
    $Response.ContentType = $ContentType
    $Response.Headers["Cache-Control"] = $CacheControl
    if ($ETag) {
        $Response.Headers["ETag"] = $ETag
    }
    $Response.ContentLength64 = $Bytes.Length
    if ($Bytes.Length -gt 0) {
        $Response.OutputStream.Write($Bytes, 0, $Bytes.Length)
    }
    $Response.OutputStream.Close()
}

function Send-Json($Response, [string]$JsonText, [int]$StatusCode = 200) {
    $bytes = $Utf8NoBom.GetBytes($JsonText)
    Send-Bytes -Response $Response -Bytes $bytes -ContentType "application/json; charset=utf-8" -StatusCode $StatusCode
}

function Extract-ReadableHtmlContent([string]$RawHtml) {
    if ([string]::IsNullOrWhiteSpace($RawHtml)) {
        return @{ title = ""; text = "" }
    }
    $title = ""
    if ($RawHtml -match '(?is)<title[^>]*>(.*?)</title>') {
        $title = [System.Net.WebUtility]::HtmlDecode(($Matches[1] -replace '<[^>]+>', '' -replace '\s+', ' ')).Trim()
    }
    if (-not $title -and ($RawHtml -match '(?is)<h1[^>]*>(.*?)</h1>')) {
        $title = [System.Net.WebUtility]::HtmlDecode(($Matches[1] -replace '<[^>]+>', '' -replace '\s+', ' ')).Trim()
    }

    # Strip non-content elements first
    $cleaned = $RawHtml -replace '(?is)<!--.*?-->', ' '
    $cleaned = $cleaned -replace '(?is)<(script|style|noscript|svg|iframe|form|nav|footer|aside)[^>]*>.*?</\1>', ' '

    # Prefer <article> or <main> body when substantial
    $bodyPart = $cleaned
    if ($cleaned -match '(?is)<article[^>]*>(.*?)</article>') {
        $cand = $Matches[1]
        if (($cand -replace '<[^>]+>', '').Trim().Length -ge 260) {
            $bodyPart = $cand
        }
    } elseif ($cleaned -match '(?is)<main[^>]*>(.*?)</main>') {
        $cand = $Matches[1]
        if (($cand -replace '<[^>]+>', '').Trim().Length -ge 260) {
            $bodyPart = $cand
        }
    } elseif ($cleaned -match '(?is)<body[^>]*>(.*?)</body>') {
        $bodyPart = $Matches[1]
    }

    $withBreaks = $bodyPart -replace '(?is)<\s*br\s*/?\s*>', "`n"
    $withBreaks = $withBreaks -replace '(?is)</\s*(p|div|section|article|li|blockquote|h[1-6]|tr)\s*>', "`n`n"
    $noTags = $withBreaks -replace '(?is)<[^>]+>', ' '
    $decoded = [System.Net.WebUtility]::HtmlDecode($noTags)

    $paras = New-Object System.Collections.Generic.List[string]
    foreach ($rawLine in ($decoded -split "\r?\n")) {
        $line = ($rawLine -replace '[\t ]+', ' ').Trim()
        if ($line.Length -ge 2) {
            $paras.Add($line)
        }
    }
    return @{
        title = $title
        text = ($paras -join "`n`n").Trim()
    }
}

function Test-BlockedFetchHost([string]$HostName) {
    $h = ($HostName.Trim().ToLowerInvariant() -replace '^\[|\]$', '')
    if (-not $h) { return $true }
    if ($h -in @("localhost", "0.0.0.0", "::1")) { return $true }
    if ($h -match '^127\.' -or $h -match '^10\.' -or $h -match '^192\.168\.' -or $h -match '^169\.254\.' -or $h -match '^0\.') { return $true }
    if ($h -match '^172\.(1[6-9]|2[0-9]|3[0-1])\.') { return $true }
    if ($h -match '^fe80:' -or $h -match '^fc00:' -or $h -match '^fd00:') { return $true }
    return $false
}

function Parse-EpubArchiveBytes([byte[]]$EpubBytes) {
    Ensure-CompressionAssembly
    $ms = New-Object System.IO.MemoryStream(,$EpubBytes)
    $zip = New-Object System.IO.Compression.ZipArchive($ms, [System.IO.Compression.ZipArchiveMode]::Read)
    try {
        $entryMap = @{}
        foreach ($ent in $zip.Entries) {
            $normKey = ($ent.FullName -replace '\\', '/').TrimStart('/')
            $entryMap[$normKey.ToLowerInvariant()] = $ent
        }

        $opfPath = ""
        if ($entryMap.ContainsKey("meta-inf/container.xml")) {
            $sr = New-Object System.IO.StreamReader($entryMap["meta-inf/container.xml"].Open(), $Utf8NoBom)
            $containerXml = $sr.ReadToEnd()
            $sr.Close()
            if ($containerXml -match 'full-path\s*=\s*"([^"]+\.opf)"') {
                $opfPath = ($Matches[1] -replace '\\', '/').TrimStart('/')
            }
        }
        if (-not $opfPath) {
            foreach ($ent in $zip.Entries) {
                if ($ent.FullName -match '\.opf$') {
                    $opfPath = ($ent.FullName -replace '\\', '/').TrimStart('/')
                    break
                }
            }
        }
        if (-not $opfPath -or -not $entryMap.ContainsKey($opfPath.ToLowerInvariant())) {
            throw "Invalid EPUB archive: package .opf manifest not found"
        }

        $opfEntry = $entryMap[$opfPath.ToLowerInvariant()]
        $srOpf = New-Object System.IO.StreamReader($opfEntry.Open(), $Utf8NoBom)
        $opfText = $srOpf.ReadToEnd()
        $srOpf.Close()

        $opfDir = ""
        $lastSlash = $opfPath.LastIndexOf('/')
        if ($lastSlash -ge 0) {
            $opfDir = $opfPath.Substring(0, $lastSlash + 1)
        }

        [xml]$opfDoc = $opfText
        $bookTitle = ""
        $titleNode = $opfDoc.SelectSingleNode("//*[local-name()='title']")
        if ($titleNode -and $titleNode.InnerText) { $bookTitle = [string]$titleNode.InnerText.Trim() }
        $bookCreator = ""
        $creatorNode = $opfDoc.SelectSingleNode("//*[local-name()='creator']")
        if ($creatorNode -and $creatorNode.InnerText) { $bookCreator = [string]$creatorNode.InnerText.Trim() }
        $bookLang = ""
        $langNode = $opfDoc.SelectSingleNode("//*[local-name()='language']")
        if ($langNode -and $langNode.InnerText) { $bookLang = [string]$langNode.InnerText.Trim() }

        $manifestHref = @{}
        foreach ($item in $opfDoc.SelectNodes("//*[local-name()='manifest']/*[local-name()='item']")) {
            $idAttr = [string]$item.GetAttribute("id")
            $hrefAttr = [string]$item.GetAttribute("href")
            $mediaAttr = [string]$item.GetAttribute("media-type")
            if (-not $idAttr -or -not $hrefAttr) { continue }
            $cleanHref = [System.Uri]::UnescapeDataString(($hrefAttr -split '#')[0])
            if ($mediaAttr -match 'html|xml' -or $cleanHref -match '\.(xhtml|html|htm)$') {
                # Resolve relative href against opfDir
                $combined = ($opfDir + $cleanHref) -replace '\\', '/'
                $parts = New-Object System.Collections.Generic.List[string]
                foreach ($seg in ($combined -split '/')) {
                    if (-not $seg -or $seg -eq ".") { continue }
                    if ($seg -eq "..") {
                        if ($parts.Count -gt 0) { $parts.RemoveAt($parts.Count - 1) }
                    } else {
                        $parts.Add($seg)
                    }
                }
                $manifestHref[$idAttr] = ($parts -join '/')
            }
        }

        $orderedPaths = New-Object System.Collections.Generic.List[string]
        foreach ($iref in $opfDoc.SelectNodes("//*[local-name()='spine']/*[local-name()='itemref']")) {
            $idref = [string]$iref.GetAttribute("idref")
            if ($idref -and $manifestHref.ContainsKey($idref)) {
                $p = $manifestHref[$idref]
                if (-not $orderedPaths.Contains($p)) { $orderedPaths.Add($p) }
            }
        }
        if ($orderedPaths.Count -eq 0) {
            foreach ($v in $manifestHref.Values) {
                if (-not $orderedPaths.Contains($v)) { $orderedPaths.Add($v) }
            }
        }

        # Use strongly typed List[Hashtable] so JavaScriptSerializer never encounters PSObject wrappers
        $chapters = New-Object 'System.Collections.Generic.List[System.Collections.Hashtable]'
        $chapIdx = 1
        foreach ($relP in $orderedPaths) {
            $keyLower = $relP.ToLowerInvariant()
            if (-not $entryMap.ContainsKey($keyLower)) { continue }
            $cEnt = $entryMap[$keyLower]
            $srChap = New-Object System.IO.StreamReader($cEnt.Open(), $Utf8NoBom)
            $chapHtml = $srChap.ReadToEnd()
            $srChap.Close()

            $extracted = Extract-ReadableHtmlContent $chapHtml
            $txt = [string]$extracted.text
            if ($txt.Length -lt 40) { continue }
            $cTitle = [string]$extracted.title
            if (-not $cTitle -or $cTitle -eq $bookTitle) {
                $firstLine = ($txt -split "\r?\n")[0].Trim()
                $cTitle = if ($firstLine.Length -gt 0 -and $firstLine.Length -le 80) { $firstLine } else { "Chapter $chapIdx" }
            }
            $preview = if ($txt.Length -gt 140) { $txt.Substring(0, 140) + "..." } else { $txt }
            $chapters.Add(@{
                index = [int]$chapIdx
                title = [string]$cTitle
                charCount = [int]$txt.Length
                preview = [string]$preview
                text = [string]$txt
            })
            $chapIdx++
            if ($chapters.Count -ge 80) { break }
        }

        return @{
            ok = $true
            bookTitle = [string]($(if ($bookTitle) { $bookTitle } else { "Imported EPUB" }))
            creator = [string]$bookCreator
            lang = [string]$bookLang
            chapters = [object[]]$chapters.ToArray()
        }
    } finally {
        $zip.Dispose()
        $ms.Dispose()
    }
}

function Get-MimeType([string]$FilePath) {
    $ext = [System.IO.Path]::GetExtension($FilePath).ToLowerInvariant()
    switch ($ext) {
        ".html" { return "text/html; charset=utf-8" }
        ".css"  { return "text/css; charset=utf-8" }
        ".js"   { return "application/javascript; charset=utf-8" }
        ".mjs"  { return "application/javascript; charset=utf-8" }
        ".json" { return "application/json; charset=utf-8" }
        ".svg"  { return "image/svg+xml" }
        ".png"  { return "image/png" }
        ".jpg"  { return "image/jpeg" }
        ".jpeg" { return "image/jpeg" }
        ".ico"  { return "image/x-icon" }
        ".wav"  { return "audio/wav" }
        ".mp3"  { return "audio/mpeg" }
        ".pdf"  { return "application/pdf" }
        ".woff2"{ return "font/woff2" }
        default { return "application/octet-stream" }
    }
}

$Prefix = "http://localhost:$Port/"
$PrefixIp = "http://127.0.0.1:$Port/"
$Listener = New-Object System.Net.HttpListener
$Listener.Prefixes.Add($Prefix)
$Listener.Prefixes.Add($PrefixIp)
$Listener.Start()
[System.IO.File]::WriteAllText($PidFile, [string]$PID, $Utf8NoBom)
$ShouldStop = $false
$ActiveClients = @{}
$SawAnyClient = $false
$EmptySinceUtc = $null
$StartupUtc = [DateTime]::UtcNow

function Get-ClientIdFromRequest($Request) {
    $cid = $Request.QueryString["clientId"]
    if (-not [string]::IsNullOrWhiteSpace($cid)) {
        return $cid.Trim()
    }
    try {
        $rawBytes = Read-RequestBytes $Request
        if ($rawBytes -and $rawBytes.Length -gt 0) {
            $obj = $JsonSerializer.DeserializeObject($Utf8NoBom.GetString($rawBytes))
            $bodyCid = [string](Get-DictValue $obj "clientId" "")
            if (-not [string]::IsNullOrWhiteSpace($bodyCid)) { return $bodyCid.Trim() }
        }
    } catch {}
    return "default"
}

function Test-ShouldAutoShutdown {
    if (-not $AutoShutdown) { return $false }
    $now = [DateTime]::UtcNow
    # Prune stale clients after 150s so Chromium 60s background-tab throttling never triggers false exits
    foreach ($k in @($ActiveClients.Keys)) {
        if (($now - $ActiveClients[$k]).TotalSeconds -gt 150) {
            $ActiveClients.Remove($k)
        }
    }
    # Never shut down while an Antigravity parsing/Q&A job is still active
    if ($AntigravityJobs.Count -gt 0) {
        $script:EmptySinceUtc = $null
        return $false
    }
    if ($script:SawAnyClient) {
        if ($ActiveClients.Count -eq 0) {
            if ($null -eq $script:EmptySinceUtc) {
                $script:EmptySinceUtc = $now
                return $false
            }
            if (($now - $script:EmptySinceUtc).TotalSeconds -ge $IdleGraceSeconds) {
                return $true
            }
        } else {
            $script:EmptySinceUtc = $null
        }
    } else {
        # Safety exit if browser fails to connect within 60 seconds after hidden launch
        if (($now - $StartupUtc).TotalSeconds -ge 60) {
            return $true
        }
    }
    return $false
}

Write-Host "======================================================" -ForegroundColor Cyan
Write-Host "  AI Reading Companion started!" -ForegroundColor Green
Write-Host "  URL:      $Prefix" -ForegroundColor Yellow
Write-Host "  PID:      $PID" -ForegroundColor Gray
Write-Host "  AutoStop: $AutoShutdown" -ForegroundColor Gray
Write-Host "  Data Dir: $DataDir" -ForegroundColor Gray
Write-Host "  Press Ctrl+C to stop the server." -ForegroundColor Gray
Write-Host "======================================================" -ForegroundColor Cyan

function Open-PreferredBrowser([string]$TargetUrl) {
    # Prefer Microsoft Edge for the richest selection of free multilingual neural TTS voices
    $edgePaths = @(
        "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        "C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        (Join-Path $env:LOCALAPPDATA "Microsoft\Edge\Application\msedge.exe")
    )
    foreach ($ep in $edgePaths) {
        if (-not [string]::IsNullOrWhiteSpace($ep) -and (Test-Path $ep -PathType Leaf)) {
            Start-Process -FilePath $ep -ArgumentList $TargetUrl | Out-Null
            return
        }
    }
    try {
        $reg = Get-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe" -ErrorAction SilentlyContinue
        $regPath = [string]$reg.'(default)'
        if (-not [string]::IsNullOrWhiteSpace($regPath) -and (Test-Path $regPath -PathType Leaf)) {
            Start-Process -FilePath $regPath -ArgumentList $TargetUrl | Out-Null
            return
        }
    } catch {}
    Start-Process $TargetUrl | Out-Null
}

if ($OpenBrowser) {
    Open-PreferredBrowser $Prefix
}

# Pre-warm Antigravity CLI status check & 1 standby fast worker AFTER server is listening and browser is launched
if (-not (Test-AntigravityAvailable)) {
    $bootAgy = Find-AgyExe
    if (-not [string]::IsNullOrWhiteSpace($bootAgy)) {
        $bootCache = Read-AgyAuthCacheFile $bootAgy
        if ($bootCache -and $bootCache.signedIn) {
            Ensure-StandbyAgyWorkers -AgyPath $bootAgy -CliModel "gemini-helium-low" -DesiredIdle 1
            if (([DateTime]::UtcNow - $bootCache.checkedAt).TotalMinutes -ge 5) {
                Start-AsyncAgyAuthCheck $bootAgy
            }
        } else {
            Start-AsyncAgyAuthCheck $bootAgy
        }
    }
}

$pendingAsync = $null
try {
    while ($Listener.IsListening -and -not $ShouldStop) {
        if ($null -eq $pendingAsync) {
            $pendingAsync = $Listener.BeginGetContext($null, $null)
        }
        if (-not $pendingAsync.AsyncWaitHandle.WaitOne(1000)) {
            Poll-AsyncAgyAuthCheck
            Prune-IdleAgyWorkers
            if (Test-ShouldAutoShutdown) {
                Write-Host "No active Reader clients remaining. Shutting down automatically..." -ForegroundColor Yellow
                $ShouldStop = $true
                break
            }
            continue
        }
        $Context = $Listener.EndGetContext($pendingAsync)
        $pendingAsync = $null
        $Req = $Context.Request
        $Res = $Context.Response
        $Method = $Req.HttpMethod.ToUpperInvariant()
        $Path = $Req.Url.AbsolutePath

        try {
            if ($Path -eq "/api/open-browser" -and $Method -eq "POST") {
                Open-PreferredBrowser $Prefix
                Send-Json $Res '{"ok":true}'
                continue
            }

            if ($Path -eq "/api/client/ping" -and $Method -eq "POST") {
                $cid = Get-ClientIdFromRequest $Req
                $ActiveClients[$cid] = [DateTime]::UtcNow
                $SawAnyClient = $true
                $EmptySinceUtc = $null
                Send-Json $Res ("{`"ok`":true,`"activeClients`":$($ActiveClients.Count)}")
                continue
            }

            if ($Path -eq "/api/client/leave" -and $Method -eq "POST") {
                $cid = Get-ClientIdFromRequest $Req
                if ($ActiveClients.ContainsKey($cid)) {
                    $ActiveClients.Remove($cid)
                }
                if ($ActiveClients.Count -eq 0 -and $SawAnyClient) {
                    $EmptySinceUtc = [DateTime]::UtcNow
                }
                Send-Json $Res ("{`"ok`":true,`"activeClients`":$($ActiveClients.Count)}")
                continue
            }

            if ($Path -eq "/api/shutdown" -and $Method -eq "POST") {
                if (-not $Req.IsLocal) {
                    Send-Json $Res '{"ok":false,"error":"Forbidden"}' 403
                    continue
                }
                Send-Json $Res '{"ok":true,"stopping":true}'
                $ShouldStop = $true
                break
            }

            if ($Path -eq "/api/health" -and $Method -eq "GET") {
                $escapedDir = $DataDir.Replace('\', '\\')
                $agHealth = Get-AntigravityBackendStatus -NonBlocking
                $agAvailStr = if ($agHealth.available) { "true" } else { "false" }
                $autoStopStr = if ($AutoShutdown) { "true" } else { "false" }
                Send-Json $Res "{`"ok`":true,`"port`":$Port,`"pid`":$PID,`"dataDir`":`"$escapedDir`",`"antigravityAvailable`":$agAvailStr,`"antigravityMode`":`"$($agHealth.mode)`",`"autoShutdown`":$autoStopStr,`"activeClients`":$($ActiveClients.Count)}"
                continue
            }

            if ($Path -eq "/api/articles" -and $Method -eq "GET") {
                if ($Req.Url.Query -match 'summary=1') {
                    $summaryJson = Get-ShelfIndexJson
                    Send-Json $Res $summaryJson
                    continue
                }
                $files = Get-ChildItem -Path $ArticlesDir -Filter "*.json" -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending
                $items = New-Object System.Collections.Generic.List[string]
                foreach ($f in $files) {
                    $txt = [System.IO.File]::ReadAllText($f.FullName, $Utf8NoBom).Trim()
                    if ($txt.StartsWith("{")) {
                        $items.Add($txt)
                    }
                }
                $joined = "[" + ($items -join ",") + "]"
                Send-Json $Res $joined
                continue
            }

            if ($Path -eq "/api/articles/search" -and $Method -eq "GET") {
                $qParam = [string]$Req.QueryString["q"]
                $limRaw = [string]$Req.QueryString["limit"]
                $limVal = 300
                if ($limRaw -match '^\d+$') { $limVal = [int]$limRaw }
                $searchRes = Search-ArticlesFullText -Query $qParam -Limit $limVal
                Send-Json $Res ($JsonSerializer.Serialize($searchRes))
                continue
            }

            if ($Path -eq "/api/backup/stats" -and $Method -eq "GET") {
                $stObj = Get-LibraryBackupStats
                Send-Json $Res ($JsonSerializer.Serialize($stObj))
                continue
            }

            if ($Path -eq "/api/backup/export" -and ($Method -eq "GET" -or $Method -eq "POST")) {
                $incPdfs = ($Req.QueryString["includePdfs"] -eq "1")
                $clientSettings = $null
                if ($Method -eq "POST") {
                    $bBytes = Read-RequestBytes $Req
                    if ($bBytes -and $bBytes.Length -gt 0) {
                        try {
                            $bObj = $JsonSerializer.DeserializeObject($Utf8NoBom.GetString($bBytes))
                            if ($bObj -is [System.Collections.IDictionary]) {
                                if ($bObj.ContainsKey("includePdfs")) { $incPdfs = [bool]$bObj["includePdfs"] }
                                if ($bObj.ContainsKey("clientSettings")) { $clientSettings = $bObj["clientSettings"] }
                            }
                        } catch {}
                    }
                }
                $zipBytes = Export-LibraryBackupZipBytes -IncludePdfs $incPdfs -ClientSettings $clientSettings
                $stamp = [DateTime]::Now.ToString("yyyyMMdd")
                $Res.Headers["Content-Disposition"] = "attachment; filename=`"AI_Reader_Backup_$stamp.zip`""
                Send-Bytes -Response $Res -Bytes $zipBytes -ContentType "application/zip" -StatusCode 200
                continue
            }

            if ($Path -eq "/api/backup/import" -and $Method -eq "POST") {
                $impMode = [string]$Req.QueryString["mode"]
                $zipPayload = Read-RequestBytes $Req
                try {
                    $impRes = Import-LibraryBackupZipBytes -ZipBytes $zipPayload -Mode $impMode
                    Send-Json $Res ($JsonSerializer.Serialize($impRes))
                } catch {
                    $escE = ($_.Exception.Message -replace '\\', '\\\\' -replace '"', '\"' -replace "`r|`n", " ")
                    Send-Json $Res "{`"ok`":false,`"error`":`"$escE`"}" 400
                }
                continue
            }

            if ($Path -eq "/api/articles/batch" -and $Method -eq "POST") {
                $bodyBytes = Read-RequestBytes $Req
                $bodyText = $Utf8NoBom.GetString($bodyBytes).Trim()
                if (-not $bodyText.StartsWith("{")) {
                    Send-Json $Res '{"ok":false,"error":"Invalid JSON payload"}' 400
                    continue
                }
                $batchReq = $JsonSerializer.DeserializeObject($bodyText)
                $action = ([string](Get-DictValue $batchReq "action" "")).ToLowerInvariant()
                $rawIds = @(Get-DictValue $batchReq "ids" @())
                if ($rawIds.Count -eq 0) {
                    Send-Json $Res '{"ok":false,"error":"Missing ids array"}' 400
                    continue
                }

                if ($action -eq "delete") {
                    $deleted = 0
                    foreach ($rid in $rawIds) {
                        $sid = Get-SafeId ([string]$rid)
                        if (-not $sid) { continue }
                        $fp = Join-Path $ArticlesDir "$sid.json"
                        if (Test-Path $fp -PathType Leaf) {
                            Remove-Item $fp -Force -ErrorAction SilentlyContinue
                            $deleted++
                        }
                        Get-ChildItem -Path $AudioDir -Filter "${sid}_*.wav" -ErrorAction SilentlyContinue |
                            ForEach-Object { Remove-Item $_.FullName -Force -ErrorAction SilentlyContinue }
                    }
                    Invalidate-ArticleCaches
                    Send-Json $Res "{`"ok`":true,`"deleted`":$deleted}"
                    continue
                }

                if ($action -eq "patch") {
                    $patchObj = Get-DictValue $batchReq "patch" $null
                    if (-not ($patchObj -is [System.Collections.IDictionary])) {
                        Send-Json $Res '{"ok":false,"error":"Missing patch object"}' 400
                        continue
                    }
                    $updated = 0
                    $directFields = @("starred", "archived", "studyStatus", "category", "issueTitle", "title", "subtitle", "lang", "difficulty", "difficulty_reason", "tags")
                    foreach ($rid in $rawIds) {
                        $sid = Get-SafeId ([string]$rid)
                        if (-not $sid) { continue }
                        $fp = Join-Path $ArticlesDir "$sid.json"
                        if (-not (Test-Path $fp -PathType Leaf)) { continue }
                        try {
                            $rawArt = [System.IO.File]::ReadAllText($fp, $Utf8NoBom)
                            $artObj = $JsonSerializer.DeserializeObject($rawArt)
                            if (-not ($artObj -is [System.Collections.IDictionary])) { continue }
                            foreach ($k in $directFields) {
                                if ($patchObj.ContainsKey($k)) {
                                    $artObj[$k] = $patchObj[$k]
                                }
                            }
                            if ($patchObj.ContainsKey("studyStatus") -and [string]$patchObj["studyStatus"] -eq "done") {
                                $artObj["progressPct"] = 100
                            }
                            if ($patchObj.ContainsKey("addTags") -or $patchObj.ContainsKey("removeTags")) {
                                $curTags = New-Object 'System.Collections.Generic.List[string]'
                                foreach ($t in @(Get-DictValue $artObj "tags" @())) {
                                    if ($t) { $curTags.Add([string]$t) }
                                }
                                foreach ($addT in @(Get-DictValue $patchObj "addTags" @())) {
                                    $cleanT = ([string]$addT).Trim()
                                    if ($cleanT -and -not ($curTags | Where-Object { $_.Equals($cleanT, [System.StringComparison]::OrdinalIgnoreCase) })) {
                                        $curTags.Add($cleanT)
                                    }
                                }
                                $remSet = @(Get-DictValue $patchObj "removeTags" @() | ForEach-Object { ([string]$_).Trim().ToLowerInvariant() })
                                if ($remSet.Count -gt 0) {
                                    $kept = New-Object 'System.Collections.Generic.List[string]'
                                    foreach ($ct in $curTags) {
                                        if ($remSet -notcontains $ct.ToLowerInvariant()) { $kept.Add($ct) }
                                    }
                                    $curTags = $kept
                                }
                                $artObj["tags"] = [string[]]$curTags.ToArray()
                            }
                            [System.IO.File]::WriteAllText($fp, $JsonSerializer.Serialize($artObj), $Utf8NoBom)
                            $updated++
                        } catch {}
                    }
                    Invalidate-ArticleCaches
                    Send-Json $Res "{`"ok`":true,`"updated`":$updated}"
                    continue
                }

                Send-Json $Res '{"ok":false,"error":"Unsupported batch action"}' 400
                continue
            }

            if ($Path -match "^/api/articles/([^/]+)$") {
                $id = Get-SafeId ([System.Uri]::UnescapeDataString($Matches[1]))
                $filePath = Join-Path $ArticlesDir "$id.json"

                if ($Method -eq "GET") {
                    if (Test-Path $filePath) {
                        $txt = [System.IO.File]::ReadAllText($filePath, $Utf8NoBom)
                        Send-Json $Res $txt
                    } else {
                        Send-Json $Res '{"error":"Article not found"}' 404
                    }
                    continue
                }

                if ($Method -eq "POST" -or $Method -eq "PUT") {
                    $bodyBytes = Read-RequestBytes $Req
                    $bodyText = $Utf8NoBom.GetString($bodyBytes).Trim()
                    if (-not $bodyText.StartsWith("{")) {
                        Send-Json $Res '{"error":"Invalid JSON object"}' 400
                        continue
                    }
                    [System.IO.File]::WriteAllText($filePath, $bodyText, $Utf8NoBom)
                    Invalidate-ArticleCaches
                    Send-Json $Res '{"ok":true}'
                    continue
                }

                if ($Method -eq "DELETE") {
                    if (Test-Path $filePath) {
                        Remove-Item -Force $filePath
                    }
                    Get-ChildItem -Path $AudioDir -Filter "${id}_*.wav" -File -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
                    Invalidate-ArticleCaches
                    Send-Json $Res '{"ok":true}'
                    continue
                }
            }

            if ($Path -match "^/api/audio/([^/]+)$") {
                $key = Get-SafeId ([System.Uri]::UnescapeDataString($Matches[1]))
                if (-not $key.EndsWith(".wav")) {
                    $key = "$key.wav"
                }
                $audioPath = Join-Path $AudioDir $key

                if ($Method -eq "GET") {
                    if (Test-Path $audioPath) {
                        $wavBytes = [System.IO.File]::ReadAllBytes($audioPath)
                        Send-Bytes -Response $Res -Bytes $wavBytes -ContentType "audio/wav" -StatusCode 200
                    } else {
                        Send-Json $Res '{"cached":false}' 404
                    }
                    continue
                }

                if ($Method -eq "POST" -or $Method -eq "PUT") {
                    $wavBytes = Read-RequestBytes $Req
                    if ($wavBytes.Length -lt 44) {
                        Send-Json $Res '{"error":"Audio payload too short"}' 400
                        continue
                    }
                    [System.IO.File]::WriteAllBytes($audioPath, $wavBytes)
                    Send-Json $Res '{"ok":true}'
                    continue
                }
            }

            if ($Path -eq "/api/pdfs" -and $Method -eq "GET") {
                $pdfFiles = Get-ChildItem -Path $PdfsDir -Filter "*.pdf" -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending
                $pdfItems = New-Object System.Collections.Generic.List[string]
                foreach ($pf in $pdfFiles) {
                    $safeName = ($pf.Name -replace '\\', '\\\\' -replace '"', '\"')
                    $sizeMb = [Math]::Round($pf.Length / 1MB, 2)
                    $pdfItems.Add("{`"name`":`"$safeName`",`"sizeMB`":`"$sizeMb`"}")
                }
                Send-Json $Res ("[" + ($pdfItems -join ",") + "]")
                continue
            }

            if ($Path -match "^/api/pdfs/(.+)$") {
                $rawName = [System.Uri]::UnescapeDataString($Matches[1])
                $pdfsFull = [System.IO.Path]::GetFullPath($PdfsDir)

                if ($Method -eq "GET") {
                    $pdfCandidate = [System.IO.Path]::GetFullPath((Join-Path $PdfsDir $rawName))
                    if (-not $pdfCandidate.StartsWith($pdfsFull, [System.StringComparison]::OrdinalIgnoreCase)) {
                        Send-Json $Res '{"error":"Forbidden"}' 403
                        continue
                    }
                    if (Test-Path $pdfCandidate -PathType Leaf) {
                        $pdfBytes = [System.IO.File]::ReadAllBytes($pdfCandidate)
                        Send-Bytes -Response $Res -Bytes $pdfBytes -ContentType "application/pdf" -StatusCode 200
                    } else {
                        Send-Json $Res '{"error":"PDF not found"}' 404
                    }
                    continue
                }

                if ($Method -eq "POST" -or $Method -eq "PUT") {
                    $cleanName = [System.IO.Path]::GetFileName($rawName)
                    $cleanName = ($cleanName -replace '[\\/:*?"<>|]', '_').Trim()
                    if ([string]::IsNullOrWhiteSpace($cleanName)) {
                        $cleanName = "imported_" + [DateTime]::Now.ToString("yyyyMMdd_HHmmss") + ".pdf"
                    }
                    if (-not $cleanName.EndsWith(".pdf", [System.StringComparison]::OrdinalIgnoreCase)) {
                        $cleanName = "$cleanName.pdf"
                    }
                    $destPath = [System.IO.Path]::GetFullPath((Join-Path $PdfsDir $cleanName))
                    if (-not $destPath.StartsWith($pdfsFull, [System.StringComparison]::OrdinalIgnoreCase)) {
                        Send-Json $Res '{"ok":false,"error":"Forbidden filename"}' 403
                        continue
                    }
                    $pdfBytes = Read-RequestBytes $Req
                    if (-not $pdfBytes -or $pdfBytes.Length -lt 32) {
                        Send-Json $Res '{"ok":false,"error":"Empty or invalid PDF payload"}' 400
                        continue
                    }
                    # Verify standard PDF magic header (%PDF-)
                    $hdr = [System.Text.Encoding]::ASCII.GetString($pdfBytes, 0, [Math]::Min(5, $pdfBytes.Length))
                    if ($hdr -ne "%PDF-") {
                        Send-Json $Res '{"ok":false,"error":"Uploaded file is not a valid PDF document"}' 400
                        continue
                    }
                    [System.IO.File]::WriteAllBytes($destPath, $pdfBytes)
                    $safeNameJson = ($cleanName -replace '\\', '\\\\' -replace '"', '\"')
                    $sizeMb = [Math]::Round($pdfBytes.Length / 1MB, 2)
                    Send-Json $Res "{`"ok`":true,`"name`":`"$safeNameJson`",`"sizeMB`":`"$sizeMb`"}"
                    continue
                }
            }

            if ($Path -eq "/api/antigravity/status" -and $Method -eq "GET") {
                $forceRef = ($Req.Url.Query -match 'refresh=1')
                $agStatus = Get-AntigravityBackendStatus -ForceRefresh:$forceRef -NonBlocking:(-not $forceRef)
                $avail = if ($agStatus.available) { "true" } else { "false" }
                $signed = if ($agStatus.signedIn) { "true" } else { "false" }
                Send-Json $Res "{`"available`":$avail,`"mode`":`"$($agStatus.mode)`",`"signedIn`":$signed}"
                continue
            }

            if ($Path -eq "/api/antigravity/warm" -and $Method -eq "POST") {
                $agStatus = Get-AntigravityBackendStatus -NonBlocking
                if ($agStatus.available -and $agStatus.mode -eq "agy_cli" -and $agStatus.agyPath) {
                    $warmBody = Read-RequestBytes $Req
                    $warmReq = if ($warmBody.Length -gt 0) { $JsonSerializer.DeserializeObject($Utf8NoBom.GetString($warmBody)) } else { @{} }
                    $wModel = [string](Get-DictValue $warmReq "model" "flash")
                    $wTask = [string](Get-DictValue $warmReq "taskType" "parse_pdf_text")
                    $wFast = [bool](Get-DictValue $warmReq "fastParse" $true)
                    $wCount = [int](Get-DictValue $warmReq "count" 2)
                    $cliM = Resolve-AgyCliModelForTask -ModelName $wModel -TaskType $wTask -FastMode $wFast
                    Ensure-StandbyAgyWorkers -AgyPath $agStatus.agyPath -CliModel $cliM -DesiredIdle $wCount
                }
                Send-Json $Res '{"ok":true}'
                continue
            }

            if ($Path -eq "/api/antigravity/start" -and $Method -eq "POST") {
                $agStatus = Get-AntigravityBackendStatus
                if (-not $agStatus.available) {
                    $errMsg = if ($agStatus.mode -eq "agy_cli_unauthenticated") {
                        "Antigravity CLI is installed but not signed in. Please run scripts\manage-reader.ps1 -Action setup or 'agy login' to sign in."
                    } else {
                        "Antigravity service is unavailable. Please launch via the AI Reader shortcut (auto-installs Antigravity CLI) or start from inside Antigravity."
                    }
                    $escErr = ($errMsg -replace '\\', '\\\\' -replace '"', '\"')
                    Send-Json $Res "{`"ok`":false,`"error`":`"$escErr`"}" 503
                    continue
                }
                $readToolName = if ($agStatus.mode -eq "agy_cli") { "view_file" } else { "read_file" }
                $bodyBytes = Read-RequestBytes $Req
                $bodyText = $Utf8NoBom.GetString($bodyBytes)
                $jobReq = $JsonSerializer.DeserializeObject($bodyText)
                $taskType = [string](Get-DictValue $jobReq "taskType" "ask")
                $agModel = ([string](Get-DictValue $jobReq "model" "flash")).Trim()
                if ([string]::IsNullOrWhiteSpace($agModel) -or $agModel.Length -gt 80 -or ($agModel -notmatch '^[a-zA-Z0-9_\-\.\(\) ]+$')) {
                    $agModel = "flash"
                }

                $jobUid = [Guid]::NewGuid().ToString("N").Substring(0, 12)
                $tempDir = $null
                $questionText = [string](Get-DictValue $jobReq "questionText" "")
                $convTitle = "AI Reader · $taskType"
                $guardrail = "CRITICAL: Do NOT call write_file, edit_file, write_to_file, replace_file_content, multi_replace_file_content, run_command, exit_plan_mode, ask_question, or update_steps. Reply directly with ONLY a valid JSON object matching the schema below (no extra commentary)."
                $promptText = ""

                if ($taskType -eq "ask" -or $taskType -eq "ask_voice") {
                    $article = Get-DictValue $jobReq "article" @{}
                    $artTitle = [string](Get-DictValue $article "title" "")
                    $artSection = [string](Get-DictValue $article "section" "General")
                    $artSubtitle = [string](Get-DictValue $article "subtitle" "")
                    $artLang = [string](Get-DictValue $article "lang" "en-GB")
                    if ([string]::IsNullOrWhiteSpace($artLang)) { $artLang = "en-GB" }
                    $paras = Get-DictValue $article "paragraphs" @()
                    $fullTextBuilder = New-Object System.Text.StringBuilder
                    $pIndex = 1
                    foreach ($p in $paras) {
                        $sArr = Get-DictValue $p "sentences" @()
                        $sTexts = @()
                        foreach ($st in $sArr) {
                            $sTexts += [string](Get-DictValue $st "en" "")
                        }
                        [void]$fullTextBuilder.AppendLine("[Paragraph $pIndex] " + ($sTexts -join " "))
                        $pIndex++
                    }
                    $anchorParagraph = [string](Get-DictValue $jobReq "anchorParagraphText" "")
                    $anchorSentence = [string](Get-DictValue $jobReq "anchorSentence" "")
                    $selectedText = [string](Get-DictValue $jobReq "selectedText" "")
                    $mode = [string](Get-DictValue $jobReq "mode" "auto")
                    $recentHistory = Get-DictValue $jobReq "recentHistory" @()

                    $histLines = New-Object System.Collections.Generic.List[string]
                    $hList = @($recentHistory)
                    $startIdx = [Math]::Max(0, $hList.Count - 6)
                    for ($hi = $startIdx; $hi -lt $hList.Count; $hi++) {
                        $hRole = [string](Get-DictValue $hList[$hi] "role" "user")
                        $hText = [string](Get-DictValue $hList[$hi] "text" "")
                        if ($hText.Length -gt 600) { $hText = $hText.Substring(0, 600) + "..." }
                        $histLines.Add("${hRole}: $hText")
                    }
                    $histBlock = if ($histLines.Count -gt 0) { ($histLines -join "`n") } else { "(none)" }

                    $toolRule = "$guardrail Do NOT call any tools at all."
                    $taskBlock = ""
                    $oralCoach = $true
                    if ($jobReq.ContainsKey("oralCoach") -and $null -ne $jobReq["oralCoach"]) {
                        $oralCoach = [bool]$jobReq["oralCoach"]
                    }
                    $oralSchemaLine = '  "speaking_feedback": null,'
                    if ($taskType -eq "ask_voice") {
                        $b64Audio = [string](Get-DictValue $jobReq "audioWavBase64" "")
                        if ([string]::IsNullOrWhiteSpace($b64Audio)) {
                            Send-Json $Res '{"ok":false,"error":"Missing audioWavBase64 for ask_voice"}' 400
                            continue
                        }
                        $tempDir = Join-Path $TmpJobsDir $jobUid
                        New-Item -ItemType Directory -Force -Path $tempDir | Out-Null
                        $wavPath = Join-Path $tempDir "question.wav"
                        $wavBytes = [Convert]::FromBase64String($b64Audio)
                        [System.IO.File]::WriteAllBytes($wavPath, $wavBytes)
                        $toolRule = "$guardrail Call ONLY $readToolName on this exact audio file path: $wavPath"
                        if ($oralCoach) {
                            $taskBlock = @"
The learner recorded a spoken message/question (in $artLang, English, Chinese, or mixed language) in the WAV file at: $wavPath
1. First transcribe their exact spoken words verbatim into "user_question_transcript" (keep any original grammar slips as spoken so they can compare).
2. Listen carefully as a supportive native speaking coach and populate "speaking_feedback":
   - If they spoke in $artLang (or English / mixed Chinese + target language): diagnose any spoken grammar, tense, article/preposition, word-choice, or unnatural phrasing issues in "grammar_and_wording" (in Simplified Chinese), diagnose pronunciation, syllable stress, linking, ending consonants, or intonation heard directly from the WAV audio in "pronunciation_and_delivery" (in Simplified Chinese), provide the most natural native-speaker way to say what they meant in "native_expression" (in $artLang), and set "feedback_type" to "correction" (or "praise" if their spoken grammar and pronunciation were already natural). When "feedback_type" is "correction", gently mention the top 1 oral phrasing/pronunciation tip in 1 brief warm sentence at the start of "spoken_reply" before answering their article question.
   - If they spoke 100% in Chinese while discussing a non-Chinese article: set "feedback_type" to "target_lang_demo", put an idiomatic $artLang spoken version of their exact question/comment into "native_expression", explain the key phrasing pattern in "grammar_and_wording" (in Simplified Chinese), and note key stress/linking tips for saying it aloud in "pronunciation_and_delivery" (in Simplified Chinese).
3. Thoroughly answer their question or respond to their opinion about the article in "answer_markdown" and "spoken_reply".
"@
                            $oralSchemaLine = '  "speaking_feedback": { "feedback_type": "correction | praise | target_lang_demo", "native_expression": "string (地道母语口语示范，用文章原语种)", "grammar_and_wording": "string (简体中文：口语语法、用词搭配或句式纠偏与解析)", "pronunciation_and_delivery": "string (简体中文：基于录音听感的重音、发音、连读或语调建议)" },'
                        } else {
                            $taskBlock = "The learner recorded a spoken question (in Chinese, English, or the article's language: $artLang) in the WAV file at: $wavPath`nFirst transcribe their exact spoken question into ""user_question_transcript"", then answer it thoroughly in context of the anchored sentence."
                        }
                        $convTitle = "AI Reader Voice QA · $artTitle"
                    } else {
                        $directive = $questionText
                        if ([string]::IsNullOrWhiteSpace($directive)) {
                            if ($mode -eq "grammar") {
                                $selPart = if ($selectedText) { " focusing on `"$selectedText`" and" } else { "" }
                                $directive = "请重点拆解${selPart}当前句子的语法结构、核心成分与表达亮点（按文章语种 $artLang 适配分析）。"
                            } elseif ($mode -eq "meaning") {
                                $directive = "请结合上下文解释这句话的深层含义、背景逻辑以及作者的态度。"
                            } elseif ($mode -eq "vocab") {
                                $targetV = if ($selectedText) { $selectedText } else { $anchorSentence }
                                $directive = "请精讲 `"$targetV`" 中的核心地道词汇、读音/词形变化、常见搭配与语境义，并给仿写例句。"
                            } else {
                                $directive = "请详细解析这句话的语法结构、核心词汇和句意。"
                            }
                        }
                        $questionText = $directive
                        $taskBlock = "Learner's question: $directive"
                        $convTitle = "AI Reader QA · $artTitle"
                    }

                    $baseLang = ($artLang -split '[-_]')[0].ToLowerInvariant()
                    $langGuide = if ($baseLang -eq "ja") {
                        "日语文章精讲重点：标注汉字读音（假名/振假名）、拆解助词作用、动词/形容词活用、敬语/礼貌等级与句型连接，并给 1-2 个自然仿写例句。"
                    } elseif ($baseLang -eq "ko") {
                        "韩语文章精讲重点：拆解谚文词形、助词、词尾活用、敬语/半语等级与固定表达，并给 1-2 个自然仿写例句。"
                    } elseif ($baseLang -eq "zh") {
                        "中文文章精讲重点：梳理核心论点与逻辑链、修辞手法、典故/术语与书面表达亮点，并给 1-2 个同类表达仿写例句。"
                    } else {
                        "外语文章（语种 $artLang）精讲重点：先提炼句子主干 (S-V-O / 核心谓语)，再逐层拆解从句、非谓语、倒装、变位/格变化、时态语态与习语/双关，并给 1-2 个地道仿写例句。"
                    }

                    $selLine = if ($selectedText) { "`n- Selected phrase: `"$selectedText`"" } else { "" }
                    $promptText = @"
$toolRule

你是一位精通多语种阅读、外刊学术写作与语法教学的资深双语精读导师（当前文章语种：$artLang）。

【当前文章】
- Language: $artLang
- Section: $artSection
- Title: $artTitle
- Subtitle: $artSubtitle
- Full text:
$($fullTextBuilder.ToString().Trim())

【当前锚定位置】
- Paragraph: $anchorParagraph
- Anchored sentence: $anchorSentence$selLine

【语言适配指令】
$langGuide

【最近对话上下文】
$histBlock

【任务】
$taskBlock

【输出 JSON Schema】
{
  "user_question_transcript": "string (语音提问填写转写文本；文字提问原样回填)",
  "answer_markdown": "string (详尽的 Markdown 精讲：语法拆解按上方语言适配指令执行并附 1-2 个仿写例句；词汇讲读音/词形、本义 vs 语境引申义与搭配；内容讲清逻辑链与现实背景)",
  "spoken_reply": "string (100~200字的口语化中文+原文关键表达解答，不含任何星号/井号等 Markdown 符号，适合直接朗读)",
$oralSchemaLine
  "key_takeaway": { "word": "string", "meaning_zh": "string", "source_sentence": "string" } // Optional; set to null if not suitable for saving
}
"@
                } elseif ($taskType -eq "parse_text") {
                    $rawText = [string](Get-DictValue $jobReq "rawText" "")
                    $customTitle = [string](Get-DictValue $jobReq "customTitle" "")
                    $titleHint = if ($customTitle) { "Title hint: $customTitle`n" } else { "" }
                    $convTitle = "AI Reader Parse Text"
                    $promptText = @"
$guardrail Do NOT call any tools at all.

You are a multilingual editorial parser and reading tutor. The article below may be in ANY language (English, Japanese, French, German, Spanish, Korean, Chinese, Italian, Portuguese, Russian, etc.).
1. Auto-detect the article's BCP-47 language code into "lang" (e.g. "en-GB", "en-US", "ja-JP", "fr-FR", "de-DE", "es-ES", "ko-KR", "zh-CN", "it-IT", "pt-BR", "ru-RU").
2. Structure the article verbatim into paragraphs and individual sentences. Put each original verbatim sentence in "en" (regardless of language). Do NOT alter, translate, summarize, or omit any source sentence in "en".
3. Put an accurate Chinese translation into "zh". If the source language is already Chinese, put a concise plain-Chinese paraphrase or analytical note into "zh".
4. Provide a concise 2-3 sentence Chinese overview in "summary_zh", pick a fitting "category" (e.g. News & Magazines, Books & Essays, Academic & Papers, Tech & Engineering, Business, Finance & economics, Science & technology, Culture, or a matching publication section), 2-5 concise "tags", and 5-8 high-value "vocabulary" items (with "phonetic" containing IPA, kana/furigana, romanization, or pinyin as appropriate; "meaning_zh"; and "economist_usage" explaining stylistic/grammar nuance in context).
5. Rate the article's reading difficulty as an integer 1 to 5 in "difficulty" (1=Beginner/simple everyday sentences, 2=Elementary/clear general prose, 3=Intermediate/standard journalism or essays, 4=Advanced/dense analytical prose with idioms or complex clauses, 5=Expert/highly technical, financial, or literary prose with heavy allusions or intricate syntax) and write "difficulty_reason" STRICTLY in Simplified Chinese ONLY (<=22 chars, never English).
${titleHint}
Article text:
$rawText

Output JSON Schema:
{
  "lang": "string",
  "category": "string",
  "section": "string",
  "title": "string",
  "subtitle": "string",
  "summary_zh": "string",
  "difficulty": 3,
  "difficulty_reason": "string",
  "tags": [ "string" ],
  "paragraphs": [ { "sentences": [ { "en": "string", "zh": "string" } ] } ],
  "vocabulary": [ { "word": "string", "phonetic": "string", "meaning_zh": "string", "economist_usage": "string" } ]
}
"@
                } elseif ($taskType -eq "rate_difficulty") {
                    $article = Get-DictValue $jobReq "article" @{}
                    $artTitle = [string](Get-DictValue $article "title" "")
                    $artSection = [string](Get-DictValue $article "section" "General")
                    $artLang = [string](Get-DictValue $article "lang" "en-GB")
                    $paras = Get-DictValue $article "paragraphs" @()
                    $sampleBuilder = New-Object System.Text.StringBuilder
                    $sCount = 0
                    foreach ($p in $paras) {
                        foreach ($st in (Get-DictValue $p "sentences" @())) {
                            [void]$sampleBuilder.AppendLine([string](Get-DictValue $st "en" ""))
                            $sCount++
                            if ($sCount -ge 18) { break }
                        }
                        if ($sCount -ge 18) { break }
                    }
                    $convTitle = "AI Reader Rate Difficulty · $artTitle"
                    $promptText = @"
$guardrail Do NOT call any tools at all.

You are a multilingual reading-level evaluator. Rate the reading difficulty of the article below on a 1 to 5 star integer scale:
- 1: Beginner (short simple sentences, basic high-frequency vocabulary)
- 2: Elementary (clear everyday news or narrative, light idioms)
- 3: Intermediate (standard quality journalism/essays, moderate clauses and vocabulary)
- 4: Advanced (dense analytical journalism, complex syntax, idioms/metaphors, domain terms)
- 5: Expert (highly technical academic/financial/literary prose, heavy allusions, intricate inversions)

Article metadata:
- Language: $artLang
- Section: $artSection
- Title: $artTitle
- Excerpt:
$($sampleBuilder.ToString().Trim())

Output JSON Schema:
{
  "difficulty": 3,
  "difficulty_reason": "string (concise Chinese reason <= 22 chars)"
}
"@
                } elseif ($taskType -eq "parse_pdf_text") {
                    $pagesText = [string](Get-DictValue $jobReq "pagesText" "")
                    $pageRangeLabel = [string](Get-DictValue $jobReq "pageRangeLabel" "")
                    if ([string]::IsNullOrWhiteSpace($pagesText)) {
                        Send-Json $Res '{"ok":false,"error":"Missing pagesText for parse_pdf_text"}' 400
                        continue
                    }
                    $convTitle = "AI Reader Parse PDF Text ($pageRangeLabel)"
                    $promptText = @"
$guardrail Do NOT call any tools at all.

You are an expert multilingual editorial typesetter and reading tutor. The extracted PDF text below ($pageRangeLabel) may be in ANY language (English, Japanese, French, German, Spanish, Korean, Chinese, Italian, Portuguese, Russian, etc.).
Extract ALL editorial articles/sections in exact reading order:
1. Auto-detect each article's BCP-47 language code into "lang" (e.g. "en-GB", "en-US", "ja-JP", "fr-FR", "de-DE", "es-ES", "ko-KR", "zh-CN").
2. Rejoin any soft line-break hyphenation and fix minor PDF extraction line wraps faithfully without altering or omitting body sentences.
3. EXCLUDE advertisements, running page headers/footers, page numbers, subscription promos, and isolated chart axis labels. If the pages contain ONLY cover art, table of contents, or advertisements with no real editorial body prose, return {"articles":[]}.
4. Preserve every sentence of each article VERBATIM in its ORIGINAL language inside "en" (regardless of language).
5. Provide fluent, accurate Chinese sentence translations in "zh" (or a concise plain-Chinese note if already Chinese), a 2-3 sentence Chinese summary in "summary_zh", a fitting "category", 2-5 concise "tags", and 4-7 high-value "vocabulary" items ("phonetic", "meaning_zh", "economist_usage").
6. Rate each article's reading difficulty as an integer 1 to 5 in "difficulty" (1=Beginner..5=Expert) with "difficulty_reason" written STRICTLY in Simplified Chinese ONLY (<=22 chars, never English).

Extracted PDF pages ($pageRangeLabel):
$pagesText

Output JSON Schema:
{
  "articles": [
    {
      "lang": "string",
      "category": "string",
      "section": "string",
      "title": "string",
      "subtitle": "string",
      "summary_zh": "string",
      "difficulty": 3,
      "difficulty_reason": "string",
      "tags": [ "string" ],
      "paragraphs": [ { "sentences": [ { "en": "string", "zh": "string" } ] } ],
      "vocabulary": [ { "word": "string", "phonetic": "string", "meaning_zh": "string", "economist_usage": "string" } ]
    }
  ]
}
"@
                } elseif ($taskType -eq "parse_pdf" -or $taskType -eq "scan_toc") {
                    $pdfName = [string](Get-DictValue $jobReq "pdfName" "")
                    $pdfBase64 = [string](Get-DictValue $jobReq "pdfBase64" "")
                    $tempDir = Join-Path $TmpJobsDir $jobUid
                    New-Item -ItemType Directory -Force -Path $tempDir | Out-Null

                    $pdfPath = $null
                    if (-not [string]::IsNullOrWhiteSpace($pdfName)) {
                        $pdfsFull = [System.IO.Path]::GetFullPath($PdfsDir)
                        $cand = [System.IO.Path]::GetFullPath((Join-Path $PdfsDir $pdfName))
                        if (-not $cand.StartsWith($pdfsFull, [System.StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path $cand -PathType Leaf)) {
                            Remove-Item -Recurse -Force $tempDir -ErrorAction SilentlyContinue
                            Send-Json $Res '{"ok":false,"error":"PDF file not found in local pdfs directory"}' 404
                            continue
                        }
                        $pdfPath = $cand
                    } elseif (-not [string]::IsNullOrWhiteSpace($pdfBase64)) {
                        $pdfPath = Join-Path $tempDir "input.pdf"
                        [System.IO.File]::WriteAllBytes($pdfPath, [Convert]::FromBase64String($pdfBase64))
                    } else {
                        Remove-Item -Recurse -Force $tempDir -ErrorAction SilentlyContinue
                        Send-Json $Res '{"ok":false,"error":"Missing pdfName or pdfBase64"}' 400
                        continue
                    }

                    [int[]]$pageNums = @()
                    if ($taskType -eq "parse_pdf") {
                        $rawPages = Get-DictValue $jobReq "pages" @()
                        foreach ($p in $rawPages) { $pageNums += [int]$p }
                    }
                    $imgPaths = Render-PdfPagesToJpegs -PdfPath $pdfPath -Pages $pageNums -OutDir $tempDir
                    $pathListText = ($imgPaths | ForEach-Object { "- $_" }) -join "`n"

                    if ($taskType -eq "scan_toc") {
                        $convTitle = "AI Reader Scan TOC"
                        $promptText = @"
$guardrail Call ONLY $readToolName on these exact JPEG image paths:
$pathListText

Inspect these pages from a multilingual PDF publication (magazine, book, journal, or research paper — Table of Contents / Contents pages).
Auto-detect the primary BCP-47 language code ("lang") and extract all listed articles/chapters with section, title, and printed page number.

Output JSON Schema:
{
  "issue_date_or_title": "string",
  "lang": "string",
  "items": [ { "section": "string", "title": "string", "printed_page": "string" } ]
}
"@
                    } else {
                        $pageRangeLabel = [string](Get-DictValue $jobReq "pageRangeLabel" "")
                        $convTitle = "AI Reader Parse PDF ($pageRangeLabel)"
                        $promptText = @"
$guardrail Call ONLY $readToolName on these exact JPEG image paths:
$pathListText

You are an expert multilingual editorial typesetter and reading tutor. The PDF may be in ANY language (English, Japanese, French, German, Spanish, Korean, Chinese, Italian, Portuguese, Russian, etc.) and may be a magazine, book, journal, or paper.
Inspect these rendered PDF page images ($pageRangeLabel) and extract ALL editorial articles/sections in exact reading order:
1. Auto-detect each article's BCP-47 language code into "lang" (e.g. "en-GB", "en-US", "ja-JP", "fr-FR", "de-DE", "es-ES", "ko-KR", "zh-CN", "it-IT", "pt-BR", "ru-RU").
2. Reconstruct 2-column / 3-column layouts faithfully without scrambling columns or breaking hyphenated words across line wraps.
3. EXCLUDE advertisements, running headers/footers, page numbers, subscription promos, and isolated chart axis numbers.
4. Preserve every sentence of the article body VERBATIM in its ORIGINAL language inside the field "en" (regardless of language). Do NOT translate, summarize, or skip body paragraphs in "en".
5. Provide fluent, accurate Chinese sentence translations in "zh" (if the source language is already Chinese, provide a concise plain-Chinese note/paraphrase). Provide a concise 2-3 sentence Chinese summary in "summary_zh", a fitting "category", 2-5 concise "tags", and 4-8 high-value "vocabulary" items ("phonetic" holds IPA, kana/furigana, romanization, or pinyin as appropriate; "meaning_zh"; and "economist_usage" explaining style/grammar nuance).
6. Rate each article's reading difficulty as an integer 1 to 5 in "difficulty" (1=Beginner, 2=Elementary, 3=Intermediate, 4=Advanced, 5=Expert) based on syntax complexity, vocabulary density, idioms/allusions, and domain knowledge, plus "difficulty_reason" written STRICTLY in Simplified Chinese ONLY (<=22 chars, never English).

Output JSON Schema:
{
  "articles": [
    {
      "lang": "string",
      "category": "string",
      "section": "string",
      "title": "string",
      "subtitle": "string",
      "summary_zh": "string",
      "difficulty": 3,
      "difficulty_reason": "string",
      "tags": [ "string" ],
      "paragraphs": [ { "sentences": [ { "en": "string", "zh": "string" } ] } ],
      "vocabulary": [ { "word": "string", "phonetic": "string", "meaning_zh": "string", "economist_usage": "string" } ]
    }
  ]
}
"@
                    }
                } elseif ($taskType -eq "eval_pronunciation") {
                    $targetSentence = [string](Get-DictValue $jobReq "targetSentence" "")
                    $artLang = [string](Get-DictValue $jobReq "lang" "en-GB")
                    $b64Audio = [string](Get-DictValue $jobReq "audioWavBase64" "")
                    if ([string]::IsNullOrWhiteSpace($b64Audio) -or [string]::IsNullOrWhiteSpace($targetSentence)) {
                        Send-Json $Res '{"ok":false,"error":"Missing targetSentence or audioWavBase64"}' 400
                        continue
                    }
                    $tempDir = Join-Path $TmpJobsDir $jobUid
                    New-Item -ItemType Directory -Force -Path $tempDir | Out-Null
                    $wavPath = Join-Path $tempDir "shadowing.wav"
                    [System.IO.File]::WriteAllBytes($wavPath, [Convert]::FromBase64String($b64Audio))
                    $convTitle = "AI Reader Shadowing Eval"
                    $promptText = @"
$guardrail Call ONLY $readToolName on this exact audio file path: $wavPath

You are a native-level multilingual pronunciation and prosody coach (target language: $artLang).
Listen carefully to the learner's recorded shadowing audio at $wavPath and compare it against the target sentence below:

Target sentence ($artLang):
"$targetSentence"

Evaluate:
1. "overall_score": integer 1 to 5 stars
2. "accuracy_pct": integer 0 to 100
3. "transcript_heard": what the learner actually said in the recording
4. "prosody_feedback_zh": concise Chinese coaching on rhythm, word stress, linking/liaison, pitch accent, or intonation
5. "word_tips": array of up to 4 specific words/phrases needing improvement (empty array if pronunciation was spot-on)
6. "encouragement_zh": warm 1-sentence Chinese encouragement

Output JSON Schema:
{
  "overall_score": 4,
  "accuracy_pct": 88,
  "transcript_heard": "string",
  "prosody_feedback_zh": "string",
  "word_tips": [ { "word": "string", "issue_zh": "string", "tip_zh": "string" } ],
  "encouragement_zh": "string"
}
"@
                } elseif ($taskType -eq "generate_quiz") {
                    $article = Get-DictValue $jobReq "article" @{}
                    $artTitle = [string](Get-DictValue $article "title" "")
                    $artLang = [string](Get-DictValue $article "lang" "en-GB")
                    $paras = Get-DictValue $article "paragraphs" @()
                    $fullBuilder = New-Object System.Text.StringBuilder
                    foreach ($p in $paras) {
                        $sTexts = @()
                        foreach ($st in (Get-DictValue $p "sentences" @())) {
                            $sTexts += [string](Get-DictValue $st "en" "")
                        }
                        [void]$fullBuilder.AppendLine(($sTexts -join " "))
                    }
                    $convTitle = "AI Reader Quiz · $artTitle"
                    $promptText = @"
$guardrail Do NOT call any tools at all.

You are an active-recall reading comprehension designer. Create 3 insightful multiple-choice questions (4 options each, 0-based "answer_index") for the article below (language: $artLang):
- Question 1: Core thesis / main argument
- Question 2: Implicit logic, author's tone, or cause-and-effect detail
- Question 3: Contextual meaning of a key phrase or syntactic nuance from the text

Write questions, options, and explanations clearly in Chinese (quoting target-language phrases where helpful).

Article Title: $artTitle
Article Text:
$($fullBuilder.ToString().Trim())

Output JSON Schema:
{
  "questions": [
    {
      "question_zh": "string",
      "options": [ "string", "string", "string", "string" ],
      "answer_index": 0,
      "explanation_zh": "string"
    }
  ]
}
"@
                } elseif ($taskType -eq "grade_writing") {
                    $artTitle = [string](Get-DictValue $jobReq "articleTitle" "")
                    $artLang = [string](Get-DictValue $jobReq "lang" "en-GB")
                    $targetWords = @((Get-DictValue $jobReq "targetWords" @()) | ForEach-Object { [string]$_ })
                    $userSentences = [string](Get-DictValue $jobReq "userSentences" "")
                    $wordsJoined = ($targetWords -join ", ")
                    $convTitle = "AI Reader Grade Writing"
                    $promptText = @"
$guardrail Do NOT call any tools at all.

You are a native-level writing tutor for language $artLang. The learner just studied the article "$artTitle" and wrote the following practice sentence(s) attempting to use target expressions [$wordsJoined]:

Learner's writing:
"$userSentences"

Evaluate grammar, collocation accuracy, register, and target-word usage:
1. "score": integer 1 to 5 stars
2. "corrected_text": grammatically corrected version in $artLang (preserving the learner's intended meaning)
3. "native_polish": an elevated, idiomatic editorial-grade rewrite in $artLang
4. "feedback_markdown": concise Chinese Markdown explanation of strengths, corrections, and why the polished version sounds more idiomatic

Output JSON Schema:
{
  "score": 4,
  "corrected_text": "string",
  "native_polish": "string",
  "feedback_markdown": "string"
}
"@
                } elseif ($taskType -eq "lookup_word") {
                    $targetWord = ([string](Get-DictValue $jobReq "word" "")).Trim()
                    $contextSent = ([string](Get-DictValue $jobReq "sentence" "")).Trim()
                    $artLang = ([string](Get-DictValue $jobReq "lang" "en-GB")).Trim()
                    if ([string]::IsNullOrWhiteSpace($targetWord)) {
                        Send-Json $Res '{"ok":false,"error":"Missing word for lookup_word"}' 400
                        continue
                    }
                    $convTitle = "AI Reader Word Card · $targetWord"
                    $promptText = @"
$guardrail Do NOT call any tools at all.

You are an instant multilingual contextual dictionary (source language: $artLang).
Explain the target word or phrase strictly according to its exact role in the context sentence below:

Target word/phrase: "$targetWord"
Context sentence ($artLang): "$contextSent"

Return concise, high-signal fields:
1. "word": exact target word/phrase
2. "lemma": dictionary base/lemma form (e.g. singular noun or infinitive verb, such as "vulnerability" for "vulnerabilities", "run" for "running")
3. "phonetic": IPA, kana/furigana, romanization, or pinyin as appropriate for $artLang
4. "pos": brief part of speech (e.g. "n.", "v.", "adj.", "adv.", "phrase")
5. "meaning_zh": crisp Chinese meaning in THIS exact context (<= 36 chars)
6. "nuance_zh": 1-sentence Chinese note on collocation, register, or literal vs figurative nuance (<= 65 chars)

Output JSON Schema:
{
  "word": "string",
  "lemma": "string",
  "phonetic": "string",
  "pos": "string",
  "meaning_zh": "string",
  "nuance_zh": "string"
}
"@
                } else {
                    Send-Json $Res '{"ok":false,"error":"Unsupported taskType"}' 400
                    continue
                }

                $fastMode = $true
                if ($jobReq.ContainsKey("fastParse") -and $null -ne $jobReq["fastParse"]) {
                    $fastMode = [bool]$jobReq["fastParse"]
                }
                $cliModel = Resolve-AgyCliModelForTask -ModelName $agModel -TaskType $taskType -FastMode $fastMode

                if ($agStatus.mode -eq "conversation_service") {
                    $createPayload = @{
                        title = $convTitle
                        model = $cliModel
                        tags = @("ai-reading-companion")
                        prompt = @(@{ text = $promptText })
                    }
                    if (-not [string]::IsNullOrEmpty($env:ANTIGRAVITY_PROJECT_ID)) {
                        $createPayload["projectId"] = $env:ANTIGRAVITY_PROJECT_ID
                    }
                    $createBody = $createPayload | ConvertTo-Json -Depth 6 -Compress
                    $createRes = Invoke-AntigravityService -MethodName "CreateConversation" -JsonBody $createBody
                    $convObj = Get-DictValue $createRes "conversation" $createRes
                    $convId = [string](Get-DictValue $convObj "id" "")
                    if ([string]::IsNullOrWhiteSpace($convId)) {
                        if ($tempDir -and (Test-Path $tempDir)) { Remove-Item -Recurse -Force $tempDir -ErrorAction SilentlyContinue }
                        Send-Json $Res '{"ok":false,"error":"CreateConversation did not return an id"}' 500
                        continue
                    }

                    $AntigravityJobs[$convId] = @{
                        backend = "conversation_service"
                        taskType = $taskType
                        tempDir = $tempDir
                        startedAt = [DateTime]::UtcNow
                        sawRunning = $false
                        questionText = $questionText
                    }
                    Send-Json $Res ("{`"ok`":true,`"jobId`":`"$convId`"}")
                    continue
                }

                # Standalone Antigravity CLI (agy) warm persistent stream-json worker pool
                $maxTurns = if ($taskType -in @("lookup_word", "rate_difficulty", "scan_toc")) {
                    8
                } elseif ($taskType -in @("parse_pdf_text", "parse_text", "parse_pdf")) {
                    3
                } else {
                    1
                }
                $preferFresh = ($maxTurns -eq 1)
                $worker = Acquire-AgyStreamWorker -AgyPath $agStatus.agyPath -CliModel $cliModel -PreferFresh $preferFresh
                $finalPrompt = if ($worker.turnsUsed -gt 0) {
                    "NEW INDEPENDENT TASK - completely ignore all previous turns and articles in this session.`n`n$promptText"
                } else {
                    $promptText
                }
                $ndjsonLine = (@{
                    event = "user"
                    message = @{ content = $finalPrompt }
                } | ConvertTo-Json -Depth 6 -Compress)

                try {
                    $worker.stdinWriter.WriteLine($ndjsonLine)
                } catch {
                    Dispose-AgyWorker $worker
                    $worker = New-AgyStreamWorker -AgyPath $agStatus.agyPath -CliModel $cliModel
                    $worker.busy = $true
                    $ndjsonLine = (@{
                        event = "user"
                        message = @{ content = $promptText }
                    } | ConvertTo-Json -Depth 6 -Compress)
                    $worker.stdinWriter.WriteLine($ndjsonLine)
                }

                $AntigravityJobs[$jobUid] = @{
                    backend = "agy_cli_pool"
                    worker = $worker
                    cliModel = $cliModel
                    agyPath = $agStatus.agyPath
                    maxTurns = $maxTurns
                    partialBuilder = (New-Object System.Text.StringBuilder)
                    turnDone = $false
                    eof = $false
                    resultStatus = ""
                    reply = ""
                    cliError = ""
                    taskType = $taskType
                    tempDir = $tempDir
                    startedAt = [DateTime]::UtcNow
                    questionText = $questionText
                }
                Send-Json $Res ("{`"ok`":true,`"jobId`":`"$jobUid`"}")
                continue
            }

            if ($Path -match "^/api/antigravity/cancel/([^/]+)$" -and $Method -eq "POST") {
                $cancelId = [System.Uri]::UnescapeDataString($Matches[1])
                if (-not $AntigravityJobs.ContainsKey($cancelId)) {
                    Send-Json $Res '{"ok":true,"cancelled":false,"reason":"not_found_or_completed"}'
                    continue
                }
                $cJob = $AntigravityJobs[$cancelId]
                $AntigravityJobs.Remove($cancelId)
                $CancelledAntigravityJobs[$cancelId] = [DateTime]::UtcNow
                if ($CancelledAntigravityJobs.Count -gt 200) {
                    $CancelledAntigravityJobs.Clear()
                    $CancelledAntigravityJobs[$cancelId] = [DateTime]::UtcNow
                }
                if ($cJob.backend -eq "agy_cli_pool") {
                    $recM = $cJob.cliModel
                    $recA = $cJob.agyPath
                    if ($cJob.worker) {
                        Dispose-AgyWorker $cJob.worker
                    }
                    if (-not [string]::IsNullOrWhiteSpace($recA) -and -not [string]::IsNullOrWhiteSpace($recM)) {
                        Ensure-StandbyAgyWorkers -AgyPath $recA -CliModel $recM -DesiredIdle 1
                    }
                } elseif (-not [string]::IsNullOrWhiteSpace($env:ANTIGRAVITY_LS_ADDRESS)) {
                    try {
                        $archBody = (@{ conversationId = $cancelId; annotations = @{ archived = $true } } | ConvertTo-Json -Depth 4 -Compress)
                        $null = Invoke-AntigravityService -MethodName "UpdateConversation" -JsonBody $archBody
                    } catch {}
                }
                if ($cJob.tempDir -and (Test-Path $cJob.tempDir)) {
                    Remove-Item -Recurse -Force $cJob.tempDir -ErrorAction SilentlyContinue
                }
                $safeCancelId = ($cancelId -replace '\\', '\\\\' -replace '"', '\"')
                Send-Json $Res "{`"ok`":true,`"cancelled`":true,`"jobId`":`"$safeCancelId`"}"
                continue
            }

            if ($Path -match "^/api/antigravity/poll/([^/]+)$" -and $Method -eq "GET") {
                $jobId = [System.Uri]::UnescapeDataString($Matches[1])
                if ($CancelledAntigravityJobs.ContainsKey($jobId)) {
                    Send-Json $Res '{"done":true,"ok":false,"cancelled":true,"error":"Job cancelled by user"}'
                    continue
                }
                if (-not $AntigravityJobs.ContainsKey($jobId) -and [string]::IsNullOrWhiteSpace($env:ANTIGRAVITY_LS_ADDRESS)) {
                    Send-Json $Res '{"done":true,"ok":false,"error":"Unknown or expired jobId"}' 404
                    continue
                }
                $job = if ($AntigravityJobs.ContainsKey($jobId)) { $AntigravityJobs[$jobId] } else { @{ backend = "conversation_service"; taskType = "ask"; tempDir = $null; startedAt = [DateTime]::UtcNow; sawRunning = $false; questionText = "" } }

                $reply = ""
                $cliError = ""

                if ($job.backend -eq "agy_cli_pool") {
                    $elapsedSec = ([DateTime]::UtcNow - $job.startedAt).TotalSeconds
                    Pump-AgyWorkerOutput $job

                    if (-not $job.turnDone -and -not $job.eof -and -not $job.worker.process.HasExited) {
                        if ($elapsedSec -gt 190) {
                            Dispose-AgyWorker $job.worker
                            if ($job.tempDir -and (Test-Path $job.tempDir)) {
                                Remove-Item -Recurse -Force $job.tempDir -ErrorAction SilentlyContinue
                            }
                            if ($AntigravityJobs.ContainsKey($jobId)) { $AntigravityJobs.Remove($jobId) }
                            Send-Json $Res '{"done":true,"ok":false,"error":"Antigravity CLI timed out"}'
                            continue
                        }
                        $pollPayload = (@{
                            done = $false
                            state = "RUN_STATE_RUNNING"
                            partialText = $job.partialBuilder.ToString()
                        } | ConvertTo-Json -Compress)
                        Send-Json $Res $pollPayload
                        continue
                    }

                    $resultStatus = $job.resultStatus
                    $reply = $job.reply
                    $cliError = $job.cliError
                    $w = $job.worker
                    if ([string]::IsNullOrWhiteSpace($cliError) -and $w -and -not [string]::IsNullOrWhiteSpace($w.stderrTail)) {
                        $cliError = $w.stderrTail.Trim()
                        if ($cliError.Length -gt 400) { $cliError = $cliError.Substring(0, 400) }
                    }

                    # Return healthy worker to warm pool or recycle and pre-spawn standby replacement
                    if ($w) {
                        $w.turnsUsed++
                        $w.lastUsedUtc = [DateTime]::UtcNow
                        if ($job.turnDone -and $resultStatus -eq "SUCCESS" -and -not $w.process.HasExited -and $w.turnsUsed -lt $job.maxTurns) {
                            $w.busy = $false
                        } else {
                            $recModel = $job.cliModel
                            $recAgy = $job.agyPath
                            Dispose-AgyWorker $w
                            if ($job.maxTurns -eq 1 -or $recModel -like "*-low") {
                                Ensure-StandbyAgyWorkers -AgyPath $recAgy -CliModel $recModel -DesiredIdle 1
                            }
                        }
                    }

                    if ($job.tempDir -and (Test-Path $job.tempDir)) {
                        Remove-Item -Recurse -Force $job.tempDir -ErrorAction SilentlyContinue
                    }
                    if ($AntigravityJobs.ContainsKey($jobId)) {
                        $AntigravityJobs.Remove($jobId)
                    }

                    if ($resultStatus -ne "SUCCESS" -and [string]::IsNullOrWhiteSpace($reply)) {
                        $msg = if ($cliError) { "Antigravity CLI failed: $cliError" } else { "Antigravity CLI returned status '$resultStatus' with empty response" }
                        $escMsg = ($msg -replace '\\', '\\\\' -replace '"', '\"' -replace "`r|`n", " ")
                        Send-Json $Res "{`"done`":true,`"ok`":false,`"error`":`"$escMsg`"}"
                        continue
                    }
                } else {
                    $getBody = (@{ conversationId = $jobId } | ConvertTo-Json -Compress)
                    $convRes = Invoke-AntigravityService -MethodName "GetConversation" -JsonBody $getBody
                    $convObj = Get-DictValue $convRes "conversation" $convRes
                    $stateObj = Get-DictValue $convObj "state" @{}
                    $runState = [string](Get-DictValue $stateObj "runState" "RUN_STATE_IDLE")
                    if ($runState -eq "RUN_STATE_RUNNING") {
                        $job.sawRunning = $true
                    }

                    $reply = Get-AntigravityReplyText $jobId
                    $elapsedSec = ([DateTime]::UtcNow - $job.startedAt).TotalSeconds
                    $isDone = ($runState -eq "RUN_STATE_IDLE") -and (
                        (-not [string]::IsNullOrWhiteSpace($reply)) -or
                        ($job.sawRunning -and $elapsedSec -gt 2) -or
                        ($elapsedSec -gt 25)
                    )

                    if (-not $isDone) {
                        $pollPayload = (@{
                            done = $false
                            state = $runState
                            partialText = $reply
                        } | ConvertTo-Json -Compress)
                        Send-Json $Res $pollPayload
                        continue
                    }

                    # Best-effort archive so temporary tutor conversations don't clutter the sidebar
                    try {
                        $archBody = (@{ conversationId = $jobId; annotations = @{ archived = $true } } | ConvertTo-Json -Depth 4 -Compress)
                        $null = Invoke-AntigravityService -MethodName "UpdateConversation" -JsonBody $archBody
                    } catch {}

                    if ($job.tempDir -and (Test-Path $job.tempDir)) {
                        Remove-Item -Recurse -Force $job.tempDir -ErrorAction SilentlyContinue
                    }
                    if ($AntigravityJobs.ContainsKey($jobId)) {
                        $AntigravityJobs.Remove($jobId)
                    }
                }

                $cleanJson = Extract-JsonPayload $reply
                if ($cleanJson) {
                    Send-Json $Res ("{`"done`":true,`"ok`":true,`"result`":$cleanJson}")
                } elseif (($job.taskType -eq "ask" -or $job.taskType -eq "ask_voice") -and -not [string]::IsNullOrWhiteSpace($reply)) {
                    $plainSpoken = ($reply -replace '[#*`>\-_~]', '' -replace '\s+', ' ').Trim()
                    if ($plainSpoken.Length -gt 180) { $plainSpoken = $plainSpoken.Substring(0, 180) }
                    $wrapped = (@{
                        user_question_transcript = if ($job.questionText) { $job.questionText } else { "（提问）" }
                        answer_markdown = $reply
                        spoken_reply = $plainSpoken
                        key_takeaway = $null
                    } | ConvertTo-Json -Depth 4 -Compress)
                    Send-Json $Res ("{`"done`":true,`"ok`":true,`"result`":$wrapped}")
                } else {
                    Send-Json $Res '{"done":true,"ok":false,"error":"Antigravity 未返回有效解析结果"}'
                }
                continue
            }

            if ($Path -eq "/api/fetch-url" -and $Method -eq "POST") {
                $bodyBytes = Read-RequestBytes $Req
                $reqObj = $JsonSerializer.DeserializeObject($Utf8NoBom.GetString($bodyBytes))
                $targetUrl = ([string](Get-DictValue $reqObj "url" "")).Trim()
                $uriObj = $null
                if (-not [System.Uri]::TryCreate($targetUrl, [System.UriKind]::Absolute, [ref]$uriObj)) {
                    Send-Json $Res '{"ok":false,"error":"Invalid URL format"}' 400
                    continue
                }
                if ($uriObj.Scheme -notin @("http", "https")) {
                    Send-Json $Res '{"ok":false,"error":"Only http:// and https:// URLs are supported"}' 400
                    continue
                }
                if (Test-BlockedFetchHost $uriObj.Host) {
                    Send-Json $Res '{"ok":false,"error":"Local or private network URLs are not allowed"}' 400
                    continue
                }

                try {
                    $wReq = [System.Net.HttpWebRequest]::Create($uriObj)
                    $wReq.Method = "GET"
                    $wReq.Timeout = 25000
                    $wReq.ReadWriteTimeout = 25000
                    $wReq.UserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
                    $wReq.Accept = "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8"
                    $wReq.AutomaticDecompression = [System.Net.DecompressionMethods]::GZip -bor [System.Net.DecompressionMethods]::Deflate
                    if ($env:HTTPS_PROXY -and $uriObj.Scheme -eq "https") {
                        $wReq.Proxy = New-Object System.Net.WebProxy($env:HTTPS_PROXY)
                    } elseif ($env:HTTP_PROXY) {
                        $wReq.Proxy = New-Object System.Net.WebProxy($env:HTTP_PROXY)
                    }

                    $wRes = [System.Net.HttpWebResponse]$wReq.GetResponse()
                    $msOut = New-Object System.IO.MemoryStream
                    $wRes.GetResponseStream().CopyTo($msOut)
                    $rawBytes = $msOut.ToArray()
                    $ctHeader = [string]$wRes.ContentType
                    $msOut.Dispose()
                    $wRes.Close()

                    $enc = $Utf8NoBom
                    if ($ctHeader -match 'charset=([A-Za-z0-9_\-]+)') {
                        try { $enc = [System.Text.Encoding]::GetEncoding($Matches[1]) } catch { $enc = $Utf8NoBom }
                    }
                    $rawHtml = $enc.GetString($rawBytes)
                    $extracted = Extract-ReadableHtmlContent $rawHtml
                    if ([string]::IsNullOrWhiteSpace($extracted.text) -or $extracted.text.Length -lt 60) {
                        Send-Json $Res '{"ok":false,"error":"Could not extract sufficient article text from this web page (it may require JavaScript login)"}' 422
                        continue
                    }
                    $outPayload = (@{
                        ok = $true
                        url = [string]$uriObj.AbsoluteUri
                        domain = [string]$uriObj.Host
                        title = [string]$extracted.title
                        text = [string]$extracted.text
                    } | ConvertTo-Json -Depth 5 -Compress)
                    Send-Json $Res $outPayload
                } catch {
                    $fetchErr = ($_.Exception.Message -replace '\\', '\\\\' -replace '"', '\"' -replace "`r|`n", " ")
                    Send-Json $Res "{`"ok`":false,`"error`":`"Failed to fetch URL: $fetchErr`"}" 502
                }
                continue
            }

            if ($Path -eq "/api/parse-epub" -and $Method -eq "POST") {
                $epubBytes = Read-RequestBytes $Req
                if (-not $epubBytes -or $epubBytes.Length -lt 64) {
                    Send-Json $Res '{"ok":false,"error":"Empty or invalid EPUB payload"}' 400
                    continue
                }
                try {
                    $parsedEpub = Parse-EpubArchiveBytes $epubBytes
                    Send-Json $Res ($parsedEpub | ConvertTo-Json -Depth 6 -Compress)
                } catch {
                    $epErr = ($_.Exception.Message -replace '\\', '\\\\' -replace '"', '\"' -replace "`r|`n", " ")
                    Send-Json $Res "{`"ok`":false,`"error`":`"Failed to parse EPUB: $epErr`"}" 400
                }
                continue
            }

            if ($Path -eq "/api/gemini-proxy" -and $Method -eq "POST") {
                $bodyBytes = Read-RequestBytes $Req
                $bodyText = $Utf8NoBom.GetString($bodyBytes)
                $proxyObj = $JsonSerializer.DeserializeObject($bodyText)
                $targetUrl = [string]$proxyObj["url"]
                $upMethod = if ($proxyObj.ContainsKey("method") -and $proxyObj["method"]) { ([string]$proxyObj["method"]).ToUpperInvariant() } else { "POST" }
                $upBody = if ($proxyObj.ContainsKey("body")) { [string]$proxyObj["body"] } else { "" }

                $uriObj = [System.Uri]$targetUrl
                if ($uriObj.Scheme -ne "https") {
                    Send-Json $Res '{"error":{"message":"Proxy only allows HTTPS Gemini endpoints"}}' 400
                    continue
                }

                $webReq = [System.Net.HttpWebRequest]::Create($uriObj)
                $webReq.Method = $upMethod
                $webReq.Timeout = 120000
                $webReq.ReadWriteTimeout = 120000
                if ($upMethod -eq "POST" -or $upMethod -eq "PUT") {
                    $webReq.ContentType = "application/json; charset=utf-8"
                    $upBytes = $Utf8NoBom.GetBytes($upBody)
                    $webReq.ContentLength = $upBytes.Length
                    $reqStream = $webReq.GetRequestStream()
                    $reqStream.Write($upBytes, 0, $upBytes.Length)
                    $reqStream.Close()
                }

                try {
                    $webRes = [System.Net.HttpWebResponse]$webReq.GetResponse()
                    $resMs = New-Object System.IO.MemoryStream
                    $webRes.GetResponseStream().CopyTo($resMs)
                    $resBytes = $resMs.ToArray()
                    $statusCode = [int]$webRes.StatusCode
                    $resMs.Dispose()
                    $webRes.Close()
                    Send-Bytes -Response $Res -Bytes $resBytes -ContentType "application/json; charset=utf-8" -StatusCode $statusCode
                } catch [System.Net.WebException] {
                    if ($_.Exception.Response) {
                        $errRes = [System.Net.HttpWebResponse]$_.Exception.Response
                        $errMs = New-Object System.IO.MemoryStream
                        $errRes.GetResponseStream().CopyTo($errMs)
                        $errBytes = $errMs.ToArray()
                        $errCode = [int]$errRes.StatusCode
                        $errMs.Dispose()
                        $errRes.Close()
                        Send-Bytes -Response $Res -Bytes $errBytes -ContentType "application/json; charset=utf-8" -StatusCode $errCode
                    } else {
                        $netErr = ($_.Exception.Message -replace '"', '\"' -replace "`r|`n", " ")
                        Send-Json $Res "{`"error`":{`"message`":`"Network error reaching Gemini API: $netErr`"}}" 502
                    }
                }
                continue
            }

            if ($Path -eq "/api/local-tts" -and $Method -eq "POST") {
                $bodyBytes = Read-RequestBytes $Req
                $bodyText = $Utf8NoBom.GetString($bodyBytes)
                $ttsObj = $JsonSerializer.DeserializeObject($bodyText)
                $speakText = [string]$ttsObj["text"]
                $preferZh = $false
                if ($ttsObj.ContainsKey("preferChinese") -and $null -ne $ttsObj["preferChinese"]) {
                    $preferZh = [bool]$ttsObj["preferChinese"]
                }
                $targetLang = ""
                if ($ttsObj.ContainsKey("lang") -and $null -ne $ttsObj["lang"]) {
                    $targetLang = ([string]$ttsObj["lang"]).Trim()
                }
                if ([string]::IsNullOrWhiteSpace($targetLang)) {
                    $targetLang = if ($preferZh) { "zh-CN" } else { "en-GB" }
                }
                $baseLang = ($targetLang -split '[-_]')[0].ToLowerInvariant()

                Ensure-SpeechAssembly
                $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
                try {
                    $installed = $synth.GetInstalledVoices() | Where-Object { $_.Enabled }
                    $chosen = $installed | Where-Object { $_.VoiceInfo.Culture.Name -ieq $targetLang } | Select-Object -First 1
                    if (-not $chosen -and $baseLang) {
                        $chosen = $installed | Where-Object { $_.VoiceInfo.Culture.Name -match ("^" + [Regex]::Escape($baseLang) + "(-|$)") } | Select-Object -First 1
                    }
                    if (-not $chosen) {
                        $chosen = $installed | Where-Object { $_.VoiceInfo.Culture.Name -match "^en" } | Select-Object -First 1
                    }
                    if (-not $chosen) {
                        $chosen = $installed | Select-Object -First 1
                    }
                    if ($chosen) {
                        $synth.SelectVoice($chosen.VoiceInfo.Name)
                    }
                    $wavMs = New-Object System.IO.MemoryStream
                    $synth.SetOutputToWaveStream($wavMs)
                    $synth.Speak($speakText)
                    $wavOut = $wavMs.ToArray()
                    $wavMs.Dispose()
                    Send-Bytes -Response $Res -Bytes $wavOut -ContentType "audio/wav" -StatusCode 200
                } finally {
                    $synth.Dispose()
                }
                continue
            }

            if ($Path -eq "/api/vocab") {
                if ($Method -eq "GET") {
                    $txt = if (Test-Path $VocabFile) { [System.IO.File]::ReadAllText($VocabFile, $Utf8NoBom) } else { "[]" }
                    Send-Json $Res $txt
                    continue
                }
                if ($Method -eq "POST" -or $Method -eq "PUT") {
                    $bodyBytes = Read-RequestBytes $Req
                    $bodyText = $Utf8NoBom.GetString($bodyBytes).Trim()
                    if (-not $bodyText.StartsWith("[")) {
                        Send-Json $Res '{"error":"Expected JSON array"}' 400
                        continue
                    }
                    [System.IO.File]::WriteAllText($VocabFile, $bodyText, $Utf8NoBom)
                    Send-Json $Res '{"ok":true}'
                    continue
                }
            }

            # Static file serving from public/
            $relPath = if ($Path -eq "/" -or [string]::IsNullOrWhiteSpace($Path)) { "index.html" } else { $Path.TrimStart('/') }
            $relPath = $relPath -replace '/', '\'
            $candidate = [System.IO.Path]::GetFullPath((Join-Path $PublicDir $relPath))
            $publicFull = [System.IO.Path]::GetFullPath($PublicDir)

            if (-not $candidate.StartsWith($publicFull, [System.StringComparison]::OrdinalIgnoreCase)) {
                Send-Json $Res '{"error":"Forbidden"}' 403
                continue
            }

            if (Test-Path $candidate -PathType Leaf) {
                $fi = [System.IO.FileInfo]$candidate
                $etag = "W/`"$($fi.Length)-$($fi.LastWriteTimeUtc.Ticks)`""
                $isImmutableVendor = ($relPath -like "vendor\*") -or ($relPath -eq "favicon.ico")
                $cacheHdr = if ($isImmutableVendor) { "public, max-age=604800, immutable" } else { "no-cache" }
                $ifNoneMatch = $Req.Headers["If-None-Match"]
                if ($ifNoneMatch -and $ifNoneMatch.Trim() -eq $etag) {
                    $Res.StatusCode = 304
                    $Res.Headers["ETag"] = $etag
                    $Res.Headers["Cache-Control"] = $cacheHdr
                    $Res.OutputStream.Close()
                    continue
                }
                $fileBytes = [System.IO.File]::ReadAllBytes($candidate)
                $mime = Get-MimeType $candidate
                Send-Bytes -Response $Res -Bytes $fileBytes -ContentType $mime -StatusCode 200 -CacheControl $cacheHdr -ETag $etag
            } else {
                Send-Json $Res '{"error":"Not found"}' 404
            }
        } catch {
            $errMsg = ($_.Exception.Message -replace '"', '\"' -replace "`r|`n", " ")
            try {
                Send-Json $Res "{`"error`":`"$errMsg`"}" 500
            } catch {}
        }
    }
} finally {
    if ($AsyncAuthJob.process) {
        try { if (-not $AsyncAuthJob.process.HasExited) { $AsyncAuthJob.process.Kill() } } catch {}
        try { $AsyncAuthJob.process.Dispose() } catch {}
    }
    if ($AsyncAuthJob.outFile) { Remove-Item $AsyncAuthJob.outFile -Force -ErrorAction SilentlyContinue }
    if ($AsyncAuthJob.errFile) { Remove-Item $AsyncAuthJob.errFile -Force -ErrorAction SilentlyContinue }
    foreach ($w in @($AgyWorkerPool)) {
        Dispose-AgyWorker $w
    }
    foreach ($jk in @($AntigravityJobs.Keys)) {
        $j = $AntigravityJobs[$jk]
        if ($j -and $j.tempDir -and (Test-Path $j.tempDir)) {
            Remove-Item -Recurse -Force $j.tempDir -ErrorAction SilentlyContinue
        }
    }
    if (Test-Path $PidFile) {
        try {
            $recorded = ([System.IO.File]::ReadAllText($PidFile, $Utf8NoBom)).Trim()
            if ($recorded -eq [string]$PID) {
                Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
            }
        } catch {}
    }
    if ($Listener.IsListening) {
        $Listener.Stop()
    }
    $Listener.Close()
}
