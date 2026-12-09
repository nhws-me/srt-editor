use crate::audio;
use serde::Serialize;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

static AMBIENT_CHILD_PID: AtomicU32 = AtomicU32::new(0);
static AMBIENT_CANCELLED: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub fn cancel_ambient_video() {
    AMBIENT_CANCELLED.store(true, Ordering::SeqCst);
    let pid = AMBIENT_CHILD_PID.swap(0, Ordering::SeqCst);
    if pid != 0 {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            let _ = Command::new("taskkill")
                .args(["/F", "/T", "/PID", &pid.to_string()])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
        }
        #[cfg(not(windows))]
        {
            let _ = Command::new("kill")
                .args(["-TERM", &pid.to_string()])
                .output();
        }
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AmbientCheckResult {
    pub ok: bool,
    pub detail: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AmbientRenderResult {
    pub files: Vec<String>,
}

fn resolve_make_video_script(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(res_dir) = app.path().resource_dir() {
        let candidate = res_dir.join("scripts").join("make_video.py");
        if candidate.exists() {
            return Ok(candidate);
        }
    }
    let dev_candidate = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("scripts")
        .join("make_video.py");
    if dev_candidate.exists() {
        return Ok(dev_candidate);
    }
    Err("scripts/make_video.py not found".to_string())
}

#[tauri::command]
pub async fn check_ambient_python(python_path: String) -> Result<AmbientCheckResult, String> {
    let py = if python_path.trim().is_empty() {
        "python".to_string()
    } else {
        python_path.trim().to_string()
    };

    tokio::task::spawn_blocking(move || {
        let script = r#"
import json
try:
    import PIL, numpy
    print(json.dumps({"ok": True, "detail": f"Pillow {PIL.__version__}, NumPy {numpy.__version__}"}))
except Exception as e:
    print(json.dumps({"ok": False, "detail": str(e)}))
"#;
        match Command::new(&py).args(["-c", script]).output() {
            Ok(o) if o.status.success() => {
                let stdout = String::from_utf8_lossy(&o.stdout);
                let line = stdout.lines().last().unwrap_or("").trim();
                serde_json::from_str::<serde_json::Value>(line)
                    .ok()
                    .map(|v| AmbientCheckResult {
                        ok: v.get("ok").and_then(|x| x.as_bool()).unwrap_or(false),
                        detail: v
                            .get("detail")
                            .and_then(|x| x.as_str())
                            .unwrap_or("unknown")
                            .to_string(),
                    })
                    .unwrap_or(AmbientCheckResult {
                        ok: false,
                        detail: format!("unexpected output: {line}"),
                    })
            }
            Ok(o) => AmbientCheckResult {
                ok: false,
                detail: String::from_utf8_lossy(&o.stderr).trim().to_string(),
            },
            Err(e) => AmbientCheckResult {
                ok: false,
                detail: format!("cannot launch {py}: {e}"),
            },
        }
    })
    .await
    .map_err(|e| format!("ambient check failed: {e}"))
}

#[derive(serde::Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AmbientJobSpec {
    pub mode: String,
    pub layout: String,
    pub theme: String,
    pub active_color: String,
    pub active_opacity: f64,
    pub inactive_color: String,
    pub inactive_opacity: f64,
    pub portrait_opacity: f64,
}

#[tauri::command]
pub async fn render_ambient_video(
    app: AppHandle,
    python_path: String,
    media_path: String,
    photo_path: String,
    srt_content: String,
    out_dir: String,
    out_name: String,
    jobs: Vec<AmbientJobSpec>,
    font_family: String,
    title: String,
    speaker: String,
    fps: u32,
    cycle_secs: u32,
    encoder: String,
    intro_card: Option<bool>,
    intro_cue: Option<u32>,
) -> Result<AmbientRenderResult, String> {
    if jobs.is_empty() {
        return Err("No video aspect ratio selected".to_string());
    }
    let script_path = resolve_make_video_script(&app)?;
    let py = if python_path.trim().is_empty() {
        "python".to_string()
    } else {
        python_path.trim().to_string()
    };

    tokio::task::spawn_blocking(move || {
        AMBIENT_CANCELLED.store(false, Ordering::SeqCst);
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let temp_dir = std::env::temp_dir()
            .join("srt-editor")
            .join(format!("ambient-{stamp}"));
        std::fs::create_dir_all(&temp_dir)
            .map_err(|e| format!("cannot create temp dir: {e}"))?;
        let temp_srt = temp_dir.join("subtitles.srt");
        std::fs::write(&temp_srt, &srt_content)
            .map_err(|e| format!("cannot write temp srt: {e}"))?;

        let mut all_files = Vec::new();
        for job in &jobs {
            if AMBIENT_CANCELLED.load(Ordering::SeqCst) {
                let _ = std::fs::remove_dir_all(&temp_dir);
                return Err("Stopped by user".to_string());
            }
            let mut cmd = Command::new(&py);
            cmd.arg(&script_path)
                .args(["--audio", &media_path])
                .args(["--photo", &photo_path])
                .args(["--srt", &temp_srt.to_string_lossy()])
                .args(["--out-dir", &out_dir])
                .args(["--mode", &job.mode])
                .args(["--layout", &job.layout])
                .args(["--theme", &job.theme])
                .args(["--font-family", &font_family])
                .args(["--active-color", &job.active_color])
                .args(["--active-opacity", &format!("{:.2}", job.active_opacity)])
                .args(["--inactive-color", &job.inactive_color])
                .args(["--inactive-opacity", &format!("{:.2}", job.inactive_opacity)])
                .args(["--portrait-opacity", &format!("{:.2}", job.portrait_opacity)])
                .args(["--fps", &fps.max(15).to_string()])
                .args(["--cycle-secs", &cycle_secs.max(5).to_string()])
                .args(["--encoder", &encoder]);

            if !out_name.trim().is_empty() {
                cmd.args(["--out-name", out_name.trim()]);
            }
            if !title.trim().is_empty() {
                cmd.args(["--title", title.trim()]);
            }
            if !speaker.trim().is_empty() {
                cmd.args(["--speaker", speaker.trim()]);
            }
            if intro_card.unwrap_or(false) {
                cmd.args(["--intro-card"]);
                let cue = intro_cue.unwrap_or(2).clamp(1, 3);
                cmd.args(["--intro-cue", &cue.to_string()]);
            }

            // Ensure bundled ffmpeg/ffprobe directory is on PATH for make_video.py
            if let Some(ff_dir) = Path::new(&audio::resolve_bin("ffmpeg")).parent() {
                if !ff_dir.as_os_str().is_empty() {
                    let current_path = std::env::var_os("PATH").unwrap_or_default();
                    let mut paths = std::env::split_paths(&current_path).collect::<Vec<_>>();
                    paths.insert(0, ff_dir.to_path_buf());
                    if let Ok(joined) = std::env::join_paths(paths) {
                        cmd.env("PATH", joined);
                    }
                }
            }

            cmd.env("PYTHONUNBUFFERED", "1")
                .env("PYTHONUTF8", "1")
                .env("PYTHONIOENCODING", "utf-8")
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());

            let mut child = cmd
                .spawn()
                .map_err(|e| format!("cannot launch {py}: {e}"))?;
            AMBIENT_CHILD_PID.store(child.id(), Ordering::SeqCst);

            let stdout_handle = child.stdout.take().map(|out| {
                let app_clone = app.clone();
                std::thread::spawn(move || {
                    let mut saved_files = Vec::new();
                    for line in BufReader::new(out).lines().map_while(Result::ok) {
                        let trimmed = line.trim().to_string();
                        if !trimmed.is_empty() {
                            let _ = app_clone.emit("ambient-progress", trimmed.clone());
                            if let Some(rest) = trimmed.split("Saved to: ").nth(1) {
                                saved_files.push(rest.trim().to_string());
                            }
                        }
                    }
                    saved_files
                })
            });

            let stderr_handle = child.stderr.take().map(|err| {
                std::thread::spawn(move || {
                    BufReader::new(err)
                        .lines()
                        .map_while(Result::ok)
                        .collect::<Vec<_>>()
                })
            });

            let status = child
                .wait()
                .map_err(|e| format!("make_video.py failed: {e}"))?;
            AMBIENT_CHILD_PID.store(0, Ordering::SeqCst);

            let files = stdout_handle.and_then(|h| h.join().ok()).unwrap_or_default();
            let stderr_lines = stderr_handle.and_then(|h| h.join().ok()).unwrap_or_default();

            if AMBIENT_CANCELLED.load(Ordering::SeqCst) {
                let _ = std::fs::remove_dir_all(&temp_dir);
                return Err("Stopped by user".to_string());
            }

            if !status.success() {
                let _ = std::fs::remove_dir_all(&temp_dir);
                let tail = stderr_lines
                    .into_iter()
                    .rev()
                    .take(10)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect::<Vec<_>>()
                    .join("\n");
                return Err(format!("make_video.py exited with error:\n{tail}"));
            }
            all_files.extend(files);
        }

        let _ = std::fs::remove_dir_all(&temp_dir);
        Ok(AmbientRenderResult { files: all_files })
    })
    .await
    .map_err(|e| format!("ambient render task failed: {e}"))?
}
