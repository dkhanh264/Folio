# Giọng đọc trong Folio

## Bắt đầu đọc và phát tiếp

Trên Windows, NixOS và iPhone, Folio chuẩn bị âm thanh cho giọng đang chọn ngay khi bạn mở sách. Ở chế độ văn bản, Folio đợi trang ổn định ít nhất 150 ms rồi tạo trước tối đa hai đoạn. Với câu mở đầu dài, ứng dụng ưu tiên ngắt ở dấu câu và vẫn tô từng từ theo vị trí trong câu gốc. Ở chế độ 3D, Folio đợi 280 ms rồi dùng phần đầu trang để chuẩn bị một đoạn. Khi chuyển sang đọc to, đoạn này chỉ được dùng lại nếu giọng và nội dung khớp chính xác.

Folio bắt đầu phát khi có đoạn đầu tiên. Trên Windows, bộ phát cũng có thể nạp đoạn đầu trong lúc bạn đọc thầm. Nếu bấm đọc ngay khi mở sách, đổi giọng hoặc chọn một vị trí khác, bạn vẫn có thể phải đợi mô hình tạo âm thanh. Trên máy chậm, giọng có thể ngắt quãng khi phần kế tiếp chưa sẵn sàng.

**Tạm dừng** giữ nguyên vị trí phát. Nếu giữ nguyên thiết lập đọc, **Phát tiếp** dùng lại bộ đệm hiện tại. **Dừng đọc** giải phóng mô hình. Folio giữ riêng tối đa 8 MiB trong RAM cho bộ nhớ đệm âm thanh và mốc tô từ. Bộ nhớ này không tính mô hình và hàng đợi đang phát. Ứng dụng không ghi âm thanh của sách ra đĩa. Tạo âm thanh trước có thể tăng mức dùng CPU và pin. Folio hủy việc chuẩn bị khi cửa sổ đọc bị ẩn và giải phóng mô hình sau 60 giây nếu chưa bắt đầu đọc.

## Android

Trên [Android](ANDROID.md), bạn có thể tải riêng từng gói trong **Giọng đọc**. Các gói cung cấp 8 giọng ZeroTTS INT8, 25 giọng VieNeu-TTS v3 Turbo và 11 giọng VieNeu-TTS v3 Nano. Mở **Giọng đọc**, chọn một giọng rồi chạm **Nghe thử giọng**. Bạn cũng có thể dùng giọng ngoại tuyến của Android. Mỗi lần Folio chỉ nạp một mô hình vào bộ nhớ. Bản Android ước lượng thời điểm tô từng từ theo tiến độ phát và chưa hỗ trợ nhập ZIP giọng cá nhân.

## VieNeu-TTS trên Windows và NixOS

Mở sách và chọn **Giọng đọc → Tải VieNeu-TTS v3 Turbo** hoặc **Tải VieNeu-TTS v3 Nano**. Chọn giọng mang tên gói vừa tải rồi bấm **Nghe thử giọng** hoặc **Đọc to**. Folio nhớ giọng cho lần mở sách tiếp theo. Bạn có thể cài riêng từng gói hoặc dùng cả hai cùng ZeroTTS.

| Gói                             | Giọng có sẵn                | Tần số âm thanh | Dung lượng tải |
| ------------------------------- | --------------------------- | --------------- | -------------- |
| VieNeu-TTS v3 Turbo             | 25, gồm Hải Đăng và Mai Anh | 48 kHz          | 566 MB         |
| VieNeu-TTS v3 Nano (thử nghiệm) | 11, gồm Minh Quân và Ái Hân | 24 kHz          | 282 MB         |

