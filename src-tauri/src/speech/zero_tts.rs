use super::{
    neural::{Audio, WordTime},
    zero_text::normalized_sentence,
};
use serde::Deserialize;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::{
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError},
    },
    thread,
    time::{Duration, Instant},
};

const WAVE_LIMIT: usize = 16 * 1024 * 1024;

pub struct Runtime {
    python: PathBuf,
    worker: PathBuf,
}

impl Runtime {
    #[cfg(windows)]
    pub fn find(resources: Option<&Path>) -> Option<Self> {
        let resources = resources?;
        let runtime = Self {
            python: resources.join("zero-tts/python.exe"),
            worker: resources.join("zero-tts/worker.py"),
        };
        if runtime.python.is_file() && runtime.worker.is_file() {
            return Some(runtime);
        }
        #[cfg(debug_assertions)]
        {
            let source = Path::new(env!("CARGO_MANIFEST_DIR"));
            let dev = Self {
                python: source.join("neural-assets/windows/zero-tts/python.exe"),
                worker: source.join("zero-tts/worker.py"),
            };
            if dev.python.is_file() && dev.worker.is_file() {
                return Some(dev);
            }
        }
        None
    }

    #[cfg(target_os = "linux")]
    pub fn find(_: Option<&Path>) -> Option<Self> {
        let directory = Path::new(option_env!("FOLIO_ZERO_TTS_RUNTIME")?);
        let runtime = Self {
            python: directory.join("python3"),
            worker: directory.join("worker.py"),
        };
        (runtime.python.is_file() && runtime.worker.is_file()).then_some(runtime)
    }

    fn command(&self, action: &str, model: &Path) -> Command {
        let mut command = Command::new(&self.python);
        command
            .current_dir(self.python.parent().expect("ZeroTTS runtime directory"))
            .arg("-B")
            .arg("-u")
            .args(["-X", "utf8"])
            .arg(&self.worker)
            .arg(action)
            .arg(model)
            .env("HF_HUB_OFFLINE", "1")
            .env("OPENBLAS_NUM_THREADS", "1");
        #[cfg(windows)]
        command.creation_flags(0x0800_0000);
        command
    }

    pub(super) fn quantize(&self, model: &Path) -> Result<(), String> {
        let output = self
            .command("quantize", model)
            .stdin(Stdio::null())
            .output()
            .map_err(|error| error.to_string())?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).into_owned());
        }
        Ok(())
    }

    pub(super) fn stage_voice(
        &self,
        model: &Path,
        source: &Path,
        destination: &Path,
    ) -> crate::model::LibraryResult<()> {
        use crate::model::{ErrorCode, LibraryError};

        let output = self
            .command("import-voice", model)
            .arg(source)
            .arg(destination)
            .stdin(Stdio::null())
            .output()
            .map_err(|error| LibraryError::new(ErrorCode::VoiceImportFailed, error.to_string()))?;
        if output.status.success() {
            return Ok(());
        }
        let code = if output.status.code() == Some(2) {
            ErrorCode::InvalidVoicePack
        } else {
            ErrorCode::VoiceImportFailed
        };
        Err(LibraryError::new(
            code,
            String::from_utf8_lossy(&output.stderr),
        ))
    }
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Header {
    Ready,
    Wave { bytes: usize, words: Vec<WordTime> },
    Error { error: String },
}

enum Reply {
    Ready,
    Wave(Audio),
    Error(String),
}

pub struct Synthesizer {
    child: Child,
    input: ChildStdin,
    replies: Receiver<Reply>,
}

