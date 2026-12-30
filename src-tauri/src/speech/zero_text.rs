use super::text_norm::{SPOKEN_SPACE, vietnamese};

pub const PRESETS: [(&str, &str); 8] = [
    ("baotrang", "Bảo Trang"),
    ("maichi", "Mai Chi"),
    ("giahuy", "Gia Huy"),
    ("hamy", "Hà My"),
    ("huuduc", "Hữu Đức"),
    ("kimoanh", "Kim Oanh"),
    ("quangminh", "Quang Minh"),
    ("tiendat", "Tiến Đạt"),
];

pub fn normalized_sentence(text: &str) -> String {
    // A leading dash marks a change of speaker. Leave minus signs and
    // sentence-internal dashes to the number and punctuation rules.
    let text = text.trim_start();
    let text = text
        .strip_prefix(['—', '–', '-'])
        .filter(|rest| rest.starts_with(char::is_whitespace))
        .unwrap_or(text);
    vietnamese(text)
        .replace(['“', '”', '„', '«', '»', '"'], "")
        .replace('…', "...")
        .replace(['–', '—'], " — ")
        .split(|ch: char| ch.is_whitespace() && ch != SPOKEN_SPACE)
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_expressive_punctuation_without_speaking_dialogue_markers() {
        assert_eq!(normalized_sentence("— “Thật sao?!”"), "Thật sao?!");
        assert_eq!(normalized_sentence("– Mẹ ơi…"), "Mẹ ơi...");
        assert_eq!(
            normalized_sentence("-2°C").replace(SPOKEN_SPACE, " "),
            "âm hai độ xê"
        );
    }

    #[test]
    fn normalizes_numbers_without_splitting_the_sentence() {
        let text = "Ngày 29/02/2024, hẹn lúc 07:45, giá 328.500 đồng, giảm 12,5%.";
        assert_eq!(
            normalized_sentence(text).replace(SPOKEN_SPACE, " "),
            "Ngày hai mươi chín tháng hai, năm hai nghìn hai mươi tư, hẹn lúc bảy giờ bốn mươi lăm phút, giá ba trăm hai mươi tám nghìn năm trăm đồng, giảm mười hai phẩy năm phần trăm."
        );
    }
}
