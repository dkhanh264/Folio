# Nghiệm thu Folio

## 0.16.4 — giọng đọc và hiệu ứng đa nền tảng

- [x] Android 14, máy ảo `x86_64`. Nhập _Lều chõng_, mở sách từ kệ, chuyển từ văn bản sang sách 3D, vuốt lật trang và quay lại kệ. Mở lại để xác nhận ứng dụng nhớ chế độ 3D.
- [x] Trên cùng máy ảo, kiểm tra Bảo Trang có sẵn, nghe mẫu Mai Anh trước khi tải và tải Mai Chi. Dùng Mai Chi đọc từ bìa trong sang mục lục, kiểm tra tô từ và dừng đọc trên WebView thiếu `AbortSignal.any`.
- [x] APK ARM64. Xác minh chữ ký thử nghiệm, kiến trúc, 44 đường dẫn WAV trong thư viện ứng dụng và SHA-256 của các tệp giọng mặc định theo danh mục.
- [x] Giao diện Chromium trên Windows. Thử mở và lật sách ở 390 × 844, 1000 × 765 và 1280 × 850. Kiểm tra thêm chế độ văn bản ở màn hình hẹp.
- [x] Trên Windows, chuẩn bị dữ liệu iOS và thử tổng hợp tiếng Việt bằng mã dùng chung của di động. Kiểm tra kiểu dữ liệu và Clippy cho các nhánh giọng đọc iOS và Linux bằng cấu hình mô phỏng.
- [ ] Android ARM64 thật. So sánh tiếng với từng từ được tô khi thay đổi tốc độ đọc và khi đọc hội thoại. Kiểm tra trên cả máy cấu hình thấp và máy tính bảng.
- [ ] iPhone và NixOS. Build gói gốc, thử Bảo Trang khi tắt mạng, nghe mẫu, tải và đổi giọng, kiểm tra tô từ và tính liên tục khi chuyển chương. Thử bật và tắt hiệu ứng, xoay màn hình hoặc đổi kích thước cửa sổ trong lúc lật trang.

## M0 — nền móng

| Kiểm tra                                    | Kết quả                                                                                                   |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Windows, lint, Vitest và build frontend     | Đạt. Ba test cho lựa chọn ngôn ngữ hệ thống.                                                              |
| Bundle frontend trong Chromium trên Windows | Đạt. Kiểm tra kích thước desktop và mobile, Việt/Anh, CSP production và không có request ngoài máy.       |
| Kiểm tra format Rust                        | Đạt. Cargo đã sinh lockfile.                                                                              |
| Windows 11 24H2 x64, NSIS 0.1.0             | Đã build, cài cho tài khoản hiện tại, mở từ bản đã cài và xác minh màn hình thư viện. Máy đã có WebView2. |
| Windows 11 24H2 x64, Clippy và Cargo test   | Clippy với `-D warnings` đạt. Cargo chạy thành công bộ chạy kiểm thử Rust của M0.                         |
| NixOS, `nix develop` và `nix build`         | Chưa kiểm chứng trên NixOS.                                                                               |
| iPhone, cài IPA và mở app                   | Chưa kiểm chứng trên iPhone.                                                                              |
| GitHub Actions, ba artifact                 | Workflow qua actionlint. Chưa chạy workflow vì kho Git cục bộ chưa có remote.                             |

- [ ] Windows 10/11. Lấy artifact NSIS, tắt mạng rồi cài và mở Folio. Thử máy sạch chưa có WebView2 để xác nhận bộ cài thực sự cài được ngoại tuyến.
- [ ] NixOS. Chạy `nix develop`, `pnpm install --frozen-lockfile` và `pnpm tauri dev`. Chạy thêm `nix build` và `nix run` rồi xác nhận cửa sổ xuất hiện.
- [ ] iPhone iOS 16+. Ký và cài IPA theo [IOS.md](IOS.md). Mở ở Airplane Mode, thử ngôn ngữ hệ thống tiếng Việt và tiếng Anh, xác nhận nội dung nằm trong safe area.
- [ ] CI. Tải ba artifact của cùng một lần chạy thành công. Ghi phiên bản hệ điều hành và mã commit khi kiểm tra.

## M1 — thư viện

