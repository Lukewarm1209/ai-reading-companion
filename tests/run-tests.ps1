param(
    [int]$Port = 8769,
    [switch]$IncludeLiveAI
)

$ErrorActionPreference = "Stop"
$TestsDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RootDir = Split-Path -Parent $TestsDir
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$BaseUrl = "http://127.0.0.1:$Port"

$script:Passed = 0
$script:Failed = 0
$script:Skipped = 0
$script:Failures = New-Object System.Collections.Generic.List[string]

function Invoke-TestCase([string]$Id, [string]$Title, [scriptblock]$Body) {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    try {
        & $Body
        $sw.Stop()
        $script:Passed++
        Write-Host ("  [PASS] {0}  {1} ({2}ms)" -f $Id, $Title, $sw.ElapsedMilliseconds) -ForegroundColor Green
    } catch {
        $sw.Stop()
        $script:Failed++
        $msg = $_.Exception.Message
        $script:Failures.Add("$Id ($Title): $msg")
        Write-Host ("  [FAIL] {0}  {1} ({2}ms) -> {3}" -f $Id, $Title, $sw.ElapsedMilliseconds, $msg) -ForegroundColor Red
    }
}

function Skip-TestCase([string]$Id, [string]$Title, [string]$Reason) {
    $script:Skipped++
    Write-Host ("  [SKIP] {0}  {1} ({2})" -f $Id, $Title, $Reason) -ForegroundColor DarkYellow
}

