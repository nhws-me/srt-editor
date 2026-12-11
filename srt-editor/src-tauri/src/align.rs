use crate::audio;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

const HTTP_TIMEOUT: Duration = Duration::from_secs(900);
static ALIGN_CANCELLED: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub fn cancel_alignment() {
    ALIGN_CANCELLED.store(true, Ordering::SeqCst);
}

async fn wait_for_alignment_cancel() {
    loop {
        if ALIGN_CANCELLED.load(Ordering::SeqCst) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TimedWord {
    pub word: String,
    pub start: f64,
    pub end: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TimedSegment {
    pub text: String,
    pub start: f64,
    pub end: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WhisperOutput {
    pub language: Option<String>,
    pub duration_sec: f64,
    pub segments: Vec<TimedSegment>,
    pub words: Vec<TimedWord>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WhisperCheckResult {
    pub ok: bool,
    pub detail: String,
    pub cuda: bool,
}

struct TempDirGuard(PathBuf);

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn extract_wav_16k(media_path: &str) -> Result<(TempDirGuard, PathBuf, f64), String> {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let dir = std::env::temp_dir()
        .join("srt-editor")
        .join(format!("align-{stamp}"));
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("cannot create temp dir {}: {e}", dir.display()))?;
    let guard = TempDirGuard(dir.clone());
    let wav_path = dir.join("audio.wav");

    let out = Command::new(audio::resolve_bin("ffmpeg"))
        .args([
            "-y",
            "-i",
            media_path,
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
        ])
        .arg(&wav_path)
        .output()
        .map_err(|e| format!("failed to run ffmpeg: {e}"))?;

    if !out.status.success() {
        return Err(format!(
            "ffmpeg audio extraction failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }

    let duration_sec = audio::ffprobe_duration(
        wav_path
            .to_str()
            .ok_or_else(|| "invalid temp wav path".to_string())?,
    )
    .unwrap_or(0.0);

    Ok((guard, wav_path, duration_sec))
}

#[tauri::command]
pub async fn check_faster_whisper(python_path: String) -> Result<WhisperCheckResult, String> {
    let py = if python_path.trim().is_empty() {
        "python".to_string()
    } else {
        python_path.trim().to_string()
    };

    tokio::task::spawn_blocking(move || {
        let script = r#"
import json, os, sys
if sys.platform == "win32":
    for sp in sys.path:
        for rel in ("torch/lib",):
            tp = os.path.join(sp, rel)
            if os.path.isdir(tp):
                try:
                    os.add_dll_directory(tp)
                except Exception:
                    pass
                if tp not in os.environ.get("PATH", ""):
                    os.environ["PATH"] = tp + os.pathsep + os.environ.get("PATH", "")
        nd = os.path.join(sp, "nvidia")
        if os.path.isdir(nd):
            for root, dirs, _ in os.walk(nd):
                if "bin" in dirs:
                    bp = os.path.join(root, "bin")
                    try:
                        os.add_dll_directory(bp)
                    except Exception:
                        pass
                    if bp not in os.environ.get("PATH", ""):
                        os.environ["PATH"] = bp + os.pathsep + os.environ.get("PATH", "")
try:
    import faster_whisper
    ver = getattr(faster_whisper, "__version__", "installed")
    cuda = False
    try:
        import ctranslate2
        cuda = ctranslate2.get_cuda_device_count() > 0
    except Exception:
        pass
    print(json.dumps({"ok": True, "detail": f"faster-whisper {ver}", "cuda": cuda}))
except Exception as e:
    print(json.dumps({"ok": False, "detail": str(e), "cuda": False}))
"#;
        let out = Command::new(&py).args(["-c", script]).output();
        match out {
            Ok(o) if o.status.success() => {
                let stdout = String::from_utf8_lossy(&o.stdout);
                let line = stdout.lines().last().unwrap_or("").trim();
                serde_json::from_str::<serde_json::Value>(line)
                    .ok()
                    .map(|v| WhisperCheckResult {
                        ok: v.get("ok").and_then(|x| x.as_bool()).unwrap_or(false),
                        detail: v
                            .get("detail")
                            .and_then(|x| x.as_str())
                            .unwrap_or("unknown")
                            .to_string(),
                        cuda: v.get("cuda").and_then(|x| x.as_bool()).unwrap_or(false),
                    })
                    .unwrap_or_else(|| WhisperCheckResult {
                        ok: false,
                        detail: format!("unexpected output from {py}: {line}"),
                        cuda: false,
                    })
            }
            Ok(o) => WhisperCheckResult {
                ok: false,
                detail: String::from_utf8_lossy(&o.stderr).trim().to_string(),
                cuda: false,
            },
            Err(e) => WhisperCheckResult {
                ok: false,
                detail: format!("cannot launch {py}: {e}"),
                cuda: false,
            },
        }
    })
    .await
    .map_err(|e| format!("check task failed: {e}"))
}

#[tauri::command]
pub async fn align_whisper_local(
    app: AppHandle,
    media_path: String,
    python_path: String,
    model: String,
    device: String,
    compute_type: String,
    batch_size: usize,
    language: String,
    initial_prompt: Option<String>,
) -> Result<WhisperOutput, String> {
    ALIGN_CANCELLED.store(false, Ordering::SeqCst);
    let py = if python_path.trim().is_empty() {
        "python".to_string()
    } else {
        python_path.trim().to_string()
    };

    tokio::task::spawn_blocking(move || {
        let _ = app.emit("align-progress", "Extracting 16 kHz mono audio…");
        let (_guard, wav_path, probed_dur) = extract_wav_16k(&media_path)?;
        if ALIGN_CANCELLED.load(Ordering::SeqCst) {
            return Err("Stopped by user".to_string());
        }
        let wav_str = wav_path
            .to_str()
            .ok_or_else(|| "invalid temp wav path".to_string())?
            .to_string();

        let _ = app.emit(
            "align-progress",
            format!("Loading faster-whisper ({model}, device={device})…"),
        );

        let script = r#"
import json, os, sys
if sys.platform == "win32":
    for sp in sys.path:
        tp = os.path.join(sp, "torch", "lib")
        if os.path.isdir(tp):
            try:
                os.add_dll_directory(tp)
            except Exception:
                pass
            if tp not in os.environ.get("PATH", ""):
                os.environ["PATH"] = tp + os.pathsep + os.environ.get("PATH", "")
        nd = os.path.join(sp, "nvidia")
        if os.path.isdir(nd):
            for root, dirs, _ in os.walk(nd):
                if "bin" in dirs:
                    bp = os.path.join(root, "bin")
                    try:
                        os.add_dll_directory(bp)
                    except Exception:
                        pass
                    if bp not in os.environ.get("PATH", ""):
                        os.environ["PATH"] = bp + os.pathsep + os.environ.get("PATH", "")

from faster_whisper import WhisperModel

wav_path, model_name, device, compute_type, _batch_str, lang, init_prompt = sys.argv[1:8]
if compute_type == "auto":
    compute_type = "float16" if device == "cuda" else "default"
model = WhisperModel(model_name, device=device, compute_type=compute_type)
kwargs = {
    "word_timestamps": True,
    "beam_size": 3,
    "vad_filter": True,
    "vad_parameters": {"threshold": 0.35, "min_silence_duration_ms": 500},
}
if lang.strip():
    kwargs["language"] = lang.strip()
if init_prompt.strip():
    kwargs["initial_prompt"] = init_prompt.strip()

segments_iter, info = model.transcribe(wav_path, **kwargs)
sys.stderr.write(f"Detected language: {info.language} (duration {info.duration:.1f}s)\n")
sys.stderr.flush()

segments = []
words = []
for seg in segments_iter:
    text = (seg.text or "").strip()
    if text:
        segments.append({"text": text, "start": float(seg.start), "end": float(seg.end)})
    if getattr(seg, "words", None):
        for w in seg.words:
            wt = (w.word or "").strip()
            if wt:
                words.append({"word": wt, "start": float(w.start), "end": float(w.end)})
    sys.stderr.write(f"Aligned up to {seg.end:.1f}s ({len(words)} words)\n")
    sys.stderr.flush()

print(json.dumps({
    "language": getattr(info, "language", None),
    "durationSec": float(getattr(info, "duration", 0.0)),
    "segments": segments,
    "words": words,
}, ensure_ascii=True))
"#;

        let batch_str = batch_size.max(1).to_string();
        let prompt_arg = initial_prompt.unwrap_or_default();
        let mut child = Command::new(&py)
            .env("PYTHONUTF8", "1")
            .env("PYTHONIOENCODING", "utf-8")
            .args([
                "-c",
                script,
                &wav_str,
                model.trim(),
                device.trim(),
                compute_type.trim(),
                &batch_str,
                language.trim(),
                prompt_arg.trim(),
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("cannot launch {py}: {e}"))?;

        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "faster-whisper stdout was not captured".to_string())?;
        let stdout_handle = thread::spawn(move || {
            let mut output = Vec::new();
            let _ = BufReader::new(stdout).read_to_end(&mut output);
            output
        });
        let stderr_handle = child.stderr.take().map(|err| {
            let app_clone = app.clone();
            thread::spawn(move || {
                let mut err_lines = Vec::new();
                for line in BufReader::new(err).lines().map_while(Result::ok) {
                    let trimmed = line.trim().to_string();
                    if !trimmed.is_empty() {
                        let _ = app_clone.emit("align-progress", trimmed.clone());
                        err_lines.push(trimmed);
                    }
                }
                err_lines
            })
        });

        let status = loop {
            if ALIGN_CANCELLED.load(Ordering::SeqCst) {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_handle.join();
                let _ = stderr_handle.and_then(|handle| handle.join().ok());
                return Err("Stopped by user".to_string());
            }
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) => thread::sleep(Duration::from_millis(100)),
                Err(e) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = stdout_handle.join();
                    let _ = stderr_handle.and_then(|handle| handle.join().ok());
                    return Err(format!("faster-whisper process failed: {e}"));
                }
            }
        };
        let stdout = stdout_handle
            .join()
            .map_err(|_| "faster-whisper output reader failed".to_string())?;
        let stderr_lines = stderr_handle
            .and_then(|h| h.join().ok())
            .unwrap_or_default();

        if !status.success() {
            let err_tail = stderr_lines
                .into_iter()
                .rev()
                .take(8)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join("\n");
            return Err(format!("faster-whisper exited with error:\n{err_tail}"));
        }

        let stdout = String::from_utf8_lossy(&stdout);
        let mut parsed: WhisperOutput = serde_json::from_str(stdout.trim())
            .map_err(|e| format!("invalid JSON from faster-whisper: {e}"))?;
        if parsed.duration_sec <= 0.0 {
            parsed.duration_sec = probed_dur;
        }
        Ok(parsed)
    })
    .await
    .map_err(|e| format!("align task failed: {e}"))?
}

#[tauri::command]
pub async fn align_whisper_http(
    app: AppHandle,
    media_path: String,
    endpoint_url: String,
    model: String,
    language: String,
) -> Result<WhisperOutput, String> {
    ALIGN_CANCELLED.store(false, Ordering::SeqCst);
    let _ = app.emit("align-progress", "Extracting 16 kHz mono audio…");
    let (guard, wav_path, probed_dur) =
        tokio::task::spawn_blocking(move || extract_wav_16k(&media_path))
            .await
            .map_err(|e| format!("audio extract task failed: {e}"))??;
    if ALIGN_CANCELLED.load(Ordering::SeqCst) {
        return Err("Stopped by user".to_string());
    }

    let wav_bytes = std::fs::read(&wav_path)
        .map_err(|e| format!("cannot read temp wav {}: {e}", wav_path.display()))?;
    drop(guard);

    let base = endpoint_url.trim().trim_end_matches('/');
    let url = format!("{base}/audio/transcriptions");
    let _ = app.emit("align-progress", format!("Uploading audio to {url}…"));

    let file_part = reqwest::multipart::Part::bytes(wav_bytes)
        .file_name("audio.wav")
        .mime_str("audio/wav")
        .map_err(|e| format!("cannot build multipart audio part: {e}"))?;

    let mut form = reqwest::multipart::Form::new()
        .part("file", file_part)
        .text("model", model.trim().to_string())
        .text("response_format", "verbose_json")
        .text("timestamp_granularities[]", "word")
        .text("timestamp_granularities[]", "segment");

    if !language.trim().is_empty() {
        form = form.text("language", language.trim().to_string());
    }

    let client = reqwest::Client::builder()
        .timeout(HTTP_TIMEOUT)
        .build()
        .map_err(|e| format!("cannot create HTTP client: {e}"))?;

    let response = tokio::select! {
        biased;
        _ = wait_for_alignment_cancel() => return Err("Stopped by user".to_string()),
        response = client.post(&url).multipart(form).send() => {
            response.map_err(|e| format!("Whisper endpoint request failed: {e}"))?
        }
    };

    let status = response.status();
    let body = tokio::select! {
        biased;
        _ = wait_for_alignment_cancel() => return Err("Stopped by user".to_string()),
        body = response.text() => {
            body.map_err(|e| format!("cannot read Whisper endpoint response: {e}"))?
        }
    };

    if !status.is_success() {
        return Err(format!("Whisper endpoint returned {status}: {body}"));
    }

    let mut parsed = parse_whisper_verbose_json(&body)?;
    if parsed.duration_sec <= 0.0 {
        parsed.duration_sec = probed_dur;
    }
    Ok(parsed)
}

pub fn parse_whisper_verbose_json(body: &str) -> Result<WhisperOutput, String> {
    let v: Value =
        serde_json::from_str(body).map_err(|e| format!("invalid Whisper JSON response: {e}"))?;

    let language = v
        .get("language")
        .and_then(|x| x.as_str())
        .map(str::to_string);
    let duration_sec = v.get("duration").and_then(|x| x.as_f64()).unwrap_or(0.0);

    let segments = v
        .get("segments")
        .and_then(|x| x.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let text = item.get("text")?.as_str()?.trim().to_string();
                    if text.is_empty() {
                        return None;
                    }
                    let start = item.get("start")?.as_f64()?;
                    let end = item.get("end")?.as_f64()?;
                    Some(TimedSegment { text, start, end })
                })
                .collect()
        })
        .unwrap_or_default();

    let words = v
        .get("words")
        .and_then(|x| x.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let word = item.get("word")?.as_str()?.trim().to_string();
                    if word.is_empty() {
                        return None;
                    }
                    let start = item.get("start")?.as_f64()?;
                    let end = item.get("end")?.as_f64()?;
                    Some(TimedWord { word, start, end })
                })
                .collect()
        })
        .unwrap_or_default();

    Ok(WhisperOutput {
        language,
        duration_sec,
        segments,
        words,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_verbose_json_words_and_segments() {
        let json = r#"{
            "language": "en",
            "duration": 4.2,
            "segments": [{"text": " Hello world ", "start": 0.5, "end": 1.4}],
            "words": [
                {"word": "Hello", "start": 0.5, "end": 0.9},
                {"word": "world", "start": 0.95, "end": 1.4}
            ]
        }"#;
        let out = parse_whisper_verbose_json(json).unwrap();
        assert_eq!(out.language.as_deref(), Some("en"));
        assert_eq!(out.duration_sec, 4.2);
        assert_eq!(out.segments.len(), 1);
        assert_eq!(out.segments[0].text, "Hello world");
        assert_eq!(out.words.len(), 2);
        assert_eq!(out.words[1].word, "world");
    }
}
