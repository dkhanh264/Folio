# Giọng đọc trong Folio

## Windows

Bản 0.6.0 cài sẵn **Piper – VAIS1000**, giọng tiếng Việt chạy trên CPU. Mở EPUB tiếng Việt và bấm **Đọc to**. Nếu sách thiếu thông tin ngôn ngữ hoặc bạn muốn chọn tay, vào **Tùy chọn đọc to → Giọng đọc → Piper – VAIS1000**. Nút **Nghe thử giọng** phát một đoạn mẫu. Folio tự chọn giọng Windows cho sách tiếng Anh.

Windows cũng cung cấp giọng tiếng Việt **An** trong phần giọng kế thừa. Sau khi thêm từ cài đặt Giọng nói của Windows, khởi động lại Folio để cập nhật danh sách. [Hướng dẫn Microsoft](https://support.microsoft.com/en-gb/accessibility/windows/narrator/appendix-a-supported-languages-and-voices)

## Phát triển và kiểm thử

Chạy `pwsh -File scripts/fetch-neural.ps1` ở thư mục dự án trước khi build Windows. Script kiểm tra SHA-256 của các tệp tải, tạo metadata và bảng token cho model, rồi chuẩn bị tài nguyên NSIS. Khi khởi động, Folio nạp model và DLL từ bộ cài. [Nguồn và thông báo giấy phép](LICENSES.md)

Các giọng trên NixOS và iPhone vẫn cần backend của từng nền tảng. NixOS dự kiến dùng speech-dispatcher cho giọng hệ thống. iOS dự kiến dùng giọng tải ở **Cài đặt → Trợ năng → Nội dung được đọc → Giọng nói**.
