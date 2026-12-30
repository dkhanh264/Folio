# Folio trên Android

## Cài đặt và đọc sách

APK thử nghiệm dành cho điện thoại và máy tính bảng ARM64 từ Android 7.0 (API 24). Dùng Android System WebView đã cập nhật. Mở tệp APK trên thiết bị hoặc cài qua ADB.

```sh
adb install -r Folio-Android-arm64-debug.apk
```

Android chỉ cho cập nhật ứng dụng khi chữ ký khớp. Khóa debug trên máy cá nhân và trên các lần chạy CI có thể khác nhau. Gỡ ứng dụng sẽ xóa thư viện, ghi chú và tiến độ cục bộ.

1. Chọn **Nhập EPUB → Từ thiết bị** để mở trình chọn tệp Android hoặc **Nhập EPUB → Google Drive** để chọn sách trong ứng dụng Drive. Đăng nhập trong Drive nếu được yêu cầu. Nếu máy chưa có Drive, hãy tải EPUB về máy rồi chọn **Từ thiết bị**. Folio sao chép sách vào bộ nhớ riêng và giữ nguyên tệp nguồn.
2. Chạm bìa để đọc. Sách mặc định mở ở chế độ 3D, hiển thị một trang trên điện thoại. Folio nhớ chế độ đã chọn. **Hiệu ứng mở sách và lật trang** điều khiển cả hiệu ứng đưa sách trở lại kệ.
3. Vuốt để lật trang hoặc dùng mũi tên. Nút **Quay lại** đóng hộp thoại hoặc bảng đang mở trước khi trở về thư viện. Folio lưu vị trí khi rời sách hoặc chuyển ứng dụng.
4. Mở **Giọng đọc** trên thanh công cụ rồi chạm ▶ cạnh tên để nghe mẫu. Chạm biểu tượng tai nghe để mở trình phát. Kéo thanh tiến độ để nghe từ một câu trong chương. Mũi tên chuyển câu, hai nút ngoài cùng chuyển chương.
5. Chạm mũi tên xuống để thu nhỏ trình phát và đọc cùng giọng kể. Chạm bìa nhỏ để mở lại. Nút tốc độ ghi nhớ lựa chọn cho lần nghe sau. Biểu tượng mặt trăng cho phép hẹn giờ hoặc dừng ở cuối chương.
6. Khi sách đang phát, bạn có thể chuyển sang ứng dụng khác hoặc tắt màn hình. Điều khiển phát và tạm dừng từ trình phát hệ thống. Khi ngắt tai nghe hoặc mất quyền phát âm thanh, Folio tạm dừng. Chạm nút vuông để dừng hẳn. Chạm biểu tượng kệ sách để tiếp tục nghe khi duyệt thư viện. Thanh phát nhỏ nằm ngay trên thanh điều hướng. Chạm bìa để mở trình phát lớn rồi chạm biểu tượng cuốn sách để trở lại trang đang nghe.

## Giọng đọc ngoại tuyến

APK có 69 đoạn nghe thử và 25 giọng Vina Micro dùng được ngay. Mặc định là **Mai Anh · Vina Micro**. Folio giải nén mô hình khoảng 96 MB vào bộ nhớ riêng khi cần. Lần đầu có thể mất thêm thời gian giải nén. Chạm **Tải xuống** cạnh tên để cài giọng khác. Dung lượng hiển thị đã tính dữ liệu chung còn thiếu. Folio tự chọn giọng khi tải xong. Chạm **Thêm** khi có đủ dữ liệu hoặc **Chọn** để chuyển sang giọng đã cài.

Folio tải qua HTTPS, kiểm tra kích thước và SHA-256 từng tệp rồi mới đưa gói vào danh sách. Nếu tải bị gián đoạn, chạm lại nút tải. Folio dùng lại tệp đã xác minh và yêu cầu phần còn thiếu nếu máy chủ hỗ trợ. Cập nhật từ bản APK cũ sẽ giữ các gói đã được giải nén vào bộ nhớ riêng của ứng dụng.