function Assert-True([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}

function Assert-Equal($Actual, $Expected, [string]$Label = "Value") {
    if ($Actual -ne $Expected) {
        throw "$Label mismatch: expected '$Expected', got '$Actual'"
    }
}

function Invoke-HttpRaw([string]$Method, [string]$Url, [byte[]]$BodyBytes = $null, [string]$ContentType = "", [hashtable]$Headers = @{}) {
    $req = [System.Net.HttpWebRequest]::Create($Url)
    $req.Method = $Method
    $req.Timeout = 15000
    $req.ReadWriteTimeout = 15000
    $req.Proxy = $null
    foreach ($hk in $Headers.Keys) {
        $req.Headers.Add($hk, $Headers[$hk])
    }
    if ($null -ne $BodyBytes) {
        if ($ContentType) { $req.ContentType = $ContentType }
        $req.ContentLength = $BodyBytes.Length
        $rs = $req.GetRequestStream()
        $rs.Write($BodyBytes, 0, $BodyBytes.Length)
        $rs.Close()
    } elseif ($Method -in @("POST", "PUT")) {
        $req.ContentLength = 0
    }
    try {
        $resp = [System.Net.HttpWebResponse]$req.GetResponse()
        $ms = New-Object System.IO.MemoryStream
        $resp.GetResponseStream().CopyTo($ms)
        $outBytes = $ms.ToArray()
        $code = [int]$resp.StatusCode
        $ct = [string]$resp.ContentType
        $hdrMap = @{}
        foreach ($k in $resp.Headers.AllKeys) { $hdrMap[$k] = $resp.Headers[$k] }
        $ms.Dispose()
        $resp.Close()
        return @{ status = $code; bytes = $outBytes; text = $Utf8NoBom.GetString($outBytes); contentType = $ct; headers = $hdrMap }
    } catch [System.Net.WebException] {
        if ($_.Exception.Response) {
            $errResp = [System.Net.HttpWebResponse]$_.Exception.Response
            $ms = New-Object System.IO.MemoryStream
            $errResp.GetResponseStream().CopyTo($ms)
            $outBytes = $ms.ToArray()
            $code = [int]$errResp.StatusCode
            $ct = [string]$errResp.ContentType
            $hdrMap = @{}
            foreach ($k in $errResp.Headers.AllKeys) { $hdrMap[$k] = $errResp.Headers[$k] }
            $ms.Dispose()
            $errResp.Close()
            return @{ status = $code; bytes = $outBytes; text = $Utf8NoBom.GetString($outBytes); contentType = $ct; headers = $hdrMap }
        }
        throw
    }
}

function New-SyntheticEpubBytes {
    Add-Type -AssemblyName System.IO.Compression
    $ms = New-Object System.IO.MemoryStream
    $zip = New-Object System.IO.Compression.ZipArchive($ms, [System.IO.Compression.ZipArchiveMode]::Create, $true)
    function Add-Entry($arc, [string]$name, [string]$txt) {
        $e = $arc.CreateEntry($name)
        $s = $e.Open()
        $b = $Utf8NoBom.GetBytes($txt)
        $s.Write($b, 0, $b.Length)
        $s.Close()
    }
    Add-Entry $zip "mimetype" "application/epub+zip"
    Add-Entry $zip "META-INF/container.xml" '<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
    Add-Entry $zip "OEBPS/content.opf" '<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/opf/2007" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Test Multilingual Reader Book</dc:title><dc:creator>QA Press</dc:creator><dc:language>en-GB</dc:language></metadata><manifest><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="ch2.xhtml" media-type="application/xhtml+xml"/><item id="c3" href="ch3.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/><itemref idref="c3"/></spine></package>'
    Add-Entry $zip "OEBPS/ch1.xhtml" '<html><head><title>Chapter 1: Foundations</title></head><body><h1>Chapter 1: Foundations</h1><p>Modern reading tools combine structured text extraction with rapid contextual lookup for language learners.</p></body></html>'
    Add-Entry $zip "OEBPS/ch2.xhtml" '<html><head><title>Chapter 2: Listening</title></head><body><h1>Chapter 2: Listening</h1><p>Active shadowing with automatic pause intervals reinforces natural prosody and rhythm.</p></body></html>'
    Add-Entry $zip "OEBPS/ch3.xhtml" '<html><head><title>Chapter 3: Retention</title></head><body><h1>Chapter 3: Retention</h1><p>Spaced repetition cloze cards turn passive reading encounters into durable active vocabulary.</p></body></html>'
    $zip.Dispose()
    $bytes = $ms.ToArray()
    $ms.Dispose()
    return $bytes
}

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  AI Reading Companion - Automated Test Suite (Windows)" -ForegroundColor White
Write-Host "  Root : $RootDir" -ForegroundColor Gray
Write-Host "  Port : $Port | LiveAI: $IncludeLiveAI" -ForegroundColor Gray
Write-Host "============================================================" -ForegroundColor Cyan

# ============================================================
# Suite 1: Static Integrity, Portability & Cross-Platform
# ============================================================
Write-Host "`n[Suite 1] Static Integrity, Portability & Cross-Platform" -ForegroundColor Yellow

Invoke-TestCase "TC-001" "PowerShell AST syntax validation (all .ps1 files)" {
    $psFiles = Get-ChildItem -Path $RootDir -Recurse -Filter "*.ps1" | Where-Object { $_.FullName -notmatch "\\(\.git|data|pdfs)\\" }
    Assert-True ($psFiles.Count -ge 4) "Expected at least 4 .ps1 files"
    foreach ($pf in $psFiles) {
        $t = $null; $e = $null
        [void][System.Management.Automation.Language.Parser]::ParseFile($pf.FullName, [ref]$t, [ref]$e)
        if ($e.Count -gt 0) { throw "Syntax error in $($pf.FullName): $($e[0])" }
    }
}

Invoke-TestCase "TC-002" "macOS shell script syntax validation (bash -n)" {
    $bashExe = "C:\Program Files\Git\bin\bash.exe"
    if (-not (Test-Path $bashExe)) { return }
    $shFiles = @(Get-ChildItem -Path (Join-Path $RootDir "scripts\macos") -Filter "*.sh") + @(Get-ChildItem -Path $TestsDir -Filter "*.sh")
    foreach ($sf in $shFiles) {
        & $bashExe -n $sf.FullName
        if ($LASTEXITCODE -ne 0) { throw "bash -n failed on $($sf.FullName)" }
    }
}

Invoke-TestCase "TC-003" "POSIX LF line endings on macOS scripts & server_mac.py" {
    $lfTargets = @((Join-Path $RootDir "server_mac.py"), (Join-Path $TestsDir "run-tests.sh"), (Join-Path $TestsDir "test_server_mac.py")) +
                 @(Get-ChildItem -Path (Join-Path $RootDir "scripts\macos") -File | ForEach-Object { $_.FullName })
    foreach ($f in $lfTargets) {
        if (-not (Test-Path $f)) { continue }
        $raw = [System.IO.File]::ReadAllText($f, [System.Text.Encoding]::UTF8)
        if ($raw.Contains("`r`n")) { throw "CRLF line endings found in $f" }
    }
}

Invoke-TestCase "TC-004" "Required runtime, vendor, and icon assets present" {
    $required = @(
        "server.ps1", "server_mac.py", "README.md",
        "public\index.html", "public\styles.css", "public\app.js", "public\gemini.js",
        "public\pdf-helper.js", "public\audio-recorder.js", "public\sample-article.js",
        "public\modules\state.js", "public\modules\utils.js", "public\modules\bookshelf.js",
        "public\modules\vocab-srs.js", "public\modules\reader-audio.js",
        "public\modules\tutor-practice.js", "public\modules\importer-backup.js",
        "public\css\bookshelf.css", "public\css\reader-tutor.css", "public\css\modals.css",
        "public\vendor\pdf.min.js", "public\vendor\pdf.worker.min.js", "public\vendor\pdf-lib.min.js",
        "assets\ai-reader-icon.png", "assets\ai-reader.ico"
    )
    foreach ($rel in $required) {
        $full = Join-Path $RootDir $rel
        Assert-True ((Test-Path $full -PathType Leaf) -and (Get-Item $full).Length -gt 0) "Missing or empty asset: $rel"
    }
    Add-Type -AssemblyName System.Drawing
    $icoFull = Join-Path $RootDir "assets\ai-reader.ico"
    foreach ($sz in @(16, 32, 48, 256)) {
        $ic = $null
        $bm = $null
        try {
            $ic = New-Object System.Drawing.Icon($icoFull, $sz, $sz)
            $bm = $ic.ToBitmap()
            Assert-True ($bm.Width -gt 0 -and $bm.Height -gt 0) "Decoded empty bitmap for ai-reader.ico at ${sz}px"
        } finally {
            if ($bm) { $bm.Dispose() }
            if ($ic) { $ic.Dispose() }
        }
    }
}

Invoke-TestCase "TC-005" "Portability check (zero hardcoded C:\workspace paths in runtime source)" {
    $srcFiles = Get-ChildItem -Path $RootDir -Recurse -File | Where-Object {
        $_.FullName -notmatch "\\(\.git|data|pdfs|assets|vendor|tests)\\" -and $_.Extension -in @(".ps1",".py",".sh",".vbs",".js",".html",".css",".jxa")
    }
    foreach ($sf in $srcFiles) {
        $txt = [System.IO.File]::ReadAllText($sf.FullName, [System.Text.Encoding]::UTF8)
        if ($txt -match '(?i)[a-z]:\\+workspace') {
            throw "Hardcoded workspace path found in $($sf.FullName)"
        }
    }
}

Invoke-TestCase "TC-006" "English-only README.md and code comments" {
    $cjkRe = [regex]"[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]"
    $readmeTxt = [System.IO.File]::ReadAllText((Join-Path $RootDir "README.md"), [System.Text.Encoding]::UTF8)
    Assert-True (-not $cjkRe.IsMatch($readmeTxt)) "CJK characters found in README.md"
    $jsFiles = Get-ChildItem -Path (Join-Path $RootDir "public") -Recurse -Filter "*.js" | Where-Object { $_.FullName -notmatch "\\vendor\\" }
    foreach ($js in $jsFiles) {
        $lines = [System.IO.File]::ReadAllLines($js.FullName, [System.Text.Encoding]::UTF8)
        for ($i = 0; $i -lt $lines.Length; $i++) {
            if ($lines[$i].Trim().StartsWith("//") -and $cjkRe.IsMatch($lines[$i])) {
                throw "CJK comment in $($js.Name):$($i+1)"
            }
        }
    }
}

function Read-AllFrontendAppJs {
    $files = @((Join-Path $RootDir "public\app.js")) + @(Get-ChildItem (Join-Path $RootDir "public\modules") -Filter "*.js" | ForEach-Object { $_.FullName })
    $parts = foreach ($f in $files) { [System.IO.File]::ReadAllText($f, [System.Text.Encoding]::UTF8) }
    return ($parts -join "`n")
}

function Read-AllFrontendCss {
    $files = @((Join-Path $RootDir "public\styles.css")) + @(Get-ChildItem (Join-Path $RootDir "public\css") -Filter "*.css" | ForEach-Object { $_.FullName })
    $parts = foreach ($f in $files) { [System.IO.File]::ReadAllText($f, [System.Text.Encoding]::UTF8) }
    return ($parts -join "`n")
}

# ============================================================
# Suite 7 (Static Contracts): DOM ID Binding & Lazy PDF Check
# ============================================================
Write-Host "`n[Suite 7 - Static] Frontend DOM Contract & Lazy Loading" -ForegroundColor Yellow

Invoke-TestCase "TC-038" "Every document.getElementById() in frontend modules exists in index.html or dynamic templates" {
    $html = [System.IO.File]::ReadAllText((Join-Path $RootDir "public\index.html"), [System.Text.Encoding]::UTF8)
    $appJs = Read-AllFrontendAppJs
    $knownIds = New-Object 'System.Collections.Generic.HashSet[string]'
    foreach ($m in [regex]::Matches($html, '\bid="([^"]+)"')) { [void]$knownIds.Add($m.Groups[1].Value) }
    foreach ($m in [regex]::Matches($appJs, '\bid="([^"]+)"')) { [void]$knownIds.Add($m.Groups[1].Value) }
    $missing = @()
    foreach ($m in [regex]::Matches($appJs, 'document\.getElementById\("([^"]+)"\)')) {
        $idName = $m.Groups[1].Value
        if (-not $knownIds.Contains($idName)) {
            $missing += $idName
        }
    }
    Assert-True ($missing.Count -eq 0) ("Missing HTML IDs referenced by frontend JS: " + ($missing -join ", "))
}

Invoke-TestCase "TC-039" "Zero render-blocking PDF vendor scripts in index.html & lazy loaders exported" {
    $html = [System.IO.File]::ReadAllText((Join-Path $RootDir "public\index.html"), [System.Text.Encoding]::UTF8)
    $helper = [System.IO.File]::ReadAllText((Join-Path $RootDir "public\pdf-helper.js"), [System.Text.Encoding]::UTF8)
    Assert-True ($html -notmatch '<script[^>]+/vendor/pdf') "Found render-blocking PDF vendor <script> tag in index.html"
    Assert-True ($helper -match 'ensurePdfJsLoaded' -and $helper -match 'ensurePdfLibLoaded') "Lazy PDF loader functions missing in pdf-helper.js"
}

Invoke-TestCase "TC-045" "Grammar / Meaning / Vocab study modes stay silent by default across all entry points" {
    $appJs = Read-AllFrontendAppJs
    Assert-True ($appJs -match 'SILENT_STUDY_MODES\s*=\s*new Set\(\["grammar",\s*"meaning",\s*"vocab"\]\)') "SILENT_STUDY_MODES set missing or incomplete"
    Assert-True ($appJs -match '!SILENT_STUDY_MODES\.has\(mode\)') "submitTutorQuestion does not default study modes to silent"
    foreach ($m in [regex]::Matches($appJs, 'submitTutorQuestion\(\{[\s\S]*?\}\)')) {
        $call = $m.Value
        if ($call -match 'mode:\s*"(grammar|meaning|vocab)"' -or $call -match 'questionText:\s*labels\[mode\]') {
            Assert-True ($call -match 'autoSpeak:\s*false') "Study-mode submitTutorQuestion call missing autoSpeak: false -> $call"
        }
    }
    Assert-True ($appJs -match 'data-replay-idx[\s\S]*?speakSnippet\(msg\.spokenReply,\s*true(?:,\s*btn)?\)') "Manual bubble replay button missing"
}

Invoke-TestCase "TC-046" "Eye-friendly palette, 4-theme Sage support & zero red word highlight during TTS" {
    $css = Read-AllFrontendCss
    $html = [System.IO.File]::ReadAllText((Join-Path $RootDir "public\index.html"), [System.Text.Encoding]::UTF8)
    $appJs = Read-AllFrontendAppJs
    Assert-True ($css -notmatch '#e3120b|227,\s*18,\s*11') "Found harsh bright red literal in CSS"
    Assert-True ($css -match 'body\.sage-mode' -and $css -match 'body\.sepia-mode' -and $css -match 'body\.dark-mode') "Missing eye-care theme classes in CSS"
    Assert-True ($css -match 'color-scheme:\s*dark' -and $css -match '--accent-solid:' -and $css -match '--seg-active-bg:') "Missing calibrated Dark Mode elevation/contrast tokens in CSS"
    Assert-True ($html -match 'data-theme-pick="sage"') "Missing Sage eye-care theme button in index.html"
    Assert-True ($appJs -match 'classList\.toggle\("sage-mode"') "Missing sage-mode toggle in frontend JS"
    Assert-True ($appJs -notmatch 'activateKaraokeOnSentence|highlightKaraokeAtChar') "Word-level karaoke red highlight hook still present"
    Assert-True ($css -notmatch '\.ed-karaoke-word\.speaking\s*\{[^}]*background:\s*var\(--econ-red\)') "Red background still applied to .ed-karaoke-word.speaking"
}

Invoke-TestCase "TC-047" "UX flow polish: zero blocking prompt/confirm, dblclick lookup, splitters, abort & anchors" {
    $html = [System.IO.File]::ReadAllText((Join-Path $RootDir "public\index.html"), [System.Text.Encoding]::UTF8)
    $appJs = Read-AllFrontendAppJs
    $gemJs = [System.IO.File]::ReadAllText((Join-Path $RootDir "public\gemini.js"), [System.Text.Encoding]::UTF8)
    Assert-True ($appJs -notmatch '\b(window\.)?(prompt|confirm)\s*\(') "Found blocking native prompt() or confirm() in frontend JS"
    Assert-True ($appJs -notmatch 'dblclick",\s*\(\)\s*=>\s*\{\s*playSentenceAt') "dblclick on sentence still hijacks word selection for TTS"
    foreach ($hook in @("openInlineSentenceNoteEditor", "deleteArticleWithUndo", "initPaneResizers", "AbortController", "data-jump-sent", "data-toggle-para-zh", "data-play-sent")) {
        Assert-True ($appJs.Contains($hook)) "Missing UX hook '$hook' in frontend JS"
    }
    foreach ($domId in @("continueReadingBar", "readerScrollProgressFill", "btnFollowSpeaking", "pdfSplitResizer", "tutorPaneResizer")) {
        Assert-True ($html.Contains("id=`"$domId`"")) "Missing DOM ID '$domId' in index.html"
    }
    Assert-True ($gemJs -match 'AbortError' -and $gemJs -match 'signal') "Missing AbortSignal cancellation support in gemini.js"
}

Invoke-TestCase "TC-048" "Voice Q&A spoken grammar, phrasing & pronunciation coach contract across backends & UI" {
    $winSrv = [System.IO.File]::ReadAllText((Join-Path $RootDir "server.ps1"), [System.Text.Encoding]::UTF8)
    $macSrv = [System.IO.File]::ReadAllText((Join-Path $RootDir "server_mac.py"), [System.Text.Encoding]::UTF8)
    $gemJs = [System.IO.File]::ReadAllText((Join-Path $RootDir "public\gemini.js"), [System.Text.Encoding]::UTF8)
    $appJs = Read-AllFrontendAppJs
    $html = [System.IO.File]::ReadAllText((Join-Path $RootDir "public\index.html"), [System.Text.Encoding]::UTF8)
    foreach ($tok in @("speaking_feedback", "native_expression", "grammar_and_wording", "pronunciation_and_delivery")) {
        Assert-True ($winSrv.Contains($tok)) "server.ps1 missing oral coaching field '$tok'"
        Assert-True ($macSrv.Contains($tok)) "server_mac.py missing oral coaching field '$tok'"
        Assert-True ($gemJs.Contains($tok)) "gemini.js missing oral coaching field '$tok'"
    }
    Assert-True ($html.Contains('id="chkVoiceOralCoach"')) "index.html missing #chkVoiceOralCoach"
    Assert-True ($appJs.Contains("oral-coach-card") -and $appJs.Contains("data-speak-oral-idx")) "frontend JS missing oral coaching card renderer"
}

Invoke-TestCase "TC-050" "High-efficiency bookshelf management contracts (triage, list view, quick peek, batch bar, merge & dedup)" {
    $html = [System.IO.File]::ReadAllText((Join-Path $RootDir "public\index.html"), [System.Text.Encoding]::UTF8)
    $appJs = Read-AllFrontendAppJs
    $css = Read-AllFrontendCss
    foreach ($domId in @(
        "btnDimCategory", "btnDimIssue", "btnLayoutList", "issueQuickActions",
        "btnToggleBatchMode", "batchActionBar", "btnBatchMerge", "btnBatchEditMeta",
        "quickPeekModal", "batchEditModal", "inputEditTitle", "inputEditIssueTitle",
        "btnToggleCurrentStar", "btnToggleCurrentArchive"
    )) {
        Assert-True ($html.Contains("id=`"$domId`"")) "index.html missing bookshelf management DOM ID '$domId'"
    }
    foreach ($fn in @(
        "batchPatchArticles", "mergeSelectedArticles", "openQuickPeekModal",
        "openBatchEditModal", "batchDeleteArticlesWithUndo", "batchExportMarkdown",
        "findExistingDuplicateArticle"
    )) {
        Assert-True ($appJs.Contains($fn)) "frontend JS missing bookshelf management function '$fn'"
    }
    foreach ($cls in @(".shelf-list-wrap", ".batch-action-bar", ".quick-peek-modal", ".star-toggle-btn")) {
        Assert-True ($css.Contains($cls)) "CSS missing bookshelf management selector '$cls'"
    }
    Assert-True ($appJs -notmatch '\b(window\.)?(prompt|confirm)\s*\(') "Found blocking native prompt() or confirm() in frontend JS"
}

Invoke-TestCase "TC-053" "Native ES Module & Domain CSS architecture linker, line-budget & zero-hydration-bloat contract" {
    $html = [System.IO.File]::ReadAllText((Join-Path $RootDir "public\index.html"), [System.Text.Encoding]::UTF8)
    Assert-True ($html -match '<script\s+type="module"\s+src="/app\.js"') "index.html must load /app.js as native ES module"
    foreach ($sheet in @("/styles.css", "/css/bookshelf.css", "/css/reader-tutor.css", "/css/modals.css")) {
        Assert-True ($html.Contains("href=`"$sheet`"")) "index.html missing parallel stylesheet '$sheet'"
    }
    $allJs = Read-AllFrontendAppJs
    Assert-True ($allJs -notmatch 'hydrateFullSearchIndexInBackground') "Full-library background JSON hydration must be replaced by server-side search"
    Assert-True ($allJs.Contains("triggerServerFullTextSearch") -and $allJs.Contains("exportLibraryBackupZip") -and $allJs.Contains("importLibraryBackupZip")) "Missing server search or backup/restore module hooks"

    $pubDir = Join-Path $RootDir "public"
    $modFiles = @((Join-Path $pubDir "app.js")) + @(Get-ChildItem (Join-Path $pubDir "modules") -Filter "*.js" | ForEach-Object { $_.FullName })
    $exportsByFile = @{}
    $localDeclsByFile = @{}
    $importsByFile = @{}
    $allSymbols = New-Object 'System.Collections.Generic.HashSet[string]'

    foreach ($f in $modFiles) {
        $full = [System.IO.Path]::GetFullPath($f)
        $lineCount = ([System.IO.File]::ReadAllLines($full, [System.Text.Encoding]::UTF8)).Length
        Assert-True ($lineCount -le 2200) "Module $(Split-Path $full -Leaf) exceeds 2200-line budget ($lineCount lines)"
        $raw = [System.IO.File]::ReadAllText($full, [System.Text.Encoding]::UTF8)
        $expSet = New-Object 'System.Collections.Generic.HashSet[string]'
        $declSet = New-Object 'System.Collections.Generic.HashSet[string]'
        $impList = New-Object System.Collections.ArrayList
        foreach ($m in [regex]::Matches($raw, '(?m)^export\s+(?:async\s+function|function|const|let)\s+([a-zA-Z0-9_]+)')) {
            [void]$expSet.Add($m.Groups[1].Value); [void]$declSet.Add($m.Groups[1].Value); [void]$allSymbols.Add($m.Groups[1].Value)
        }
        foreach ($m in [regex]::Matches($raw, '(?m)^(?:async\s+function|function|const|let)\s+([a-zA-Z0-9_]+)')) {
            [void]$declSet.Add($m.Groups[1].Value); [void]$allSymbols.Add($m.Groups[1].Value)
        }
        foreach ($m in [regex]::Matches($raw, 'import\s*\{([\s\S]*?)\}\s*from\s*"([^"]+)"')) {
            $names = @($m.Groups[1].Value -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
            $tFull = [System.IO.Path]::GetFullPath((Join-Path (Split-Path $full -Parent) $m.Groups[2].Value))
            [void]$impList.Add(@{ target = $tFull; names = $names })
        }
        $exportsByFile[$full] = $expSet; $localDeclsByFile[$full] = $declSet; $importsByFile[$full] = $impList
    }
    foreach ($f in $modFiles) {
        $full = [System.IO.Path]::GetFullPath($f)
        $short = Split-Path $full -Leaf
        $importedHere = New-Object 'System.Collections.Generic.HashSet[string]'
        foreach ($imp in $importsByFile[$full]) {
            Assert-True ($exportsByFile.ContainsKey($imp.target)) "[$short] Missing import target $($imp.target)"
            foreach ($nm in $imp.names) {
                [void]$importedHere.Add($nm)
                Assert-True ($exportsByFile[$imp.target].Contains($nm)) "[$short] '$nm' is not exported by $(Split-Path $imp.target -Leaf)"
            }
        }
        $body = [regex]::Replace([System.IO.File]::ReadAllText($full, [System.Text.Encoding]::UTF8), 'import\s*\{[\s\S]*?\}\s*from\s*"[^"]+";?', '')
        $body = [regex]::Replace($body, '(?m)^\s*//.*$', '')
        foreach ($sym in $allSymbols) {
            if ($localDeclsByFile[$full].Contains($sym) -or $importedHere.Contains($sym)) { continue }
            if ($body -match "(?<![\.\w])$sym\b(?!\s*:)") {
                throw "[$short] Unimported project symbol '$sym'"
            }
        }
    }
}

# ============================================================
# Start Isolated Test Server Instance for Suites 2-6
# ============================================================
$TempRoot = Join-Path $env:TEMP ("ai_reader_test_" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
$TempData = Join-Path $TempRoot "data"
$TempPdfs = Join-Path $TempRoot "pdfs"
New-Item -ItemType Directory -Force -Path $TempData, $TempPdfs | Out-Null

$ServerProc = $null
try {
    Write-Host "`n[Suite 2] Server Boot, Health, Static Caching & Security" -ForegroundColor Yellow

    Invoke-TestCase "TC-007" "Cold server boot & dual-host /api/health (localhost + 127.0.0.1)" {
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        $script:ServerProc = Start-Process -FilePath "powershell.exe" -ArgumentList @(
            "-NoProfile", "-ExecutionPolicy", "Bypass",
            "-File", (Join-Path $RootDir "server.ps1"),
            "-Port", [string]$Port,
            "-CustomDataDir", $TempData,
            "-CustomPdfsDir", $TempPdfs
        ) -WorkingDirectory $RootDir -WindowStyle Hidden -PassThru

        $okIp = $false
        while ($sw.ElapsedMilliseconds -lt 10000) {
            try {
                $r = Invoke-HttpRaw "GET" "$BaseUrl/api/health"
                if ($r.status -eq 200) {
                    $obj = $r.text | ConvertFrom-Json
                    if ($obj.ok -eq $true) { $okIp = $true; break }
                }
            } catch {}
            Start-Sleep -Milliseconds 50
        }
        $sw.Stop()
        Assert-True $okIp "Server failed to become healthy on 127.0.0.1:$Port"
        Assert-True ($sw.ElapsedMilliseconds -lt 5000) "Cold boot too slow: $($sw.ElapsedMilliseconds)ms"

        $rLocal = Invoke-HttpRaw "GET" "http://localhost:$Port/api/health"
        Assert-Equal $rLocal.status 200 "localhost /api/health HTTP status"
    }

    Invoke-TestCase "TC-008" "Static asset serving & accurate MIME types" {
        $rHtml = Invoke-HttpRaw "GET" "$BaseUrl/"
        Assert-Equal $rHtml.status 200 "index.html status"
        Assert-True ($rHtml.contentType -match "text/html") "index.html MIME"
        Assert-True ($rHtml.text -match "AI Reading Companion") "index.html title"

        $rCss = Invoke-HttpRaw "GET" "$BaseUrl/styles.css"
        Assert-Equal $rCss.status 200 "styles.css status"
        Assert-True ($rCss.contentType -match "text/css") "styles.css MIME"
    }

    Invoke-TestCase "TC-009" "ETag & 304 Not Modified revalidation on /app.js" {
        $r1 = Invoke-HttpRaw "GET" "$BaseUrl/app.js"
        Assert-Equal $r1.status 200 "app.js status"
        $etag = $r1.headers["ETag"]
        Assert-True (-not [string]::IsNullOrWhiteSpace($etag)) "Missing ETag header"
        $r2 = Invoke-HttpRaw "GET" "$BaseUrl/app.js" $null "" @{ "If-None-Match" = $etag }
        Assert-Equal $r2.status 304 "Conditional GET status"
        Assert-Equal $r2.bytes.Length 0 "304 body must be empty"
    }

    Invoke-TestCase "TC-010" "Immutable long-term Cache-Control on /vendor/pdf.min.js" {
        $r = Invoke-HttpRaw "GET" "$BaseUrl/vendor/pdf.min.js"
        Assert-Equal $r.status 200 "pdf.min.js status"
        Assert-True ($r.headers["Cache-Control"] -match "immutable" -and $r.headers["Cache-Control"] -match "max-age=604800") "Unexpected Cache-Control: $($r.headers['Cache-Control'])"
    }

    Invoke-TestCase "TC-011" "Static path-traversal protection" {
        $r = Invoke-HttpRaw "GET" "$BaseUrl/%2e%2e/server.ps1"
        Assert-True ($r.status -in @(400, 403, 404)) "Path traversal not blocked: HTTP $($r.status)"
        Assert-True ($r.text -notmatch "HttpListener") "Leaked server.ps1 contents!"
    }

    Invoke-TestCase "TC-012" "PDF endpoint path-traversal protection" {
        $r = Invoke-HttpRaw "GET" "$BaseUrl/api/pdfs/..%2f..%2fserver.ps1"
        Assert-True ($r.status -in @(400, 403, 404)) "PDF traversal not blocked: HTTP $($r.status)"
    }

    Invoke-TestCase "TC-013" "SSRF protection on POST /api/fetch-url" {
        $blockedUrls = @(
            "http://127.0.0.1:$Port/api/health",
            "http://localhost:$Port/api/health",
            "http://169.254.169.254/latest/meta-data/",
            "http://192.168.1.1/",
            "file:///C:/Windows/win.ini"
        )
        foreach ($u in $blockedUrls) {
            $body = $Utf8NoBom.GetBytes((@{ url = $u } | ConvertTo-Json -Compress))
            $r = Invoke-HttpRaw "POST" "$BaseUrl/api/fetch-url" $body "application/json"
            Assert-Equal $r.status 400 "SSRF URL should be 400 ($u)"
        }
    }

    Invoke-TestCase "TC-014" "Malformed payload rejection (articles, vocab, audio)" {
        $rArt = Invoke-HttpRaw "POST" "$BaseUrl/api/articles/bad_json" ($Utf8NoBom.GetBytes("not-json")) "application/json"
        Assert-Equal $rArt.status 400 "Bad article JSON status"
        $rVoc = Invoke-HttpRaw "POST" "$BaseUrl/api/vocab" ($Utf8NoBom.GetBytes('{"not":"array"}')) "application/json"
        Assert-Equal $rVoc.status 400 "Bad vocab payload status"
        $rAud = Invoke-HttpRaw "POST" "$BaseUrl/api/audio/short_clip" ([byte[]]@(1,2,3,4)) "audio/wav"
        Assert-Equal $rAud.status 400 "Short audio payload status"
    }

    # ============================================================
    # Suite 3: Multilingual Articles CRUD, Shelf Index, Vocab & Audio
    # ============================================================
    Write-Host "`n[Suite 3] Articles CRUD, Shelf Index Cache, Vocab & Audio" -ForegroundColor Yellow

    Invoke-TestCase "TC-015" "Multilingual article create & verbatim UTF-8 round-trip" {
        $artObj = @{
            id = "art_multi_1"
            sourceFile = "Test_Issue.pdf"
            pageRange = "p.1"
            pageNumber = 1
            lang = "ja-JP"
            category = "Culture"
            section = "Culture"
            title = "静かな技術革新 · Écologie & Stromnetze"
            subtitle = "Multilingual UTF-8 round-trip test"
            summary_zh = "测试英日法德多语种文章存储与还原。"
            difficulty = 4
            difficulty_reason = "多语种术语与复合句较多"
            tags = @("Japanese", "Tech", "Culture")
            studyStatus = "unread"
            progressPct = 35
            lastSentenceIdx = 1
            paragraphs = @(
                @{ sentences = @(
                    @{ en = "精密なものづくりは長期的な信頼を生む。"; zh = "精密制造孕育长期信任。" },
                    @{ en = "L'écologie urbaine transforme la ville."; zh = "城市生态正在重塑都市。" }
                ) }
            )
            vocabulary = @(
                @{ word = "ものづくり"; phonetic = "monozukuri"; meaning_zh = "匠心制造"; economist_usage = "核心文化词汇" }
            )
            chatHistory = @(
                @{ role = "user"; text = "Explain this" },
                @{ role = "assistant"; text = "Detailed answer" }
            )
            annotations = @{ "0" = @{ color = "yellow"; note = "核心句" } }
        }
        $jsonBytes = $Utf8NoBom.GetBytes(($artObj | ConvertTo-Json -Depth 8 -Compress))
        $rPost = Invoke-HttpRaw "POST" "$BaseUrl/api/articles/art_multi_1" $jsonBytes "application/json"
        Assert-Equal $rPost.status 200 "POST article status"

        $rGet = Invoke-HttpRaw "GET" "$BaseUrl/api/articles/art_multi_1"
        Assert-Equal $rGet.status 200 "GET article status"
        $parsed = $rGet.text | ConvertFrom-Json
        Assert-Equal $parsed.title "静かな技術革新 · Écologie & Stromnetze" "UTF-8 title"
        Assert-Equal $parsed.difficulty 4 "Difficulty rating"
        Assert-Equal $parsed.annotations.'0'.note "核心句" "Annotation note"
    }

    Invoke-TestCase "TC-016" "Full articles listing (GET /api/articles)" {
        $art2 = @{
            id = "art_en_2"
            lang = "en-GB"
            category = "Business"
            title = "Supply Chain Resilience"
            paragraphs = @(@{ sentences = @(@{ en = "Regional hubs stabilize logistics."; zh = "区域枢纽稳定物流。" }) })
            vocabulary = @()
            chatHistory = @()
        }
        $null = Invoke-HttpRaw "POST" "$BaseUrl/api/articles/art_en_2" ($Utf8NoBom.GetBytes(($art2 | ConvertTo-Json -Depth 6 -Compress))) "application/json"
        $rAll = Invoke-HttpRaw "GET" "$BaseUrl/api/articles"
        Assert-Equal $rAll.status 200 "GET /api/articles status"
        $arr = $rAll.text | ConvertFrom-Json
        Assert-Equal $arr.Count 2 "Full article count"
    }

    Invoke-TestCase "TC-017" "Lightweight shelf index (GET /api/articles?summary=1) & shelf_index.json" {
        $rSum = Invoke-HttpRaw "GET" "$BaseUrl/api/articles?summary=1"
        Assert-Equal $rSum.status 200 "GET summary status"
        $arr = $rSum.text | ConvertFrom-Json
        Assert-Equal $arr.Count 2 "Summary count"
        $m = $arr | Where-Object { $_.id -eq "art_multi_1" } | Select-Object -First 1
        Assert-True ($null -ne $m) "Missing art_multi_1 in summary"
        Assert-Equal $m._isSummary $true "_isSummary flag"
        Assert-Equal $m._sentCount 2 "_sentCount"
        Assert-Equal $m.noteCount 2 "noteCount (1 chat turn + 1 inline note)"
        Assert-True ($null -eq $m.paragraphs) "Summary should omit heavy paragraphs array"
        Assert-True (Test-Path (Join-Path $TempData "shelf_index.json")) "shelf_index.json should be persisted"
    }

    Invoke-TestCase "TC-018" "Shelf index cache invalidation on article update" {
        $rGet = Invoke-HttpRaw "GET" "$BaseUrl/api/articles/art_multi_1"
        $obj = $rGet.text | ConvertFrom-Json
        $obj.studyStatus = "done"
        $null = Invoke-HttpRaw "POST" "$BaseUrl/api/articles/art_multi_1" ($Utf8NoBom.GetBytes(($obj | ConvertTo-Json -Depth 8 -Compress))) "application/json"
        $rSum = Invoke-HttpRaw "GET" "$BaseUrl/api/articles?summary=1"
        $m = (($rSum.text | ConvertFrom-Json) | Where-Object { $_.id -eq "art_multi_1" } | Select-Object -First 1)
        Assert-Equal $m.studyStatus "done" "Updated studyStatus in summary"
    }

    Invoke-TestCase "TC-019" "Article DELETE removes JSON, associated WAVs, and updates summary" {
        $wavHeader = [byte[]](0..63 | ForEach-Object { 65 })
        $rW = Invoke-HttpRaw "POST" "$BaseUrl/api/audio/art_en_2_s0.wav" $wavHeader "audio/wav"
        Assert-Equal $rW.status 200 "Seed audio WAV"

        $rDel = Invoke-HttpRaw "DELETE" "$BaseUrl/api/articles/art_en_2"
        Assert-Equal $rDel.status 200 "DELETE status"
        Assert-Equal (Invoke-HttpRaw "GET" "$BaseUrl/api/articles/art_en_2").status 404 "Deleted article should be 404"
        Assert-Equal (Invoke-HttpRaw "GET" "$BaseUrl/api/audio/art_en_2_s0.wav").status 404 "Orphaned WAV should be deleted"
        $sumAfter = (Invoke-HttpRaw "GET" "$BaseUrl/api/articles?summary=1").text | ConvertFrom-Json
        Assert-Equal $sumAfter.Count 1 "Summary count after delete"
    }

    Invoke-TestCase "TC-020" "Missing article returns 404" {
        Assert-Equal (Invoke-HttpRaw "GET" "$BaseUrl/api/articles/nonexistent_999").status 404 "Expected 404"
    }

    Invoke-TestCase "TC-021" "Vocabulary notebook & SRS metadata persistence" {
        $vocPayload = '[{"id":"v1","word":"workflows","lemma":"workflow","phonetic":"/wɜːrkfloʊz/","meaning_zh":"工作流","srsLevel":3,"known":false}]'
        Assert-Equal (Invoke-HttpRaw "POST" "$BaseUrl/api/vocab" ($Utf8NoBom.GetBytes($vocPayload)) "application/json").status 200 "POST vocab"
        $rGet = Invoke-HttpRaw "GET" "$BaseUrl/api/vocab"
        $vArr = $rGet.text | ConvertFrom-Json
        Assert-Equal $vArr.Count 1 "Vocab count"
        Assert-Equal $vArr[0].lemma "workflow" "Lemma field"
        Assert-Equal $vArr[0].srsLevel 3 "SRS level"
    }

    Invoke-TestCase "TC-022" "Audio WAV cache write & binary read round-trip" {
        $wavBytes = [System.Text.Encoding]::ASCII.GetBytes("RIFF____WAVEfmt " + ("A" * 48))
        Assert-Equal (Invoke-HttpRaw "POST" "$BaseUrl/api/audio/cache_test_key" $wavBytes "audio/wav").status 200 "POST audio"
        $rGet = Invoke-HttpRaw "GET" "$BaseUrl/api/audio/cache_test_key"
        Assert-Equal $rGet.status 200 "GET audio"
        Assert-Equal $rGet.bytes.Length $wavBytes.Length "Audio byte length"
    }

    Invoke-TestCase "TC-023" "Missing audio cache returns 404" {
        Assert-Equal (Invoke-HttpRaw "GET" "$BaseUrl/api/audio/not_cached_yet").status 404 "Expected 404"
    }

    Invoke-TestCase "TC-049" "Atomic batch metadata patch, v2 summary fields & batch delete (POST /api/articles/batch)" {
        $b1 = $Utf8NoBom.GetBytes((@{
            id = "batch_art_1"
            lang = "en-GB"
            category = "Briefing"
            issueTitle = "Issue Old"
            title = "Cross-Page Briefing Part 1"
            summary_zh = "Summary 1"
            tags = @("OldTag", "KeepTag")
            paragraphs = @(@{ sentences = @(@{ en = "Opening preview sentence one."; zh = "Preview translation one." }) })
        } | ConvertTo-Json -Depth 6 -Compress))
        $b2 = $Utf8NoBom.GetBytes((@{
            id = "batch_art_2"
            lang = "en-GB"
            category = "Briefing"
            issueTitle = "Issue Old"
            title = "Cross-Page Briefing Part 2"
            summary_zh = "Summary 2"
            tags = @("OldTag")
            paragraphs = @(@{ sentences = @(@{ en = "Second article opening."; zh = "Second translation." }) })
        } | ConvertTo-Json -Depth 6 -Compress))
        Assert-Equal (Invoke-HttpRaw "POST" "$BaseUrl/api/articles/batch_art_1" $b1 "application/json").status 200 "Seed batch_art_1"
        Assert-Equal (Invoke-HttpRaw "POST" "$BaseUrl/api/articles/batch_art_2" $b2 "application/json").status 200 "Seed batch_art_2"

        $wavBytes = [System.Text.Encoding]::ASCII.GetBytes("RIFF____WAVEfmt " + ("B" * 48))
        Assert-Equal (Invoke-HttpRaw "POST" "$BaseUrl/api/audio/batch_art_2_s0.wav" $wavBytes "audio/wav").status 200 "Seed batch audio"

        $patchBody = $Utf8NoBom.GetBytes((@{
            action = "patch"
            ids = @("batch_art_1", "batch_art_2")
            patch = @{
                starred = $true
                archived = $true
                issueTitle = "Anthology 2026"
                addTags = @("Priority", "Macro")
                removeTags = @("OldTag")
            }
        } | ConvertTo-Json -Depth 5 -Compress))
        $rPatch = Invoke-HttpRaw "POST" "$BaseUrl/api/articles/batch" $patchBody "application/json"
        Assert-Equal $rPatch.status 200 "Batch patch HTTP status"
        $pObj = $rPatch.text | ConvertFrom-Json
        Assert-Equal $pObj.ok $true "Batch patch ok"
        Assert-Equal $pObj.updated 2 "Batch patch updated count"

        $sumList = (Invoke-HttpRaw "GET" "$BaseUrl/api/articles?summary=1").text | ConvertFrom-Json
        $s1 = $sumList | Where-Object { $_.id -eq "batch_art_1" } | Select-Object -First 1
        Assert-True ($null -ne $s1) "batch_art_1 missing from summary index"
        Assert-Equal $s1.starred $true "Summary starred field"
        Assert-Equal $s1.archived $true "Summary archived field"
        Assert-Equal $s1.issueTitle "Anthology 2026" "Summary issueTitle updated"
        Assert-True (@($s1.tags) -contains "Priority" -and @($s1.tags) -contains "KeepTag") "Batch addTags failed"
        Assert-True (@($s1.tags) -notcontains "OldTag") "Batch removeTags failed"
        Assert-True ($s1.firstPreviewEn -match "Opening preview sentence") "Missing v2 firstPreviewEn"
        Assert-True ($s1.firstPreviewZh -match "Preview translation") "Missing v2 firstPreviewZh"

        $delBody = $Utf8NoBom.GetBytes((@{
            action = "delete"
            ids = @("batch_art_1", "batch_art_2")
        } | ConvertTo-Json -Compress))
        $rDel = Invoke-HttpRaw "POST" "$BaseUrl/api/articles/batch" $delBody "application/json"
        Assert-Equal $rDel.status 200 "Batch delete HTTP status"
        $dObj = $rDel.text | ConvertFrom-Json
        Assert-Equal $dObj.deleted 2 "Batch delete count"
        Assert-Equal (Invoke-HttpRaw "GET" "$BaseUrl/api/articles/batch_art_1").status 404 "Deleted article should 404"
        Assert-Equal (Invoke-HttpRaw "GET" "$BaseUrl/api/audio/batch_art_2_s0.wav").status 404 "Batch delete should purge cached WAV"
    }

    Invoke-TestCase "TC-052" "Server-side millisecond full-text search & backend-linked AI cancel endpoint" {
        $searchArt = $Utf8NoBom.GetBytes((@{
            id = "search_deep_1"
            lang = "en-GB"
            category = "Science & technology"
            title = "Grid Flexibility"
            summary_zh = "Overview of storage systems."
            paragraphs = @(
                @{ sentences = @(@{ en = "Introductory paragraph."; zh = "第一段导引。" }) },
                @{ sentences = @(@{ en = "Hyperscale microgrids buffer intermittent renewable surges."; zh = "超大规模微电网可缓冲间歇性可再生能源波动。" }) }
            )
            vocabulary = @(
                @{ word = "dispatchable"; phonetic = "/dɪˈspætʃəbl/"; meaning_zh = "可调度的"; economist_usage = "grid-scale dispatchable power" }
            )
        } | ConvertTo-Json -Depth 7 -Compress))
        Assert-Equal (Invoke-HttpRaw "POST" "$BaseUrl/api/articles/search_deep_1" $searchArt "application/json").status 200 "Seed search_deep_1"

        $rSent = Invoke-HttpRaw "GET" "$BaseUrl/api/articles/search?q=microgrids"
        Assert-Equal $rSent.status 200 "Search endpoint status"
        $sObj = $rSent.text | ConvertFrom-Json
        Assert-Equal $sObj.ok $true "Search ok"
        $hit1 = $sObj.matches | Where-Object { $_.id -eq "search_deep_1" } | Select-Object -First 1
        Assert-True ($null -ne $hit1) "Expected search_deep_1 in sentence matches"
        Assert-Equal $hit1.matchZone "正文原句匹配" "Expected body sentence matchZone"
        Assert-Equal $hit1.sentIdx 1 "Expected 2nd sentence index (1)"
        Assert-True ($hit1.snippet -match "microgrids") "Expected contextual snippet containing query"

        $rVoc = (Invoke-HttpRaw "GET" "$BaseUrl/api/articles/search?q=dispatchable").text | ConvertFrom-Json
        $hit2 = $rVoc.matches | Where-Object { $_.id -eq "search_deep_1" } | Select-Object -First 1
        Assert-True ($null -ne $hit2 -and $hit2.matchZone -eq "核心词汇匹配") "Expected vocabulary matchZone"

        $rCancel = Invoke-HttpRaw "POST" "$BaseUrl/api/antigravity/cancel/nonexistent_job_99" ($Utf8NoBom.GetBytes("{}")) "application/json"
        Assert-Equal $rCancel.status 200 "Cancel endpoint idempotent status"
        $cObj = $rCancel.text | ConvertFrom-Json
        Assert-Equal $cObj.ok $true "Cancel response ok"
        Assert-Equal $cObj.cancelled $false "Unknown job should report cancelled=false"
    }

    Invoke-TestCase "TC-051" "Full library .zip backup export, smart incremental merge restore & Zip-Slip rejection" {
        $bkpArt = $Utf8NoBom.GetBytes((@{
            id = "bkp_art_1"
            lang = "en-GB"
            category = "Finance & economics"
            title = "Cross-Device Backup Article"
            starred = $true
            studyStatus = "done"
            progressPct = 100
            lastSentenceIdx = 1
            tags = @("Macro", "BackupTag")
            paragraphs = @(@{ sentences = @(@{ en = "First backup sentence."; zh = "第一句。" }, @{ en = "Second backup sentence."; zh = "第二句。" }) })
            annotations = @{ "0" = @{ color = "yellow"; note = "Backup note 0" } }
            chatHistory = @(@{ role = "user"; text = "Q1" }, @{ role = "assistant"; text = "A1" })
        } | ConvertTo-Json -Depth 7 -Compress))
        Assert-Equal (Invoke-HttpRaw "POST" "$BaseUrl/api/articles/bkp_art_1" $bkpArt "application/json").status 200 "Seed bkp_art_1"
        $bkpVocab = $Utf8NoBom.GetBytes('[{"word":"resilience","meaning_zh":"韧性","srsLevel":4,"reviewCount":5,"known":false}]')
        Assert-Equal (Invoke-HttpRaw "POST" "$BaseUrl/api/vocab" $bkpVocab "application/json").status 200 "Seed backup vocab"
        $bkpPdf = [System.Text.Encoding]::ASCII.GetBytes("%PDF-1.4`n1 0 obj<<>>endobj`ntrailer<<>>`n%%EOF`n")
        Assert-Equal (Invoke-HttpRaw "POST" "$BaseUrl/api/pdfs/Backup_Doc.pdf" $bkpPdf "application/pdf").status 200 "Seed backup PDF"

        $stRes = (Invoke-HttpRaw "GET" "$BaseUrl/api/backup/stats").text | ConvertFrom-Json
        Assert-True ($stRes.ok -eq $true -and $stRes.articleCount -ge 1 -and $stRes.vocabCount -eq 1 -and $stRes.pdfCount -ge 1) "Backup stats mismatch"

        $expBody = $Utf8NoBom.GetBytes('{"includePdfs":true,"clientSettings":{"typography":{"theme":"sage"}}}')
        $rExp = Invoke-HttpRaw "POST" "$BaseUrl/api/backup/export?includePdfs=1" $expBody "application/json"
        Assert-Equal $rExp.status 200 "Export backup HTTP status"
        Assert-True ($rExp.bytes.Length -gt 120 -and $rExp.bytes[0] -eq 0x50 -and $rExp.bytes[1] -eq 0x4B) "Exported payload is not a valid PK ZIP archive"

        # Verify Zip-Slip archive is rejected with HTTP 400
        Add-Type -AssemblyName System.IO.Compression
        $evilMs = New-Object System.IO.MemoryStream
        $evilZip = New-Object System.IO.Compression.ZipArchive($evilMs, [System.IO.Compression.ZipArchiveMode]::Create, $true)
        $evilEnt = $evilZip.CreateEntry("../../evil.json")
        $es = $evilEnt.Open(); $eb = $Utf8NoBom.GetBytes('{"evil":true}'); $es.Write($eb, 0, $eb.Length); $es.Close()
        $evilZip.Dispose()
        $rEvil = Invoke-HttpRaw "POST" "$BaseUrl/api/backup/import?mode=merge" ($evilMs.ToArray()) "application/zip"
        $evilMs.Dispose()
        Assert-Equal $rEvil.status 400 "Zip-Slip path traversal archive must be rejected with HTTP 400"

        # Mutate local state to simulate another device with partial progress + distinct local note/tag/vocab, and missing PDF
        Remove-Item (Join-Path $TempPdfs "Backup_Doc.pdf") -Force -ErrorAction SilentlyContinue
        $localMutatedArt = $Utf8NoBom.GetBytes((@{
            id = "bkp_art_1"
            lang = "en-GB"
            category = "Finance & economics"
            title = "Cross-Device Backup Article"
            starred = $false
            studyStatus = "unread"
            progressPct = 20
            lastSentenceIdx = 0
            tags = @("LocalOnlyTag")
            paragraphs = @(@{ sentences = @(@{ en = "First backup sentence."; zh = "第一句。" }, @{ en = "Second backup sentence."; zh = "第二句。" }) })
            annotations = @{ "1" = @{ color = "green"; note = "Local note 1" } }
            chatHistory = @()
        } | ConvertTo-Json -Depth 7 -Compress))
        $null = Invoke-HttpRaw "POST" "$BaseUrl/api/articles/bkp_art_1" $localMutatedArt "application/json"
        $null = Invoke-HttpRaw "POST" "$BaseUrl/api/vocab" ($Utf8NoBom.GetBytes('[{"word":"resilience","meaning_zh":"韧性","srsLevel":1,"reviewCount":1},{"word":"autonomy","meaning_zh":"自主性","srsLevel":2,"reviewCount":2}]')) "application/json"

        $rImp = Invoke-HttpRaw "POST" "$BaseUrl/api/backup/import?mode=merge" $rExp.bytes "application/zip"
        Assert-Equal $rImp.status 200 "Backup merge import HTTP status"
        $impObj = $rImp.text | ConvertFrom-Json
        Assert-Equal $impObj.ok $true "Backup import ok"
        Assert-Equal $impObj.articlesUpdated 1 "Expected 1 merged article"
        Assert-Equal $impObj.vocabUpdated 1 "Expected 1 upgraded vocab SRS item"
        Assert-Equal $impObj.pdfsRestored 1 "Expected missing Backup_Doc.pdf to be restored"
        Assert-Equal $impObj.clientSettings.typography.theme "sage" "Expected clientSettings echoed back"

        $mergedArt = (Invoke-HttpRaw "GET" "$BaseUrl/api/articles/bkp_art_1").text | ConvertFrom-Json
        Assert-Equal $mergedArt.starred $true "Smart merge should preserve starred=true"
        Assert-Equal $mergedArt.studyStatus "done" "Smart merge should preserve done status"
        Assert-Equal $mergedArt.progressPct 100 "Smart merge should keep higher progressPct"
        Assert-True (@($mergedArt.tags) -contains "BackupTag" -and @($mergedArt.tags) -contains "LocalOnlyTag") "Smart merge should union tags"
        Assert-Equal $mergedArt.annotations.'0'.note "Backup note 0" "Smart merge should restore annotation 0"
        Assert-Equal $mergedArt.annotations.'1'.note "Local note 1" "Smart merge should keep local annotation 1"
        Assert-Equal @($mergedArt.chatHistory).Count 2 "Smart merge should keep richer chatHistory"

        $mergedVoc = (Invoke-HttpRaw "GET" "$BaseUrl/api/vocab").text | ConvertFrom-Json
        Assert-Equal @($mergedVoc).Count 2 "Merged vocab should contain both resilience and autonomy"
        $resWord = $mergedVoc | Where-Object { $_.word -eq "resilience" } | Select-Object -First 1
        Assert-Equal $resWord.srsLevel 4 "Smart merge should keep higher srsLevel (4)"
    }

    # ============================================================
    # Suite 4: PDF & EPUB Document Processing
    # ============================================================
    Write-Host "`n[Suite 4] PDF & EPUB Document Processing" -ForegroundColor Yellow

    Invoke-TestCase "TC-024" "Valid PDF upload, listing, and byte-exact download" {
        $pdfBytes = [System.Text.Encoding]::ASCII.GetBytes("%PDF-1.4`n1 0 obj<<>>endobj`ntrailer<<>>`n%%EOF`n")
        $rUp = Invoke-HttpRaw "POST" "$BaseUrl/api/pdfs/Sample_Paper.pdf" $pdfBytes "application/pdf"
        Assert-Equal $rUp.status 200 "Upload PDF status"
        $list = (Invoke-HttpRaw "GET" "$BaseUrl/api/pdfs").text | ConvertFrom-Json
        Assert-True (($list | Where-Object { $_.name -eq "Sample_Paper.pdf" } | Measure-Object).Count -eq 1) "PDF missing from listing"
        $rDl = Invoke-HttpRaw "GET" "$BaseUrl/api/pdfs/Sample_Paper.pdf"
        Assert-Equal $rDl.status 200 "Download PDF status"
        Assert-Equal $rDl.bytes.Length $pdfBytes.Length "Downloaded PDF size mismatch"
    }

    Invoke-TestCase "TC-025" "Reject non-PDF file without %PDF- magic header" {
        $badBytes = $Utf8NoBom.GetBytes("<html>This is definitely not a valid PDF binary file</html>")
        $r = Invoke-HttpRaw "POST" "$BaseUrl/api/pdfs/fake.pdf" $badBytes "application/pdf"
        Assert-Equal $r.status 400 "Expected HTTP 400 for non-PDF"
    }

    Invoke-TestCase "TC-026" "Sanitize unsafe characters in uploaded PDF filename" {
        $pdfBytes = [System.Text.Encoding]::ASCII.GetBytes("%PDF-1.4`n1 0 obj<<>>endobj`ntrailer<<>>`n%%EOF`n")
        $r = Invoke-HttpRaw "POST" "$BaseUrl/api/pdfs/bad%3Aname%2A.pdf" $pdfBytes "application/pdf"
        Assert-Equal $r.status 200 "Sanitized upload should succeed"
        $obj = $r.text | ConvertFrom-Json
        Assert-True ($obj.name -notmatch '[:*<>?]') "Filename not sanitized: $($obj.name)"
    }

    Invoke-TestCase "TC-027" "Parse valid 3-chapter synthetic EPUB archive (POST /api/parse-epub)" {
        $epubBytes = New-SyntheticEpubBytes
        $r = Invoke-HttpRaw "POST" "$BaseUrl/api/parse-epub" $epubBytes "application/epub+zip"
        Assert-Equal $r.status 200 "EPUB parse status"
        $obj = $r.text | ConvertFrom-Json
        Assert-Equal $obj.ok $true "EPUB ok"
        Assert-Equal $obj.bookTitle "Test Multilingual Reader Book" "EPUB bookTitle"
        Assert-Equal $obj.creator "QA Press" "EPUB creator"
        Assert-Equal ($obj.chapters | Measure-Object).Count 3 "EPUB chapter count"
        Assert-True ($obj.chapters[0].text -match "structured text extraction") "EPUB chapter 1 text"
    }

    Invoke-TestCase "TC-028" "Reject corrupted EPUB bytes cleanly with HTTP 400" {
        $garbage = $Utf8NoBom.GetBytes("X" * 128)
        $r = Invoke-HttpRaw "POST" "$BaseUrl/api/parse-epub" $garbage "application/epub+zip"
        Assert-Equal $r.status 400 "Corrupted EPUB should return 400"
    }

    Invoke-TestCase "TC-029" "Missing PDF returns 404" {
        Assert-Equal (Invoke-HttpRaw "GET" "$BaseUrl/api/pdfs/missing_doc.pdf").status 404 "Expected 404"
    }

    # ============================================================
    # Suite 5: Client Heartbeat & Auto-Shutdown Lifecycle
    # ============================================================
    Write-Host "`n[Suite 5] Client Presence Heartbeat & Auto-Shutdown" -ForegroundColor Yellow

    Invoke-TestCase "TC-030" "Client presence ping increments activeClients" {
        $r1 = (Invoke-HttpRaw "POST" "$BaseUrl/api/client/ping?clientId=tab_1").text | ConvertFrom-Json
        $r2 = (Invoke-HttpRaw "POST" "$BaseUrl/api/client/ping?clientId=tab_2").text | ConvertFrom-Json
        Assert-Equal $r1.activeClients 1 "After 1st ping"
        Assert-Equal $r2.activeClients 2 "After 2nd ping"
    }

    Invoke-TestCase "TC-031" "Client leave beacon decrements activeClients" {
        $r1 = (Invoke-HttpRaw "POST" "$BaseUrl/api/client/leave?clientId=tab_1").text | ConvertFrom-Json
        $r2 = (Invoke-HttpRaw "POST" "$BaseUrl/api/client/leave?clientId=tab_2").text | ConvertFrom-Json
        Assert-Equal $r1.activeClients 1 "After 1st leave"
        Assert-Equal $r2.activeClients 0 "After 2nd leave"
    }

    Invoke-TestCase "TC-032" "Auto-shutdown exits cleanly after last tab leaves" {
        $autoPort = $Port + 1
        $autoDir = Join-Path $TempRoot "auto_data"
        New-Item -ItemType Directory -Force -Path $autoDir | Out-Null
        $autoProc = Start-Process -FilePath "powershell.exe" -ArgumentList @(
            "-NoProfile", "-ExecutionPolicy", "Bypass",
            "-File", (Join-Path $RootDir "server.ps1"),
            "-Port", [string]$autoPort,
            "-AutoShutdown",
            "-IdleGraceSeconds", "2",
            "-CustomDataDir", $autoDir
        ) -WorkingDirectory $RootDir -WindowStyle Hidden -PassThru
        try {
            $up = $false
            for ($i = 0; $i -lt 80; $i++) {
                try {
                    if ((Invoke-HttpRaw "GET" "http://127.0.0.1:$autoPort/api/health").status -eq 200) { $up = $true; break }
                } catch {}
                Start-Sleep -Milliseconds 60
            }
            Assert-True $up "Auto-shutdown test server failed to start"
            $null = Invoke-HttpRaw "POST" "http://127.0.0.1:$autoPort/api/client/ping?clientId=sole_tab"
            $null = Invoke-HttpRaw "POST" "http://127.0.0.1:$autoPort/api/client/leave?clientId=sole_tab"
            $exited = $autoProc.WaitForExit(7000)
            Assert-True $exited "Server did not auto-shutdown within grace period"
            Assert-True (-not (Test-Path (Join-Path $autoDir "server.pid"))) "server.pid was not cleaned up"
        } finally {
            if (-not $autoProc.HasExited) { try { $autoProc.Kill() } catch {} }
            $autoProc.Dispose()
        }
    }

    # ============================================================
    # Suite 6: Optional Live AI & Warm Worker Integration
    # ============================================================
    Write-Host "`n[Suite 6] Live AI Engine & Warm Worker Integration" -ForegroundColor Yellow
    if (-not $IncludeLiveAI) {
        Skip-TestCase "TC-034" "Antigravity status & worker pre-warm" "pass -IncludeLiveAI to run"
        Skip-TestCase "TC-035" "Instant contextual word lookup (lookup_word)" "pass -IncludeLiveAI to run"
        Skip-TestCase "TC-036" "2-way parallel text-layer PDF parsing (parse_pdf_text)" "pass -IncludeLiveAI to run"
        Skip-TestCase "TC-037" "Streaming Tutor Q&A (gemini-helium-medium)" "pass -IncludeLiveAI to run"
    } else {
        Invoke-TestCase "TC-034" "Antigravity status & worker pre-warm" {
            $st = (Invoke-HttpRaw "GET" "$BaseUrl/api/antigravity/status").text | ConvertFrom-Json
            Assert-Equal $st.available $true "Antigravity backend unavailable (mode=$($st.mode))"
            $rW = Invoke-HttpRaw "POST" "$BaseUrl/api/antigravity/warm" ($Utf8NoBom.GetBytes('{"model":"gemini-helium-medium","taskType":"lookup_word","count":1}')) "application/json"
            Assert-Equal $rW.status 200 "Warm endpoint status"
        }

        Invoke-TestCase "TC-035" "Instant contextual word lookup (lookup_word)" {
            $body = $Utf8NoBom.GetBytes((@{
                taskType = "lookup_word"
                model = "gemini-helium-medium"
                word = "bottleneck"
                sentence = "Modern teams face a similar bottleneck today."
                lang = "en-GB"
            } | ConvertTo-Json -Compress))
            $st = (Invoke-HttpRaw "POST" "$BaseUrl/api/antigravity/start" $body "application/json").text | ConvertFrom-Json
            Assert-Equal $st.ok $true "Start lookup_word"
            $res = $null
            $deadline = (Get-Date).AddSeconds(45)
            while ((Get-Date) -lt $deadline) {
                Start-Sleep -Milliseconds 220
                $p = (Invoke-HttpRaw "GET" "$BaseUrl/api/antigravity/poll/$($st.jobId)").text | ConvertFrom-Json
                if ($p.done) { $res = $p; break }
            }
            Assert-True ($null -ne $res -and $res.ok -eq $true) "lookup_word failed"
            Assert-True (-not [string]::IsNullOrWhiteSpace($res.result.meaning_zh)) "Missing meaning_zh"
        }

        Invoke-TestCase "TC-036" "2-way parallel text-layer PDF parsing (parse_pdf_text)" {
            $b1 = $Utf8NoBom.GetBytes((@{
                taskType = "parse_pdf_text"; model = "gemini-helium-medium"; pageRangeLabel = "p.1"; fastParse = $true
                pagesText = "=== [PDF Page 1] ===`nTechnology`nAutonomous Workflows`nEvery general-purpose technology exhibits a lag between invention and impact."
            } | ConvertTo-Json -Compress))
            $b2 = $Utf8NoBom.GetBytes((@{
                taskType = "parse_pdf_text"; model = "gemini-helium-medium"; pageRangeLabel = "p.2"; fastParse = $true
                pagesText = "=== [PDF Page 2] ===`nFinance`nGentle Reshoring`nRegional logistics hubs help manufacturers weather maritime shocks."
            } | ConvertTo-Json -Compress))
            $j1 = (Invoke-HttpRaw "POST" "$BaseUrl/api/antigravity/start" $b1 "application/json").text | ConvertFrom-Json
            $j2 = (Invoke-HttpRaw "POST" "$BaseUrl/api/antigravity/start" $b2 "application/json").text | ConvertFrom-Json
            $r1 = $null; $r2 = $null
            $deadline = (Get-Date).AddSeconds(60)
            while ((Get-Date) -lt $deadline -and (-not $r1 -or -not $r2)) {
                Start-Sleep -Milliseconds 250
                if (-not $r1) { $p1 = (Invoke-HttpRaw "GET" "$BaseUrl/api/antigravity/poll/$($j1.jobId)").text | ConvertFrom-Json; if ($p1.done) { $r1 = $p1 } }
                if (-not $r2) { $p2 = (Invoke-HttpRaw "GET" "$BaseUrl/api/antigravity/poll/$($j2.jobId)").text | ConvertFrom-Json; if ($p2.done) { $r2 = $p2 } }
            }
            Assert-True ($null -ne $r1 -and $r1.ok -eq $true -and @($r1.result.articles).Count -ge 1) "Parallel job 1 failed"
            Assert-True ($null -ne $r2 -and $r2.ok -eq $true -and @($r2.result.articles).Count -ge 1) "Parallel job 2 failed"
        }

        Invoke-TestCase "TC-037" "Streaming Tutor Q&A (gemini-helium-medium)" {
            $body = $Utf8NoBom.GetBytes((@{
                taskType = "ask"; model = "gemini-helium-medium"; mode = "grammar"
                article = @{ lang = "en-GB"; section = "Tech"; title = "Test"; subtitle = ""; paragraphs = @(@{ sentences = @(@{ en = "Workflows yield speedups while leaving queues untouched." }) }) }
                anchorParagraphText = "Workflows yield speedups while leaving queues untouched."
                anchorSentence = "Workflows yield speedups while leaving queues untouched."
                questionText = "简短说明 while leaving 的语法作用。"
                recentHistory = @()
            } | ConvertTo-Json -Depth 6 -Compress))
            $st = (Invoke-HttpRaw "POST" "$BaseUrl/api/antigravity/start" $body "application/json").text | ConvertFrom-Json
            $res = $null
            $deadline = (Get-Date).AddSeconds(45)
            while ((Get-Date) -lt $deadline) {
                Start-Sleep -Milliseconds 220
                $p = (Invoke-HttpRaw "GET" "$BaseUrl/api/antigravity/poll/$($st.jobId)").text | ConvertFrom-Json
                if ($p.done) { $res = $p; break }
            }
            Assert-True ($null -ne $res -and $res.ok -eq $true) "Tutor Q&A failed"
            Assert-True ($res.result.answer_markdown.Length -gt 20) "Empty Tutor answer_markdown"
        }
    }

    Invoke-TestCase "TC-033" "Explicit /api/shutdown stops server & cleans up all child workers" {
        $rStop = Invoke-HttpRaw "POST" "$BaseUrl/api/shutdown"
        Assert-Equal $rStop.status 200 "Shutdown status"
        Assert-True ($ServerProc.WaitForExit(5000)) "Server did not exit after /api/shutdown"
        $stray = @(Get-Process -Name "agy" -ErrorAction SilentlyContinue).Count
        Assert-Equal $stray 0 "Stray agy child processes left running"
    }
} finally {
    if ($ServerProc) {
        if (-not $ServerProc.HasExited) { try { $ServerProc.Kill() } catch {} }
        $ServerProc.Dispose()
    }
    if (Test-Path $TempRoot) {
        Remove-Item -Recurse -Force $TempRoot -ErrorAction SilentlyContinue
    }
}

Write-Host "`n============================================================" -ForegroundColor Cyan
Write-Host ("  SUMMARY: {0} passed | {1} failed | {2} skipped" -f $script:Passed, $script:Failed, $script:Skipped) -ForegroundColor $(if ($script:Failed -eq 0) { "Green" } else { "Red" })
Write-Host "============================================================" -ForegroundColor Cyan
if ($script:Failed -gt 0) {
    foreach ($fl in $script:Failures) {
        Write-Host "  - $fl" -ForegroundColor Red
    }
    exit 1
}
exit 0
