param(
    [string] $Python = 'python',
    [string] $CacheDirectory
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$assets = Join-Path $repo 'src-tauri/neural-assets'
if (!$CacheDirectory) { $CacheDirectory = Join-Path $assets 'downloads/zerotts' }
$runtime = Join-Path $assets 'windows/reader-speech'
$archive = Join-Path $CacheDirectory 'python-3.12.10-embed-amd64.zip'
$expected = '4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3'
New-Item -ItemType Directory -Force -Path $CacheDirectory, $runtime | Out-Null
if (!(Test-Path -LiteralPath $archive -PathType Leaf) -or
    (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $expected) {
    curl.exe --fail --silent --show-error --location --retry 2 --output "$archive.part" 'https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip'
    if ($LASTEXITCODE -ne 0 -or (Get-FileHash -LiteralPath "$archive.part" -Algorithm SHA256).Hash -ne $expected) {
        throw 'Python embeddable archive download or checksum failed'
    }
    Move-Item -LiteralPath "$archive.part" -Destination $archive -Force
}
Expand-Archive -LiteralPath $archive -DestinationPath $runtime -Force
@('python312.zip', '.', 'packages') | Set-Content -LiteralPath (Join-Path $runtime 'python312._pth') -Encoding ascii
$wheels = Join-Path $CacheDirectory 'wheels'
New-Item -ItemType Directory -Force -Path $wheels | Out-Null
$requirements = Join-Path $PSScriptRoot 'zerotts-windows-requirements.txt'
$wheelOptions = @(
    '--disable-pip-version-check', '--no-deps', '--require-hashes', '--only-binary=:all:',
    '--platform', 'win_amd64', '--python-version', '3.12', '--implementation', 'cp', '--abi', 'cp312',
    '-r', $requirements
)
& $Python -m pip download @wheelOptions --dest $wheels
if ($LASTEXITCODE -ne 0) { throw 'ZeroTTS wheel download failed' }
& $Python -m pip install @wheelOptions --no-index --find-links $wheels --no-compile --upgrade --target (Join-Path $runtime 'packages')
if ($LASTEXITCODE -ne 0) { throw 'ZeroTTS wheel installation failed' }
$asrName = 'sherpa-onnx-zipformer-vi-int8-2025-04-20'
$asrPackage = Join-Path $CacheDirectory "$asrName.tar.bz2"
$asrDigest = '48d0fdc9b3515eb9b00c4dfec2883207ee5ebe5c95b1959e7afce87fc3391938'
if (!(Test-Path -LiteralPath $asrPackage -PathType Leaf) -or
    (Get-FileHash -LiteralPath $asrPackage -Algorithm SHA256).Hash -ne $asrDigest) {
    curl.exe --fail --silent --show-error --location --retry 2 --proto '=https' --proto-redir '=https' `
        --output "$asrPackage.part" "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/$asrName.tar.bz2"
    if ($LASTEXITCODE -ne 0 -or (Get-FileHash -LiteralPath "$asrPackage.part" -Algorithm SHA256).Hash -ne $asrDigest) {
        throw 'Vietnamese recognition model download or checksum failed'
    }
    Move-Item -LiteralPath "$asrPackage.part" -Destination $asrPackage -Force
}
$alignment = Join-Path $runtime 'vi-align'
New-Item -ItemType Directory -Force -Path $alignment | Out-Null
$asrMembers = @('tokens.txt', 'encoder-epoch-12-avg-8.int8.onnx', 'decoder-epoch-12-avg-8.onnx', 'joiner-epoch-12-avg-8.int8.onnx') |
    ForEach-Object { "$asrName/$_" }
tar.exe -xf $asrPackage -C $alignment --strip-components 1 @asrMembers
if ($LASTEXITCODE -ne 0) { throw 'Vietnamese recognition model extraction failed' }
Copy-Item -LiteralPath (Join-Path $runtime 'packages/sherpa_onnx-2.0.3.dist-info/licenses/LICENSE') -Destination (Join-Path $alignment 'LICENSE.txt') -Force
$repoSource = Join-Path $repo 'src-tauri/zero-tts'
Copy-Item -LiteralPath (Join-Path $repoSource 'vi-align-NOTICE.txt') -Destination (Join-Path $alignment 'NOTICE.txt') -Force
$testData = Join-Path $runtime 'packages/onnx/backend/test/data'
if (Test-Path -LiteralPath $testData -PathType Container) {
    $expectedRuntime = (Resolve-Path -LiteralPath $runtime).Path
    $resolved = (Resolve-Path -LiteralPath $testData).Path
    if ($resolved -ne [IO.Path]::Combine($expectedRuntime, 'packages', 'onnx', 'backend', 'test', 'data')) {
        throw 'Unexpected ONNX test-data directory'
    }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
& (Join-Path $runtime 'python.exe') -B -c 'import ctypes, pathlib, sys; ctypes.WinDLL(str(pathlib.Path(sys.executable).parent / "packages/onnxruntime/capi/onnxruntime.dll")); from zerotts import ZeroTTS; from vieneu.v3turbo import V3TurboVieNeuTTS; from vieneu.v3nano import V3NanoVieNeuTTS; import sherpa_onnx; print("ZeroTTS and Vietnamese recognition runtime ready")'
if ($LASTEXITCODE -ne 0) { throw 'ZeroTTS runtime import failed' }
& (Join-Path $runtime 'python.exe') -B -X utf8 (Join-Path $PSScriptRoot 'prepare-default-voice.py')
if ($LASTEXITCODE -ne 0) { throw 'Default voice preparation failed' }
