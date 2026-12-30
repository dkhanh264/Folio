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
    let (whole, fraction) = if let Some((whole, fraction)) = value.rsplit_once(',')
        && !fraction.contains('.')
    {
        (whole, Some(fraction))
    } else if value.contains(',')
        && let Some((whole, fraction)) = value.rsplit_once('.')
    {
        (whole, Some(fraction))
    } else if let Some((whole, fraction)) = value.split_once('.')
        && !value.split('.').skip(1).all(|group| group.len() == 3)
    {
        (whole, Some(fraction))
    } else {
        (value, None)
    };
    let mut spoken = integer(&whole.replace(['.', ',', '\u{00a0}', '\u{2009}', '\u{202f}'], ""));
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
    LazyLock::new(|| Regex::new(r"\b([0-9]{1,2})([/.-])([0-9]{1,2})([/.-])([0-9]{4})\b").unwrap());
static ISO_DATES: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\b([0-9]{4})-([0-9]{2})-([0-9]{2})\b").unwrap());
static SHORT_DATES: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(ngày|hôm)\s+([0-9]{1,2})/([0-9]{1,2})\b(?:/([0-9]+))?").unwrap()
});
static CLOCK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b([01]?[0-9]|2[0-3])[:h]([0-5][0-9])(?::([0-5][0-9]))?\b").unwrap()
});
static YEAR: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\b(năm)\s+(20[0-9]{2})\b").unwrap());
static CHAPTERS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(chương|phần|tập|quyển|thế kỷ|mục)\s+([IVXLCDM]{1,12})\b").unwrap()
});
static ABBREVIATIONS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"\b(?:",
        r"(?i:n\.\s*x\.\s*b|nxb)\b\.?",
        r"|(?i:tp\.?\s*hcm|đhqg|thpt|thcs|ubnd|hđnd|tnhh|đh|hcm)\b",
        r"|(?i:(?:pgs|gs)\.\s*ts|pgs|gs|ths|ts|bs|tp)\.",
        r"|(?:PGS|GS|ThS|TS|BS|TP)\b)",
    ))
    .unwrap()
});

fn expand_abbreviations(text: &str) -> std::borrow::Cow<'_, str> {
    ABBREVIATIONS.replace_all(text, |c: &Captures<'_>| {
        let token = c.get(0).unwrap();
        let key: String = token
            .as_str()
            .to_lowercase()
            .chars()
            .filter(|ch| *ch != '.' && !ch.is_whitespace())
            .collect();
        let phrase = match key.as_str() {
            "nxb" => "nhà xuất bản",
            "pgsts" => "phó giáo sư tiến sĩ",
            "gsts" => "giáo sư tiến sĩ",
            "pgs" => "phó giáo sư",
            "gs" => "giáo sư",
            "ths" => "thạc sĩ",
            "ts" => "tiến sĩ",
            "bs" => "bác sĩ",
            "tp" => "thành phố",
            "tphcm" => "thành phố Hồ Chí Minh",
            "hcm" => "Hồ Chí Minh",
            "đh" => "đại học",
            "đhqg" => "đại học quốc gia",
            "thpt" => "trung học phổ thông",
            "thcs" => "trung học cơ sở",
            "ubnd" => "ủy ban nhân dân",
            "hđnd" => "hội đồng nhân dân",
            "tnhh" => "trách nhiệm hữu hạn",
            _ => return token.as_str().to_owned(),
        };
        let mut spoken = protect(phrase.into());
        // A period can be the only separator in "TS.Nguyễn" or "TP.Huế".
        if token.as_str().ends_with('.') {
            let rest = &text[token.end()..];
            if rest.starts_with(char::is_alphanumeric) {
                spoken.push(' ');
            } else if !rest.trim_start().starts_with(char::is_alphanumeric) {
                spoken.push('.');
            }
        }
        spoken
    })
}
static NUMERIC_RANGE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b([0-9]+(?:[.,][0-9]+)*)[ \t]*[-–—][ \t]*([0-9]+(?:[.,][0-9]+)*)\b").unwrap()
});
static NUMBERS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)([-−])?\b([0-9]{1,3}(?:,[0-9]{3})+\.[0-9]+|[0-9]{1,3}(?:[.\x{a0}\x{2009}\x{202f}][0-9]{3})+(?:,[0-9]+)?|[0-9]+(?:[.,][0-9]+)?)(?:[ \t\x{a0}\x{202f}]*(%|₫|m²|m³|(?:phần trăm|đồng|vnđ|vnd|usd|km|cm|mm|kg|mg|ml|°c|m|g|l|đ)\b))?").unwrap()
});

