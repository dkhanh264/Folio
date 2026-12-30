{ lib, fetchurl, writeText, rustPlatform, nodejs, pnpm, pkg-config, wrapGAppsHook3
, writableTmpDirAsHomeHook, libraries, zeroTts, curl }:

let
  lock = builtins.readFile ../pnpm-lock.yaml;
  packageBlock = builtins.head (lib.splitString "\nsnapshots:\n"
    (builtins.elemAt (lib.splitString "\npackages:\n" lock) 1));
  packageEntries = builtins.filter builtins.isList (builtins.split
    "\n  ('?([^ '\n]+)@([0-9][^ '\n]*)'?):\n    resolution: [{]integrity: (sha512-[A-Za-z0-9+/=]+)[}]"
    packageBlock);
  packageCount = lib.count (line: lib.hasPrefix "    resolution:" line)
    (lib.splitString "\n" packageBlock);
  original = entry: "  ${builtins.elemAt entry 0}:\n    resolution: {integrity: ${builtins.elemAt entry 3}}";
  local = entry:
    let
      name = builtins.elemAt entry 1;
      version = builtins.elemAt entry 2;
      hash = builtins.elemAt entry 3;
      basename = lib.last (lib.splitString "/" name);
      archive = fetchurl {
        url = "https://registry.npmjs.org/${name}/-/${basename}-${version}.tgz";
        inherit hash;
      };
    in "  ${builtins.elemAt entry 0}:\n    resolution: {integrity: ${hash}, tarball: 'file:${archive}'}";
  offlineLock = writeText "pnpm-lock-offline.yaml" (lib.replaceStrings
    (map original packageEntries) (map local packageEntries) lock);
in
assert lib.assertMsg (packageCount > 0 && builtins.length packageEntries == packageCount)
  "Folio's Nix build requires an integrity-pinned registry tarball for every pnpm package.";

rustPlatform.buildRustPackage {
  pname = "folio";
  version = (builtins.fromJSON (builtins.readFile ../package.json)).version;
  src = lib.cleanSourceWith {
    src = lib.cleanSource ../.;
    filter = path: _: !builtins.elem (baseNameOf path) [ "dist" "node_modules" "target" "result" "gen" "neural-assets" ];
  };

  cargoRoot = "src-tauri";
  buildAndTestSubdir = "src-tauri";
  cargoLock.lockFile = ../src-tauri/Cargo.lock;
  cargoLock.outputHashes."vina-engine-0.2.0" = "sha256-L0gw20+H6UKvrA+0oiEqdPI8KXMWvdaZo3itVkJRst8=";
  buildFeatures = [ "tauri/custom-protocol" ];
  nativeBuildInputs = [ nodejs pnpm pkg-config wrapGAppsHook3 writableTmpDirAsHomeHook ];
  buildInputs = libraries;
  FOLIO_ZERO_TTS_RUNTIME = "${zeroTts}/share/folio/zero-tts";
  FOLIO_CURL = "${curl}/bin/curl";

  preConfigure = ''
    cp ${offlineLock} pnpm-lock.yaml
    pnpm install --offline --frozen-lockfile --ignore-scripts --store-dir "$TMPDIR/folio-pnpm-store"
    pnpm build
  '';

  postInstall = ''
    install -Dm644 nix/io.folio.reader.desktop \
      "$out/share/applications/io.folio.reader.desktop"
    for size in 32 128; do
      install -Dm644 "src-tauri/icons/''${size}x''${size}.png" \
        "$out/share/icons/hicolor/''${size}x''${size}/apps/io.folio.reader.png"
    done
    install -Dm644 src-tauri/icons/128x128@2x.png \
      "$out/share/icons/hicolor/256x256/apps/io.folio.reader.png"
  '';

  meta = {
    description = "Offline EPUB reader";
    mainProgram = "folio";
    platforms = lib.platforms.linux;
  };
}
