use crate::model::{ErrorCode, LibraryError, LibraryResult};
use percent_encoding::percent_decode_str;
use roxmltree::{Document, Node};
use std::io::{Read, Seek};
use zip::{ZipArchive, result::ZipError};

const XML_LIMIT: u64 = 8 * 1024 * 1024;
pub const COVER_LIMIT: u64 = 16 * 1024 * 1024;
const DUBLIN_CORE: &str = "http://purl.org/dc/elements/1.1/";

pub struct Cover {
    pub bytes: Vec<u8>,
    pub mime: &'static str,
}

impl Cover {
    pub fn from_bytes(bytes: Vec<u8>) -> LibraryResult<Self> {
        let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
            "image/png"
        } else if bytes.starts_with(b"\xff\xd8\xff") {
            "image/jpeg"
        } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
            "image/gif"
        } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
            "image/webp"
        } else if xml_text(&bytes)
            .ok()
            .and_then(|text| {
                Document::parse(&text).ok().map(|doc| {
                    doc.root_element()
                        .has_tag_name(("http://www.w3.org/2000/svg", "svg"))
                })
            })
            .unwrap_or(false)
        {
            "image/svg+xml"
        } else {
            return Err(LibraryError::new(
                ErrorCode::InvalidCover,
                "Unsupported image",
            ));
        };
        Ok(Self { bytes, mime })
    }
}

pub struct Metadata {
    pub title: Option<String>,
    pub author: String,
    pub language: String,
    pub cover: Option<Cover>,
}

fn invalid(reason: impl ToString) -> LibraryError {
    LibraryError::new(ErrorCode::InvalidEpub, reason.to_string())
}

fn entry<R: Read + Seek>(
    zip: &mut ZipArchive<R>,
    name: &str,
    limit: u64,
) -> LibraryResult<Option<Vec<u8>>> {
    let mut file = match zip.by_name(name) {
        Ok(file) => file,
        Err(ZipError::FileNotFound) => return Ok(None),
        Err(error) => return Err(invalid(error)),
    };
    if file.size() > limit {
        return Err(invalid(format!("Oversized EPUB entry: {name}")));
    }
    let mut content = Vec::new();
    (&mut file)
        .take(limit + 1)
        .read_to_end(&mut content)
        .map_err(invalid)?;
    if content.len() as u64 > limit {
        return Err(invalid(format!("Oversized EPUB entry: {name}")));
    }
    Ok(Some(content))
}

fn xml_text(bytes: &[u8]) -> LibraryResult<String> {
    if let Some(data) = bytes.strip_prefix(&[0xff, 0xfe]) {
        return utf16(data, u16::from_le_bytes);
    }
    if let Some(data) = bytes.strip_prefix(&[0xfe, 0xff]) {
        return utf16(data, u16::from_be_bytes);
    }
    std::str::from_utf8(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes))
        .map(str::to_owned)
        .map_err(invalid)
}

fn utf16(bytes: &[u8], decode: impl Fn([u8; 2]) -> u16) -> LibraryResult<String> {
    let (words, rest) = bytes.as_chunks::<2>();
    if !rest.is_empty() {
        return Err(invalid("Truncated UTF-16"));
    }
    String::from_utf16(&words.iter().copied().map(decode).collect::<Vec<_>>()).map_err(invalid)
}

