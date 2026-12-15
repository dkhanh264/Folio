# Folio trên Android

## Cài đặt và đọc sách

APK thử nghiệm dành cho điện thoại và máy tính bảng ARM64 từ Android 7.0 (API 24). Dùng Android System WebView đã cập nhật. Mở tệp APK trên thiết bị hoặc cài qua ADB.

```sh
adb install -r Folio-Android-arm64-debug.apk
```

Android chỉ cho cập nhật ứng dụng khi chữ ký khớp. Khóa debug trên máy cá nhân và trên các lần chạy CI có thể khác nhau. Gỡ ứng dụng sẽ xóa thư viện, ghi chú và tiến độ cục bộ.

1. Chọn **Nhập EPUB** rồi chọn một hoặc nhiều sách từ trình chọn tệp Android. Folio sao chép từng sách vào bộ nhớ riêng của ứng dụng. Tệp nguồn vẫn giữ nguyên.
2. Chạm bìa để đọc. Lần đầu, Android mở chế độ văn bản. Có thể chuyển sang sách 3D ở thanh công cụ. Folio nhớ chế độ đã chọn.
3. Vuốt để lật trang hoặc dùng mũi tên. Nút **Quay lại** đóng hộp thoại hoặc bảng đang mở trước khi trở về thư viện. Folio lưu vị trí khi rời sách hoặc chuyển ứng dụng.
4. Mở **Giọng đọc** trên thanh công cụ, chọn giọng rồi chạm **Nghe thử giọng**. Nút tai nghe đọc nội dung sách. Khi ứng dụng chuyển hẳn sang nền, Folio tạm dừng đọc.

## Giọng đọc ngoại tuyến

APK không chứa trọng số mô hình. Trong **Giọng đọc**, chạm **Tải** ở gói muốn dùng. Theo dõi phần trăm ngay dưới nút tải. Khi tải xong, chọn một giọng trong danh sách rồi chạm **Nghe thử giọng**. Mỗi gói hoạt động độc lập và có thể dùng khi không có mạng. Nếu máy đã có giọng ngoại tuyến của Android, bạn có thể dùng ngay mà không cần tải gói nào.

Folio tải qua HTTPS, kiểm tra kích thước và SHA-256 từng tệp rồi mới đưa gói vào danh sách. Nếu tải bị gián đoạn, chạm lại nút tải. Folio dùng lại tệp đã xác minh và yêu cầu phần còn thiếu nếu máy chủ hỗ trợ. Cập nhật từ bản APK cũ sẽ giữ các gói đã được giải nén vào bộ nhớ riêng của ứng dụng.

| Mô hình             | Số giọng | Giọng đầu tiên | Dung lượng tải |
| ------------------- | -------: | -------------- | -------------: |
| ZeroTTS INT8        |        8 | Mai Chi        |         354 MB |
| VieNeu-TTS v3 Turbo |       25 | Hải Đăng       |         523 MB |
| VieNeu-TTS v3 Nano  |       11 | Minh Quân      |         284 MB |

Khi bạn chọn ZeroTTS, VieNeu Nano hoặc VieNeu Turbo, Folio đợi trang ổn định ít nhất 150 ms rồi tạo sẵn tối đa hai đoạn âm thanh đầu bằng CPU. Việc này có thể tốn thêm pin khi đọc thầm. Ứng dụng dừng chuẩn bị khi vào nền và chỉ lưu âm thanh đã tạo trong RAM. Bộ nhớ đệm âm thanh giới hạn ở 8 MiB, chưa tính mô hình và bộ đệm đang phát.

Khi bấm đọc, Folio dùng lại âm thanh đã tạo hoặc tiếp tục phần đang xử lý. Khi tạm dừng, ứng dụng giữ nguyên vị trí trong bộ đệm để phát tiếp ngay nếu bạn giữ nguyên giọng và tốc độ. Trong lúc phát, Folio tạo trước tối đa hai đoạn kế tiếp và ước lượng thời gian tô từ. Nếu bạn bấm đọc ngay khi mở sách hoặc đổi giọng, ứng dụng có thể vẫn cần thời gian để tải mô hình và tạo đoạn đầu. Máy chậm có thể ngắt quãng giữa các câu. Hãy thử Nano nếu cần giảm thời gian chờ.

VieNeu dùng bảng phát âm tiếng Việt tạo bằng SEA-G2P. Từ nước ngoài nằm ngoài bảng được đánh vần. Android chưa hỗ trợ nhập giọng ZIP. Bản debug chưa ký bằng khóa phát hành Google Play.

## Build từ mã nguồn

Dùng Node theo `.node-version`, pnpm theo `package.json`, Rustup, JDK 17 và Android SDK Command-line Tools. Đặt `JAVA_HOME`, `ANDROID_HOME` và `NDK_HOME` trỏ đến JDK, SDK và thư mục `ndk/28.2.13676358` trong SDK. Thêm thư mục chứa `sdkmanager` và `platform-tools` vào PATH.

```sh
sdkmanager "platform-tools" "platforms;android-36" "platforms;android-37.0" "build-tools;37.0.0" "ndk;28.2.13676358"
rustup target add aarch64-linux-android
pnpm install --frozen-lockfile
pnpm android:init
python -m pip install onnx==1.19.1 sea-g2p==0.11.0
python scripts/prepare-android-voices.py
pnpm android:apk
```

Dùng Python 3.12 trong môi trường ảo. Script tạo danh mục tải, bảng phát âm và phép nhân ma trận cho Turbo ở `src-tauri/target/android-voice-support`. Khi chuyển từ dự án Gradle cũ, chạy lại `pnpm android:init` để bỏ đường dẫn đến thư mục mô hình.

Danh mục dùng các phiên bản cố định của ZeroWeight, VieNeu và OpenMOSS trên Hugging Face. Ba đồ thị [ZeroTTS INT8](https://huggingface.co/cuongyd196/ZeroTTS-int8/tree/6859efd3f14ad759bb1048b9fb5f9c4fea70b113/onnx) có cùng SHA-256 với kết quả lượng tử hóa trên Windows. Với VieNeu, ứng dụng lấy dữ liệu giọng và giấy phép từ gói SDK 3.8.7 trên PyPI, chỉ đọc các tệp dữ liệu cần thiết. Điện thoại không cần Python.

`pnpm android:init` tạo dự án Gradle trong `src-tauri/gen/android`, liên kết mã Kotlin ở `src-tauri/android`, cấu hình phát hiện dịch vụ giọng nói và tạo biểu tượng. Chạy lại sau khi tạo mới thư mục `gen` hoặc thay đổi biểu tượng.

APK nằm trong `src-tauri/gen/android/app/build/outputs/apk/universal/debug/`. Tên thư mục do Tauri đặt. Lệnh `android:apk` chỉ build ARM64. Với máy ảo x86_64, dùng các lệnh sau.

```sh
rustup target add x86_64-linux-android
pnpm tauri android build --ci --apk --debug --target x86_64
```

Để chạy khi phát triển, kết nối thiết bị rồi dùng `pnpm tauri android dev`. Để tạo Android App Bundle cho quy trình ký phát hành, dùng `pnpm tauri android build --ci --aab --target aarch64`.
