# Folio

## Kiến trúc

- Một frontend React 18, TypeScript strict, Vite, Tailwind, Zustand và i18next trong Tauri 2. Ghim dependency trực tiếp và lưu lockfile. Rust quản lý SQLite, bản sao EPUB, bìa và voice pack trong app data. IPC dùng kiểu chung sinh từ Rust. Mở EPUB reflowable trong foliate-js, chặn tài nguyên ngoài và JavaScript nhúng. Giữ CSP `default-src 'self'` với ngoại lệ giới hạn theo loại tài nguyên nội bộ. [Tauri 2](https://v2.tauri.app/start/prerequisites/) · [foliate-js](https://github.com/johnfactotum/foliate-js)
- M2 dùng foliate-js tại `78914aef`. Rust cung cấp mục ZIP qua IPC nhị phân. M4 tái dùng bộ tách câu trong `tts.js` để tạo văn bản thuần và CFI cho hàng đợi. Câu đầu được chọn bằng giao với đầu vùng đang hiển thị. Chương kế được đọc trong iframe nền với bộ lọc EPUB hiện có. [Phiên bản foliate-js](../vendor/foliate-js/UPSTREAM.md)
- Trên Windows, WinRT nhận các lô tối đa 64 câu và phát qua MediaPlayer. Câu và từ đang phát dùng overlay riêng cùng CFI tiến độ với trình đọc. Backend NixOS dự kiến dùng speech-dispatcher. Backend iOS dự kiến dùng AVSpeechSynthesizer và MediaPlayer qua plugin Swift. [Word boundary trong WinRT](https://learn.microsoft.com/en-us/windows/apps/develop/media-playback/system-supported-metadata-cues#speech-cues) · [Plugin di động Tauri](https://v2.tauri.app/develop/plugins/develop-mobile/)
- Neural desktop dùng Piper qua sherpa-onnx và audio Rust, với worker tổng hợp trước 2–3 câu. Ứng viên là `vi_VN-vais1000-medium`, `vi_VN-25hours_single-low` và `en_US-lessac-medium`. Kiểm tra quyền phân phối trước khi đóng gói model, tokens và dữ liệu phát âm. Mặc định dự kiến là system trên iOS, system có giọng Việt cục bộ hoặc neural trên Windows, neural trên NixOS. Chốt sau khi đo thời gian tới âm thanh đầu tiên, RTF, CPU và RAM. [Model VITS của sherpa-onnx](https://k2-fsa.github.io/sherpa/onnx/tts/pretrained_models/vits.html)

## Trình tự nghiệm thu

M0 dựng app shell, Nix và CI ba nền tảng. M1 lưu thư viện và chống trùng. M2 dựng reader, tìm kiếm và khôi phục CFI. M3 lưu annotation. M4 đo độ chính xác khi đọc to, qua chương, tua và chạy nền. M5 đóng gói voice pack, kiểm thử chuẩn hóa và đo phát liên tục. M6 kiểm tra a11y, chuyển thư viện và các luồng chính khi tắt mạng. Build, test và commit trước khi chuyển milestone.

M1 thêm `pending_deletions` để SQLite ghi việc dọn EPUB hoặc bìa cũ trong cùng transaction. Yêu cầu dọn tệp được thử lại khi mở thư viện nếu hệ điều hành đang giữ tệp.

iOS cần macOS/Xcode để build và thiết bị thật để nghiệm thu khóa màn hình. CI lưu IPA để ký lại khi sideload và có luồng riêng dùng signing secrets cho TestFlight. Các kết quả phụ thuộc máy hoặc thiết bị được ghi vào QA sau khi chạy. [Phân phối iOS với Tauri](https://v2.tauri.app/distribute/app-store/)
