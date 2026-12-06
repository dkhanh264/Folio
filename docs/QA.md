# Nghiệm thu Folio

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

## M1–M3 — thư viện và reader

- [ ] Nhập 20 EPUB, nhập lại một tệp, khởi động lại và kiểm tra thư viện, bìa, collection.
- [ ] Mở EPUB tiếng Việt 5 MB và đo thời gian tới khi trang đầu hiển thị. Qua vài trang, đóng app và mở lại đúng vị trí CFI.
- [ ] Tạo highlight, ghi chú và bookmark, đổi cỡ chữ, khởi động lại và nhảy từ danh sách annotation.

## M4–M6 — đọc to và offline

- [ ] Trên Windows, NixOS và iPhone, mở giữa chương rồi bấm **Đọc to**. So câu nghe đầu tiên với câu đầu tiên nhìn thấy, kiểm tra highlight, tự lật trang, chuyển chương và lật tay trong lúc nghe.
- [ ] Trên iPhone, bắt đầu gần cuối một chương và khóa màn hình. Nghe qua ranh giới chương, dùng play/pause và nút tai nghe, rồi mở lại để kiểm tra CFI. Thử cuộc gọi đến và rút tai nghe. Chưa kiểm chứng trên thiết bị thật.
- [ ] Thử điều khiển qua SMTC trên Windows và MPRIS trên NixOS. Trên NixOS, kiểm tra âm thanh qua PipeWire, độ trễ khởi đầu, RTF, CPU, RAM và phát liên tục ít nhất 30 phút.
- [ ] Sau khi đã nhập sách và cài giọng, chạy lại luồng chính với firewall hoặc adapter tắt trên Windows, namespace `unshare -rn` trên Linux và Airplane Mode trên iPhone. Ghi kết quả kiểm tra request mạng và khôi phục thư viện từ ZIP.
