use regex::{Captures, Regex};
use std::sync::LazyLock;
use unicode_normalization::UnicodeNormalization;

const DIGITS: [&str; 10] = [
    "không", "một", "hai", "ba", "bốn", "năm", "sáu", "bảy", "tám", "chín",
];
const SCALES: [&str; 7] = ["", "nghìn", "triệu", "tỷ", "nghìn tỷ", "triệu tỷ", "tỷ tỷ"];

fn digit_words(number: &str) -> String {
    number
        .bytes()
        .map(|digit| DIGITS[usize::from(digit - b'0')])
        .collect::<Vec<_>>()
        .join(" ")
}

fn integer(number: &str) -> String {
    let Ok(value) = number.parse::<u64>() else {
        return digit_words(number);
    };
    if value == 0 {
        return DIGITS[0].into();
    }
    let mut remaining = value;
    let mut groups = Vec::new();
    for scale in SCALES {
        let group = remaining % 1000;
        remaining /= 1000;
        if group != 0 {
            let hundreds = (group / 100) as usize;
            let tens = (group / 10 % 10) as usize;
            let ones = (group % 10) as usize;
            let mut words = Vec::new();
            if hundreds != 0 || remaining != 0 {
                words.extend([DIGITS[hundreds], "trăm"]);
            }
            match tens {
                0 if ones != 0 && (hundreds != 0 || remaining != 0) => words.push("linh"),
                0 => {}
                1 => words.push("mười"),
                _ => words.extend([DIGITS[tens], "mươi"]),
            }
            match (ones, tens) {
                (0, _) => {}
                (1, 2..) => words.push("mốt"),
                (4, 2..) => words.push("tư"),
                (5, 1..) => words.push("lăm"),
                _ => words.push(DIGITS[ones]),
            }
            if !scale.is_empty() {
                words.push(scale);
            }
            groups.push(words.join(" "));
        }
        if remaining == 0 {
            break;
        }
    }
    groups.into_iter().rev().collect::<Vec<_>>().join(" ")
}

fn number(value: &str) -> String {
    let (whole, fraction) = if let Some(parts) = value.split_once(',') {
        (parts.0, Some(parts.1))
    } else if let Some((whole, fraction)) = value.split_once('.')
        && !value.split('.').skip(1).all(|group| group.len() == 3)
    {
        (whole, Some(fraction))
    } else {
        (value, None)
    };
    let mut spoken = integer(&whole.replace('.', ""));
    if let Some(fraction) = fraction {
        spoken.push_str(" phẩy ");
        spoken.push_str(&digit_words(&fraction.replace(['.', ','], "")));
    }
    spoken
}

const ROMAN: [(u32, &str); 13] = [
    (1000, "M"),
    (900, "CM"),
    (500, "D"),
    (400, "CD"),
    (100, "C"),
    (90, "XC"),
    (50, "L"),
    (40, "XL"),
    (10, "X"),
    (9, "IX"),
    (5, "V"),
    (4, "IV"),
    (1, "I"),
];

fn roman(value: &str) -> Option<u32> {
    let upper = value.to_ascii_uppercase();
    let mut rest = upper.as_str();
    let mut total = 0;
    for (value, token) in ROMAN {
        while let Some(next) = rest.strip_prefix(token) {
            total += value;
            rest = next;
        }
    }
    if !rest.is_empty() || total == 0 || total > 3999 {
        return None;
    }
    let mut remain = total;
    let mut canonical = String::new();
    for (value, token) in ROMAN {
        while remain >= value {
            canonical.push_str(token);
            remain -= value;
        }
    }
    (canonical == upper).then_some(total)
}

static DATES: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\b([0-9]{1,2})[/.-]([0-9]{1,2})[/.-]([0-9]{4})\b").unwrap());
static CHAPTERS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(chương|phần|tập|quyển|thế kỷ|mục)\s+([IVXLCDM]{1,12})\b").unwrap()
});
static ABBREVIATIONS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\b(pgs\.\s*ts|gs\.\s*ts|pgs|ths|ts|bs|tp)\.").unwrap());
static NUMBERS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)([-−])?\b([0-9]+(?:[.,][0-9]+)*)(?:[ \t]*(%|₫|m²|m³|(?:vnđ|vnd|usd|km|cm|mm|kg|mg|ml|°c|m|g|l|đ)\b))?").unwrap()
});

