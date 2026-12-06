use std::{
    ffi::{CStr, CString, c_char, c_void},
    os::windows::ffi::OsStrExt,
    path::Path,
    ptr::{self, NonNull},
    sync::atomic::{AtomicBool, Ordering},
};
use windows::{
    Win32::{
        Foundation::{FreeLibrary, HMODULE},
        System::LibraryLoader::{
            GetProcAddress, LOAD_LIBRARY_SEARCH_DEFAULT_DIRS, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR,
            LoadLibraryExW,
        },
    },
    core::{PCWSTR, s},
};

// C layout from sherpa-onnx v2.0.3, sherpa-onnx/c-api/c-api.h.
#[repr(C)]
#[derive(Default)]
struct Vits {
    model: *const c_char,
    lexicon: *const c_char,
    tokens: *const c_char,
    data_dir: *const c_char,
    noise_scale: f32,
    noise_scale_w: f32,
    length_scale: f32,
    dict_dir: *const c_char,
}

#[repr(C)]
#[derive(Default)]
struct Matcha {
    acoustic_model: *const c_char,
    vocoder: *const c_char,
    lexicon: *const c_char,
    tokens: *const c_char,
    data_dir: *const c_char,
    noise_scale: f32,
    length_scale: f32,
    dict_dir: *const c_char,
}

#[repr(C)]
#[derive(Default)]
struct Kokoro {
    model: *const c_char,
    voices: *const c_char,
    tokens: *const c_char,
    data_dir: *const c_char,
    length_scale: f32,
    dict_dir: *const c_char,
    lexicon: *const c_char,
    lang: *const c_char,
}

#[repr(C)]
#[derive(Default)]
struct Kitten {
    model: *const c_char,
    voices: *const c_char,
    tokens: *const c_char,
    data_dir: *const c_char,
    length_scale: f32,
    lexicon: *const c_char,
}

#[repr(C)]
#[derive(Default)]
struct ZipVoice {
    tokens: *const c_char,
    encoder: *const c_char,
    decoder: *const c_char,
    vocoder: *const c_char,
    data_dir: *const c_char,
    lexicon: *const c_char,
    feat_scale: f32,
    t_shift: f32,
    target_rms: f32,
    guidance_scale: f32,
}

#[repr(C)]
#[derive(Default)]
struct Pocket {
    lm_flow: *const c_char,
    lm_main: *const c_char,
    encoder: *const c_char,
    decoder: *const c_char,
    text_conditioner: *const c_char,
    vocab_json: *const c_char,
    token_scores_json: *const c_char,
    voice_embedding_cache_capacity: i32,
}

#[repr(C)]
#[derive(Default)]
struct Supertonic {
    duration_predictor: *const c_char,
    text_encoder: *const c_char,
    vector_estimator: *const c_char,
    vocoder: *const c_char,
    tts_json: *const c_char,
    unicode_indexer: *const c_char,
    voice_style: *const c_char,
}

#[repr(C)]
#[derive(Default)]
struct Models {
    vits: Vits,
    num_threads: i32,
    debug: i32,
    provider: *const c_char,
    matcha: Matcha,
    kokoro: Kokoro,
    kitten: Kitten,
    zipvoice: ZipVoice,
    pocket: Pocket,
    supertonic: Supertonic,
}

#[repr(C)]
struct Config {
    model: Models,
    rule_fsts: *const c_char,
    max_num_sentences: i32,
    rule_fars: *const c_char,
    silence_scale: f32,
}

#[repr(C)]
#[derive(Default)]
struct Generation {
    silence_scale: f32,
    speed: f32,
    sid: i32,
    reference_audio: *const f32,
    reference_audio_len: i32,
    reference_sample_rate: i32,
    reference_text: *const c_char,
    num_steps: i32,
    extra: *const c_char,
    phoneme_codepoints: *const i32,
    phoneme_codepoints_lens: *const i32,
    phoneme_codepoints_num_sentences: i32,
    tokens: *const *const c_char,
    tokens_lens: *const i32,
    tokens_num_sentences: i32,
}

#[repr(C)]
struct Audio {
    samples: *const f32,
    count: i32,
    rate: i32,
}

type Progress = unsafe extern "C" fn(*const f32, i32, f32, *mut c_void) -> i32;
type Version = unsafe extern "C" fn() -> *const c_char;
type Create = unsafe extern "C" fn(*const Config) -> *mut c_void;
type Destroy = unsafe extern "C" fn(*mut c_void);
type Generate = unsafe extern "C" fn(
    *mut c_void,
    *const c_char,
    *const Generation,
    Option<Progress>,
    *mut c_void,
) -> *const Audio;
type ReleaseAudio = unsafe extern "C" fn(*const Audio);

struct Dll(HMODULE);