pub(super) const SPOKEN_SPACE: char = '\u{202f}';

// Keep expanded numbers and abbreviations together during sentence recovery.
fn protect(text: String) -> String {
    text.replace(' ', "\u{202f}")
}

fn spoken_year(year: &str) -> String {
    match year.parse::<u32>() {
        Ok(number @ 2001..=2099) => {
            format!("hai nghìn {}", integer(&(number - 2000).to_string()))
        }
        _ => integer(year),
    }
}

fn calendar_date(day: &str, month: &str, year: Option<&str>) -> Option<String> {
    let day_number: u8 = day.parse().ok()?;
    let month_number: u8 = month.parse().ok()?;
    let year_number = year.and_then(|value| value.parse::<u32>().ok());
    let max_day = match month_number {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if year_number.is_none_or(|y| y % 4 == 0 && (y % 100 != 0 || y % 400 == 0)) => 29,
        2 => 28,
        _ => return None,
    };
    if day_number == 0 || day_number > max_day {
        return None;
    }
    let mut date = protect(format!("{} tháng {}", integer(day), integer(month)));
    if let Some(year) = year {
        date.push_str(", ");
        date.push_str(&protect(format!("năm {}", spoken_year(year))));
    }
    Some(date)
}

pub(super) fn vietnamese(text: &str) -> String {
    let text: String = text.nfc().filter(|&character| character != '\0').collect();
    let text = expand_abbreviations(&text);
    let text = CHAPTERS.replace_all(&text, |c: &Captures<'_>| {
        roman(&c[2]).map_or_else(
            || c[0].to_owned(),
            |value| protect(format!("{} {}", &c[1], integer(&value.to_string()))),
        )
    });
    if !text.bytes().any(|byte| byte.is_ascii_digit()) {
        return text.into_owned();
    }
    let text = ISO_DATES.replace_all(&text, |c: &Captures<'_>| {
        calendar_date(&c[3], &c[2], Some(&c[1])).unwrap_or_else(|| c[0].to_owned())
    });
    let text = DATES.replace_all(&text, |c: &Captures<'_>| {
        if c[2] == c[4]
            && let Some(date) = calendar_date(&c[1], &c[3], Some(&c[5]))
        {
            return date;
        }
        c[0].to_owned()
    });
    let text = SHORT_DATES.replace_all(&text, |c: &Captures<'_>| {
        if c.get(4).is_none()
            && let Some(date) = calendar_date(&c[2], &c[3], None)
        {
            return format!("{} {date}", &c[1]);
        }
        c[0].to_owned()
    });
    let text = CLOCK.replace_all(&text, |c: &Captures<'_>| {
        let mut clock = format!("{} giờ {} phút", integer(&c[1]), integer(&c[2]));
        if let Some(second) = c.get(3) {
            clock.push_str(&format!(" {} giây", integer(second.as_str())));
        }
        protect(clock)
    });
    let text = NUMERIC_RANGE.replace_all(&text, "$1 đến $2");
    let text = YEAR.replace_all(&text, |c: &Captures<'_>| {
        protect(format!("{} {}", &c[1], spoken_year(&c[2])))
    });
    NUMBERS
        .replace_all(&text, |c: &Captures<'_>| {
            let sign = if c.get(1).is_some() { "âm " } else { "" };
            let unit = c
                .get(3)
                .map_or("", |unit| match unit.as_str().to_lowercase().as_str() {
                    "%" | "phần trăm" => " phần trăm",
                    "₫" | "đ" | "đồng" | "vnđ" | "vnd" => " đồng",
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
            protect(format!("{sign}{}{unit}", number(&c[2])))
        })
        .into_owned()
}

