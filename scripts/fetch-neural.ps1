param(
    [string] $CacheDirectory
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$assets = Join-Path $repo 'src-tauri/neural-assets'
if (!$CacheDirectory) { $CacheDirectory = Join-Path $assets 'downloads' }
$unpacked = Join-Path $assets 'unpacked'
$runtime = Join-Path $assets 'windows'
$voice = Join-Path $assets 'voices/piper-vi'
New-Item -ItemType Directory -Force -Path $CacheDirectory, $unpacked, $runtime, $voice | Out-Null

function Get-VerifiedFile([string] $Name, [string] $Url, [string] $Hash) {
    $cached = Join-Path $CacheDirectory $Name
    if ((Test-Path -LiteralPath $cached -PathType Leaf) -and
        (Get-FileHash -LiteralPath $cached -Algorithm SHA256).Hash -eq $Hash) {
        return $cached
    }
    $staged = "$cached.part"
    curl.exe --fail --location --silent --show-error --retry 2 --connect-timeout 20 --max-time 180 -o $staged $Url
    if ($LASTEXITCODE -ne 0) { throw "Could not fetch $Name" }
    if ((Get-FileHash -LiteralPath $staged -Algorithm SHA256).Hash -ne $Hash) {
        throw "SHA-256 check failed for $Name"
    }
    Move-Item -LiteralPath $staged -Destination $cached -Force
    return $cached
}

function Expand-Entries([string] $Archive, [string[]] $Entries) {
    tar.exe -xf $Archive -C $unpacked @Entries
    if ($LASTEXITCODE -ne 0) { throw "Could not extract $Archive" }
}

$release = 'https://github.com/k2-fsa/sherpa-onnx/releases/download'
$windowsName = 'sherpa-onnx-v2.0.3-win-x64-shared-MT-Release-lib'
$windowsArchive = Get-VerifiedFile "$windowsName.tar.bz2" "$release/v2.0.3/$windowsName.tar.bz2" '61a0b0371b54554c65068f994c83de482e78928fa9d0b7dfb7c35a451595e7fb'
$windowsFiles = @('sherpa-onnx-c-api.dll', 'onnxruntime.dll', 'onnxruntime_providers_shared.dll')
Expand-Entries $windowsArchive ($windowsFiles | ForEach-Object { "$windowsName/lib/$_" })
foreach ($file in $windowsFiles) {
    Copy-Item -LiteralPath (Join-Path $unpacked "$windowsName/lib/$file") -Destination $runtime -Force
}

$piper = 'https://huggingface.co/rhasspy/piper-voices/resolve/b9110752e0ab85cfcf6fc4606b9a08df4c5c1c25/vi/vi_VN/vais1000/medium'
$modelName = 'vi_VN-vais1000-medium.onnx'
$model = Get-VerifiedFile $modelName "$piper/$modelName" '0567643f67b8329a46b3f0b549befc58e1e7e21ef558677768068d23a41d8471'
$modelConfig = Get-VerifiedFile "$modelName.json" "$piper/$modelName.json" '19240ab1eb13e5eb9c7dd00f9d1de5db08ff88d591c5008cbd24f1a25f51e13a'
$card = Get-VerifiedFile 'MODEL_CARD' "$piper/MODEL_CARD" '30ddb0c918c28fea1af865c7b2e0b23b77a938734e5db8e667dc50b3b80e9993'
Copy-Item -LiteralPath $modelConfig, $card -Destination $voice -Force
Copy-Item -LiteralPath (Join-Path $repo 'public/licenses/piper-vi-notice.txt') -Destination $voice -Force

# The Piper archive omits ModelProto.metadata_props, which sherpa-onnx uses to configure VITS.
$metadata = [ordered]@{
    model_type = 'vits'; comment = 'piper'; language = 'Vietnamese'; voice = 'vi'
    has_espeak = '1'; n_speakers = '1'; sample_rate = '22050'
}
$converted = Join-Path $voice "$modelName.part"
Copy-Item -LiteralPath $model -Destination $converted -Force
$append = [IO.File]::Open($converted, [IO.FileMode]::Append)
try {
    foreach ($entry in $metadata.GetEnumerator()) {
        $key = [Text.Encoding]::UTF8.GetBytes($entry.Key)
        $value = [Text.Encoding]::UTF8.GetBytes($entry.Value)
        $length = $key.Length + $value.Length + 4
        if ($length -ge 128) { throw 'Unexpected ONNX metadata field length' }
        $append.WriteByte(0x72)
        $append.WriteByte($length)
        $append.WriteByte(0x0A)
        $append.WriteByte($key.Length)
        $append.Write($key, 0, $key.Length)
        $append.WriteByte(0x12)
        $append.WriteByte($value.Length)
        $append.Write($value, 0, $value.Length)
    }
} finally {
    $append.Dispose()
}
Move-Item -LiteralPath $converted -Destination (Join-Path $voice $modelName) -Force

$configuration = Get-Content -Raw -LiteralPath $modelConfig | ConvertFrom-Json -AsHashtable
$mapping = $configuration.phoneme_id_map
$tokens = [string[]]::new($mapping.Count)
foreach ($entry in $mapping.GetEnumerator()) {
    if ($entry.Value.Count -ne 1) { throw 'Unexpected Piper phoneme mapping' }
    $index = $entry.Value[0]
    if ($index -lt 0 -or $index -ge $tokens.Length -or $tokens[$index]) { throw 'Invalid Piper token index' }
    $tokens[$index] = "$($entry.Key) $index"
}
if ($tokens -contains $null) { throw 'Incomplete Piper phoneme mapping' }
# The Vietnamese lexicon uses one Unicode codepoint per token.
$piperTokens = $tokens | Where-Object {
    $phoneme = $_.Substring(0, $_.LastIndexOf(' '))
    $phoneme.Length -eq 1 -or ($phoneme.Length -eq 2 -and [char]::IsSurrogatePair($phoneme, 0))
}
[IO.File]::WriteAllText((Join-Path $voice 'tokens.txt'), (($piperTokens -join "`n") + "`n"), [Text.UTF8Encoding]::new($false))
$lexicon = Get-VerifiedFile 'lexicon-vi.txt' "$release/tts-models/lexicon-vi.txt" 'c9ba2697952d3bc68d3edb4faa83e6ba93d1d7ec799ee18db1c7b89d4163cddb'
Copy-Item -LiteralPath $lexicon -Destination $voice -Force
$rules = Get-VerifiedFile 'vietnamese-tn.tar.bz2' "$release/tts-models/vietnamese-tn.tar.bz2" '64c95ca7fe1f1f2800bc0c03aac0c70e268f53f314ea00bc9bf6e74cf8361737'
Expand-Entries $rules @('vietnamese-tn/vietnamese_tn.fst')
Copy-Item -LiteralPath (Join-Path $unpacked 'vietnamese-tn/vietnamese_tn.fst') -Destination $voice -Force
$sherpaLicense = Get-VerifiedFile 'sherpa-onnx-LICENSE.txt' 'https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v2.0.3/LICENSE' 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30'
Copy-Item -LiteralPath $sherpaLicense -Destination $voice -Force
$ort = 'onnxruntime-win-x64-1.28.2'
$ortArchive = Get-VerifiedFile "$ort.zip" "https://github.com/timoncool/speech-studio/releases/download/onnxruntime-mirror/$ort.zip" 'c4eedd29489d5feca21866d054638416f3655bf6b18851b3b6b85c8313e95c35'
Expand-Entries $ortArchive @("$ort/LICENSE", "$ort/ThirdPartyNotices.txt")
Copy-Item -LiteralPath (Join-Path $unpacked "$ort/LICENSE") -Destination (Join-Path $voice 'onnxruntime-LICENSE.txt') -Force
Copy-Item -LiteralPath (Join-Path $unpacked "$ort/ThirdPartyNotices.txt") -Destination (Join-Path $voice 'onnxruntime-ThirdPartyNotices.txt') -Force
Write-Output "Folio Windows runtime and voice assets are ready in $assets"
