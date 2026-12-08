{
  description = "Folio offline EPUB reader";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/64ac961a07ffd23b52f06ae9f6e6fc84dad7906e";
    rust-overlay.url = "github:oxalica/rust-overlay/3c1261f35bbe790053bfd44c4878ff968f70842e";
    rust-overlay.inputs.nixpkgs.follows = "nixpkgs";
  };

  outputs = { nixpkgs, rust-overlay, ... }:
    let
      forLinux = nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ];
      buildFor = system:
        let
          pkgs = import nixpkgs {
            inherit system;
            overlays = [ rust-overlay.overlays.default ];
          };
          rust = pkgs.rust-bin.fromRustupToolchainFile ./rust-toolchain.toml;
          rustPlatform = pkgs.makeRustPlatform { cargo = rust; rustc = rust; };
          pnpm = pkgs.callPackage ./nix/pnpm.nix { nodejs = pkgs.nodejs_22; };
          zeroTts = pkgs.callPackage ./nix/zero-tts.nix { };
          libraries = with pkgs; [
            openssl webkitgtk_4_1 gtk3 libsoup_3 glib glib-networking cairo pango
            gdk-pixbuf librsvg libayatana-appindicator gsettings-desktop-schemas
            SDL2 sonic
          ];
        in {
          package = pkgs.callPackage ./nix/package.nix {
            inherit pnpm rustPlatform libraries zeroTts;
            nodejs = pkgs.nodejs_22;
          };
          shell = pkgs.mkShell {
            nativeBuildInputs = [ rust pnpm pkgs.nodejs_22 pkgs.pkg-config ];
            buildInputs = libraries;
            FOLIO_ZERO_TTS_RUNTIME = "${zeroTts}/share/folio/zero-tts";
            FOLIO_CURL = "${pkgs.curl}/bin/curl";

            shellHook = ''
              export XDG_DATA_DIRS="$GSETTINGS_SCHEMAS_PATH''${XDG_DATA_DIRS:+:$XDG_DATA_DIRS}"
              export GIO_EXTRA_MODULES="${pkgs.glib-networking}/lib/gio/modules''${GIO_EXTRA_MODULES:+:$GIO_EXTRA_MODULES}"
              export LD_LIBRARY_PATH="${pkgs.lib.makeLibraryPath libraries}''${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
            '';
          };
        };
    in {
      packages = forLinux (system: { default = (buildFor system).package; });
      devShells = forLinux (system: { default = (buildFor system).shell; });
    };
}