| Mô hình             | Số giọng | Giọng đầu tiên |                                   Dung lượng tải |
| ------------------- | -------: | -------------- | -----------------------------------------------: |
| Vina Micro          |       25 | Mai Anh        |                                 Đã kèm trong APK |
| ZeroTTS INT8        |        8 | Bảo Trang      | 355 MB lần đầu, khoảng 32 KB mỗi giọng tiếp theo |
| VieNeu-TTS v3 Turbo |       25 | Hải Đăng       |                                           523 MB |
| VieNeu-TTS v3 Nano  |       11 | Mai Anh 2      |                                           285 MB |

Khi bạn chọn Vina Micro, ZeroTTS, VieNeu Nano hoặc VieNeu Turbo, Folio đợi trang ổn định ít nhất 150 ms rồi tạo sẵn tối đa hai đoạn âm thanh đầu bằng CPU. Việc này có thể tốn thêm pin khi đọc thầm. Ứng dụng dừng chuẩn bị khi vào nền và chỉ lưu âm thanh đã tạo trong RAM. Bộ nhớ đệm âm thanh giới hạn ở 8 MiB, chưa tính mô hình và bộ đệm đang phát.

Khi bấm đọc, Folio dùng lại âm thanh đã tạo hoặc tiếp tục phần đang xử lý. Khi tạm dừng, ứng dụng giữ nguyên vị trí trong bộ đệm để phát tiếp ngay nếu bạn giữ nguyên giọng và tốc độ. Trong lúc phát, Folio tạo trước tối đa hai đoạn kế tiếp và ước lượng thời gian tô từ. Nếu bạn bấm đọc ngay khi mở sách hoặc đổi giọng, ứng dụng có thể vẫn cần thời gian để tải mô hình và tạo đoạn đầu. Máy chậm có thể ngắt quãng giữa các câu. Hãy thử Nano nếu cần giảm thời gian chờ.

VieNeu dùng bảng phát âm tiếng Việt tạo bằng SEA-G2P. Từ nước ngoài nằm ngoài bảng được đánh vần. Sau khi tải một giọng ZeroTTS, chọn **Nhập giọng** và mở tệp ZIP gốc từ ZeroWeight Audio để thêm giọng riêng. Bản debug chưa ký bằng khóa phát hành Google Play.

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

Dùng Python 3.12 trong môi trường ảo. Script chuẩn bị Vina Micro, danh mục tải, bảng phát âm và phép nhân ma trận cho Turbo ở `src-tauri/target/android-vina-support`. Khi chuyển từ dự án Gradle cũ, chạy lại `pnpm android:init` để bỏ đường dẫn đến thư mục mô hình.

Danh mục dùng các phiên bản cố định của ZeroWeight, VieNeu và OpenMOSS trên Hugging Face. Ba đồ thị [ZeroTTS INT8](https://huggingface.co/cuongyd196/ZeroTTS-int8/tree/6859efd3f14ad759bb1048b9fb5f9c4fea70b113/onnx) có cùng SHA-256 với kết quả lượng tử hóa trên Windows. Với VieNeu, ứng dụng lấy dữ liệu giọng và giấy phép từ gói SDK 3.8.7 trên PyPI, chỉ đọc các tệp dữ liệu cần thiết. Điện thoại không cần Python.

`pnpm android:init` tạo dự án Gradle trong `src-tauri/gen/android`, liên kết mã Kotlin ở `src-tauri/android`, cấu hình phát hiện dịch vụ giọng nói và tạo biểu tượng. Chạy lại sau khi tạo mới thư mục `gen` hoặc thay đổi biểu tượng.

APK nằm trong `src-tauri/gen/android/app/build/outputs/apk/universal/debug/`. Tên thư mục do Tauri đặt. Lệnh `android:apk` chỉ build ARM64. Với máy ảo x86_64, dùng các lệnh sau.

```sh
rustup target add x86_64-linux-android
pnpm tauri android build --ci --apk --debug --target x86_64
```

Để chạy khi phát triển, kết nối thiết bị rồi dùng `pnpm tauri android dev`. Để tạo Android App Bundle cho quy trình ký phát hành, dùng `pnpm tauri android build --ci --aab --target aarch64`.