impl Dll {
    fn open(path: &Path) -> Result<Self, String> {
        let path: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
        unsafe {
            LoadLibraryExW(
                PCWSTR(path.as_ptr()),
                None,
                LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_DEFAULT_DIRS,
            )
        }
        .map(Self)
        .map_err(|error| error.to_string())
    }
}

impl Drop for Dll {
    fn drop(&mut self) {
        let _ = unsafe { FreeLibrary(self.0) };
    }
}

pub struct Synthesizer {
    handle: NonNull<c_void>,
    generate: Generate,
    destroy: Destroy,
    release: ReleaseAudio,
    _dll: Dll,
    _ort: Dll,
}

fn c_path(path: &Path) -> Result<CString, String> {
    CString::new(path.to_string_lossy().as_bytes()).map_err(|error| error.to_string())
}

impl Synthesizer {
    pub fn open(
        dll: &Path,
        pronunciation: &Path,
        voice: &Path,
        model_name: &str,
        noise: (f32, f32),
    ) -> Result<Self, String> {
        let ort = Dll::open(&dll.with_file_name("onnxruntime.dll"))?;
        let dll = Dll::open(dll)?;

        macro_rules! symbol {
            ($name:literal, $signature:ty) => {{
                let symbol = unsafe { GetProcAddress(dll.0, s!($name)) }
                    .ok_or_else(|| concat!("Missing sherpa-onnx export ", $name).to_owned())?;
                // The loaded DLL must match the ABI signatures above.
                unsafe {
                    std::mem::transmute::<unsafe extern "system" fn() -> isize, $signature>(symbol)
                }
            }};
        }
        let version = symbol!("SherpaOnnxGetVersionStr", Version);
        let version = unsafe { version() };
        if version.is_null() || unsafe { CStr::from_ptr(version) } != c"2.0.3" {
            return Err("Unsupported sherpa-onnx DLL version".to_owned());
        }
        let create = symbol!("SherpaOnnxCreateOfflineTts", Create);
        let destroy = symbol!("SherpaOnnxDestroyOfflineTts", Destroy);
        let generate = symbol!("SherpaOnnxOfflineTtsGenerateWithConfig", Generate);
        let release = symbol!("SherpaOnnxDestroyOfflineTtsGeneratedAudio", ReleaseAudio);
        let model = c_path(&voice.join(model_name))?;
        let lexicon = c_path(&pronunciation.join("lexicon-vi.txt"))?;
        let tokens = c_path(&voice.join("tokens.txt"))?;
        let rules = c_path(&pronunciation.join("vietnamese_tn.fst"))?;
        let config = Config {
            model: Models {
                vits: Vits {
                    model: model.as_ptr(),
                    lexicon: lexicon.as_ptr(),
                    tokens: tokens.as_ptr(),
                    noise_scale: noise.0,
                    noise_scale_w: noise.1,
                    length_scale: 1.0,
                    ..Vits::default()
                },
                num_threads: 2,
                provider: c"cpu".as_ptr(),
                ..Models::default()
            },
            rule_fsts: rules.as_ptr(),
            max_num_sentences: 1,
            rule_fars: ptr::null(),
            silence_scale: 0.2,
        };
        let handle = NonNull::new(unsafe { create(&config) })
            .ok_or_else(|| "sherpa-onnx could not load the Piper voice".to_owned())?;
        Ok(Self {
            handle,
            generate,
            destroy,
            release,
            _dll: dll,
            _ort: ort,
        })
    }

    pub fn generate(
        &self,
        text: &str,
        speed: f32,
        sid: i32,
        stop: &AtomicBool,
    ) -> Result<(Vec<f32>, u32), String> {
        unsafe extern "C" fn progress(_: *const f32, _: i32, _: f32, context: *mut c_void) -> i32 {
            i32::from(!unsafe { &*context.cast::<AtomicBool>() }.load(Ordering::Relaxed))
        }
        let text = CString::new(text).map_err(|error| error.to_string())?;
        let config = Generation {
            silence_scale: 0.2,
            speed,
            sid,
            ..Generation::default()
        };
        let raw = unsafe {
            (self.generate)(
                self.handle.as_ptr(),
                text.as_ptr(),
                &config,
                Some(progress),
                ptr::from_ref(stop).cast_mut().cast(),
            )
        };
        let Some(audio) = (unsafe { raw.as_ref() }) else {
            return Err("Piper did not return audio".to_owned());
        };
        let result = if !audio.samples.is_null() && audio.count > 0 && audio.rate > 0 {
            Ok((
                unsafe { std::slice::from_raw_parts(audio.samples, audio.count as usize) }.to_vec(),
                audio.rate as u32,
            ))
        } else {
            Err("Piper returned an empty waveform".to_owned())
        };
        unsafe { (self.release)(raw) };
        result
    }
}

impl Drop for Synthesizer {
    fn drop(&mut self) {
        unsafe { (self.destroy)(self.handle.as_ptr()) };
    }
}
