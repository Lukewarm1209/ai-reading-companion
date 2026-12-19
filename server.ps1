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
Add-Type -AssemblyName System.Speech
Add-Type -AssemblyName System.Web.Extensions
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapEncoder, Windows.Graphics, ContentType = WindowsRuntime]
$null = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]
$null = [Windows.Data.Pdf.PdfPageRenderOptions, Windows.Data.Pdf, ContentType = WindowsRuntime]
$null = [System.IO.WindowsRuntimeStreamExtensions]
$WinRtMethods = [System.WindowsRuntimeSystemExtensions].GetMethods()
$AsTaskGeneric = ($WinRtMethods | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
$AsTaskAction  = ($WinRtMethods | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' })[0]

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
$AntigravityJobs = @{}
$AgyStatusCache = @{
    checkedAt = [DateTime]::MinValue
    result = $null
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
    $t = $AsTaskGeneric.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
    $t.Wait(-1) | Out-Null
    return $t.Result
}

function Await-WinRtAction($WinRtAction) {
    $t = $AsTaskAction.Invoke($null, @($WinRtAction))
    $t.Wait(-1) | Out-Null
}

function Render-PdfPagesToJpegs([string]$PdfPath, [int[]]$Pages, [string]$OutDir) {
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
            $opts.DestinationWidth = [uint32]1450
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

function Get-AntigravityBackendStatus([switch]$ForceRefresh) {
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
    if (-not $ForceRefresh -and $AgyStatusCache.result -and (($now - $AgyStatusCache.checkedAt).TotalSeconds -lt 30)) {
        return $AgyStatusCache.result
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
    return $res
}

function Resolve-AgyCliModel([string]$ModelName) {
    $m = if ($ModelName) { $ModelName.Trim() } else { "" }
    switch ($m.ToLowerInvariant()) {
        "" { return "gemini-helium-high" }
        "flash" { return "gemini-helium-high" }
        "flash_lite" { return "gemini-helium-low" }
        "pro" { return "gemini-4-neon-high" }
        default { return $m }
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

function Send-Bytes($Response, [byte[]]$Bytes, [string]$ContentType, [int]$StatusCode = 200) {
    $Response.StatusCode = $StatusCode
    $Response.ContentType = $ContentType
    $Response.Headers["Cache-Control"] = "no-cache"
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
$Listener = New-Object System.Net.HttpListener
$Listener.Prefixes.Add($Prefix)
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

$pendingAsync = $null
try {
    while ($Listener.IsListening -and -not $ShouldStop) {
        if ($null -eq $pendingAsync) {
            $pendingAsync = $Listener.BeginGetContext($null, $null)
        }
        if (-not $pendingAsync.AsyncWaitHandle.WaitOne(1000)) {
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
                $agHealth = Get-AntigravityBackendStatus
                $agAvailStr = if ($agHealth.available) { "true" } else { "false" }
                $autoStopStr = if ($AutoShutdown) { "true" } else { "false" }
                Send-Json $Res "{`"ok`":true,`"port`":$Port,`"pid`":$PID,`"dataDir`":`"$escapedDir`",`"antigravityAvailable`":$agAvailStr,`"antigravityMode`":`"$($agHealth.mode)`",`"autoShutdown`":$autoStopStr,`"activeClients`":$($ActiveClients.Count)}"
                continue
            }

            if ($Path -eq "/api/articles" -and $Method -eq "GET") {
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
                    Send-Json $Res '{"ok":true}'
                    continue
                }

                if ($Method -eq "DELETE") {
                    if (Test-Path $filePath) {
                        Remove-Item -Force $filePath
                    }
                    Get-ChildItem -Path $AudioDir -Filter "${id}_*.wav" -File -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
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
                $agStatus = Get-AntigravityBackendStatus -ForceRefresh:$forceRef
                $avail = if ($agStatus.available) { "true" } else { "false" }
                $signed = if ($agStatus.signedIn) { "true" } else { "false" }
                Send-Json $Res "{`"available`":$avail,`"mode`":`"$($agStatus.mode)`",`"signedIn`":$signed}"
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
                        $taskBlock = "The learner recorded a spoken question (in Chinese, English, or the article's language: $artLang) in the WAV file at: $wavPath`nFirst transcribe their exact spoken question into ""user_question_transcript"", then answer it thoroughly in context of the anchored sentence."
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
  "spoken_reply": "string (100~180字的口语化中文+原文关键表达解答，不含任何星号/井号等 Markdown 符号，适合直接朗读)",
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
5. Rate the article's reading difficulty as an integer 1 to 5 in "difficulty" (1=Beginner/simple everyday sentences, 2=Elementary/clear general prose, 3=Intermediate/standard journalism or essays, 4=Advanced/dense analytical prose with idioms or complex clauses, 5=Expert/highly technical, financial, or literary prose with heavy allusions or intricate syntax) and write a concise Chinese reason (<=22 chars) in "difficulty_reason".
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
                            Send-Json $Res '{"ok":false,"error":"PDF file not found in C:\\workspace\\pdfs"}' 404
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
6. Rate each article's reading difficulty as an integer 1 to 5 in "difficulty" (1=Beginner, 2=Elementary, 3=Intermediate, 4=Advanced, 5=Expert) based on syntax complexity, vocabulary density, idioms/allusions, and domain knowledge, plus a concise Chinese reason (<=22 chars) in "difficulty_reason".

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

                if ($agStatus.mode -eq "conversation_service") {
                    $createPayload = @{
                        title = $convTitle
                        model = $agModel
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

                # Standalone Antigravity CLI (agy) headless streaming backend
                $cliModel = Resolve-AgyCliModel $agModel
                $jobDir = if ($tempDir) { $tempDir } else { Join-Path $TmpJobsDir $jobUid }
                if (-not (Test-Path $jobDir)) {
                    New-Item -ItemType Directory -Force -Path $jobDir | Out-Null
                }
                $stdinFile = Join-Path $jobDir "stdin.jsonl"
                $stdoutFile = Join-Path $jobDir "stdout.jsonl"
                $stderrFile = Join-Path $jobDir "stderr.log"
                $ndjsonLine = (@{
                    event = "user"
                    message = @{ content = $promptText }
                } | ConvertTo-Json -Depth 6 -Compress) + "`n"
                [System.IO.File]::WriteAllText($stdinFile, $ndjsonLine, $Utf8NoBom)

                $cliArgs = @(
                    "--input-format", "stream-json",
                    "--output-format", "stream-json",
                    "--model", $cliModel,
                    "--disable-slash-commands",
                    "--print-timeout", "180s"
                )
                $proc = Start-Process -FilePath $agStatus.agyPath -ArgumentList $cliArgs -WorkingDirectory $RootDir -RedirectStandardInput $stdinFile -RedirectStandardOutput $stdoutFile -RedirectStandardError $stderrFile -WindowStyle Hidden -PassThru
                $AntigravityJobs[$jobUid] = @{
                    backend = "agy_cli"
                    process = $proc
                    stdoutFile = $stdoutFile
                    stderrFile = $stderrFile
                    taskType = $taskType
                    tempDir = $jobDir
                    startedAt = [DateTime]::UtcNow
                    questionText = $questionText
                }
                Send-Json $Res ("{`"ok`":true,`"jobId`":`"$jobUid`"}")
                continue
            }

            if ($Path -match "^/api/antigravity/poll/([^/]+)$" -and $Method -eq "GET") {
                $jobId = [System.Uri]::UnescapeDataString($Matches[1])
                $job = if ($AntigravityJobs.ContainsKey($jobId)) { $AntigravityJobs[$jobId] } else { @{ backend = "conversation_service"; taskType = "ask"; tempDir = $null; startedAt = [DateTime]::UtcNow; sawRunning = $false; questionText = "" } }

                $reply = ""
                $cliError = ""

                if ($job.backend -eq "agy_cli") {
                    $elapsedSec = ([DateTime]::UtcNow - $job.startedAt).TotalSeconds
                    if (-not $job.process.HasExited) {
                        if ($elapsedSec -gt 190) {
                            try { $job.process.Kill() } catch {}
                            try { $job.process.Dispose() } catch {}
                            if ($job.tempDir -and (Test-Path $job.tempDir)) {
                                Remove-Item -Recurse -Force $job.tempDir -ErrorAction SilentlyContinue
                            }
                            if ($AntigravityJobs.ContainsKey($jobId)) { $AntigravityJobs.Remove($jobId) }
                            Send-Json $Res '{"done":true,"ok":false,"error":"Antigravity CLI timed out"}'
                            continue
                        }
                        # Extract live streaming text_delta tokens accumulated so far
                        $partialBuilder = New-Object System.Text.StringBuilder
                        if (Test-Path $job.stdoutFile) {
                            try {
                                $liveLines = Read-LinesShared $job.stdoutFile
                                foreach ($ll in $liveLines) {
                                    if ([string]::IsNullOrWhiteSpace($ll)) { continue }
                                    try {
                                        $evLive = $JsonSerializer.DeserializeObject($ll)
                                        if ($evLive -and [string](Get-DictValue $evLive "event" "") -eq "step_update") {
                                            $su = Get-DictValue $evLive "step_update" @{}
                                            if ([string](Get-DictValue $su "step_type" "") -eq "agent_response") {
                                                $delta = [string](Get-DictValue $su "text_delta" "")
                                                if ($delta) { [void]$partialBuilder.Append($delta) }
                                            }
                                        }
                                    } catch {}
                                }
                            } catch {}
                        }
                        $pollPayload = (@{
                            done = $false
                            state = "RUN_STATE_RUNNING"
                            partialText = $partialBuilder.ToString()
                        } | ConvertTo-Json -Compress)
                        Send-Json $Res $pollPayload
                        continue
                    }

                    $resultStatus = ""
                    if (Test-Path $job.stdoutFile) {
                        try {
                            $outLines = Read-LinesShared $job.stdoutFile
                            for ($oi = $outLines.Count - 1; $oi -ge 0; $oi--) {
                                $oLine = $outLines[$oi]
                                if ([string]::IsNullOrWhiteSpace($oLine)) { continue }
                                try {
                                    $evObj = $JsonSerializer.DeserializeObject($oLine)
                                    if ($evObj -and [string](Get-DictValue $evObj "event" "") -eq "result") {
                                        $resObj = Get-DictValue $evObj "result" @{}
                                        $resultStatus = [string](Get-DictValue $resObj "status" "")
                                        $reply = [string](Get-DictValue $resObj "response" "")
                                        $cliError = [string](Get-DictValue $resObj "error" "")
                                        break
                                    }
                                } catch {}
                            }
                        } catch {}
                    }
                    if ([string]::IsNullOrWhiteSpace($cliError) -and (Test-Path $job.stderrFile)) {
                        try {
                            $errRaw = [System.IO.File]::ReadAllText($job.stderrFile, $Utf8NoBom).Trim()
                            if ($errRaw) {
                                $cliError = if ($errRaw.Length -gt 400) { $errRaw.Substring(0, 400) } else { $errRaw }
                            }
                        } catch {}
                    }

                    try { $job.process.Dispose() } catch {}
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
                $fileBytes = [System.IO.File]::ReadAllBytes($candidate)
                $mime = Get-MimeType $candidate
                Send-Bytes -Response $Res -Bytes $fileBytes -ContentType $mime -StatusCode 200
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
    foreach ($jk in @($AntigravityJobs.Keys)) {
        $j = $AntigravityJobs[$jk]
        if ($j -and $j.backend -eq "agy_cli" -and $j.process) {
            try { if (-not $j.process.HasExited) { $j.process.Kill() } } catch {}
            try { $j.process.Dispose() } catch {}
        }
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
