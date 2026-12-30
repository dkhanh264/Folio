{ stdenvNoCC, lib, fetchurl, python312, autoPatchelfHook, makeWrapper
, alsa-lib, stdenv, zlib }:

let
  architecture = stdenv.hostPlatform.parsed.cpu.name;
  wheelLock = builtins.fromJSON (builtins.readFile ./zero-tts-wheels.json);
  wheels = map fetchurl (wheelLock.common ++ wheelLock.${architecture});
  source = ../src-tauri/zero-tts;
  micro = builtins.fromJSON (builtins.readFile ../src-tauri/vina/micro.json);
  speech = fetchurl { inherit (micro) url sha256; };
  asrName = "sherpa-onnx-zipformer-vi-int8-2025-04-20";
  asr = fetchurl {
    url = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${asrName}.tar.bz2";
    sha256 = "48d0fdc9b3515eb9b00c4dfec2883207ee5ebe5c95b1959e7afce87fc3391938";
  };
in
stdenvNoCC.mkDerivation {
  pname = "folio-zero-tts-runtime";
  version = "0.1.6";
  dontUnpack = true;
  nativeBuildInputs = [ python312 autoPatchelfHook makeWrapper ];
  buildInputs = [ alsa-lib stdenv.cc.cc.lib zlib ];

  installPhase = ''
    runHook preInstall
    runtime="$out/share/folio/zero-tts"
    install -Dm644 ${speech} "$runtime/micro/speech.vina"
    install -m644 ${../src-tauri/vina}/{LICENSE,NOTICE} "$runtime/micro/"
    packages="$out/lib/folio-python"
    mkdir -p "$packages" "$runtime/vi-align"
    for wheel in ${lib.escapeShellArgs (map toString wheels)}; do
      python3 -m zipfile -e "$wheel" "$packages"
    done
    rm -r "$packages/onnx/backend/test/data"
    addAutoPatchelfSearchPath "$packages"

    tar -xf ${asr} -C "$runtime/vi-align" --strip-components=1 \
      ${asrName}/tokens.txt \
      ${asrName}/encoder-epoch-12-avg-8.int8.onnx \
      ${asrName}/decoder-epoch-12-avg-8.onnx \
      ${asrName}/joiner-epoch-12-avg-8.int8.onnx
    install -m644 "$packages/sherpa_onnx-2.0.3.dist-info/licenses/LICENSE" "$runtime/vi-align/LICENSE.txt"
    install -m644 ${source}/vi-align-NOTICE.txt "$runtime/vi-align/NOTICE.txt"
    install -m644 ${source}/{worker,voice_import,vi_alignment}.py "$runtime/"
    makeWrapper ${python312}/bin/python3 "$runtime/python3" \
      --set PYTHONPATH "$packages" \
      --set PYTHONNOUSERSITE 1
    runHook postInstall
  '';

  doInstallCheck = stdenv.buildPlatform.canExecute stdenv.hostPlatform;
  installCheckPhase = ''
    runHook preInstallCheck
    cd "$out/share/folio/zero-tts"
    test -s micro/speech.vina
    test ! -e model
    test ! -e v3nano
    ./python3 -B -c 'from zerotts import ZeroTTS; from vieneu.v3turbo import V3TurboVieNeuTTS; from vieneu.v3nano import V3NanoVieNeuTTS; from vi_alignment import VietnameseAlignment; VietnameseAlignment()'
    runHook postInstallCheck
  '';
}
