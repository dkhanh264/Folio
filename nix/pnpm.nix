{ stdenvNoCC, fetchurl, makeWrapper, nodejs }:

stdenvNoCC.mkDerivation rec {
  pname = "pnpm";
  version = "10.32.1";
  src = fetchurl {
    url = "https://registry.npmjs.org/pnpm/-/pnpm-${version}.tgz";
    hash = "sha512-pwaTjw6JrBRWtlY+q07fHR+vM2jRGR/FxZeQ6W3JGORFarLmfWE94QQ9LoyB+HMD5rQNT/7KnfFe8a1Wc0jyvg==";
  };
  nativeBuildInputs = [ makeWrapper ];
  dontBuild = true;

  installPhase = ''
    runHook preInstall
    mkdir -p "$out/lib/pnpm"
    cp -r . "$out/lib/pnpm"
    makeWrapper ${nodejs}/bin/node "$out/bin/pnpm" \
      --add-flags "$out/lib/pnpm/bin/pnpm.cjs"
    runHook postInstall
  '';
}
