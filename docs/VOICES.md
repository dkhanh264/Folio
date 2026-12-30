# Giọng đọc trong Folio

## Nghe thử và chọn giọng

Mở sách rồi vào **Giọng đọc**. Tìm theo tên giọng hoặc tên engine, có dấu hoặc không dấu. Bấm ▶ cạnh tên để nghe cùng một đoạn truyện do từng giọng đọc. Bấm lần nữa để dừng hoặc chọn ▶ ở giọng khác để so sánh. Mẫu có sẵn trong ứng dụng, nghe được ngoại tuyến và không đổi giọng đang dùng. Khi nghe thử trong lúc phát sách, Folio tạm dừng sách.

## Trình phát sách

Bấm biểu tượng tai nghe để nghe từ vị trí đang đọc. Thanh tua hiển thị số câu và phần trăm theo số câu trong chương. Bạn có thể chuyển câu, chọn chương, đổi tốc độ, chọn giọng hoặc hẹn giờ dừng. Bấm mũi tên xuống để đọc cùng giọng kể và bấm bìa nhỏ để mở trình phát lớn. Trên Windows, bạn có thể thu nhỏ cửa sổ Folio trong lúc nghe. Trên Android, bạn có thể chuyển ứng dụng hoặc tắt màn hình. Khi quay về kệ, bạn vẫn có thể nghe, tạm dừng và chuyển câu trên thanh phát nhỏ. Chạm bìa để mở trình phát lớn hoặc mở lại cùng cuốn sách để đọc tiếp. Mở cuốn khác hoặc đóng Folio sẽ kết thúc phiên nghe.

- **Tải xuống** tải phần dữ liệu còn thiếu và tự chọn giọng khi hoàn tất. Dung lượng dưới tên bao gồm dữ liệu dùng chung cần tải lần đầu.
- **Thêm** bật một giọng đã có đủ dữ liệu trên máy.
- **Chọn** chuyển sang một giọng đã cài. Giọng đang dùng nằm đầu danh sách.

Folio ghi nhớ lựa chọn khi đóng sách. Windows, Android, NixOS và iOS dùng **Mai Anh · Vina Micro** mặc định. Để đổi giọng, tìm **Vina Micro** rồi bấm **Chọn** cạnh tên giọng. Giọng đã chọn trước khi cập nhật được giữ nguyên. Giọng nhập riêng và giọng hệ thống được đọc thử trực tiếp trên thiết bị.

## Vina Micro