- [x] Windows 11 24H2 x64. Nhập 20 EPUB từ Project Gutenberg trong hồ sơ thử riêng, xem bìa, mở lại đủ 20 cuốn và đưa một tệp trùng vào phiên Folio đang chạy. Kết quả không thay đổi số sách.
- [x] Hồ sơ thử Windows. Sửa tên sách có dấu, tìm với từ khóa không dấu và `Đ` → `d`, đổi trạng thái, gắn sách vào bộ sưu tập rồi kiểm tra sau khi mở lại.
- [x] Test Rust. Kiểm tra metadata và bìa EPUB 2/3, tệp hỏng, DRM, hai lượt nhập trùng chạy đồng thời, đổi bìa, xóa sách và tệp trong thư viện.
- [x] Lưới Windows 1.000 mục thử. Có 20 thẻ được dựng lúc đầu và 16 thẻ ở cuối vùng cuộn.
- [x] Windows. Build, cài nâng cấp và mở Folio 0.2.0 từ bộ cài NSIS.
- [ ] Kiểm tra thêm lưới và nhập nhiều tệp bằng hộp thoại/kéo-thả. Trên NixOS và iPhone, kiểm tra **Mở bằng Folio** và cài đặt Finder trên iPhone khi có thiết bị.

## M2 — reader

- [x] Windows 11 24H2 x64. Mở EPUB Project Gutenberg, nhảy chương từ mục lục và lật thêm trang trong cùng chương của EPUB tiếng Việt.
- [x] Hồ sơ thử Windows. Tìm `duong ve que nha` trong sách và nhảy tới kết quả có dấu. Đổi sang phông Be Vietnam Pro, Sepia và chế độ cuộn. WebView thử nghiệm không phát sinh request ngoài máy và script trong sách thử không chạy.
- [x] Windows. Về thư viện rồi mở lại cùng CFI. Lật thêm trang, đóng cửa sổ Windows và khởi động lại. CFI, đoạn chữ đầu trang và chủ đề được khôi phục.
- [x] Test Rust nâng cơ sở dữ liệu M1 lên M2 và kiểm tra sách, bộ sưu tập, CFI và tùy chọn. Vitest kiểm tra gộp cập nhật CFI và ghi lại khi thoát.
- [x] Windows. Cài nâng cấp lên Folio 0.3.0, mở ứng dụng và xác minh dữ liệu thư viện cũ vẫn còn.
- [x] Windows 11 24H2 x64. Trang đầu của bản minh họa _A Tale of Two Cities_ từ Project Gutenberg (7.922.995 byte) hiển thị sau 86 ms trong một lần đo.
- [ ] Chưa chạy trình đọc M2 trên NixOS hay iPhone.

## M3 — dấu đọc

- [x] Windows 11 24H2 x64, hồ sơ thử riêng. Bôi chọn bằng chuột. Kiểm tra đủ năm màu, gạch chân, ghi chú trùng đoạn tô sáng, sửa và xóa dấu. Mở sách khác để xác nhận danh sách dấu theo từng cuốn.
- [x] Windows. Tăng cỡ chữ lên 42, đóng cửa sổ thật rồi khởi động lại. Từng dấu trong danh sách mở đúng đoạn theo CFI và văn bản hiển thị. Vị trí đọc và cỡ chữ cũng được khôi phục.
- [x] Windows. Kiểm tra nhảy tới đoạn tô sáng và đánh dấu trang trong chế độ cuộn ở cỡ chữ 12.
- [x] Test Rust nâng cơ sở dữ liệu M2 lên M3, giữ tiến độ đọc, lưu và sửa dấu trên cùng CFI, mở lại cơ sở dữ liệu, xóa dấu theo sách và dọn dấu khi xóa sách.
- [x] Windows. Cài Folio 0.4.0 từ bộ cài NSIS và mở bản đã cài. Thư viện nâng lên lược đồ 3, giữ đủ hai sách và hai vị trí đọc.
- [ ] NixOS và iPhone. Chọn văn bản bằng con trỏ hoặc bằng thao tác chạm, tô sáng, lưu ghi chú và đánh dấu trang. Tăng cỡ chữ rồi mở lại sách để thử nhảy từ **Dấu đọc**. Thử **Sao chép** bằng cách dán đoạn đã chọn vào một ứng dụng khác.

## M4 — đọc to bằng giọng hệ thống

