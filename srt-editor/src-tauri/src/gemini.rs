use base64::Engine;
use serde::Serialize;
use serde_json::{json, Value};
use std::time::Duration;

const API_BASE: &str = "https://generativelanguage.googleapis.com/v1beta/models";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(900);
const MAX_RETRIES: usize = 3;

#[derive(Serialize, Clone, Default, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UsageInfo {
    pub input_tokens: u64,
    pub output_tokens: u64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeResponse {
    pub text: String,
    pub usage: UsageInfo,
}

fn segment_schema() -> Value {
    json!({
        "type": "ARRAY",
        "items": {
            "type": "OBJECT",
            "properties": {
                "start": { "type": "NUMBER" },
                "end": { "type": "NUMBER" },
                "text": { "type": "STRING" }
            },
            "required": ["start", "end", "text"]
        }
    })
}

/// Send one audio chunk to a transcription model and return its raw text reply.
///
/// The request runs in Rust rather than the webview: the inline audio payload is
/// several megabytes, which the macOS webview's fetch refuses with "Load failed".
///
/// `api` picks the wire protocol: `gemini` uses inline_data with a response
/// schema, anything else is sent as an OpenAI-compatible chat completion with
/// an `input_audio` part (OpenAI, OpenRouter, local servers). Whether the model
/// actually accepts audio is the provider's answer to give.
#[tauri::command]
pub async fn transcribe_chunk(
    chunk_path: String,
    api: String,
    base_url: String,
    api_key: String,
    model: String,
    prompt: String,
) -> Result<String, String> {
    transcribe_chunk_with_usage(chunk_path, api, base_url, api_key, model, prompt)
        .await
        .map(|r| r.text)
}

#[tauri::command]
pub async fn transcribe_chunk_with_usage(
    chunk_path: String,
    api: String,
    base_url: String,
    api_key: String,
    model: String,
    prompt: String,
) -> Result<TranscribeResponse, String> {
    let bytes =
        std::fs::read(&chunk_path).map_err(|e| format!("cannot read chunk {chunk_path}: {e}"))?;
    let audio_b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    match api.as_str() {
        "gemini" => transcribe_gemini(&audio_b64, &api_key, &model, &prompt).await,
        "anthropic" => Err(
            "Anthropic models cannot read audio — pick another provider for transcription"
                .to_string(),
        ),
        _ => transcribe_openai(&audio_b64, &base_url, &api_key, &model, &prompt).await,
    }
}

fn is_retryable_status(status: reqwest::StatusCode) -> bool {
    status.as_u16() == 429 || status.is_server_error()
}

fn retry_delay(attempt: usize, retry_after_header: Option<&str>) -> Duration {
    if let Some(raw) = retry_after_header {
        if let Ok(secs) = raw.trim().parse::<u64>() {
            return Duration::from_secs(secs.clamp(1, 60));
        }
    }
    match attempt {
        0 => Duration::from_secs(2),
        1 => Duration::from_secs(5),
        _ => Duration::from_secs(10),
    }
}

async fn transcribe_gemini(
    audio_b64: &str,
    api_key: &str,
    model: &str,
    prompt: &str,
) -> Result<TranscribeResponse, String> {
    // Accept "gemini-3.1-pro-preview" or a fully qualified "models/…" name.
    let model_id = model.trim().trim_start_matches("models/");
    let url = format!("{API_BASE}/{model_id}:generateContent");

    let body = json!({
        "contents": [{
            "role": "user",
            "parts": [
                { "text": prompt },
                { "inline_data": { "mime_type": "audio/wav", "data": audio_b64 } }
            ]
        }],
        "generationConfig": {
            "responseMimeType": "application/json",
            "responseSchema": segment_schema()
        }
    });

    let client = reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|e| format!("cannot create HTTP client: {e}"))?;

    for attempt in 0..=MAX_RETRIES {
        let sent = client
            .post(&url)
            .header("x-goog-api-key", api_key.trim())
            .json(&body)
            .send()
            .await;

        let response = match sent {
            Ok(r) => r,
            Err(e) => {
                if attempt < MAX_RETRIES {
                    tokio::time::sleep(retry_delay(attempt, None)).await;
                    continue;
                }
                return Err(format!("request to Gemini failed: {e}"));
            }
        };

        let status = response.status();
        let retry_after = response
            .headers()
            .get(reqwest::header::RETRY_AFTER)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let text = match response.text().await {
            Ok(t) => t,
            Err(e) => {
                if attempt < MAX_RETRIES {
                    tokio::time::sleep(retry_delay(attempt, retry_after.as_deref())).await;
                    continue;
                }
                return Err(format!("cannot read Gemini response: {e}"));
            }
        };

        if !status.is_success() {
            if is_retryable_status(status) && attempt < MAX_RETRIES {
                tokio::time::sleep(retry_delay(attempt, retry_after.as_deref())).await;
                continue;
            }
            return Err(format!("Gemini returned {status}: {}", api_error(&text)));
        }
        return extract_text_and_usage(&text);
    }

    Err("Gemini request failed after retries".to_string())
}

