use super::Result;
use regex::Regex;
use std::{
    io::{Read, Seek},
    sync::LazyLock,
};
use zip::ZipArchive;

const QUERIES: usize = 10;
const CHANNELS: usize = 768;
const MAX_HEADER: usize = 4 * 1024;

#[cfg(any(target_os = "ios", target_os = "android", test))]
pub(in crate::speech) fn stage_voice(
    path: &std::path::Path,
    folder: &std::path::Path,
) -> Result<()> {
    use std::{
        fs,
        io::{Cursor, Write},
    };
    let file = fs::File::open(path)?;
    if file.metadata()?.len() > 64 * 1024 * 1024 {
        return Err("Expected a ZeroWeight Audio ZIP up to 64 MiB".into());
    }
    let mut zip = ZipArchive::new(file)?;
    if zip.len() > 64 {
        return Err("ZeroTTS voice archive has too many entries".into());
    }
    let names = zip
        .file_names()
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let voices: Vec<_> = names
        .iter()
        .filter(|name| {
            !name.starts_with("__MACOSX/") && name.rsplit('/').next() == Some("voice.npz")
        })
        .collect();
    let [voice] = voices.as_slice() else {
        return Err("Expected one voice.npz in the ZeroWeight Audio ZIP".into());
    };
    let prefix = match voice.rsplit_once('/') {
        None => "",
        Some((prefix, _))
            if !prefix.is_empty()
                && prefix != "."
                && prefix != ".."
                && !prefix.contains(['/', '\\', ':']) =>
        {
            prefix
        }
        _ => return Err("Invalid ZeroTTS voice ZIP layout".into()),
    };
    let meta_path = if prefix.is_empty() {
        "meta.json".into()
    } else {
        format!("{prefix}/meta.json")
    };
    let metadata_count = names.iter().filter(|name| **name == meta_path).count();
    let fallback = if prefix.is_empty() {
        path.file_stem()
            .and_then(|name| name.to_str())
            .unwrap_or("ZeroTTS")
    } else {
        prefix
    };
    let fallback = fallback.to_owned();
    let voice_path = voice.to_string();
    let metadata: serde_json::Value = match metadata_count {
        0 => serde_json::json!({}),
        1 => serde_json::from_slice(&member(&mut zip, &meta_path, 16 * 1024)?)?,
        _ => return Err("Duplicate ZeroTTS voice metadata".into()),
    };
    if !metadata.is_object() {
        return Err("Invalid ZeroTTS voice metadata".into());
    }
    let voice = packed_embedding(Cursor::new(member(&mut zip, &voice_path, 1024 * 1024)?))?;
    let clean = |text: &str, max: usize| -> String {
        text.chars()
            .filter(|ch| !ch.is_control())
            .collect::<String>()
            .trim()
            .chars()
            .take(max)
            .collect()
    };
    let name = clean(metadata["display_name"].as_str().unwrap_or(&fallback), 80);
    let language = clean(metadata["language"].as_str().unwrap_or("vi-VN"), 35);
    let mut array = fs::File::create(folder.join("voice.npy"))?;
    let header = format!(
        "{:<117}\n",
        "{'descr': '<f4', 'fortran_order': False, 'shape': (1, 10, 768), }"
    );
    array.write_all(b"\x93NUMPY\x01\x00")?;
    array.write_all(&118_u16.to_le_bytes())?;
    array.write_all(header.as_bytes())?;
    for value in voice {
        array.write_all(&value.to_le_bytes())?;
    }
    fs::write(
        folder.join("meta.json"),
        serde_json::to_vec(&serde_json::json!({
            "name": if name.is_empty() { "ZeroTTS" } else { &name },
            "language": if language.is_empty() { "vi-VN" } else { &language },
        }))?,
    )?;
    Ok(())
}

pub(super) fn packed_embedding(data: impl Read + Seek) -> Result<Vec<f32>> {
    let mut archive = ZipArchive::new(data)?;
    if archive.len() != 2 {
        return Err("Invalid ZeroTTS voice archive".into());
    }
    let count = member(&mut archive, "n_voice_queries.npy", MAX_HEADER + 8)?;
    let (count, _) = npy(&count, "<i8", &[], 8)?;
    if i64::from_le_bytes(count.try_into()?) as usize != QUERIES {
        return Err("Invalid ZeroTTS voice query count".into());
    }
    let data = member(
        &mut archive,
        "voice_emb.npy",
        MAX_HEADER + QUERIES * CHANNELS * 4,
    )?;
    embedding(&data, true)
}

pub(super) fn embedding(bytes: &[u8], nonzero: bool) -> Result<Vec<f32>> {
    let (payload, fortran) = npy(
        bytes,
        "<f4",
        &[1, QUERIES, CHANNELS],
        QUERIES * CHANNELS * 4,
    )?;
    let array: Vec<_> = payload
        .chunks_exact(4)
        .map(|chunk| f32::from_le_bytes(chunk.try_into().expect("4-byte array element")))
        .collect();
    if array.iter().any(|value| !value.is_finite())
        || (nonzero && array.iter().all(|&value| value == 0.0))
    {
        return Err("Invalid floating-point values in ZeroTTS voice".into());
    }
    if fortran {
        return Ok((0..QUERIES)
            .flat_map(|query| {
                let array = &array;
                (0..CHANNELS).map(move |channel| array[channel * QUERIES + query])
            })
            .collect());
    }
    Ok(array)
}

pub(super) fn member<R: Read + Seek>(
    zip: &mut ZipArchive<R>,
    name: &str,
    limit: usize,
) -> Result<Vec<u8>> {
    let entry = zip.by_name(name)?;
    if entry.size() > limit as u64 || !entry.is_file() {
        return Err("Invalid ZeroTTS voice archive entry".into());
    }
    let mut contents = Vec::with_capacity(entry.size() as usize);
    entry.take(limit as u64 + 1).read_to_end(&mut contents)?;
    if contents.len() > limit {
        return Err("ZeroTTS voice exceeds the size limit".into());
    }
    Ok(contents)
}

fn npy<'a>(bytes: &'a [u8], dtype: &str, dims: &[usize], len: usize) -> Result<(&'a [u8], bool)> {
    static HEADER: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^\{'descr': '([^']+)', 'fortran_order': (False|True), 'shape': \(([0-9, ]*)\), \}\s*$")
            .expect("NumPy array header regex")
    });
    if bytes.get(..6) != Some(b"\x93NUMPY") {
        return Err("Invalid NumPy voice array".into());
    }
    let (start, header_len) = match bytes.get(6..8) {
        Some([1, 0]) if bytes.len() >= 10 => (
            10,
            usize::from(u16::from_le_bytes(bytes[8..10].try_into()?)),
        ),
        Some([2, 0]) if bytes.len() >= 12 => {
            (12, u32::from_le_bytes(bytes[8..12].try_into()?) as usize)
        }
        _ => return Err("Unsupported NumPy voice array version".into()),
    };
    if header_len > MAX_HEADER || bytes.len() != start + header_len + len {
        return Err("Invalid NumPy voice array length".into());
    }
    let header = std::str::from_utf8(&bytes[start..start + header_len])?;
    let fields = HEADER
        .captures(header)
        .ok_or("Invalid NumPy voice array header")?;
    let shape = fields[3]
        .split(',')
        .map(str::trim)
        .filter(|dim| !dim.is_empty())
        .map(str::parse)
        .collect::<std::result::Result<Vec<usize>, _>>()?;
    if &fields[1] != dtype || shape != dims {
        return Err("Incompatible NumPy voice array".into());
    }
    Ok((&bytes[start + header_len..], &fields[2] == "True"))
}