- [x] Windows 11 24H2 x64, hồ sơ thử riêng. WinRT phát đúng câu đầu đang hiển thị giữa chương, vẽ viền cho câu, tự lật trang và bắt đầu lại ở trang mới khi lật tay.
- [x] Windows. Tạm dừng và tiếp tục, dùng **Đọc từ đây** trên đoạn bôi chọn, tự chuyển sang chương kế đã nạp trước, bỏ nội dung ẩn, đổi tốc độ và mở lại vị trí đã nghe.
- [x] Windows. Một câu dài vắt qua hai trang. Viền vẫn theo câu và Folio tô từ đang phát, lật sang trang kế trước khi câu đó kết thúc.
- [x] Windows. Thu nhỏ cửa sổ trong lúc đọc câu cuối chương và xác nhận WinRT tiếp tục phát sang chương kế.
- [x] Windows. Sách thử tiếng Việt hiển thị thông báo dùng giọng thay thế vì máy có giọng hệ thống tiếng Anh. WebView không phát sinh request ngoài máy trong bài thử.
- [x] Windows. Cài Folio 0.5.0 từ NSIS, mở bản đã cài và đối chiếu thư viện SQLite. Cả hai sách và hai vị trí đọc vẫn còn.
- [ ] Cần backend hệ thống cho NixOS và iPhone. Thử giữa chương, đọc qua trang và chương, và kiểm tra lật tay trong lúc nghe trên cả hai nền tảng.
- [ ] Trên iPhone, bắt đầu gần cuối một chương và khóa màn hình. Nghe qua ranh giới chương, dùng play/pause và nút tai nghe, rồi mở lại để kiểm tra CFI. Thử cuộc gọi đến và rút tai nghe. Chưa kiểm chứng trên thiết bị thật.
- [ ] Thử điều khiển qua SMTC trên Windows và MPRIS trên NixOS. Trên NixOS, kiểm tra âm thanh qua PipeWire, độ trễ khởi đầu, RTF, CPU, RAM và phát liên tục ít nhất 30 phút.

## M5 — Piper tiếng Việt

- [x] Windows 11 x64, hồ sơ riêng. Mở EPUB tiếng Việt ở giữa chương và chọn **Đọc từ đây**. Folio dùng Piper VAIS1000, tô sáng câu, tạm dừng và đọc tiếp. Khi mở EPUB tiếng Anh, chế độ tự chọn dùng giọng hệ thống.
- [x] Windows. Chặn request Internet từ WebView và xác nhận Piper phát từ model cục bộ. Bấm **Đọc từ đây** đến lúc bắt đầu phát mất 963 ms trong một lần đo.
- [x] Windows. Piper đọc từ đoạn 88 của chương 2 sang chương 3. Tiến trình Folio dùng khoảng 284 MiB tại thời điểm chuyển chương, chưa tính WebView2.
- [x] Test Rust. Chuẩn hóa số, số thập phân, ngày, phần trăm, tiền, đơn vị và số La Mã. Model cục bộ tạo 5,18 giây PCM tiếng Việt trong 235 ms, RTF 0,045.
- [x] Windows. Làm hỏng bảng token trên một bản sao thử. Folio báo lỗi giọng Piper và giữ cửa sổ đọc.
- [x] Windows. Cài và mở Folio 0.6.0 từ NSIS. Đối chiếu SHA-256 của 13 tệp giọng và DLL, xác nhận Folio nạp runtime đi kèm. Cả ba sách và ba vị trí đọc vẫn còn.
- [ ] Đo 30 phút phát liên tục và nghiệm thu backend Piper trên NixOS.

## M6 — offline

- [ ] Sau khi đã nhập sách và cài giọng, chạy lại luồng chính với firewall hoặc adapter tắt trên Windows, namespace `unshare -rn` trên Linux và Airplane Mode trên iPhone. Ghi kết quả kiểm tra request mạng và khôi phục thư viện từ ZIP.

## Bản 0.7.0 — hàng đợi Piper và gói VIVOS

- [x] Windows. Chạy tám đoạn PCM 500 ms trên cùng máy. Thời gian giữa tín hiệu bắt đầu đoạn đầu và đoạn cuối giảm từ 6.027 ms khi tạo trình phát mỗi đoạn xuống 3.379 ms với hàng đợi.
- [x] Windows, hồ sơ thử riêng. Nút tải VIVOS báo lỗi và cho thử lại khi giả lập mất mạng. Khi có mạng, nút tải đúng gói, kiểm tra SHA-256 và hiển thị 65 giọng.
- [x] Windows. Phát thử giọng VIVOS, đọc EPUB, tô sáng câu, tạm dừng và đổi giọng trong lúc tạm dừng. Mở lại Folio và phát thử VIVOS khi chặn Internet của bản thử.
- [x] Windows. VAIS1000 đọc qua ranh giới hai chương. EPUB tiếng Anh vẫn dùng giọng Windows khi chọn theo ngôn ngữ.
- [x] Khi thử đọc tiếng Việt, VIVOS bỏ qua một số ký hiệu thanh trong từ điển. Giao diện đánh dấu VIVOS là giọng thử nghiệm và giữ VAIS1000 làm giọng tự chọn.
- [x] Cài và mở Folio 0.7.0 từ bộ cài Windows NSIS. Đã xác minh runtime Piper đi kèm và giữ cả ba sách cùng ba vị trí đọc.