Turbo phù hợp cho văn bản tiếng Việt xen tiếng Anh. Nano nhẹ hơn cho máy có CPU chậm. Cả hai dùng SDK VieNeu 3.8.7 và chạy ngoại tuyến sau khi tải, kể cả khi nghe thử và tô từ trong sách. Mục **Nhập giọng** dùng cho ZIP của ZeroTTS. Bản iPhone hiện dùng ZeroTTS. [VieNeu-TTS Turbo](https://huggingface.co/pnnbao-ump/VieNeu-TTS-v3-Turbo) · [VieNeu-TTS Nano](https://huggingface.co/pnnbao-ump/VieNeu-TTS-v3-Nano)

## Windows

Từ 0.9.0, chọn **Giọng đọc → Tải ZeroTTS INT8**. Folio tải khoảng 904 MB trọng số chính thức và chuyển ba đồ thị ONNX sang INT8 ngay trên máy. Gói sau khi chuẩn bị khoảng 355 MB. Chọn **ZeroTTS – Mai Chi** hoặc một trong bảy giọng còn lại rồi bấm **Nghe thử giọng** hay **Đọc to**. Folio chuẩn hóa số, ngày và giờ. Từ 0.9.2, Folio tạo đủ âm thanh của từng câu và tính lượng đệm theo thời lượng phát. Sau khi tải, việc đọc chạy ngoại tuyến bằng CPU. [Mô hình và cách tạo bản INT8](https://github.com/zeroweight-ai/ZeroTTS#quantization)

Từ 0.9.3, Folio chuẩn bị sớm nhiều câu hơn và tính thêm độ dài câu kế khi bắt đầu phát. Nếu hết âm thanh đã đệm, Folio phát tiếp ngay khi câu kế sẵn sàng bằng giọng đang chọn.

Từ 0.9.4, cuộn trang khi câu đang đọc vẫn hiển thị sẽ giữ câu đó tiếp tục phát. Nếu ZeroTTS tạo đoạn âm thanh quá ngắn, im lặng hoặc chạm giới hạn do lặp, Folio thử tạo lại bằng cùng giọng.

Từ 0.9.5, Folio dùng cùng ranh giới câu cho viền xanh và giọng đọc, kể cả khi EPUB xuống dòng hoặc đổi kiểu chữ trong câu. ZeroTTS tạo cả câu trước. Folio chỉ chia đoạn để phục hồi lỗi tạo giọng hoặc khi vượt giới hạn mô hình, rồi ghép âm thanh trước khi phát.

Từ 0.9.6, Folio đối chiếu âm thanh ZeroTTS với lời sách ngay trên máy. Trình đọc tô nền từng từ có mốc khớp và giữ viền xanh cho nguyên câu. Nếu phần cuối có dấu hiệu thiếu lời, Folio thử tạo lại bằng cùng giọng và so sánh trước khi phát. Bộ nhận dạng tiếng Việt đi kèm bản Windows. [Mô hình nhận dạng](https://huggingface.co/zzasdf/viet_iter3_pseudo_label)

Từ 0.10.0, Folio dùng ZeroTTS cho mọi lượt đọc to trên Windows. Khi nâng cấp, Folio dùng lại gói ZeroTTS đã tải và giữ giọng ZeroTTS đã chọn. Nếu trước đó bạn chọn một bộ giọng cũ, Folio chuyển sang Mai Chi.

Từ 0.11.0, sau khi cài ZeroTTS INT8, vào **Giọng đọc → Nhập giọng** và chọn tệp ZIP gốc xuất từ ZeroWeight Audio. Chọn giọng vừa nhập trong danh sách rồi bấm **Nghe thử giọng** hoặc **Đọc to**. Folio kiểm tra và lưu giọng trên máy để dùng ngoại tuyến sau khi mở lại. [Hướng dẫn xuất gói giọng ZeroTTS](https://github.com/zeroweight-ai/ZeroTTS/blob/main/docs/VOICES.md#cloning-your-own-voice)

Từ 0.12.0, Folio giới hạn thời gian các luồng ZeroTTS chờ việc và chuẩn bị thêm câu theo lượng âm thanh chưa phát. **Dừng đọc** giải phóng bộ nhớ của ZeroTTS. Lần đọc tiếp theo nạp lại mô hình và dùng giọng đã chọn. **Tạm dừng** giữ sẵn âm thanh để đọc tiếp.

Từ 0.13.0, Folio nạp bộ tạo giọng và bộ nhận dạng tiếng Việt song song, với mức ưu tiên xử lý âm thanh cho tiến trình ZeroTTS trên Windows. Folio tính thời gian tạo câu còn lại để bắt đầu phát khi có đủ âm thanh đệm. ZeroTTS giải phóng bộ nhớ làm việc giữa các lượt tạo âm thanh để giảm RAM khi đang đọc.

Từ 0.14.0, Folio chuẩn bị bộ phát Windows và các phần của ZeroTTS song song khi bạn bấm **Đọc to**. Với câu đầu đã tạo đủ thời lượng và mô hình đang tạo giọng đủ nhanh, Folio bắt đầu phát sớm hơn trong lúc chuẩn bị câu kế tiếp.

## Phát triển và kiểm thử

Chạy `pwsh -File scripts/fetch-zerotts.ps1` ở thư mục dự án trước khi build Windows. Script dùng Python có pip trên máy build để chuẩn bị Python nhúng và các thư viện đã ghim. Bản Windows cài xong dùng bộ chạy đi kèm. [Nguồn và thông báo giấy phép](LICENSES.md)

## NixOS

`nix build` và `nix run` dùng runtime ZeroTTS và mô hình nhận dạng đi kèm gói Nix. Tải **ZeroTTS INT8** một lần trong **Giọng đọc**, rồi dùng giọng có sẵn hoặc nhập ZIP từ ZeroWeight Audio như trên Windows. Folio nhớ giọng đã chọn, tạo sẵn các câu tiếp theo và dùng mốc của bộ nhận dạng tiếng Việt để tô từng từ. **Dừng đọc** thoát tiến trình ZeroTTS để trả lại RAM.

Gói x86-64 dùng NumPy yêu cầu CPU hỗ trợ mức x86-64-v2.

Trên NixOS, Folio dùng bộ đệm SDL 256 khung ở 24 kHz và 512 khung ở 48 kHz. Mỗi lượt chuyển âm thanh cho thiết bị tương ứng khoảng 11 ms. Độ trễ thực tế còn phụ thuộc vào hệ thống âm thanh và thiết bị nghe.
