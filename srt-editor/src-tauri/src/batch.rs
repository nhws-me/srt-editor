use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;

const MEDIA_EXTENSIONS: &[&str] = &[
    "mp3", "wav", "m4a", "aac", "flac", "ogg", "opus", "mp4", "mov", "mkv", "webm", "avi", "m4v",
];

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScannedMedia {
    pub path: String,
    pub name: String,
    pub srt_path: String,
    pub txt_path: String,
    pub has_srt: bool,
    pub has_txt: bool,
    pub is_cloud_only: bool,
    pub size_bytes: u64,
}

fn is_media_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| MEDIA_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

#[cfg(windows)]
fn check_cloud_only(path: &Path) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_OFFLINE: u32 = 0x0000_1000;
    const FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS: u32 = 0x0040_0000;
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return false;
    };
    let attrs = meta.file_attributes();
    (attrs & FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS) != 0 || (attrs & FILE_ATTRIBUTE_OFFLINE) != 0
}

#[cfg(not(windows))]
fn check_cloud_only(_path: &Path) -> bool {
    false
}

#[tauri::command]
pub fn is_cloud_only(path: String) -> bool {
    check_cloud_only(Path::new(&path))
}

/// Ask Windows OneDrive Files On-Demand to dehydrate a file back to cloud-only
/// (`attrib +U -P <path>`). No-op on non-Windows platforms.
#[tauri::command]
pub fn onedrive_free_space(path: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let out = Command::new("attrib")
            .args(["+U", "-P", &path])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| format!("failed to run attrib: {e}"))?;
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let detail = if !stderr.is_empty() { stderr } else { stdout };
            return Err(format!("attrib +U -P failed: {detail}"));
        }
    }
    #[cfg(not(windows))]
    let _ = path;
    Ok(())
}

