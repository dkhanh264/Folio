"""Validate a ZeroWeight Audio export and stage its speaker embedding for Folio."""

import io
import json
import math
import sys
import unicodedata
import zlib
from pathlib import Path
from zipfile import BadZipFile, ZipFile

import numpy as np


def bounded_member(archive, member, limit):
    if member.file_size > limit:
        raise ValueError("Voice file exceeds its size limit")
    with archive.open(member) as source:
        data = source.read(limit + 1)
    if len(data) > limit:
        raise ValueError("Voice file exceeds its size limit")
    return data


def read_array(archive, member, shape, dtype):
    dtype = np.dtype(dtype)
    size = math.prod(shape) * dtype.itemsize
    data = io.BytesIO(bounded_member(archive, member, size + 4096))
    version = np.lib.format.read_magic(data)
    read_header = {
        (1, 0): np.lib.format.read_array_header_1_0,
        (2, 0): np.lib.format.read_array_header_2_0,
    }.get(version)
    if read_header is None:
        raise ValueError("Unsupported voice array format")
    actual_shape, fortran_order, actual_dtype = read_header(data, max_header_size=4096)
    if actual_shape != shape or actual_dtype != dtype:
        raise ValueError("Voice embedding is incompatible with this ZeroTTS model")
    payload = data.read()
    if len(payload) != size:
        raise ValueError("Voice array has an invalid length")
    return np.frombuffer(payload, dtype=dtype).reshape(shape, order="F" if fortran_order else "C")


def read_embedding(payload, queries, dimension):
    with ZipFile(io.BytesIO(payload)) as arrays:
        if sorted(arrays.namelist()) != ["n_voice_queries.npy", "voice_emb.npy"]:
            raise ValueError("Missing or duplicate ZeroTTS voice arrays")
        count = read_array(arrays, arrays.getinfo("n_voice_queries.npy"), (), "<i8")
        if count.item() != queries:
            raise ValueError("Voice embedding is incompatible with this ZeroTTS model")
        voice = read_array(arrays, arrays.getinfo("voice_emb.npy"), (1, queries, dimension), "<f4")
    if not np.isfinite(voice).all() or not voice.any():
        raise ValueError("Voice embedding contains invalid values")
    return voice


def clean_text(value, limit):
    if not isinstance(value, str):
        return ""
    return "".join(ch for ch in value if not unicodedata.category(ch).startswith("C")).strip()[:limit]


def stage_voice(model_dir, source, destination):
    config = json.loads((model_dir / "config.json").read_bytes())
    queries, dimension = config["n_voice_queries"], config["d_model"]
    if not source.is_file() or source.stat().st_size > 64 * 1024 * 1024:
        raise ValueError("Expected a ZeroWeight Audio ZIP up to 64 MiB")

    with ZipFile(source) as archive:
        members = archive.infolist()
        if len(members) > 64:
            raise ValueError("Voice ZIP contains too many entries")
        voices = [entry for entry in members if entry.filename.split("/")[-1] == "voice.npz"
                  and not entry.filename.startswith("__MACOSX/")]
        if len(voices) != 1:
            raise ValueError("Expected one voice.npz in the ZeroWeight Audio ZIP")
        voice_file = voices[0]
        parts = voice_file.filename.split("/")
        if len(parts) > 2 or any(part in ("", ".", "..") or "\\" in part or ":" in part for part in parts):
            raise ValueError("Invalid voice ZIP layout")
        prefix = "/".join(parts[:-1]) + "/" if len(parts) == 2 else ""
        metadata = [entry for entry in members if entry.filename == prefix + "meta.json"]
        if len(metadata) > 1:
            raise ValueError("Duplicate voice metadata")
        meta = json.loads(bounded_member(archive, metadata[0], 16 * 1024)) if metadata else {}
        if not isinstance(meta, dict):
            raise ValueError("Invalid voice metadata")
        voice = read_embedding(bounded_member(archive, voice_file, 1024 * 1024), queries, dimension)

    fallback = parts[0] if prefix else source.stem
    name = clean_text(meta.get("display_name"), 80) or clean_text(fallback, 80) or "ZeroTTS"
    language = clean_text(meta.get("language"), 35) or "vi-VN"
    # Save only normalized data. Paths, preview audio and other ZIP members never leave the archive.
    np.save(destination / "voice.npy", np.ascontiguousarray(voice), allow_pickle=False)
    (destination / "meta.json").write_text(
        json.dumps({"name": name, "language": language}, ensure_ascii=False), encoding="utf-8",
    )


def run_import(model_dir, source, destination):
    try:
        stage_voice(model_dir, source, destination)
    except (BadZipFile, ValueError, EOFError, RuntimeError, zlib.error) as error:
        print(f"Invalid voice ZIP: {error}", file=sys.stderr)
        raise SystemExit(2) from error
