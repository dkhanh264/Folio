# Material 3 Expressive trong Folio

Folio dùng React và CSS trong WebView của Tauri. Cùng một bộ thành phần phục vụ Windows và Android. Cách phân nhóm nút, thay đổi hình dạng và phân cấp chữ dựa trên [nghiên cứu của Google Design](https://design.google/library/expressive-material-design-google-research) và [hướng dẫn Material 3 của Android](https://developer.android.com/develop/ui/compose/designsystems/material3).

## Hệ thống dùng chung

| Nguồn                             | Phạm vi                                                                           |
| --------------------------------- | --------------------------------------------------------------------------------- |
| `src/material.css`                | Vai trò màu, kiểu chữ, bán kính, nhịp chuyển động và các chủ đề đọc               |
| `src/controls.css`                | Nhóm nút, trạng thái chọn, phản hồi nhấn, biểu mẫu, thông báo và giảm chuyển động |
| `src/styles.css`, `src/shelf.css` | Điều hướng, thư viện, hộp thoại, các lớp vật liệu của kệ                          |
| `src/reader/reader.css`           | Thanh công cụ, bảng điều khiển, ghi chú, trình đọc 3D và tùy chỉnh giọng          |
| `src/reader/player.css`           | Trình phát toàn màn hình và thanh nghe thu nhỏ                                    |
| `src-tauri/android/res`           | Nền cửa sổ và màu thanh hệ thống theo chế độ sáng, tối                            |
| `src/components/Icons.tsx`        | Bộ biểu tượng Folio. Chạy `pnpm icons` khi cập nhật hình nhận diện                |

Dùng màu chữ `--md-on-*` đi cùng màu nền tương ứng. Nút hành động chính dùng `--md-primary`. Trạng thái chọn, nút điều hướng và các nhóm điều khiển dùng nền container. Số sách và lối tắt đọc to dùng màu nhấn thứ ba. Chữ điều khiển dùng Roboto Flex nhúng cục bộ theo giấy phép tại `public/licenses/roboto-flex.txt`. Giữ lựa chọn phông và giấy của người đọc khi hiển thị EPUB.

Chuyển động về hình dạng và vị trí dùng `--md-spatial`. Thay đổi màu và độ mờ dùng `--md-effects`. Phản hồi phải còn dễ nhận ra khi tắt hoạt ảnh. Điều khiển dùng nút và trường nhập HTML, giữ nhãn truy cập và trạng thái như `aria-current`, `aria-pressed` hoặc `aria-expanded`.

## Kiểm tra giao diện

- Dùng `pnpm test` để kiểm tra các cặp màu chữ, nền, biểu tượng và hành vi đọc.
- Kiểm tra kệ ở 320, 390 và 1080 px cùng màn hình ngang 780 × 390. Thanh nghe thu nhỏ phải nằm trên thanh điều hướng ở điện thoại.
- Chuyển giữa sáu chủ đề. Thử đóng bảng bằng nút đóng, Escape và kéo thanh trên cùng xuống ở màn hình hẹp.
- Kiểm tra sách đóng, gáy, bìa sau, trang mở và điều khiển lật trang. Thử tìm kiếm, ghi chú, tùy chọn giọng, phát, tạm dừng và chuyển về thư viện.
- Kiểm tra bàn phím và chế độ giảm chuyển động riêng với chuột, bàn phím và cảm ứng.