impl Synthesizer {
    pub fn open(
        store: &super::packs::VoicePacks,
        vieneu: Option<crate::model::VieNeuModel>,
        released: &AtomicBool,
    ) -> Result<Self, String> {
        if released.load(Ordering::Relaxed) {
            return Err("Speech worker released".into());
        }
        let model = vieneu.map_or_else(|| store.zero_tts(), |id| store.vieneu(id));
        let action = vieneu.map_or("serve", |id| id.mode());
        let mut child = store
            .runtime()
            .command(action, &model)
            .arg(store.imported_root())
            .arg("--verify-pack")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|error| error.to_string())?;
        let input = child.stdin.take().expect("piped ZeroTTS input");
        let mut output = BufReader::new(child.stdout.take().expect("piped ZeroTTS output"));
        let (send, replies) = mpsc::channel();
        let mut engine = Self {
            child,
            input,
            replies,
        };
        match vieneu {
            Some(id) => super::packs::verify_vieneu(id, &model)?,
            None => super::packs::verify_zero_tts(&model)?,
        }
        if released.load(Ordering::Relaxed) {
            return Err("Speech worker released".into());
        }
        engine
            .input
            .write_all(b"load\n")
            .map_err(|error| error.to_string())?;
        thread::Builder::new()
            .name("folio-zerotts-audio".into())
            .spawn(move || {
                loop {
                    let mut line = String::new();
                    match output.by_ref().take(256 * 1024).read_line(&mut line) {
                        Ok(0) => break,
                        Ok(_) => {}
                        Err(_) => break,
                    }
                    let reply = match serde_json::from_str(&line) {
                        Ok(Header::Ready) => Reply::Ready,
                        Ok(Header::Error { error }) => Reply::Error(error),
                        Ok(Header::Wave { bytes, words }) if (44..=WAVE_LIMIT).contains(&bytes) => {
                            let mut wave = vec![0; bytes];
                            if output.read_exact(&mut wave).is_err()
                                || &wave[..4] != b"RIFF"
                                || &wave[8..12] != b"WAVE"
                            {
                                break;
                            }
                            Reply::Wave(Audio {
                                wave,
                                words,
                                render_time: Duration::ZERO,
                            })
                        }
                        _ => break,
                    };
                    if send.send(reply).is_err() {
                        break;
                    }
                }
            })
            .map_err(|error| error.to_string())?;
        let deadline =
            Instant::now() + Duration::from_secs(if vieneu.is_some() { 120 } else { 45 });
        while !released.load(Ordering::Relaxed) && Instant::now() < deadline {
            match engine.replies.recv_timeout(Duration::from_millis(50)) {
                Ok(Reply::Ready) => return Ok(engine),
                Ok(Reply::Error(error)) => return Err(error),
                Err(RecvTimeoutError::Timeout) => continue,
                _ => break,
            }
        }
        Err("Speech worker did not start".into())
    }

    pub fn is_running(&mut self) -> bool {
        self.child.try_wait().is_ok_and(|status| status.is_none())
    }

    fn send(&mut self, request: serde_json::Value) -> Result<(), String> {
        serde_json::to_writer(&mut self.input, &request).map_err(|error| error.to_string())?;
        self.input
            .write_all(b"\n")
            .map_err(|error| error.to_string())
    }

    pub fn generate(
        &mut self,
        text: &str,
        voice: &str,
        cancelled: &AtomicBool,
        released: &AtomicBool,
    ) -> Result<Audio, String> {
        let sentence = normalized_sentence(text);
        if !sentence.chars().any(char::is_alphanumeric) {
            return Err("No text to speak".into());
        }
        if cancelled.load(Ordering::Relaxed) || released.load(Ordering::Relaxed) {
            return Err("Speech request cancelled".into());
        }
        self.send(serde_json::json!({ "type": "read", "voice": voice, "sentence": sentence, "source": text }))?;
        let mut cancel_sent = false;
        let deadline = Instant::now() + Duration::from_secs(120);
        loop {
            if released.load(Ordering::Relaxed) {
                return Err("Speech worker released".into());
            }
            match self.replies.recv_timeout(Duration::from_millis(50)) {
                Ok(Reply::Wave(wave)) => return Ok(wave),
                Ok(Reply::Error(error)) => return Err(error),
                Ok(Reply::Ready) | Err(RecvTimeoutError::Disconnected) => {
                    return Err("Speech worker stopped".into());
                }
                Err(RecvTimeoutError::Timeout) if Instant::now() >= deadline => {
                    let _ = self.child.kill();
                    return Err("Speech worker did not finish the sentence".into());
                }
                Err(RecvTimeoutError::Timeout) => {}
            }
            if !cancel_sent && cancelled.load(Ordering::Relaxed) {
                self.send(serde_json::json!({ "type": "cancel" }))?;
                cancel_sent = true;
            }
        }
    }
}

impl Drop for Synthesizer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
