use crate::model::{SpeechVoice, VieNeuModel};

impl VieNeuModel {
    pub const ALL: [Self; 2] = [Self::Turbo, Self::Nano];

    pub fn mode(self) -> &'static str {
        match self {
            Self::Turbo => "v3turbo",
            Self::Nano => "v3nano",
        }
    }

    pub fn from_voice_id(id: &str) -> Option<(Self, &'static str)> {
        let (mode, preset) = id.strip_prefix("vieneu:")?.split_once(':')?;
        let model = Self::ALL.into_iter().find(|model| model.mode() == mode)?;
        let preset = model
            .presets()
            .iter()
            .copied()
            .find(|name| *name == preset)?;
        Some((model, preset))
    }

    pub fn describe(self, preset: &str) -> SpeechVoice {
        SpeechVoice {
            id: format!("vieneu:{}:{preset}", self.mode()),
            name: if self == Self::Nano && Self::Turbo.presets().contains(&preset) {
                format!("{preset} 2")
            } else {
                preset.to_owned()
            },
            language: "vi-VN".into(),
        }
    }

    // Preset keys from the pinned SDK, with each model's default first.
    pub fn presets(self) -> &'static [&'static str] {
        match self {
            Self::Turbo => &[
                "Hải Đăng",
                "Adam",
                "Adam bựa",
                "Kim Thanh",
                "Mai Anh",
                "Minh Triết",
                "Minh Đức",
                "Mỹ Duyên",
                "Ngọc Huyền",
                "Ngọc Linh",
                "Ngọc Trân",
                "Phạm Tuyên",
                "Quang Sơn",
                "Quốc Tuấn",
                "Quỳnh Anh",
                "Thanh Bình",
                "Thiền Tâm Đức",
                "Thiện Minh",
                "Thái Sơn",
                "Thùy Dung",
                "Thục Đoan",
                "Trúc Ly",
                "Xuân Vĩnh",
                "Đoan Trang",
                "Đức Trí",
            ],
            Self::Nano => &[
                "Minh Quân",
                "Adam",
                "Anh Khôi",
                "Hữu Quân",
                "Mai Anh",
                "Mạnh Dũng",
                "Mỹ Duyên",
                "Trúc Ly",
                "Xuân Tiên",
                "Ái Hân",
                "Đức Trí",
            ],
        }
    }
}
