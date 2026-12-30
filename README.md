# Folio

Folio là ứng dụng đọc EPUB cho Windows, NixOS, iPhone và [Android](docs/ANDROID.md). Cả bốn nền tảng hỗ trợ đọc to ngoại tuyến bằng Vina Micro, ZeroTTS INT8, VieNeu-TTS v3 Turbo và VieNeu-TTS v3 Nano. Android cũng dùng được giọng ngoại tuyến của thiết bị.

## Dùng thư viện

Chọn **Nhập EPUB → Từ thiết bị** để mở tệp trên máy. Trên desktop, bạn cũng có thể kéo tệp vào cửa sổ Folio. Folio lưu bản sao trong thư viện và giữ nguyên tệp nguồn.

Để lấy sách từ **Nhập EPUB → Google Drive**, dùng tài khoản Google đã đăng nhập trong trình duyệt hoặc ứng dụng Drive. Folio không yêu cầu cấu hình OAuth riêng.

- **Windows** mở hộp chọn EPUB ngay trong ổ Google Drive nếu ổ đang hoạt động. Bạn có thể chọn nhiều sách rồi bấm **Open**. Nếu Folio không tìm thấy ổ Drive, ứng dụng sẽ mở Drive trong trình duyệt mặc định. Tải từng tệp EPUB riêng để tránh tạo ZIP. Quay lại Folio, đánh dấu sách rồi bấm **Nhập**. Khi hộp thoại mở, Folio liệt kê mọi EPUB mới hoặc vừa thay đổi trong thư mục Tải xuống của Windows, kể cả tệp từ nguồn khác. Đóng hộp thoại để dừng tìm. Nếu lưu ở thư mục khác, bấm **Chọn tệp thủ công**.
- **Android** mở trình chọn sách của ứng dụng Drive. Chọn EPUB rồi xác nhận trong Drive. Nếu chưa cài Drive, có thể tải sách bằng trình duyệt rồi chọn **Từ thiết bị**.

Trong **Tủ sách**, các cuốn được xếp đứng, quay gáy ra ngoài. Folio lấy màu và một dải họa tiết từ bìa thật để trang trí gáy. Bấm hoặc chạm vào gáy để rút cuốn sách ra, xem bìa rồi mở ở vị trí đã lưu. Bấm **…** ở chân gáy để sửa thông tin, đổi bìa, cập nhật trạng thái đọc hoặc thêm vào bộ sưu tập. Bạn có thể tắt **Hiệu ứng mở sách và lật trang** trong phần tùy chỉnh giao diện đọc.

**Phân trang** hiển thị một trang ở giữa màn hình. **Cuộn** cho phép đọc theo chiều dọc và cuộn tiếp ở cuối chương để sang chương sau. **Sách 3D** hiển thị hai trang trên màn hình rộng. Chạm vào mép trái hoặc phải để lật trang, chạm giữa sách để hiện thanh công cụ và chọn **Về thư viện** để trở lại kệ. Trên máy tính, dùng phím mũi tên, Page Up, Page Down hoặc Space để lật trang và Esc để hiện hoặc ẩn thanh công cụ.

**Mục lục** đưa bạn tới chương đã chọn. **Tìm trong sách** hỗ trợ từ khóa tiếng Việt không dấu.

Bôi chọn một đoạn để tô một trong năm màu, gạch chân, ghi chú hoặc sao chép. Bấm biểu tượng đánh dấu ở thanh trên để lưu vị trí đầu trang. Mở **Dấu đọc** và chọn một mục để nhảy về đoạn đã lưu, kể cả khi đổi cỡ chữ. Bạn cũng có thể sửa ghi chú hoặc xóa dấu ngay trong danh sách.

Bấm **Đọc to** để nghe từ câu đầu tiên đang hiển thị, hoặc bôi chọn chữ rồi bấm **Đọc từ đây**. Folio đánh dấu câu và từ đang đọc, rồi tự lật trang. Mở **Tùy chọn đọc to** để đổi giọng, thử giọng, đổi tốc độ hoặc đặt hẹn giờ. [Giọng đọc và nguồn gói cài](docs/VOICES.md)

Trong **Giọng đọc**, bấm ▶ cạnh tên để nghe mẫu ngay cả khi chưa tải giọng. Chọn **Tải xuống** để dùng giọng đó. Nếu dữ liệu đã có sẵn, bấm **Thêm** hoặc **Chọn**. Folio ghi nhớ giọng bạn chọn và đọc ngoại tuyến. Khi cài mới, Folio chỉ kèm mô hình Vina Micro với 25 giọng, mặc định là **Mai Anh · Vina Micro**. Có thể nghe thử 44 giọng khác trước khi tải. Folio giữ giọng bạn đã chọn khi cập nhật. [Chi tiết về giọng đọc và dung lượng tải](docs/VOICES.md)

## Phát triển

Trên Windows, dùng Node và pnpm theo `.node-version` và `package.json`, cùng Rustup, WebView2 và Visual Studio Build Tools với MSVC và Windows SDK. [Điều kiện cài đặt Tauri](https://v2.tauri.app/start/prerequisites/#windows)

```powershell
pnpm install --frozen-lockfile
pwsh -File scripts/fetch-zerotts.ps1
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

Gói NixOS kèm mô hình Vina Micro và bộ căn thời gian tô sáng từng từ. ZeroTTS và VieNeu được tải khi bạn chọn. Trong **Giọng đọc**, bạn có thể chọn giọng có sẵn hoặc **Nhập giọng** từ ZIP của ZeroWeight Audio. Nếu dùng PulseAudio qua PipeWire, bật `services.pipewire.pulse.enable = true;` trong cấu hình NixOS.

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

Workflow [Folio CI](.github/workflows/ci.yml) tạo bộ cài NSIS có WebView2 offline, gói Nix, IPA iOS và APK thử nghiệm cho Android ARM64. Trên NixOS, `nix run` dùng gói trực tiếp từ mã nguồn. Nếu dùng artifact CI, hệ thống Nix tương thích có thể nhập closure bằng `zstd -dc Folio-linux-x86_64.nar.zst | nix-store --import` với tài khoản được trust trong Nix, rồi chạy `$(cat store-path.txt)/bin/folio`.

Xem cách cài IPA trong [IOS.md](docs/IOS.md), tình trạng xác minh trong [QA.md](docs/QA.md) và mốc phát triển trong [PLAN.md](docs/PLAN.md).
