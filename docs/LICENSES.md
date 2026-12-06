# Giấy phép thành phần

Folio M2 đóng gói foliate-js theo giấy phép MIT và các font Literata, Noto Serif, Inter, Be Vietnam Pro theo SIL OFL 1.1. Bản cài mang theo các văn bản giấy phép đã ghim. [Nguồn foliate-js](../vendor/foliate-js/UPSTREAM.md) · [Văn bản giấy phép](../public/licenses/)

## Gói Piper tiếng Việt trên Windows

Bộ cài chứa Piper VAIS1000 tại commit `b9110752e0ab85cfcf6fc4606b9a08df4c5c1c25`. VAIS-1000 và nguồn Hi-Fi TTS của giọng nền công bố theo CC BY 4.0. Hi-Fi TTS ghi người đọc 92 là Cori Samuel. Folio thêm metadata ONNX và xuất bảng token cho từ điển của sherpa-onnx. [Model card tại commit đã ghim](https://huggingface.co/rhasspy/piper-voices/blob/b9110752e0ab85cfcf6fc4606b9a08df4c5c1c25/vi/vi_VN/vais1000/medium/MODEL_CARD) · [Hi-Fi TTS](https://www.openslr.org/109/) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

sherpa-onnx 2.0.3 dùng Apache-2.0. ONNX Runtime 1.28.2 dùng MIT kèm thông báo thành phần bên thứ ba. Gói cài chứa model card, thông báo nguồn, giấy phép sherpa-onnx và văn bản ONNX Runtime cạnh model. M5 dùng từ điển tiếng Việt và luật FST của sherpa-onnx. [sherpa-onnx 2.0.3](https://github.com/k2-fsa/sherpa-onnx/releases/tag/v2.0.3) · [Cấu hình Piper tiếng Việt bằng từ điển](https://k2-fsa.github.io/sherpa/onnx/tts/pretrained_models/vits.html)

## Các giọng Piper đã khảo sát

Kích thước dưới đây tính theo byte của ONNX gốc. Model card ghi nguồn và điều khoản dữ liệu huấn luyện. Kiểm tra giấy phép phân phối trọng số, mô hình nền và bản archive của sherpa-onnx trước khi đưa voice pack vào bộ cài. [Danh mục Piper](https://huggingface.co/rhasspy/piper-voices/blob/main/voices.json) · [Các model VITS trong sherpa-onnx](https://k2-fsa.github.io/sherpa/onnx/tts/pretrained_models/vits.html)

| Giọng                      | ONNX (byte) | Thông tin từ model card                                                                                                                                                                                                                                                                     |
| -------------------------- | ----------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vi_VN-vais1000-medium`    |  63.221.984 | VAIS-1000 ghi CC BY 4.0. Model fine-tune từ Hi-Fi TTS speaker 92. [Model card](https://huggingface.co/rhasspy/piper-voices/blob/main/vi/vi_VN/vais1000/medium/MODEL_CARD)                                                                                                                   |
| `vi_VN-25hours_single-low` |  63.104.526 | Card ghi giấy phép dữ liệu InfoRe Technology 1 chưa rõ. Model fine-tune từ Ryan low. [Model card](https://huggingface.co/rhasspy/piper-voices/blob/main/vi/vi_VN/25hours_single/low/MODEL_CARD)                                                                                             |
| `en_US-lessac-medium`      |  63.201.294 | Card dẫn tới điều khoản riêng của Lessac Blizzard 2013. [Model card](https://huggingface.co/rhasspy/piper-voices/blob/main/en/en_US/lessac/medium/MODEL_CARD)                                                                                                                               |
| `en_US-amy-medium`         |  63.221.984 | Card dẫn tới Mimic 3 Voices, kho có giấy phép CC BY-SA 4.0, và ghi fine-tune từ Hi-Fi TTS speaker 92. [Model card](https://huggingface.co/rhasspy/piper-voices/blob/main/en/en_US/amy/medium/MODEL_CARD) · [Mimic 3 Voices](https://github.com/MycroftAI/mimic3-voices/blob/master/LICENSE) |