fn archive_href(base: &str, href: &str) -> Option<String> {
    let path = href.split(['#', '?']).next()?;
    let decoded = percent_decode_str(path).decode_utf8().ok()?;
    if decoded.is_empty() || decoded.starts_with('/') || decoded.contains([':', '\\', '\0']) {
        return None;
    }

    let mut parts = base
        .rsplit_once('/')
        .map_or(Vec::new(), |(prefix, _)| prefix.split('/').collect());
    for part in decoded.split('/') {
        match part {
            ".." => {
                parts.pop()?;
            }
            "." | "" => {}
            part => parts.push(part),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

fn metadata_values<'a, 'input>(
    metadata: Node<'a, 'input>,
    tag: &'static str,
) -> impl Iterator<Item = String> + use<'a, 'input> {
    metadata
        .children()
        .filter(move |node| node.has_tag_name((DUBLIN_CORE, tag)))
        .filter_map(|node| node.text())
        .map(|text| text.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|text| !text.is_empty())
}

fn read_cover<R: Read + Seek>(zip: &mut ZipArchive<R>, path: &str) -> Option<Cover> {
    let bytes = entry(zip, path, COVER_LIMIT).ok().flatten()?;
    if let Ok(cover) = Cover::from_bytes(bytes.clone()) {
        return Some(cover);
    }
    let text = xml_text(&bytes).ok()?;
    let page = Document::parse(&text).ok()?;
    let href = page
        .descendants()
        .find_map(|node| match node.tag_name().name() {
            "img" => node.attribute("src"),
            "image" => node
                .attribute("href")
                .or_else(|| node.attribute(("http://www.w3.org/1999/xlink", "href"))),
            _ => None,
        })?;
    let image = entry(zip, &archive_href(path, href)?, COVER_LIMIT)
        .ok()
        .flatten()?;
    Cover::from_bytes(image).ok()
}

pub fn read<R: Read + Seek>(reader: R) -> LibraryResult<Metadata> {
    let mut zip = ZipArchive::new(reader).map_err(invalid)?;
    if let Some(kind) = entry(&mut zip, "mimetype", 256)?
        && kind != b"application/epub+zip"
    {
        return Err(invalid("Unexpected EPUB MIME type"));
    }

    if let Some(encryption) = entry(&mut zip, "META-INF/encryption.xml", XML_LIMIT)? {
        let text = xml_text(&encryption)?;
        let document = Document::parse(&text).map_err(invalid)?;
        if document
            .descendants()
            .filter(|node| node.has_tag_name("EncryptedData"))
            .any(|node| {
                !matches!(
                    node.children()
                        .find(|child| child.has_tag_name("EncryptionMethod"))
                        .and_then(|child| child.attribute("Algorithm")),
                    Some("http://www.idpf.org/2008/embedding" | "http://ns.adobe.com/pdf/enc#RC")
                )
            })
        {
            return Err(LibraryError::new(
                ErrorCode::ProtectedEpub,
                "EPUB encryption is unsupported",
            ));
        }
    }

    let container = entry(&mut zip, "META-INF/container.xml", XML_LIMIT)?
        .ok_or_else(|| invalid("Missing EPUB container"))?;
    let text = xml_text(&container)?;
    let container = Document::parse(&text).map_err(invalid)?;
    let rootfiles = container
        .descendants()
        .filter(|node| node.has_tag_name("rootfile"));
    let path = rootfiles
        .clone()
        .find(|node| node.attribute("media-type") == Some("application/oebps-package+xml"))
        .or_else(|| rootfiles.into_iter().next())
        .and_then(|node| node.attribute("full-path"))
        .and_then(|href| archive_href("", href))
        .ok_or_else(|| invalid("Missing EPUB package path"))?;
    let package =
        entry(&mut zip, &path, XML_LIMIT)?.ok_or_else(|| invalid("Missing EPUB package"))?;
    let text = xml_text(&package)?;
    let package = Document::parse(&text).map_err(invalid)?;
    let root = package.root_element();
    if !root.has_tag_name("package")
        || !root.children().any(|node| {
            node.has_tag_name("spine") && node.children().any(|item| item.has_tag_name("itemref"))
        })
    {
        return Err(invalid("Missing EPUB reading order"));
    }
    let metadata = root
        .children()
        .find(|node| node.has_tag_name("metadata"))
        .ok_or_else(|| invalid("Missing EPUB metadata"))?;
    let manifest = root
        .children()
        .find(|node| node.has_tag_name("manifest"))
        .ok_or_else(|| invalid("Missing EPUB manifest"))?;
    let legacy_cover = metadata
        .children()
        .find(|node| node.has_tag_name("meta") && node.attribute("name") == Some("cover"))
        .and_then(|node| node.attribute("content"));
    let guide = root
        .children()
        .find(|node| node.has_tag_name("guide"))
        .into_iter()
        .flat_map(|node| node.children())
        .find(|node| node.has_tag_name("reference") && node.attribute("type") == Some("cover"));
    let items = manifest.children().filter(|node| node.has_tag_name("item"));
    let href = items
        .clone()
        .find(|node| {
            node.attribute("properties").is_some_and(|props| {
                props
                    .split_ascii_whitespace()
                    .any(|prop| prop == "cover-image")
            })
        })
        .or_else(|| {
            legacy_cover.and_then(|id| {
                items
                    .into_iter()
                    .find(|node| node.attribute("id") == Some(id))
            })
        })
        .and_then(|node| node.attribute("href"));
    let cover = [href, guide.and_then(|node| node.attribute("href"))]
        .into_iter()
        .flatten()
        .filter_map(|href| archive_href(&path, href))
        .find_map(|path| read_cover(&mut zip, &path));

    Ok(Metadata {
        title: metadata_values(metadata, "title").next(),
        author: metadata_values(metadata, "creator")
            .collect::<Vec<_>>()
            .join(", "),
        language: metadata_values(metadata, "language")
            .next()
            .unwrap_or_default(),
        cover,
    })
}
