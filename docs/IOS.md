# Folio trên iPhone

Bản iOS 16 trở lên kèm 25 giọng Vina Micro (mặc định **Mai Anh · Vina Micro**), 69 mẫu nghe thử và bộ căn thời gian Sherpa-ONNX. Bạn có thể nghe thử và đọc bằng Vina Micro ở chế độ máy bay. Chạm **Tải xuống** cạnh tên để cài thêm giọng. Khi đã có dữ liệu chung, chạm **Thêm**. Sau khi tải một giọng ZeroTTS, mục **Nhập giọng** mở ZIP ZeroWeight Audio từ Tệp. VieNeu chạy trực tiếp trên thiết bị. Bộ phát và hiệu ứng cần được kiểm tra trên iPhone thật.

## Tạo IPA

Các lệnh sau dùng Mac Apple Silicon có Xcode, Rustup, pnpm và Python 3.12. Python dùng để chuẩn bị model lúc build. [Phân phối iOS với Tauri](https://v2.tauri.app/distribute/app-store/)

```sh
pnpm install --frozen-lockfile
rustup target add aarch64-apple-ios
python3.12 -m venv src-tauri/neural-assets/ios-build-venv
. src-tauri/neural-assets/ios-build-venv/bin/activate
python -m pip install --only-binary=:all: --require-hashes -r scripts/zerotts-macos-arm64-requirements.txt
python -m pip install sea-g2p==0.11.0
python scripts/prepare-ios-voices.py
export XCODE_XCCONFIG_FILE="$PWD/src-tauri/Folio.ios.xcconfig"
pnpm tauri ios init --ci
pnpm tauri icon src-tauri/icons/app-icon.png
pnpm tauri ios build --ci --target aarch64 --no-sign -- --locked
python scripts/prepare-ios-voices.py --verify-ipa src-tauri/gen/apple/build/arm64/*.ipa
```

## Đo trên iPhone thật

Ứng dụng dùng [cơ chế chuẩn bị âm thanh chung](VOICES.md#bắt-đầu-đọc-và-phát-tiếp). Ở tốc độ 1×, Folio nối bộ phát trực tiếp với bộ trộn của AVAudioEngine. Khi thay đổi tốc độ, Folio dùng AVAudioUnitTimePitch để giữ cao độ. Tạm dừng giữ nguyên hàng đợi âm thanh.

Dùng bản Release, ghi lại mẫu iPhone, phiên bản iOS, giọng, tốc độ đọc và ngõ âm thanh. Nhập EPUB tiếng Việt, chọn giọng và bật chế độ máy bay. Dùng **Time Profiler**, **VM Tracker** và **Points of Interest** trong Instruments để đo CPU, RAM và các mốc của Folio. [Đo bộ nhớ bằng Xcode và Instruments](https://developer.apple.com/documentation/xcode/gathering-information-about-memory-use)

- Đo thời gian từ chạm **Đọc** đến âm đầu. Các mốc `Read request` và `First PCM at output clock` trong nhóm `io.folio.reader / Narration` tách độ trễ bên trong app. Ghi âm hoặc quay video để tính cả thời gian xử lý chạm và độ trễ của loa.
- Đo lần mở trang rồi bấm ngay, lần bấm sau khi app có thời gian chuẩn bị câu đầu và lần đọc lại ngay sau khi dừng. Cố định cùng câu đầu và giọng.
- Ghi CPU trung bình và RAM đỉnh trong ít nhất 60 giây. Ghi RAM trước khi đọc và sau khi dừng 2 giây, 10 giây. Mốc `Models released` xuất hiện khi app đã đóng các session suy luận.
- Kiểm tra câu dài, ngày giờ, giọng nhập, chỉnh tốc độ, đổi trang và thứ tự tô từ trên cùng EPUB.
- Thử ở 1× và 1,5×. Tạm dừng giữa câu, đợi vài giây rồi phát tiếp. Kiểm tra ứng dụng giữ đúng từ, không phát lại đầu câu và không phát tiếng khi đang chuẩn bị. Thử lại khi chuyển từ trang 3D sang đọc to.

## Apple Account miễn phí

Trên GitHub, chạy **Folio CI** với `ios_only` bật. Bản IPA thử cài từ Windows nằm trong artifact `Folio-ios-unsigned`. Push vào nhánh `codex/ios-test/*` cũng chạy riêng job iOS.

1. Cài AltServer trên máy tính và AltStore Classic trên iPhone theo hướng dẫn của AltStore. Bật Developer Mode nếu iOS yêu cầu.
2. Lấy IPA trong `Folio-ios-unsigned` từ GitHub Actions, hoặc trong `src-tauri/gen/apple/build/arm64/` sau khi build tại máy. Mở IPA bằng nút `+` trong trang My Apps của AltStore Classic để ký bằng tài khoản của bạn và cài vào máy.
3. Dùng Refresh All trước khi chữ ký miễn phí hết hạn sau 7 ngày. [Hướng dẫn AltStore Classic](https://faq.altstore.io/altstore-classic/your-altstore)

## Apple Developer Program và TestFlight

1. Đăng ký bundle ID `io.folio.reader` dưới team của bạn và tạo bản ghi app trong App Store Connect. Nếu phải đổi bundle ID, cập nhật `src-tauri/tauri.conf.json` trước khi tạo profile. [Thiết lập App Store Connect](https://developer.apple.com/help/app-store-connect/get-started/app-store-connect-workflow)
2. Tạo Apple Distribution certificate và App Store Connect provisioning profile cho bundle ID. Lưu team ID vào GitHub Secret `APPLE_DEVELOPMENT_TEAM`, bản `.p12` mã hóa Base64 vào `IOS_CERTIFICATE`, mật khẩu `.p12` vào `IOS_CERTIFICATE_PASSWORD`, và profile `.mobileprovision` mã hóa Base64 vào `IOS_MOBILE_PROVISION`. [Cách Tauri đọc thông tin signing](https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.13.0/crates/tauri-cli/src/mobile/ios/mod.rs)
3. Chạy workflow **Folio CI** với `sign_ios` bật. Lấy `Folio-ios-app-store-connect` và upload IPA bằng Transporter, rồi chọn bản build trong TestFlight sau khi Apple xử lý. Apple yêu cầu Xcode 26 trở lên để build bản upload iOS. [Upload bản build](https://developer.apple.com/help/app-store-connect/manage-builds/upload-builds) · [TestFlight](https://developer.apple.com/testflight/)