Folio kèm 25 giọng [Vina-TTS Micro 0.2.0](https://github.com/musknguyen-dev/vina-tts/releases/tag/v0.2.0) dùng chung tệp `speech.vina` khoảng 96 MB. Các giọng đọc ngoại tuyến ở 48 kHz. Tên engine nằm dưới mỗi giọng. Đây là mô hình duy nhất được cài sẵn. Bạn có thể nghe thử 44 giọng khác trước khi chọn tải. Sau khi tải ít nhất một giọng ZeroTTS, nút **Nhập giọng** sẽ xuất hiện. Giọng **Mai Anh** thuộc Turbo, **Mai Anh 2** thuộc Nano.

## Bắt đầu đọc và phát tiếp

Các gói giọng ngoại tuyến đọc **NXB**, **Nxb** và **N.X.B.** thành “nhà xuất bản”, **PGS.TS.** thành “phó giáo sư tiến sĩ” và **TP.HCM** thành “thành phố Hồ Chí Minh”. Chữ trong sách và vị trí tô từ vẫn theo bản gốc.

Công tắc **Đọc diễn cảm theo nhân vật** mặc định bật và được ghi nhớ trên thiết bị. Để so sánh, hãy phát một đoạn hội thoại trong sách rồi thay đổi công tắc. Folio đọc lại từ đầu câu hiện tại. Các đoạn mẫu trong danh sách giọng giữ nguyên nhịp và cách đọc đã thu.

Folio dùng cùng một giọng cho mọi nhân vật. Khi bật diễn cảm, Folio dựa vào lời dẫn như “Na nói”, “Bố đáp” và các lượt thoại liền nhau để thay đổi nhẹ nhịp đọc. Các cụm như “hỏi khẽ”, “thì thầm” hay “reo lên” giúp điều chỉnh nhịp và âm lượng. Khi thiếu lời dẫn, Folio có thể đoán sai lượt nói. Trên máy tính và iPhone, ứng dụng còn nhấn từ để hỏi, điều chỉnh cao độ cuối câu và tính lại mốc tô từ theo nhịp mới. Khi tắt, giọng giữ ngữ điệu gốc của mô hình. Khoảng nghỉ, bảo vệ âm cuối và tô từ vẫn hoạt động. Giọng hệ thống Android dùng cách diễn đạt của chính hệ thống.

ZeroTTS kiểm tra độ lớn của âm cuối ngay trước khoảng lặng. Khi âm tắt quá nhanh, ứng dụng thử đọc lại. Trên máy tính, Folio ưu tiên tạo lại vế cuối từ một chỗ ngắt tự nhiên rồi đối chiếu lời đọc và tính lại mốc từ. Vì vậy một số đoạn có thể mất thêm thời gian tạo.

Khi bộ nhận dạng bỏ sót một hoặc hai tiếng giữa hai từ đã khớp, Folio tìm điểm chuyển âm gần vị trí ước tính. Khoảng lặng dài hoặc phần lời thiếu căn cứ có thể không được tô. Android ước lượng theo thời gian có tiếng và độ dài cách đọc của chữ viết tắt.

Folio có thể đọc liền tối đa ba câu kể ngắn trong cùng đoạn để mô hình giữ nhịp tự nhiên. Viền câu và vị trí tô từ vẫn theo từng câu trong sách. Khi cần chia câu dài, Folio ưu tiên ranh giới mệnh đề. Lời thoại, câu hỏi và tiêu đề được xử lý riêng.

Khi nối hai đoạn âm thanh, Folio tính cả phần im lặng sẵn có và điều chỉnh thời gian nghỉ theo độ dài câu, dấu câu và lượt thoại tiếp theo. Ở tốc độ 1×, dấu phẩy được nghỉ khoảng 100 ms, lời dẫn trước hội thoại khoảng 140 ms và cuối đoạn văn thông thường khoảng 315–405 ms. ZeroTTS giữ khung kết thúc chứa âm cuối. Folio làm dịu hai mép âm thanh và lọc tiếng bật ngắn tách rời sau khoảng lặng cuối câu.

Khi khởi động với thư viện có sách, Folio nạp trước mô hình của giọng ngoại tuyến đã chọn, không phát tiếng. Nếu không sử dụng, Folio giải phóng mô hình sau khoảng một phút. Trên Windows, NixOS và iPhone, Folio chuẩn bị âm thanh cho giọng đang chọn ngay khi bạn mở sách. Ở chế độ văn bản, Folio đợi trang ổn định ít nhất 150 ms rồi tạo trước tối đa hai đoạn. Với câu mở đầu dài, ứng dụng ưu tiên ngắt ở dấu câu và vẫn tô từng từ theo vị trí trong câu gốc. Ở chế độ 3D, Folio đợi 280 ms rồi dùng phần đầu trang để chuẩn bị một đoạn. Khi chuyển sang đọc to, đoạn này chỉ được dùng lại nếu giọng và nội dung khớp chính xác.

Folio bắt đầu phát khi có đoạn đầu tiên. Trên Windows, bộ phát cũng có thể nạp đoạn đầu trong lúc bạn đọc thầm. Nếu bấm đọc ngay khi mở sách, đổi giọng hoặc chọn một vị trí khác, bạn vẫn có thể phải đợi mô hình tạo âm thanh. Trên máy chậm, giọng có thể ngắt quãng khi phần kế tiếp chưa sẵn sàng.

**Tạm dừng** giữ nguyên vị trí phát. Nếu giữ nguyên thiết lập đọc, **Phát tiếp** dùng lại bộ đệm hiện tại. Trên Windows và Android, **Dừng đọc** kết thúc phát ngay và giữ mô hình trong RAM tối đa 45 giây để giảm thời gian chờ nếu bạn bấm đọc lại. Folio giữ riêng tối đa 8 MiB trong RAM cho bộ nhớ đệm âm thanh và mốc tô từ. Bộ nhớ này không tính mô hình và hàng đợi đang phát. Ứng dụng không ghi âm thanh của sách ra đĩa. Tạo âm thanh trước có thể tăng mức dùng CPU và pin. Folio hủy việc chuẩn bị khi cửa sổ đọc bị ẩn và giải phóng mô hình sau 60 giây nếu chưa bắt đầu đọc.

## Android

Trên [Android](ANDROID.md), bạn có thể nghe thử 69 giọng và tải giọng muốn dùng. Mỗi lần Folio chỉ nạp một mô hình vào bộ nhớ. Bản Android ước lượng thời điểm tô từng từ theo tiến độ phát và hỗ trợ nhập ZIP giọng cá nhân.

## VieNeu-TTS trên Windows và NixOS

Các giọng dưới đây dùng chung dữ liệu theo từng nhóm. Bạn chỉ cần chọn tên giọng. Khi một nhóm đã có trên máy, các giọng khác trong cùng nhóm có thể thêm ngay mà không cần tải lại.

| Gói                             | Giọng có sẵn                | Tần số âm thanh | Dung lượng tải |
| ------------------------------- | --------------------------- | --------------- | -------------- |
| VieNeu-TTS v3 Turbo             | 25, gồm Hải Đăng và Mai Anh | 48 kHz          | 566 MB         |
| VieNeu-TTS v3 Nano (thử nghiệm) | 11, gồm Minh Quân và Ái Hân | 24 kHz          | 282 MB         |

Turbo phù hợp cho văn bản tiếng Việt xen tiếng Anh. Nano nhẹ hơn cho máy có CPU chậm. Cả hai dùng SDK VieNeu 3.8.7 và chạy ngoại tuyến sau khi tải, kể cả khi nghe thử và tô từ trong sách. Mục **Nhập giọng** dùng cho ZIP của ZeroTTS. iPhone sử dụng bản ONNX cho ZeroTTS và hai nhóm VieNeu. [VieNeu-TTS Turbo](https://huggingface.co/pnnbao-ump/VieNeu-TTS-v3-Turbo) · [VieNeu-TTS Nano](https://huggingface.co/pnnbao-ump/VieNeu-TTS-v3-Nano)

## Windows

Bộ cài Windows kèm khoảng 96 MB dữ liệu Vina Micro. Lần đầu chọn ZeroTTS, Folio tải khoảng 355 MB cho mô hình và giọng đã chọn. Bảy giọng khác dùng chung mô hình, mỗi giọng chỉ cần thêm khoảng 32 KB. Folio chuẩn hóa số, ngày và giờ, tạo âm thanh và căn thời gian trên máy bằng CPU. [Mô hình và cách tạo bản INT8](https://github.com/zeroweight-ai/ZeroTTS#quantization)

Từ 0.9.3, Folio chuẩn bị sớm nhiều câu hơn và tính thêm độ dài câu kế khi bắt đầu phát. Nếu hết âm thanh đã đệm, Folio phát tiếp ngay khi câu kế sẵn sàng bằng giọng đang chọn.

Từ 0.9.4, cuộn trang khi câu đang đọc vẫn hiển thị sẽ giữ câu đó tiếp tục phát. Nếu ZeroTTS tạo đoạn âm thanh quá ngắn, im lặng hoặc chạm giới hạn do lặp, Folio thử tạo lại bằng cùng giọng.

Từ 0.9.5, Folio dùng cùng ranh giới câu cho viền xanh và giọng đọc, kể cả khi EPUB xuống dòng hoặc đổi kiểu chữ trong câu. ZeroTTS tạo cả câu trước. Folio chỉ chia đoạn để phục hồi lỗi tạo giọng hoặc khi vượt giới hạn mô hình, rồi ghép âm thanh trước khi phát.

Từ 0.9.6, Folio đối chiếu âm thanh ZeroTTS với lời sách ngay trên máy. Trình đọc tô nền từng từ có mốc khớp và giữ viền xanh cho nguyên câu. Nếu phần cuối có dấu hiệu thiếu lời, Folio thử tạo lại bằng cùng giọng và so sánh trước khi phát. Bộ nhận dạng tiếng Việt đi kèm bản Windows. [Mô hình nhận dạng](https://huggingface.co/zzasdf/viet_iter3_pseudo_label)

Vào **Giọng đọc → Nhập giọng** và chọn tệp ZIP gốc xuất từ ZeroWeight Audio. Folio kiểm tra và lưu giọng trên máy để dùng ngoại tuyến sau khi mở lại. [Hướng dẫn xuất gói giọng ZeroTTS](https://github.com/zeroweight-ai/ZeroTTS/blob/main/docs/VOICES.md#cloning-your-own-voice)

Folio giới hạn thời gian các luồng ZeroTTS chờ việc và chuẩn bị thêm câu theo lượng âm thanh chưa phát. **Tạm dừng** giữ sẵn âm thanh để đọc tiếp.

Từ 0.13.0, Folio nạp bộ tạo giọng và bộ nhận dạng tiếng Việt song song, với mức ưu tiên xử lý âm thanh cho tiến trình ZeroTTS trên Windows. Folio tính thời gian tạo câu còn lại để bắt đầu phát khi có đủ âm thanh đệm. ZeroTTS giải phóng bộ nhớ làm việc giữa các lượt tạo âm thanh để giảm RAM khi đang đọc.

Từ 0.14.0, Folio chuẩn bị bộ phát Windows và các phần của ZeroTTS song song khi bạn bấm **Đọc to**. Với câu đầu đã tạo đủ thời lượng và mô hình đang tạo giọng đủ nhanh, Folio bắt đầu phát sớm hơn trong lúc chuẩn bị câu kế tiếp.

## Phát triển và kiểm thử

Chạy `pwsh -File scripts/fetch-zerotts.ps1` trước khi build Windows. Script chuẩn bị Python nhúng, thư viện và dữ liệu Vina Micro đã kiểm tra SHA-256. Các mẫu trong `public/voice-samples` được đóng gói cùng giao diện. Để tạo lại toàn bộ mẫu trên máy Windows đã cài đủ các giọng và mô hình, cài CLI `vina-tts` 0.2.0 rồi chạy `scripts/generate-voice-samples.py` bằng Python có NumPy. [Nguồn và thông báo giấy phép](LICENSES.md)

## NixOS

`nix build` và `nix run` kèm Vina Micro cùng bộ nhận dạng tiếng Việt. Nix kiểm tra mã SHA-256 khi chuẩn bị các tệp. Giọng tải thêm và ZIP đã nhập nằm trong thư mục dữ liệu người dùng, tách khỏi Nix store.

Gói x86-64 dùng NumPy yêu cầu CPU hỗ trợ mức x86-64-v2.

Trên NixOS, Folio dùng bộ đệm SDL 256 khung ở 24 kHz và 512 khung ở 48 kHz. Mỗi lượt chuyển âm thanh cho thiết bị tương ứng khoảng 11 ms. Độ trễ thực tế còn phụ thuộc vào hệ thống âm thanh và thiết bị nghe.