fn collect_media_paths(dir: &Path, recursive: bool, out: &mut Vec<PathBuf>) -> Result<(), String> {
    let entries = std::fs::read_dir(dir)
        .map_err(|e| format!("cannot read folder {}: {e}", dir.display()))?;
    for entry in entries {
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        if path.is_dir() {
            if recursive {
                collect_media_paths(&path, true, out)?;
            }
        } else if path.is_file() && is_media_file(&path) {
            out.push(path);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn scan_media_folder(folder: String, recursive: bool) -> Result<Vec<ScannedMedia>, String> {
    let root = Path::new(&folder);
    if !root.is_dir() {
        return Err(format!("not a folder: {folder}"));
    }
    let mut paths = Vec::new();
    collect_media_paths(root, recursive, &mut paths)?;
    paths.sort();

    let items = paths
        .into_iter()
        .map(|p| {
            let srt = p.with_extension("srt");
            let txt = p.with_extension("txt");
            let name = p
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            let size_bytes = std::fs::symlink_metadata(&p).map(|m| m.len()).unwrap_or(0);
            ScannedMedia {
                path: p.to_string_lossy().into_owned(),
                name,
                has_srt: srt.is_file(),
                has_txt: txt.is_file(),
                srt_path: srt.to_string_lossy().into_owned(),
                txt_path: txt.to_string_lossy().into_owned(),
                is_cloud_only: check_cloud_only(&p),
                size_bytes,
            }
        })
        .collect();
    Ok(items)
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UnmatchedTxt {
    pub path: String,
    pub name: String,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AlignFolderScan {
    pub media: Vec<ScannedMedia>,
    pub unmatched_txts: Vec<UnmatchedTxt>,
}

fn collect_txt_paths(dir: &Path, recursive: bool, out: &mut Vec<PathBuf>) -> Result<(), String> {
    let entries = std::fs::read_dir(dir)
        .map_err(|e| format!("cannot read folder {}: {e}", dir.display()))?;
    for entry in entries {
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        if path.is_dir() {
            if recursive {
                collect_txt_paths(&path, true, out)?;
            }
        } else if path.is_file() {
            let is_txt = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|ext| ext.eq_ignore_ascii_case("txt"))
                .unwrap_or(false);
            if is_txt {
                out.push(path);
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub fn scan_align_folder(folder: String, recursive: bool) -> Result<AlignFolderScan, String> {
    let media = scan_media_folder(folder.clone(), recursive)?;
    let root = Path::new(&folder);
    let mut txt_paths = Vec::new();
    collect_txt_paths(root, recursive, &mut txt_paths)?;
    txt_paths.sort();

    let matched_set: std::collections::HashSet<String> = media
        .iter()
        .filter(|m| m.has_txt)
        .map(|m| m.txt_path.to_lowercase())
        .collect();

    let unmatched_txts = txt_paths
        .into_iter()
        .filter(|p| !matched_set.contains(&p.to_string_lossy().to_lowercase()))
        .map(|p| UnmatchedTxt {
            name: p
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default(),
            path: p.to_string_lossy().into_owned(),
        })
        .collect();

    Ok(AlignFolderScan {
        media,
        unmatched_txts,
    })
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VideoFolderScan {
    pub media: Vec<ScannedMedia>,
    pub unmatched_srts: Vec<UnmatchedTxt>,
}

fn collect_ext_paths(
    dir: &Path,
    recursive: bool,
    exts: &[&str],
    out: &mut Vec<PathBuf>,
) -> Result<(), String> {
    let entries = std::fs::read_dir(dir)
        .map_err(|e| format!("cannot read folder {}: {e}", dir.display()))?;
    for entry in entries {
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        if path.is_dir() {
            if recursive {
                collect_ext_paths(&path, true, exts, out)?;
            }
        } else if path.is_file() {
            let matched = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|ext| exts.iter().any(|x| ext.eq_ignore_ascii_case(x)))
                .unwrap_or(false);
            if matched {
                out.push(path);
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub fn scan_video_folder(folder: String, recursive: bool) -> Result<VideoFolderScan, String> {
    let media = scan_media_folder(folder.clone(), recursive)?;
    let root = Path::new(&folder);
    let mut srt_paths = Vec::new();
    collect_ext_paths(root, recursive, &["srt"], &mut srt_paths)?;
    srt_paths.sort();

    let matched_set: std::collections::HashSet<String> = media
        .iter()
        .filter(|m| m.has_srt)
        .map(|m| m.srt_path.to_lowercase())
        .collect();

    let unmatched_srts = srt_paths
        .into_iter()
        .filter(|p| !matched_set.contains(&p.to_string_lossy().to_lowercase()))
        .map(|p| UnmatchedTxt {
            name: p
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default(),
            path: p.to_string_lossy().into_owned(),
        })
        .collect();

    Ok(VideoFolderScan {
        media,
        unmatched_srts,
    })
}

#[tauri::command]
pub fn list_photos_in_folder(folder: String) -> Result<Vec<String>, String> {
    let root = Path::new(&folder);
    if !root.is_dir() {
        return Err(format!("not a folder: {folder}"));
    }
    let mut photos = Vec::new();
    collect_ext_paths(root, false, &["jpg", "jpeg", "png", "webp"], &mut photos)?;
    photos.sort();
    Ok(photos
        .into_iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scans_audio_and_detects_existing_srt_and_txt() {
        let dir = std::env::temp_dir().join(format!(
            "srt-editor-batch-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let sub = dir.join("nested");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(dir.join("ep01.mp3"), b"a").unwrap();
        std::fs::write(dir.join("ep01.srt"), b"1").unwrap();
        std::fs::write(dir.join("notes.md"), b"skip").unwrap();
        std::fs::write(sub.join("ep02.m4a"), b"b").unwrap();
        std::fs::write(sub.join("ep02.txt"), b"t").unwrap();

        let flat = scan_media_folder(dir.to_string_lossy().into_owned(), false).unwrap();
        assert_eq!(flat.len(), 1);
        assert_eq!(flat[0].name, "ep01.mp3");
        assert!(flat[0].has_srt);
        assert!(!flat[0].has_txt);

        let deep = scan_media_folder(dir.to_string_lossy().into_owned(), true).unwrap();
        assert_eq!(deep.len(), 2);
        assert_eq!(deep[1].name, "ep02.m4a");
        assert!(!deep[1].has_srt);
        assert!(deep[1].has_txt);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn scan_align_folder_reports_unmatched_txts() {
        let dir = std::env::temp_dir().join(format!(
            "srt-editor-align-scan-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("ep01.mp3"), b"a").unwrap();
        std::fs::write(dir.join("ep01.txt"), b"t1").unwrap();
        std::fs::write(dir.join("ep02.mp3"), b"b").unwrap();
        std::fs::write(dir.join("ep02_typo.txt"), b"t2").unwrap();

        let res = scan_align_folder(dir.to_string_lossy().into_owned(), false).unwrap();
        assert_eq!(res.media.len(), 2);
        assert!(res.media[0].has_txt);
        assert!(!res.media[1].has_txt);
        assert_eq!(res.unmatched_txts.len(), 1);
        assert_eq!(res.unmatched_txts[0].name, "ep02_typo.txt");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
