pub mod acp;
pub mod align;
pub mod ambient;
pub mod audio;
pub mod batch;
pub mod clips;
mod db;
pub mod export;
mod files;
pub mod gemini;
mod info;
pub mod translate;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle().clone();
            app.manage(db::init(&handle)?);
            audio::purge_old_temp_chunks();
            // Give Windows a real menu bar (File/Edit/View/Window/Help with the
            // standard copy/paste/undo items). macOS already shows a default
            // app menu; Windows shows none unless one is set explicitly.
            app.set_menu(tauri::menu::Menu::default(&handle)?)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            audio::check_ffmpeg,
            audio::extract_audio_chunks,
            audio::cleanup_chunk_dir,
            audio::waveform_peaks,
            batch::scan_media_folder,
            batch::scan_align_folder,
            batch::scan_video_folder,
            batch::list_photos_in_folder,
            batch::onedrive_free_space,
            batch::is_cloud_only,
            clips::export_audio_clips,
            export::export_captioned_video,
            export::font_metric_ratios,
            gemini::transcribe_chunk,
            gemini::transcribe_chunk_with_usage,
            acp::acp_detect_agents,
            acp::acp_ping_agent,
            acp::acp_transcribe_chunk,
            acp::acp_cancel,
            align::check_faster_whisper,
            align::align_whisper_local,
            align::align_whisper_http,
            ambient::check_ambient_python,
            ambient::render_ambient_video,
            ambient::cancel_ambient_video,
            translate::translate_chat,
            translate::list_models,
            files::save_text_file,
            files::read_text_file,
            files::path_exists,
            info::app_info,
            db::db_version,
            db::project_save,
            db::project_list,
            db::project_load,
            db::project_delete,
            db::settings_get,
            db::settings_set,
            db::usage_get_month,
            db::usage_add,
            db::usage_reset_month
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