/// OpenAI-compatible chat completion carrying the chunk as an `input_audio`
/// part. Structured output is not portable across these servers, so the reply
/// is free text; the TypeScript side strips fences and validates the JSON.
async fn transcribe_openai(
    audio_b64: &str,
    base_url: &str,
    api_key: &str,
    model: &str,
    prompt: &str,
) -> Result<TranscribeResponse, String> {
    let url = crate::translate::completions_url(base_url);
    let body = json!({
        "model": model.trim(),
        "temperature": 0.2,
        "stream": false,
        "messages": [{
            "role": "user",
            "content": [
                { "type": "text", "text": prompt },
                { "type": "input_audio", "input_audio": { "data": audio_b64, "format": "wav" } }
            ]
        }]
    });

    let client = reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|e| format!("cannot create HTTP client: {e}"))?;

    for attempt in 0..=MAX_RETRIES {
        let mut post = client.post(&url).json(&body);
        if !api_key.trim().is_empty() {
            post = post.bearer_auth(api_key.trim());
        }

        let response = match post.send().await {
            Ok(r) => r,
            Err(e) => {
                if attempt < MAX_RETRIES {
                    tokio::time::sleep(retry_delay(attempt, None)).await;
                    continue;
                }
                return Err(format!("request to {url} failed: {e}"));
            }
        };
        let status = response.status();
        let retry_after = response
            .headers()
            .get(reqwest::header::RETRY_AFTER)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let text = match response.text().await {
            Ok(t) => t,
            Err(e) => {
                if attempt < MAX_RETRIES {
                    tokio::time::sleep(retry_delay(attempt, retry_after.as_deref())).await;
                    continue;
                }
                return Err(format!("cannot read the reply: {e}"));
            }
        };
        if !status.is_success() {
            if is_retryable_status(status) && attempt < MAX_RETRIES {
                tokio::time::sleep(retry_delay(attempt, retry_after.as_deref())).await;
                continue;
            }
            return Err(format!("{url} returned {status}: {}", api_error(&text)));
        }
        let content = crate::translate::openai_content(&text)?;
        let usage = extract_openai_usage(&text);
        return Ok(TranscribeResponse {
            text: content,
            usage,
        });
    }

    Err(format!("request to {url} failed after retries"))
}

fn extract_openai_usage(body: &str) -> UsageInfo {
    let Ok(v) = serde_json::from_str::<Value>(body) else {
        return UsageInfo::default();
    };
    UsageInfo {
        input_tokens: v["usage"]["prompt_tokens"].as_u64().unwrap_or(0),
        output_tokens: v["usage"]["completion_tokens"].as_u64().unwrap_or(0),
    }
}

/// Pull the human-readable message out of an API error envelope.
fn api_error(body: &str) -> String {
    serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|v| v["error"]["message"].as_str().map(str::to_string))
        .unwrap_or_else(|| body.chars().take(300).collect())
}

/// Concatenate the text parts of the first candidate.
pub fn extract_text(body: &str) -> Result<String, String> {
    extract_text_and_usage(body).map(|r| r.text)
}

/// Concatenate the text parts of the first candidate and read `usageMetadata`.
pub fn extract_text_and_usage(body: &str) -> Result<TranscribeResponse, String> {
    let value: Value =
        serde_json::from_str(body).map_err(|e| format!("Gemini response is not JSON: {e}"))?;
    let candidate = value["candidates"]
        .get(0)
        .ok_or_else(|| match value["promptFeedback"]["blockReason"].as_str() {
            Some(reason) => format!("Gemini blocked the request: {reason}"),
            None => "Gemini returned no candidates".to_string(),
        })?;
    let text: String = candidate["content"]["parts"]
        .as_array()
        .map(|parts| {
            parts
                .iter()
                .filter_map(|p| p["text"].as_str())
                .collect::<String>()
        })
        .unwrap_or_default();
    if text.trim().is_empty() {
        let reason = candidate["finishReason"].as_str().unwrap_or("unknown");
        return Err(format!("Gemini returned no text (finishReason: {reason})"));
    }
    let usage = UsageInfo {
        input_tokens: value["usageMetadata"]["promptTokenCount"]
            .as_u64()
            .unwrap_or(0),
        output_tokens: value["usageMetadata"]["candidatesTokenCount"]
            .as_u64()
            .unwrap_or(0),
    };
    Ok(TranscribeResponse { text, usage })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_text_and_usage_metadata() {
        let body = r#"{
            "candidates": [{"content": {"parts": [{"text": "[{\"start\":0,\"end\":1,\"text\":\"hi\"}]"}]}}],
            "usageMetadata": {"promptTokenCount": 1234, "candidatesTokenCount": 56}
        }"#;
        let out = extract_text_and_usage(body).unwrap();
        assert_eq!(out.text, r#"[{"start":0,"end":1,"text":"hi"}]"#);
        assert_eq!(
            out.usage,
            UsageInfo {
                input_tokens: 1234,
                output_tokens: 56
            }
        );
    }

    #[test]
    fn retry_delay_respects_retry_after_and_caps() {
        assert_eq!(retry_delay(0, Some("12")), Duration::from_secs(12));
        assert_eq!(retry_delay(0, Some("300")), Duration::from_secs(60));
        assert_eq!(retry_delay(0, None), Duration::from_secs(2));
        assert_eq!(retry_delay(1, None), Duration::from_secs(5));
        assert_eq!(retry_delay(2, None), Duration::from_secs(10));
    }
}
