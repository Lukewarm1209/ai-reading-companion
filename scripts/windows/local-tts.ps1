# Native Windows System.Speech offline WAV synthesizer fallback for AI Reading Companion.
# Supports both one-shot CLI synthesis (UTF-8 text file input) and a persistent -Daemon JSON-lines mode.
param(
    [string]$InputTextFile = "",
    [string]$OutputWavFile = "",
    [string]$Lang = "en-GB",
    [switch]$Daemon
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Speech

function Select-BestSpeechVoice {
    param(
        [Parameter(Mandatory = $true)]$Synth,
        $InstalledVoices,
        [string]$Lang = "en-GB"
    )

    if ($null -eq $InstalledVoices) {
        return
    }
    $voices = @($InstalledVoices)
    if ($voices.Count -eq 0) {
        return
    }

    $targetLang = if ([string]::IsNullOrWhiteSpace($Lang)) { "en-GB" } else { $Lang.Trim().Replace('_', '-') }
    $baseLang = ($targetLang -split '[-_]')[0].ToLowerInvariant()

    $chosen = $null
    foreach ($voice in $voices) {
        if ($voice.VoiceInfo.Culture.Name -ieq $targetLang) {
            $chosen = $voice
            break
        }
    }
    if (-not $chosen -and $baseLang) {
        $prefixPattern = "^" + [Regex]::Escape($baseLang) + "(-|$)"
        foreach ($voice in $voices) {
            if ($voice.VoiceInfo.Culture.Name -match $prefixPattern) {
                $chosen = $voice
                break
            }
        }
    }
    if (-not $chosen) {
        foreach ($voice in $voices) {
            if ($voice.VoiceInfo.Culture.Name -match "^en") {
                $chosen = $voice
                break
            }
        }
    }
    if (-not $chosen) {
        $chosen = $voices[0]
    }
    if ($chosen) {
        $targetName = $chosen.VoiceInfo.Name
        if (-not $Synth.Voice -or $Synth.Voice.Name -ne $targetName) {
            $Synth.SelectVoice($targetName)
        }
    }
}

if ($Daemon) {
    [Console]::InputEncoding = [System.Text.Encoding]::UTF8
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8

    Add-Type -AssemblyName System.Web.Extensions
    $serializer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
    $serializer.MaxJsonLength = 67108864

    $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
    try {
        $installed = @($synth.GetInstalledVoices() | Where-Object { $_.Enabled })
        while ($null -ne ($line = [Console]::In.ReadLine())) {
            if ([string]::IsNullOrWhiteSpace($line)) {
                continue
            }

            $responseJson = ""
            try {
                $req = $serializer.DeserializeObject($line)
                if ($null -eq $req -or -not ($req -is [System.Collections.IDictionary])) {
                    throw "TTS daemon request must be a JSON object."
                }
                $reqText = if ($req.ContainsKey("text") -and $null -ne $req["text"]) { [string]$req["text"] } else { "" }
                $outPath = if ($req.ContainsKey("out") -and $null -ne $req["out"]) { [string]$req["out"] } else { "" }
                $reqLang = if ($req.ContainsKey("lang") -and $null -ne $req["lang"]) { [string]$req["lang"] } else { $Lang }

                if ([string]::IsNullOrWhiteSpace($outPath)) {
                    throw "Missing required 'out' file path in TTS daemon request."
                }

                Select-BestSpeechVoice -Synth $synth -InstalledVoices $installed -Lang $reqLang
                $synth.SetOutputToWaveFile($outPath)
                try {
                    $synth.Speak($reqText)
                } finally {
                    $synth.SetOutputToNull()
                }
                $responseJson = $serializer.Serialize(@{ ok = $true })
            } catch {
                $errMsg = if ($_.Exception -and -not [string]::IsNullOrWhiteSpace($_.Exception.Message)) {
                    $_.Exception.Message
                } else {
                    [string]$_
                }
                $responseJson = $serializer.Serialize(@{ ok = $false; error = $errMsg })
            }

            [Console]::Out.WriteLine($responseJson)
            [Console]::Out.Flush()
        }
    } finally {
        $synth.Dispose()
    }
    exit 0
}

if ([string]::IsNullOrWhiteSpace($InputTextFile) -or [string]::IsNullOrWhiteSpace($OutputWavFile)) {
    throw "InputTextFile and OutputWavFile are required when -Daemon is not specified."
}

$speakText = [System.IO.File]::ReadAllText($InputTextFile, [System.Text.Encoding]::UTF8)

$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
    $installed = @($synth.GetInstalledVoices() | Where-Object { $_.Enabled })
    Select-BestSpeechVoice -Synth $synth -InstalledVoices $installed -Lang $Lang
    $synth.SetOutputToWaveFile($OutputWavFile)
    try {
        $synth.Speak($speakText)
    } finally {
        $synth.SetOutputToNull()
    }
} finally {
    $synth.Dispose()
}
