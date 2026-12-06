# Folio trên iPhone

Folio đặt deployment target iOS 16.0. Trên macOS có Xcode và Rustup, có thể tạo IPA để ký lại bằng các lệnh sau. [Phân phối iOS với Tauri](https://v2.tauri.app/distribute/app-store/)

```sh
pnpm install --frozen-lockfile
rustup target add aarch64-apple-ios
pnpm tauri ios init --ci
pnpm tauri icon src-tauri/icons/app-icon.png
pnpm tauri ios build --ci --target aarch64 --no-sign -- --locked
```

## Apple Account miễn phí

1. Cài AltServer trên máy tính và AltStore Classic trên iPhone theo hướng dẫn của AltStore. Bật Developer Mode nếu iOS yêu cầu.
2. Lấy IPA trong `Folio-ios-unsigned` từ GitHub Actions, hoặc trong `src-tauri/gen/apple/build/arm64/` sau khi build tại máy. Mở IPA bằng nút `+` trong trang My Apps của AltStore Classic để ký bằng tài khoản của bạn và cài vào máy.
3. Dùng Refresh All trước khi chữ ký miễn phí hết hạn sau 7 ngày. [Hướng dẫn AltStore Classic](https://faq.altstore.io/altstore-classic/your-altstore)

## Apple Developer Program và TestFlight

1. Đăng ký bundle ID `io.folio.reader` dưới team của bạn và tạo bản ghi app trong App Store Connect. Nếu phải đổi bundle ID, cập nhật `src-tauri/tauri.conf.json` trước khi tạo profile. [Thiết lập App Store Connect](https://developer.apple.com/help/app-store-connect/get-started/app-store-connect-workflow)
2. Tạo Apple Distribution certificate và App Store Connect provisioning profile cho bundle ID. Lưu team ID vào GitHub Secret `APPLE_DEVELOPMENT_TEAM`, bản `.p12` mã hóa Base64 vào `IOS_CERTIFICATE`, mật khẩu `.p12` vào `IOS_CERTIFICATE_PASSWORD`, và profile `.mobileprovision` mã hóa Base64 vào `IOS_MOBILE_PROVISION`. [Cách Tauri đọc thông tin signing](https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.13.0/crates/tauri-cli/src/mobile/ios/mod.rs)
3. Chạy workflow **Folio CI** với `sign_ios` bật. Lấy `Folio-ios-app-store-connect` và upload IPA bằng Transporter, rồi chọn bản build trong TestFlight sau khi Apple xử lý. Apple yêu cầu Xcode 26 trở lên để build bản upload iOS. [Upload bản build](https://developer.apple.com/help/app-store-connect/manage-builds/upload-builds) · [TestFlight](https://developer.apple.com/testflight/)