pub fn vietnamese(text: &str) -> String {
    let text: String = text.nfc().filter(|&character| character != '\0').collect();
    let text = DATES.replace_all(&text, |c: &Captures<'_>| {
        let day: u8 = c[1].parse().unwrap_or_default();
        let month: u8 = c[2].parse().unwrap_or_default();
        if (1..=31).contains(&day) && (1..=12).contains(&month) {
            format!(
                "{} tháng {} năm {}",
                integer(&c[1]),
                integer(&c[2]),
                integer(&c[3])
            )
        } else {
            c[0].to_owned()
        }
    });
    let text = CHAPTERS.replace_all(&text, |c: &Captures<'_>| {
        roman(&c[2]).map_or_else(
            || c[0].to_owned(),
            |value| format!("{} {}", &c[1], integer(&value.to_string())),
        )
    });
    let text = ABBREVIATIONS.replace_all(&text, |c: &Captures<'_>| {
        let name: String = c[1].to_lowercase().split_whitespace().collect();
        match name.as_str() {
            "pgs.ts" => "phó giáo sư tiến sĩ",
            "gs.ts" => "giáo sư tiến sĩ",
            "pgs" => "phó giáo sư",
            "ths" => "thạc sĩ",
            "ts" => "tiến sĩ",
            "bs" => "bác sĩ",
            _ => "thành phố",
        }
    });
    NUMBERS
        .replace_all(&text, |c: &Captures<'_>| {
            let sign = if c.get(1).is_some() { "âm " } else { "" };
            let unit = c
                .get(3)
                .map_or("", |unit| match unit.as_str().to_lowercase().as_str() {
                    "%" => " phần trăm",
                    "₫" | "đ" | "vnđ" | "vnd" => " đồng",
                    "usd" => " đô la Mỹ",
                    "km" => " ki lô mét",
                    "cm" => " xen ti mét",
                    "mm" => " mi li mét",
                    "m²" => " mét vuông",
                    "m³" => " mét khối",
                    "m" => " mét",
                    "kg" => " ki lô gam",
                    "mg" => " mi li gam",
                    "g" => " gam",
                    "ml" => " mi li lít",
                    "l" => " lít",
                    "°c" => " độ xê",
                    _ => "",
                });
            format!("{sign}{}{unit}", number(&c[2]))
        })
        .into_owned()
}

#[cfg(test)]
mod tests {
    use super::vietnamese;

    #[test]
    fn reads_vietnamese_number_inflections() {
        assert_eq!(
            vietnamese("21, 15, 105 và 24"),
            "hai mươi mốt, mười lăm, một trăm linh năm và hai mươi tư"
        );
        assert_eq!(
            vietnamese("Năm 2026; -2,05 kg"),
            "Năm hai nghìn không trăm hai mươi sáu; âm hai phẩy không năm ki lô gam"
        );
    }

    #[test]
    fn reads_dates_prices_and_percentages() {
        assert_eq!(
            vietnamese("Ngày 15/03/2026, giá 50.000đ, giảm 20%."),
            "Ngày mười lăm tháng ba năm hai nghìn không trăm hai mươi sáu, giá năm mươi nghìn đồng, giảm hai mươi phần trăm."
        );
        assert_eq!(vietnamese("3 m² và 5 km"), "ba mét vuông và năm ki lô mét");
    }

    #[test]
    fn expands_titles_only_in_supported_contexts() {
        assert_eq!(
            vietnamese("Chương XIV. PGS. TS. An ở TP. Huế."),
            "Chương mười bốn. phó giáo sư tiến sĩ An ở thành phố Huế."
        );
        assert_eq!(vietnamese("Chương IIX và mã IV"), "Chương IIX và mã IV");
    }
}