#[cfg(test)]
mod tests {
    fn vietnamese(text: &str) -> String {
        super::vietnamese(text).replace(super::SPOKEN_SPACE, " ")
    }

    #[test]
    fn reads_vietnamese_number_inflections() {
        assert_eq!(
            vietnamese("21, 15, 105 và 24"),
            "hai mươi mốt, mười lăm, một trăm linh năm và hai mươi tư"
        );
        assert_eq!(
            vietnamese("Năm 2026; -2,05 kg"),
            "Năm hai nghìn hai mươi sáu; âm hai phẩy không năm ki lô gam"
        );
    }

    #[test]
    fn reads_dates_prices_and_percentages() {
        assert_eq!(
            vietnamese("Ngày 15/03/2026, giá 50.000đ, giảm 20%."),
            "Ngày mười lăm tháng ba, năm hai nghìn hai mươi sáu, giá năm mươi nghìn đồng, giảm hai mươi phần trăm."
        );
        assert_eq!(vietnamese("3 m² và 5 km"), "ba mét vuông và năm ki lô mét");
    }

    #[test]
    fn reads_iso_dates_short_dates_and_clock_times() {
        assert_eq!(
            vietnamese("Hẹn ngày 2026-03-15 lúc 07:05:09, rồi ngày 2/9."),
            "Hẹn ngày mười lăm tháng ba, năm hai nghìn hai mươi sáu lúc bảy giờ năm phút chín giây, rồi ngày hai tháng chín."
        );
        assert_eq!(
            vietnamese("Hẹn ngày 15.03.2026 lúc 7h05."),
            "Hẹn ngày mười lăm tháng ba, năm hai nghìn hai mươi sáu lúc bảy giờ năm phút."
        );
    }

    #[test]
    fn reads_grouped_amounts_decimals_and_ranges_without_changing_values() {
        assert_eq!(
            vietnamese("1\u{202f}250\u{202f}000 đồng, 1.250,50 USD, 1,250.50 USD, từ 5–7 km."),
            "một triệu hai trăm năm mươi nghìn đồng, một nghìn hai trăm năm mươi phẩy năm không đô la Mỹ, một nghìn hai trăm năm mươi phẩy năm không đô la Mỹ, từ năm đến bảy ki lô mét."
        );
    }

    #[test]
    fn expands_titles_only_in_supported_contexts() {
        assert_eq!(
            vietnamese("Chương XIV. PGS. TS. An ở TP. Huế."),
            "Chương mười bốn. phó giáo sư tiến sĩ An ở thành phố Huế."
        );
        assert_eq!(vietnamese("Chương IIX và mã IV"), "Chương IIX và mã IV");
    }

    #[test]
    fn reads_publishing_credits_and_keeps_expansions_intact() {
        assert_eq!(
            vietnamese("NXB Kim Đồng, Nxb Trẻ và N.X.B Giáo dục."),
            "nhà xuất bản Kim Đồng, nhà xuất bản Trẻ và nhà xuất bản Giáo dục."
        );
        assert_eq!(super::vietnamese("NXB"), "nhà\u{202f}xuất\u{202f}bản");
        assert_eq!(
            vietnamese("N. X. B. Trẻ, NXB. Kim Đồng."),
            "nhà xuất bản Trẻ, nhà xuất bản Kim Đồng."
        );
        assert_eq!(vietnamese("Gửi tới NXB."), "Gửi tới nhà xuất bản.");
        assert_eq!(
            vietnamese("ANXB, NXB2, NXBook và ts"),
            "ANXB, NXB2, NXBook và ts"
        );
        assert_eq!(
            vietnamese("PGS.TS.Nguyễn An, ĐHQG TP. HCM, năm 2024."),
            "phó giáo sư tiến sĩ Nguyễn An, đại học quốc gia thành phố Hồ Chí Minh, năm hai nghìn hai mươi tư."
        );
        assert_eq!(
            vietnamese("TP.Huế và TPHCM"),
            "thành phố Huế và thành phố Hồ Chí Minh"
        );
    }
}
