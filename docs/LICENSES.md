# Giấy phép thành phần

Folio M2 đóng gói foliate-js theo giấy phép MIT và các font Literata, Noto Serif, Inter, Be Vietnam Pro theo SIL OFL 1.1. Bản cài mang theo các văn bản giấy phép đã ghim. [Nguồn foliate-js](../vendor/foliate-js/UPSTREAM.md) · [Văn bản giấy phép](../public/licenses/)

## Giọng Piper dự kiến

Kích thước dưới đây tính theo byte của ONNX gốc. Model card ghi nguồn và điều khoản dữ liệu huấn luyện. Kiểm tra giấy phép phân phối trọng số, mô hình nền và bản archive của sherpa-onnx trước khi đưa voice pack vào bộ cài. [Danh mục Piper](https://huggingface.co/rhasspy/piper-voices/blob/main/voices.json) · [Các model VITS trong sherpa-onnx](https://k2-fsa.github.io/sherpa/onnx/tts/pretrained_models/vits.html)

| Giọng                      | ONNX (byte) | Thông tin từ model card                                                                                                                                                                                                                                                                     |
| -------------------------- | ----------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vi_VN-vais1000-medium`    |  63.221.984 | VAIS-1000 ghi CC BY 4.0. Model fine-tune từ Hi-Fi TTS speaker 92. [Model card](https://huggingface.co/rhasspy/piper-voices/blob/main/vi/vi_VN/vais1000/medium/MODEL_CARD)                                                                                                                   |
| `vi_VN-25hours_single-low` |  63.104.526 | Card ghi giấy phép dữ liệu InfoRe Technology 1 chưa rõ. Model fine-tune từ Ryan low. [Model card](https://huggingface.co/rhasspy/piper-voices/blob/main/vi/vi_VN/25hours_single/low/MODEL_CARD)                                                                                             |
| `en_US-lessac-medium`      |  63.201.294 | Card dẫn tới điều khoản riêng của Lessac Blizzard 2013. [Model card](https://huggingface.co/rhasspy/piper-voices/blob/main/en/en_US/lessac/medium/MODEL_CARD)                                                                                                                               |
| `en_US-amy-medium`         |  63.221.984 | Card dẫn tới Mimic 3 Voices, kho có giấy phép CC BY-SA 4.0, và ghi fine-tune từ Hi-Fi TTS speaker 92. [Model card](https://huggingface.co/rhasspy/piper-voices/blob/main/en/en_US/amy/medium/MODEL_CARD) · [Mimic 3 Voices](https://github.com/MycroftAI/mimic3-voices/blob/master/LICENSE) |

Các voice pack Piper của sherpa-onnx dùng `tokens.txt` cùng `espeak-ng-data`. Upstream eSpeak NG công bố GPL v3 và các thông báo giấy phép riêng cho một số thành phần. Xác định phiên bản nguồn và kèm thông báo tương ứng cho bản dữ liệu đóng gói ở M5. [Hướng dẫn chuyển model Piper](https://github.com/k2-fsa/sherpa/blob/master/docs/source/onnx/tts/piper.rst) · [Giấy phép eSpeak NG](https://github.com/espeak-ng/espeak-ng/blob/master/COPYING)
