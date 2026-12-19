# Native Windows WinRT PDF-to-JPEG page renderer for AI Reading Companion.
# Outputs a JSON array of absolute rendered JPEG file paths to stdout.
param(
    [Parameter(Mandatory = $true)][string]$PdfPath,
    [Parameter(Mandatory = $true)][string]$OutDir,
    [string]$PagesCsv = "",
    [int]$Width = 1100
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -AssemblyName System.Web.Extensions

$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapEncoder, Windows.Graphics, ContentType = WindowsRuntime]
$null = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]
$null = [Windows.Data.Pdf.PdfPageRenderOptions, Windows.Data.Pdf, ContentType = WindowsRuntime]
$null = [System.IO.WindowsRuntimeStreamExtensions]

$winRtMethods = [System.WindowsRuntimeSystemExtensions].GetMethods()
$script:AsTaskGeneric = ($winRtMethods | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
$script:AsTaskAction = ($winRtMethods | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction'
})[0]

function Await-WinRt($WinRtTask, $ResultType) {
    $t = $script:AsTaskGeneric.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
    $t.Wait(-1) | Out-Null
    return $t.Result
}

function Await-WinRtAction($WinRtAction) {
    $t = $script:AsTaskAction.Invoke($null, @($WinRtAction))
    $t.Wait(-1) | Out-Null
}

if (-not (Test-Path $OutDir)) {
    New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
}

$fullPdf = [System.IO.Path]::GetFullPath($PdfPath)
$file = Await-WinRt ([Windows.Storage.StorageFile]::GetFileFromPathAsync($fullPdf)) ([Windows.Storage.StorageFile])
$pdf = Await-WinRt ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
$totalPages = [int]$pdf.PageCount

$requestedPages = @()
if (-not [string]::IsNullOrWhiteSpace($PagesCsv)) {
    foreach ($tok in ($PagesCsv -split ',')) {
        $n = 0
        if ([int]::TryParse($tok.Trim(), [ref]$n) -and $n -ge 1 -and $n -le $totalPages) {
            $requestedPages += $n
        }
    }
}

$targetPages = @()
if ($requestedPages.Count -eq 0) {
    if ($totalPages -le 1) {
        $targetPages = @(1)
    } else {
        for ($p = 2; $p -le [Math]::Min(5, $totalPages); $p++) { $targetPages += $p }
    }
} else {
    $targetPages = $requestedPages
}
if ($targetPages.Count -eq 0 -and $totalPages -ge 1) {
    $targetPages = @(1)
}

$renderedPaths = New-Object System.Collections.Generic.List[string]
foreach ($pNum in $targetPages) {
    $page = $pdf.GetPage([uint32]($pNum - 1))
    $memStream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
    try {
        $opts = New-Object Windows.Data.Pdf.PdfPageRenderOptions
        $opts.DestinationWidth = [uint32]([Math]::Max(320, $Width))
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

# JavaScriptSerializer preserves JSON array shape even when rendering a single page
$serializer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
Write-Output ($serializer.Serialize($renderedPaths.ToArray()))
