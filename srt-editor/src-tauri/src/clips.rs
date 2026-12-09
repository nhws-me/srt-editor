use crate::audio;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ClipRange {
    pub index: usize,
    pub start_sec: f64,
    pub end_sec: f64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ExportClipsResult {
    pub files: Vec<String>,
}

fn codec_args(format: &str) -> (&'static str, Vec<&'static str>) {
    match format {
        "mp3" => ("mp3", vec!["-c:a", "libmp3lame", "-b:a", "192k"]),
        "m4a" => ("m4a", vec!["-c:a", "aac", "-b:a", "192k"]),
        _ => ("wav", vec!["-c:a", "pcm_s16le"]),
    }
}

fn sanitize_stem(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        "clip".to_string()
    } else {
        trimmed.to_string()
    }
}

#[tauri::command]
pub async fn export_audio_clips(
    app: AppHandle,
    media_path: String,
    out_dir: String,
    base_name: String,
    format: String,
    mode: String,
    ranges: Vec<ClipRange>,
) -> Result<ExportClipsResult, String> {
    if ranges.is_empty() {
        return Err("No clip ranges to export".to_string());
    }

    tokio::task::spawn_blocking(move || {
        let out_root = PathBuf::from(&out_dir);
        std::fs::create_dir_all(&out_root)
            .map_err(|e| format!("cannot create output dir {}: {e}", out_root.display()))?;

        let (ext, codec) = codec_args(&format);
        let stem = sanitize_stem(&base_name);
        let ffmpeg = audio::resolve_bin("ffmpeg");
        let keep_split = mode == "split" || mode == "both";
        let do_merge = mode == "merge" || mode == "both";

        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let temp_dir = std::env::temp_dir()
            .join("srt-editor")
            .join(format!("clips-{stamp}"));
        if !keep_split {
            std::fs::create_dir_all(&temp_dir)
                .map_err(|e| format!("cannot create temp dir: {e}"))?;
        }

        let mut clip_paths: Vec<PathBuf> = Vec::with_capacity(ranges.len());
        let mut exported: Vec<String> = Vec::new();
        let total = ranges.len();

        for (i, r) in ranges.iter().enumerate() {
            let dur = (r.end_sec - r.start_sec).max(0.05);
            let file_name = format!("{stem}_clip_{:03}.{ext}", r.index);
            let target = if keep_split {
                out_root.join(&file_name)
            } else {
                temp_dir.join(&file_name)
            };

            let _ = app.emit(
                "clips-progress",
                format!("Cutting clip {}/{total} ({:.2}s–{:.2}s)…", i + 1, r.start_sec, r.end_sec),
            );

            let mut cmd = Command::new(&ffmpeg);
            cmd.args([
                "-y",
                "-ss",
                &format!("{:.3}", r.start_sec),
                "-t",
                &format!("{dur:.3}"),
                "-i",
                &media_path,
                "-vn",
            ]);
            for arg in &codec {
                cmd.arg(arg);
            }
            cmd.arg(&target);

            let out = cmd
                .output()
                .map_err(|e| format!("failed to run ffmpeg: {e}"))?;
            if !out.status.success() {
                let _ = std::fs::remove_dir_all(&temp_dir);
                return Err(format!(
                    "ffmpeg clip {} failed: {}",
                    r.index,
                    String::from_utf8_lossy(&out.stderr).trim()
                ));
            }

            if keep_split {
                exported.push(target.to_string_lossy().into_owned());
            }
            clip_paths.push(target);
        }

        if do_merge {
            let _ = app.emit("clips-progress", "Merging selected clips into one file…");
            let list_dir = if keep_split {
                std::fs::create_dir_all(&temp_dir)
                    .map_err(|e| format!("cannot create temp dir: {e}"))?;
                &temp_dir
            } else {
                &temp_dir
            };
            let list_path = list_dir.join("concat.txt");
            let list_body = build_concat_list(&clip_paths);
            std::fs::write(&list_path, list_body)
                .map_err(|e| format!("cannot write concat list: {e}"))?;

            let merged_path = out_root.join(format!("{stem}_merged.{ext}"));
            let mut cmd = Command::new(&ffmpeg);
            cmd.args(["-y", "-f", "concat", "-safe", "0", "-i"])
                .arg(&list_path);
            for arg in &codec {
                cmd.arg(arg);
            }
            cmd.arg(&merged_path);

            let out = cmd
                .output()
                .map_err(|e| format!("failed to run ffmpeg concat: {e}"))?;
            if !out.status.success() {
                let _ = std::fs::remove_dir_all(&temp_dir);
                return Err(format!(
                    "ffmpeg merge failed: {}",
                    String::from_utf8_lossy(&out.stderr).trim()
                ));
            }
            exported.push(merged_path.to_string_lossy().into_owned());
        }

        let _ = std::fs::remove_dir_all(&temp_dir);
        Ok(ExportClipsResult { files: exported })
    })
    .await
    .map_err(|e| format!("clips task failed: {e}"))?
}

pub fn build_concat_list(paths: &[PathBuf]) -> String {
    paths
        .iter()
        .map(|p| {
            let s = p.to_string_lossy().replace('\'', "'\\''");
            format!("file '{s}'")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn concat_list_formats_paths() {
        let paths = vec![PathBuf::from("C:/tmp/a.wav"), PathBuf::from("C:/tmp/b.wav")];
        let body = build_concat_list(&paths);
        assert_eq!(body, "file 'C:/tmp/a.wav'\nfile 'C:/tmp/b.wav'");
    }
}
