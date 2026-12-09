use super::text_norm::{SPOKEN_SPACE, vietnamese};

pub const PRESETS: [(&str, &str); 8] = [
    ("maichi", "Mai Chi"),
    ("baotrang", "Bảo Trang"),
    ("giahuy", "Gia Huy"),
    ("hamy", "Hà My"),
    ("huuduc", "Hữu Đức"),
    ("kimoanh", "Kim Oanh"),
    ("quangminh", "Quang Minh"),
    ("tiendat", "Tiến Đạt"),
];

pub fn normalized_sentence(text: &str) -> String {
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
    fn normalizes_numbers_without_splitting_the_sentence() {
        let text = "Ngày 29/02/2024, hẹn lúc 07:45, giá 328.500 đồng, giảm 12,5%.";
        assert_eq!(
            normalized_sentence(text).replace(SPOKEN_SPACE, " "),
            "Ngày hai mươi chín tháng hai, năm hai nghìn hai mươi tư, hẹn lúc bảy giờ bốn mươi lăm phút, giá ba trăm hai mươi tám nghìn năm trăm đồng, giảm mười hai phẩy năm phần trăm."
        );
    }
}
