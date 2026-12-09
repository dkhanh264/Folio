# Giấy phép thành phần

Folio đóng gói foliate-js theo giấy phép MIT và các font Literata, Noto Serif, Inter, Be Vietnam Pro theo SIL OFL 1.1. Bản cài mang theo các văn bản giấy phép đã ghim. [Nguồn foliate-js](../vendor/foliate-js/UPSTREAM.md) · [Văn bản giấy phép](../public/licenses/)

## Gói ZeroTTS trên Windows, NixOS và iOS

ZeroTTS và các giọng dựng sẵn của ZeroWeight AI dùng giấy phép MIT. Bộ giải mã MOSS Audio Tokenizer đi kèm dùng Apache 2.0. Folio kiểm tra SHA-256 của từng tệp tại bản gốc đã ghim và giữ thông báo giấy phép trong gói giọng. Giấy phép Python và thư viện đi kèm nằm trong bộ chạy nhúng trên Windows và NixOS. [ZeroTTS](https://github.com/zeroweight-ai/ZeroTTS) · [Thông báo giấy phép](../src-tauri/zero-tts/NOTICE)

Bản iOS chuyển model sang INT8 khi build. App mang theo thông báo giấy phép của ZeroTTS, MOSS, và bộ căn từ Sherpa-ONNX dùng Apache 2.0. [Sherpa-ONNX](https://github.com/k2-fsa/sherpa-onnx) · [Bộ căn thời gian tiếng Việt](../src-tauri/zero-tts/vi-align-NOTICE.txt)

Folio dùng bộ nhận dạng tiếng Việt Zipformer của sherpa-onnx để đối chiếu từ trong âm thanh và văn bản. Mô hình nhận dạng và sherpa-onnx dùng giấy phép Apache-2.0. [Thông báo giấy phép nhận dạng tiếng Việt](../src-tauri/zero-tts/vi-align-NOTICE.txt)

## VieNeu-TTS trên Windows và NixOS

SDK VieNeu 3.8.7 và mô hình v3 Turbo, v3 Nano của Phạm Nguyễn Ngọc Bảo dùng Apache-2.0. Folio lấy giọng dựng sẵn từ SDK, tải trọng số theo revision đã ghim và lưu LICENSE, NOTICE cùng gói. Turbo dùng bộ giải mã MOSS Audio Tokenizer Nano của OpenMOSS. [SDK VieNeu](https://pypi.org/project/vieneu/3.8.7/) · [Mô hình Turbo](https://huggingface.co/pnnbao-ump/VieNeu-TTS-v3-Turbo) · [Mô hình Nano](https://huggingface.co/pnnbao-ump/VieNeu-TTS-v3-Nano) · [MOSS ONNX](https://huggingface.co/OpenMOSS-Team/MOSS-Audio-Tokenizer-Nano-ONNX)
