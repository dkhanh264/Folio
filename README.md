# Folio

Folio là dự án ứng dụng đọc EPUB và đọc to ngoại tuyến cho Windows, NixOS và iPhone. Bản M1 nhập EPUB vào thư viện cục bộ, hiển thị bìa, tìm tên sách hoặc tác giả không dấu và quản lý bộ sưu tập.

## Dùng thư viện

Bấm **Nhập EPUB** và chọn một hoặc nhiều tệp. Trên desktop có thể kéo tệp vào cửa sổ Folio. Bấm bìa để sửa thông tin, đổi bìa, cập nhật trạng thái đọc hoặc thêm sách vào bộ sưu tập. Folio lưu bản sao trong app data và giữ nguyên tệp nguồn. Trình đọc EPUB nằm trong M2.

## Phát triển

Trên Windows, dùng Node và pnpm theo `.node-version` và `package.json`, cùng Rustup, WebView2 và Visual Studio Build Tools với MSVC và Windows SDK. [Điều kiện cài đặt Tauri](https://v2.tauri.app/start/prerequisites/#windows)

```powershell
pnpm install --frozen-lockfile
pnpm tauri dev
```

Trên NixOS, bật flakes và chạy từ thư mục dự án.

```sh
nix develop
pnpm install --frozen-lockfile
pnpm tauri dev
```

Nếu cửa sổ WebKitGTK bị trắng do DMABUF, thử `WEBKIT_DISABLE_DMABUF_RENDERER=1 pnpm tauri dev`.

Để build hoặc chạy gói trên NixOS, dùng `nix build` hoặc `nix run`. Nix lấy mã nguồn dependency theo hash trong lockfile rồi truyền vào sandbox. Derivation cài npm dependency từ tarball cục bộ bằng `pnpm --offline` và dùng vendor Cargo từ `Cargo.lock`.

## Kiểm tra và đóng gói

```sh
pnpm format:check
pnpm lint
pnpm test
pnpm build
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

Để kiểm tra nhập và mở lại 20 EPUB public-domain, tải bộ sách thử rồi chạy test tích hợp. Các tệp EPUB được Git bỏ qua.

```sh
node scripts/fetch-fixtures.mjs
cargo test --locked --manifest-path src-tauri/Cargo.toml import_twenty_public_epubs -- --ignored
```

Workflow [Folio CI](.github/workflows/ci.yml) định nghĩa ba artifact là bộ cài NSIS có WebView2 offline, gói Nix và IPA iOS. Trên NixOS, `nix run` dùng gói trực tiếp từ mã nguồn. Nếu dùng artifact CI, hệ thống Nix tương thích có thể nhập closure bằng `zstd -dc Folio-linux-x86_64.nar.zst | nix-store --import` với tài khoản được trust trong Nix, rồi chạy `$(cat store-path.txt)/bin/folio`.

Xem cách cài IPA trong [IOS.md](docs/IOS.md), tình trạng xác minh trong [QA.md](docs/QA.md) và mốc phát triển trong [PLAN.md](docs/PLAN.md).
