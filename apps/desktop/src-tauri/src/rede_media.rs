//! Checked video links, pictures and drawn maths for Rede notes.

use std::collections::{HashMap, VecDeque};
use std::fmt::Write as _;
use std::sync::{Arc, LazyLock, Mutex, Once};
use std::time::Duration;

use base64::Engine as _;
use base64::prelude::BASE64_STANDARD;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

use crate::notes_pdf;
use crate::workspace::Workspace;

const MAX_VIDEO_LINKS: usize = 6;
const MAX_PICTURES: usize = 4;
const MAX_MATH_ITEMS: usize = 100;
// Reserve space for the longest supported data URL prefix and base64 padding.
const PICTURE_MAX_BYTES: usize = ((300 * 1024 - 23) / 4) * 3;
const THUMB_MAX_BYTES: usize = 200 * 1024;
const SEARCH_MAX_BYTES: usize = 1024 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
const COMMAND_TIMEOUT: Duration = Duration::from_secs(8);
const CACHE_LIMIT: usize = 128;
const USER_AGENT: &str = concat!("rede-desktop/", env!("CARGO_PKG_VERSION"));

#[derive(Clone, Debug)]
pub struct HttpResponse {
    pub status: u16,
    pub content_type: Option<String>,
    pub location: Option<String>,
    pub body: Vec<u8>,
}

pub trait Transport: Send + Sync {
    fn get(&self, url: &str, max_bytes: usize) -> Result<HttpResponse, String>;
}

struct UreqTransport {
    agent: ureq::Agent,
}

impl UreqTransport {
    #[allow(deprecated)]
    fn new() -> Self {
        static INSTALL: Once = Once::new();
        INSTALL.call_once(|| {
            let _ = rustls::crypto::ring::default_provider().install_default();
        });
        let crypto = Arc::new(rustls::crypto::ring::default_provider());
        let tls = ureq::tls::TlsConfig::builder()
            .provider(ureq::tls::TlsProvider::Rustls)
            .root_certs(ureq::tls::RootCerts::WebPki)
            .unversioned_rustls_crypto_provider(crypto)
            .build();
        let agent = ureq::Agent::config_builder()
            .user_agent(USER_AGENT)
            .timeout_global(Some(REQUEST_TIMEOUT))
            .max_redirects(0)
            .http_status_as_error(false)
            .tls_config(tls)
            .build()
            .new_agent();
        Self { agent }
    }
}

impl Transport for UreqTransport {
    fn get(&self, url: &str, max_bytes: usize) -> Result<HttpResponse, String> {
        let mut response = self
            .agent
            .get(url)
            .call()
            .map_err(|error| format!("The request could not be made: {error}"))?;
        let status = response.status().as_u16();
        let content_type = response
            .headers()
            .get("content-type")
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        let location = response
            .headers()
            .get("location")
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        let body = if (200..300).contains(&status) {
            response
                .body_mut()
                .with_config()
                .limit(max_bytes as u64)
                .read_to_vec()
                .map_err(|error| match error {
                    ureq::Error::BodyExceedsLimit(_) => "That file is too large.".to_owned(),
                    other => format!("The reply could not be read: {other}"),
                })?
        } else {
            Vec::new()
        };
        Ok(HttpResponse {
            status,
            content_type,
            location,
            body,
        })
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(untagged)]
pub enum VideoCheck {
    Ok {
        id: String,
        url: String,
        title: String,
        channel: String,
        thumb: String,
    },
    Err {
        url: String,
        error: String,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Picture {
    pub title: String,
    pub page: String,
    pub data: String,
    pub credit: String,
    pub license: String,
    pub mime: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct MathItem {
    pub latex: String,
    #[serde(default)]
    pub block: bool,
}

struct Cache {
    entries: HashMap<String, Value>,
    order: VecDeque<String>,
}

impl Cache {
    fn new() -> Self {
        Self {
            entries: HashMap::new(),
            order: VecDeque::new(),
        }
    }

    fn get<T: serde::de::DeserializeOwned>(&self, key: &str) -> Option<T> {
        let value = self.entries.get(key)?.clone();
        serde_json::from_value(value).ok()
    }

    fn insert(&mut self, key: String, value: Value) {
        if !self.entries.contains_key(&key) {
            if self.order.len() >= CACHE_LIMIT
                && let Some(oldest) = self.order.pop_front()
            {
                self.entries.remove(&oldest);
            }
            self.order.push_back(key.clone());
        }
        self.entries.insert(key, value);
    }
}

pub struct Media<T: Transport> {
    transport: T,
    cache: Mutex<Cache>,
    retry_delay: Duration,
}

impl<T: Transport> Media<T> {
    pub fn new(transport: T) -> Self {
        Self::with_retry_delay(transport, Duration::from_millis(200))
    }

    pub fn with_retry_delay(transport: T, retry_delay: Duration) -> Self {
        Self {
            transport,
            cache: Mutex::new(Cache::new()),
            retry_delay,
        }
    }

    fn cache_get<U: serde::de::DeserializeOwned>(&self, key: &str) -> Option<U> {
        self.cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(key)
    }

    fn cache_insert(&self, key: String, value: Value) {
        let mut cache = self
            .cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        cache.insert(key, value);
    }

    fn fetch(&self, url: &str, max_bytes: usize) -> Result<HttpResponse, String> {
        self.fetch_checked(url, max_bytes, false)
    }

    fn fetch_checked(&self, url: &str, max_bytes: usize, openverse_search: bool) -> Result<HttpResponse, String> {
        let mut current = url.to_owned();
        for _ in 0..=5 {
            let parts = parse_url(&current).ok_or("That link is not valid.")?;
            if !matches!(parts.scheme.as_str(), "http" | "https") {
                return Err("Only http and https links are allowed.".into());
            }
            if !is_media_host(&parts.host)
                && !(openverse_search && parts.scheme == "https"
                    && parts.host == "api.openverse.org" && parts.path == "/v1/images/")
            {
                return Err("That link points outside the allowed media sites.".into());
            }
            let response = self.transport.get(&current, max_bytes)?;
            if matches!(response.status, 301 | 302 | 303 | 307 | 308) {
                let location = response
                    .location
                    .filter(|value| !value.trim().is_empty())
                    .ok_or("The link redirected without a destination.")?;
                current = resolve_url(&current, &location)?;
                continue;
            }
            if response.status != 200 {
                return Err(format!("The site answered with status {}.", response.status));
            }
            if response.body.len() > max_bytes {
                return Err("That file is too large.".into());
            }
            return Ok(response);
        }
        Err("The link redirected too many times.".into())
    }

    pub fn check_videos(&self, urls: &[String]) -> Result<Vec<VideoCheck>, String> {
        if urls.len() > MAX_VIDEO_LINKS {
            return Err("Check at most six video links.".into());
        }
        if urls.is_empty() {
            return Ok(Vec::new());
        }
        let results = std::thread::scope(|scope| {
            let handles: Vec<_> = urls
                .iter()
                .map(|url| {
                    let url = url.clone();
                    scope.spawn(move || self.check_video(&url))
                })
                .collect();
            handles
                .into_iter()
                .enumerate()
                .map(|(index, handle)| {
                    handle.join().unwrap_or_else(|_| VideoCheck::Err {
                        url: urls[index].clone(),
                        error: "The video check stopped unexpectedly.".into(),
                    })
                })
                .collect()
        });
        Ok(results)
    }

    fn check_video(&self, raw: &str) -> VideoCheck {
        let (id, canonical) = match parse_video_url(raw) {
            Ok(parsed) => parsed,
            Err(error) => {
                return VideoCheck::Err {
                    url: raw.to_owned(),
                    error,
                }
            }
        };
        let key = format!("video:{canonical}");
        if let Some(cached) = self.cache_get::<VideoCheck>(&key) {
            return cached;
        }
        match self.check_video_live(&id, &canonical) {
            Ok(result) => {
                if let Ok(value) = serde_json::to_value(&result) {
                    self.cache_insert(key, value);
                }
                result
            }
            Err(error) => VideoCheck::Err {
                url: raw.to_owned(),
                error,
            },
        }
    }

    fn check_video_live(&self, id: &str, canonical: &str) -> Result<VideoCheck, String> {
        let oembed_url = format!(
            "https://www.youtube.com/oembed?format=json&url={}",
            percent_encode(canonical)
        );
        let response = self.fetch(&oembed_url, SEARCH_MAX_BYTES)?;
        let data: Value = serde_json::from_slice(&response.body)
            .map_err(|_| "The video service sent an unreadable reply.".to_owned())?;
        let title = data["title"]
            .as_str()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .ok_or("The video has no title.")?
            .to_owned();
        let channel = data["author_name"].as_str().unwrap_or("").trim().to_owned();
        let thumb_url = data["thumbnail_url"]
            .as_str()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .ok_or("The video has no picture.")?;
        let thumb_response = self.fetch(thumb_url, THUMB_MAX_BYTES)?;
        let mime = sniff_checked_picture(
            &thumb_response.body,
            None,
            thumb_response.content_type.as_deref(),
        )?;
        Ok(VideoCheck::Ok {
            id: id.to_owned(),
            url: canonical.to_owned(),
            title,
            channel,
            thumb: data_url(mime, &thumb_response.body),
        })
    }

    pub fn find_pictures(&self, query: &str, limit: usize) -> Result<Vec<Picture>, String> {
        let query = query.trim();
        if query.is_empty() {
            return Err("Enter words to search for pictures.".into());
        }
        let limit = limit.min(MAX_PICTURES);
        if limit == 0 {
            return Ok(Vec::new());
        }
        let key = format!("pictures:{query}:{limit}");
        if let Some(cached) = self.cache_get::<Vec<Picture>>(&key) {
            return Ok(cached);
        }
        let results = self.search_pictures(query, limit)?;
        if !results.is_empty() {
            if let Ok(value) = serde_json::to_value(&results) {
                self.cache_insert(key, value);
            }
        }
        Ok(results)
    }

    fn search_pictures(&self, query: &str, limit: usize) -> Result<Vec<Picture>, String> {
        let url = format!(
            "https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=20&gsrsearch={}&prop=imageinfo&iiprop=url%7Cextmetadata%7Cmime&iiurlwidth=500",
            percent_encode(query)
        );
        let commons = self.commons_json(&url).and_then(|data| {
            let mut candidates = picture_candidates(&data);
            candidates.sort_by_key(|candidate| (candidate.index, candidate.ordinal));
            candidates.sort_by_key(|candidate| other_language(&candidate.title, query));
            self.load_pictures(&candidates, limit)
        });
        if commons.as_ref().is_ok_and(|pictures| !pictures.is_empty()) {
            return commons;
        }
        if let Ok(pictures) = self.openverse_pictures(query, limit) {
            if !pictures.is_empty() {
                return Ok(pictures);
            }
        }
        commons
    }

    fn openverse_pictures(&self, query: &str, limit: usize) -> Result<Vec<Picture>, String> {
        let url = format!(
            "https://api.openverse.org/v1/images/?q={}&source=wikimedia&license=by,by-sa,cc0,pdm&page_size=12",
            percent_encode(query)
        );
        let response = self.fetch_checked(&url, SEARCH_MAX_BYTES, true)?;
        let data: Value = serde_json::from_slice(&response.body)
            .map_err(|_| "The picture service sent an unreadable reply.".to_owned())?;
        let mut ids = Vec::new();
        if let Some(results) = data["results"].as_array() {
            for result in results {
                if let Some(id) = result["foreign_landing_url"].as_str().and_then(commons_page_id) {
                    if !ids.contains(&id) {
                        ids.push(id);
                    }
                }
            }
        }
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let url = format!(
            "https://commons.wikimedia.org/w/api.php?action=query&format=json&pageids={}&prop=imageinfo&iiprop=url%7Cextmetadata%7Cmime&iiurlwidth=500",
            percent_encode(&ids.join("|"))
        );
        let response = self.fetch(&url, SEARCH_MAX_BYTES)?;
        let data: Value = serde_json::from_slice(&response.body)
            .map_err(|_| "The picture service sent an unreadable reply.".to_owned())?;
        if data.get("error").is_some() {
            return Err("The picture service could not look up those pictures.".into());
        }
        let candidates = picture_candidates(&data);
        let mut ordered = Vec::new();
        for id in &ids {
            if let Some(candidate) = candidates.iter().find(|candidate| &candidate.pageid == id) {
                ordered.push(candidate);
            }
        }
        self.load_picture_refs(&ordered, limit)
    }

    fn load_pictures(&self, candidates: &[PictureCandidate], limit: usize) -> Result<Vec<Picture>, String> {
        let refs: Vec<_> = candidates.iter().collect();
        self.load_picture_refs(&refs, limit)
    }

    fn load_picture_refs(&self, candidates: &[&PictureCandidate], limit: usize) -> Result<Vec<Picture>, String> {
        let mut results = Vec::new();
        let mut first_error = None;
        for chunk in candidates.chunks(4) {
            let loaded = std::thread::scope(|scope| {
                let handles: Vec<_> = chunk.iter().map(|candidate| {
                    scope.spawn(move || self.load_picture(candidate))
                }).collect();
                handles.into_iter().map(|handle| {
                    handle.join().unwrap_or_else(|_| Err("The picture load stopped unexpectedly.".into()))
                }).collect::<Vec<_>>()
            });
            for result in loaded {
                match result {
                    Ok(picture) => {
                        results.push(picture);
                        if results.len() == limit {
                            return Ok(results);
                        }
                    }
                    Err(error) => {
                        if first_error.is_none() {
                            first_error = Some(error);
                        }
                    }
                }
            }
        }
        if results.is_empty() {
            if let Some(error) = first_error {
                return Err(error);
            }
        }
        Ok(results)
    }

    fn load_picture(&self, candidate: &PictureCandidate) -> Result<Picture, String> {
        let response = self.fetch(&candidate.fetch_url, PICTURE_MAX_BYTES)?;
        let mime = sniff_checked_picture(
            &response.body,
            Some(&candidate.declared_mime),
            response.content_type.as_deref(),
        )?;
        Ok(Picture {
            title: clean_picture_title(&candidate.title),
            page: candidate.page.clone(),
            data: data_url(mime, &response.body),
            credit: candidate.credit.clone(),
            license: candidate.license.clone(),
            mime: mime.to_owned(),
        })
    }

    fn commons_json(&self, url: &str) -> Result<Value, String> {
        for attempt in 0..2 {
            let response = self.fetch(url, SEARCH_MAX_BYTES)?;
            let value: Value = serde_json::from_slice(&response.body)
                .map_err(|_| "The picture service sent an unreadable reply.".to_owned())?;
            if value.pointer("/error/code").and_then(Value::as_str)
                == Some("cirrussearch-too-busy-error")
            {
                if attempt == 0 {
                    std::thread::sleep(self.retry_delay);
                    continue;
                }
                return Err("busy".into());
            }
            if let Some(error) = value.get("error") {
                let code = error["code"].as_str().unwrap_or("unknown");
                return Err(format!("The picture search failed ({code})."));
            }
            return Ok(value);
        }
        Err("busy".into())
    }
}

fn service() -> &'static Media<UreqTransport> {
    static SERVICE: LazyLock<Media<UreqTransport>> =
        LazyLock::new(|| Media::new(UreqTransport::new()));
    &SERVICE
}

#[tauri::command]
pub async fn rede_video_check(
    workspace: State<'_, Workspace>,
    urls: Vec<String>,
) -> Result<Vec<VideoCheck>, String> {
    let workspace = workspace.inner().clone();
    let work = tauri::async_runtime::spawn_blocking(move || {
        crate::chat::ensure_chat_allowed(&workspace, None)?;
        service().check_videos(&urls)
    });
    bounded(work).await
}

#[tauri::command]
pub async fn rede_find_pictures(
    workspace: State<'_, Workspace>,
    query: String,
    limit: usize,
) -> Result<Vec<Picture>, String> {
    let workspace = workspace.inner().clone();
    let work = tauri::async_runtime::spawn_blocking(move || {
        crate::chat::ensure_chat_allowed(&workspace, None)?;
        service().find_pictures(&query, limit)
    });
    bounded(work).await
}

#[tauri::command]
pub async fn rede_open_link(
    workspace: State<'_, Workspace>,
    url: String,
) -> Result<(), String> {
    let workspace = workspace.inner().clone();
    let work = tauri::async_runtime::spawn_blocking(move || {
        crate::chat::ensure_chat_allowed(&workspace, None)?;
        let target = validate_link(&url)?;
        notes_pdf::open_with_default_app(std::ffi::OsStr::new(&target))
            .map_err(|_| "Could not open the link in your browser.".to_owned())
    });
    bounded(work).await
}

#[tauri::command]
pub async fn rede_math(items: Vec<MathItem>) -> Result<Vec<Option<String>>, String> {
    let work = tauri::async_runtime::spawn_blocking(move || render_math_items(items));
    bounded(work).await
}

async fn bounded<T: Send + 'static>(
    work: tauri::async_runtime::JoinHandle<Result<T, String>>,
) -> Result<T, String> {
    let joined = tokio::time::timeout(COMMAND_TIMEOUT, work)
        .await
        .map_err(|_| "The request took too long.".to_owned())?
        .map_err(|error| format!("The request could not finish: {error}"))?;
    joined
}

fn render_math_items(items: Vec<MathItem>) -> Result<Vec<Option<String>>, String> {
    if items.len() > MAX_MATH_ITEMS {
        return Err("Render at most 100 formulas.".into());
    }
    Ok(items
        .into_iter()
        .map(|item| {
            if item.block {
                notes_pdf::render_formula_svg(&item.latex)
            } else {
                notes_pdf::render_inline_math_svg(&item.latex, "#111827")
            }
        })
        .collect())
}

struct UrlParts {
    scheme: String,
    authority: String,
    host: String,
    path: String,
    query: Option<String>,
}

fn parse_url(raw: &str) -> Option<UrlParts> {
    if raw.is_empty()
        || raw
            .chars()
            .any(|character| character.is_control() || character.is_whitespace())
    {
        return None;
    }
    let (scheme, rest) = raw.split_once("://")?;
    if scheme.is_empty()
        || !scheme.as_bytes()[0].is_ascii_alphabetic()
        || !scheme
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'-' | b'.'))
    {
        return None;
    }
    let end = rest
        .find(|character| matches!(character, '/' | '?' | '#'))
        .unwrap_or(rest.len());
    let authority = &rest[..end];
    if authority.is_empty() || authority.contains('@') || authority.contains('\\') {
        return None;
    }
    let remainder = &rest[end..];
    let remainder = remainder.split('#').next().unwrap_or(remainder);
    let (path, query) = match remainder.split_once('?') {
        Some((path, query)) => (path.to_owned(), Some(query.to_owned())),
        None => (remainder.to_owned(), None),
    };
    let host_part = match authority.rsplit_once(':') {
        Some((host, port)) => {
            if port.is_empty() || !port.bytes().all(|byte| byte.is_ascii_digit()) {
                return None;
            }
            host
        }
        None => authority,
    };
    if host_part.is_empty()
        || host_part.contains(':')
        || host_part.contains('[')
        || host_part.contains(']')
    {
        return None;
    }
    let host = host_part.to_ascii_lowercase();
    if !host
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_'))
    {
        return None;
    }
    let scheme = scheme.to_ascii_lowercase();
    Some(UrlParts {
        scheme,
        authority: authority.to_owned(),
        host,
        path: if path.is_empty() { "/".into() } else { path },
        query,
    })
}

fn host_matches(host: &str, domain: &str) -> bool {
    host == domain
        || host
            .strip_suffix(domain)
            .is_some_and(|prefix| prefix.ends_with('.'))
}

fn is_youtube_host(host: &str) -> bool {
    host_matches(host, "youtube.com") || host_matches(host, "youtube-nocookie.com")
}

fn is_youtu_be_host(host: &str) -> bool {
    host_matches(host, "youtu.be")
}

fn is_media_host(host: &str) -> bool {
    host_matches(host, "youtube.com")
        || host_matches(host, "ytimg.com")
        || host_matches(host, "wikimedia.org")
}

fn valid_video_id(id: &str) -> bool {
    id.len() == 11
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn query_value<'a>(query: &'a str, name: &str) -> Option<&'a str> {
    query.split('&').find_map(|pair| {
        let (key, value) = pair.split_once('=')?;
        (key == name).then_some(value)
    })
}

fn parse_video_url(raw: &str) -> Result<(String, String), String> {
    let parts = parse_url(raw).ok_or("That is not a valid video link.")?;
    if !matches!(parts.scheme.as_str(), "http" | "https") {
        return Err("Only YouTube links are supported.".into());
    }
    let id = if is_youtu_be_host(&parts.host) {
        let segment = parts.path.strip_prefix('/').unwrap_or(&parts.path);
        let segment = segment.strip_suffix('/').unwrap_or(segment);
        if segment.contains('/') || !valid_video_id(segment) {
            return Err("That is not a valid YouTube video link.".into());
        }
        segment.to_owned()
    } else if is_youtube_host(&parts.host) {
        let path = parts
            .path
            .strip_suffix('/')
            .unwrap_or(&parts.path)
            .to_owned();
        if path == "/watch" {
            let value = parts
                .query
                .as_deref()
                .and_then(|query| query_value(query, "v"))
                .ok_or("That YouTube link has no video id.")?;
            if !valid_video_id(value) {
                return Err("That YouTube video id is not valid.".into());
            }
            value.to_owned()
        } else if let Some(rest) = path.strip_prefix("/shorts/") {
            if rest.contains('/') || !valid_video_id(rest) {
                return Err("That YouTube video id is not valid.".into());
            }
            rest.to_owned()
        } else if let Some(rest) = path.strip_prefix("/embed/") {
            if rest.contains('/') || !valid_video_id(rest) {
                return Err("That YouTube video id is not valid.".into());
            }
            rest.to_owned()
        } else {
            return Err("Use a YouTube watch, shorts, embed or youtu.be link.".into());
        }
    } else {
        return Err("Only YouTube links are supported.".into());
    };
    let watch = format!("https://www.youtube.com/watch?v={id}");
    Ok((id, watch))
}

fn validate_link(raw: &str) -> Result<String, String> {
    if raw.chars().count() > 2000 {
        return Err("That link is too long.".into());
    }
    if raw.is_empty() {
        return Err("That link is empty.".into());
    }
    if raw.chars().any(char::is_control) {
        return Err("That link contains control characters.".into());
    }
    if raw.contains('\\') {
        return Err("That link is not valid.".into());
    }
    let parts = parse_url(raw).ok_or("That link is not valid.")?;
    if !matches!(parts.scheme.as_str(), "http" | "https") {
        return Err("Only http and https links can be opened.".into());
    }
    Ok(raw.to_owned())
}

fn resolve_url(base: &str, location: &str) -> Result<String, String> {
    let location = location.trim();
    if location.is_empty()
        || location
            .chars()
            .any(|character| character.is_control() || character.is_whitespace())
    {
        return Err("The redirect destination is not valid.".into());
    }
    if location.starts_with("http://") || location.starts_with("https://") {
        return Ok(location.to_owned());
    }
    let parts = parse_url(base).ok_or("The redirect source is not valid.")?;
    if location.starts_with("//") {
        return Ok(format!("{}:{location}", parts.scheme));
    }
    let origin = format!("{}://{}", parts.scheme, parts.authority);
    if location.starts_with('/') {
        return Ok(format!("{origin}{location}"));
    }
    let directory = parts
        .path
        .rsplit_once('/')
        .map(|(dir, _)| dir)
        .unwrap_or("");
    let separator = if directory.is_empty() { "" } else { "/" };
    Ok(format!("{origin}{directory}{separator}{location}"))
}

fn normalize_mime(raw: &str) -> String {
    let value = raw.split(';').next().unwrap_or(raw).trim().to_ascii_lowercase();
    if value == "image/jpg" {
        "image/jpeg".to_owned()
    } else {
        value
    }
}

fn sniff_checked_picture(
    bytes: &[u8],
    declared: Option<&str>,
    content_type: Option<&str>,
) -> Result<&'static str, String> {
    let (mime, _) = crate::attachments::detect_image_mime(bytes)
        .ok_or("The picture is not a valid image.")?;
    if !matches!(mime, "image/png" | "image/jpeg" | "image/webp") {
        return Err("That picture type is not supported.".into());
    }
    if let Some(declared) = declared.map(normalize_mime).filter(|value| !value.is_empty()) {
        if declared == "image/svg+xml" {
            if mime != "image/png" {
                return Err("The SVG picture did not come as a PNG thumbnail.".into());
            }
        } else if declared != mime {
            return Err("The picture bytes do not match the picture type.".into());
        }
    }
    if let Some(content_type) = content_type.map(normalize_mime).filter(|value| !value.is_empty())
        && content_type != mime
    {
        return Err("The picture bytes do not match the picture type.".into());
    }
    Ok(mime)
}

fn data_url(mime: &str, bytes: &[u8]) -> String {
    format!("data:{mime};base64,{}", BASE64_STANDARD.encode(bytes))
}

fn percent_encode(input: &str) -> String {
    let mut out = String::new();
    for byte in input.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(char::from(*byte));
        } else {
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

fn percent_encode_path(input: &str) -> String {
    let mut out = String::new();
    for byte in input.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~' | b':') {
            out.push(char::from(*byte));
        } else {
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

fn strip_tags(input: &str) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    for character in input.chars() {
        if in_tag {
            if character == '>' {
                in_tag = false;
                out.push(' ');
            }
        } else if character == '<' {
            in_tag = true;
        } else {
            out.push(character);
        }
    }
    out
}

fn decode_entities(input: &str) -> String {
    let mut out = String::new();
    let mut rest = input;
    while let Some(position) = rest.find('&') {
        out.push_str(&rest[..position]);
        let after = &rest[position + 1..];
        let decoded = after.find(';').and_then(|semicolon| {
            if semicolon > 12 {
                return None;
            }
            let entity = &after[..semicolon];
            let value = match entity {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some(' '),
                "ndash" => Some('–'),
                "mdash" => Some('—'),
                _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                    u32::from_str_radix(&entity[2..], 16)
                        .ok()
                        .and_then(char::from_u32)
                }
                _ if entity.starts_with('#') => {
                    entity[1..].parse::<u32>().ok().and_then(char::from_u32)
                }
                _ => None,
            };
            value.map(|character| (character, semicolon))
        });
        if let Some((character, semicolon)) = decoded {
            out.push(character);
            rest = &after[semicolon + 1..];
        } else {
            out.push('&');
            rest = after;
        }
    }
    out.push_str(rest);
    out
}

fn collapse_whitespace(input: &str) -> String {
    let mut out = String::new();
    for word in input.split_whitespace() {
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(word);
    }
    out
}

fn clean_credit(raw: &str) -> String {
    let plain = collapse_whitespace(&decode_entities(&strip_tags(raw)));
    plain.chars().take(300).collect()
}

fn license_allowed(raw: &str) -> bool {
    let plain = collapse_whitespace(&decode_entities(&strip_tags(raw)));
    let value = plain.trim().to_ascii_lowercase();
    if value.is_empty() {
        return false;
    }
    if value.starts_with("public domain")
        || value == "pd"
        || value.starts_with("pd-")
        || value.starts_with("pd ")
    {
        return true;
    }
    if value == "cc0"
        || value.starts_with("cc0 ")
        || value.starts_with("cc0-")
        || value.starts_with("cc zero")
        || value.starts_with("cc-zero")
    {
        return true;
    }
    let rest = if let Some(rest) = value.strip_prefix("cc by") {
        rest
    } else if let Some(rest) = value.strip_prefix("cc-by") {
        rest
    } else {
        return false;
    };
    let rest = rest.trim_start_matches([' ', '-', '_']);
    if rest.is_empty() {
        return true;
    }
    let tokens: Vec<&str> = rest
        .split(|character: char| matches!(character, '-' | '_' | ' '))
        .filter(|token| !token.is_empty())
        .collect();
    let mut index = 0;
    if tokens.get(index) == Some(&"sa") {
        index += 1;
    }
    if index == tokens.len() {
        return true;
    }
    let remaining = &tokens[index..];
    remaining.len() <= 2
        && remaining.iter().all(|token| {
            token.chars().any(|character| character.is_ascii_digit())
                && token
                    .chars()
                    .all(|character| character.is_ascii_digit() || character == '.')
        })
}

fn ext_value(extmetadata: &Value, key: &str) -> String {
    match extmetadata.get(key) {
        Some(Value::String(value)) => value.clone(),
        Some(value) => value
            .get("value")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned(),
        None => String::new(),
    }
}

fn commons_page_id(url: &str) -> Option<String> {
    let parts = parse_url(url)?;
    if parts.scheme != "https" || parts.host != "commons.wikimedia.org" {
        return None;
    }
    let mut ids = parts.query.as_deref()?.split('&').filter_map(|part| {
        let (key, value) = part.split_once('=')?;
        (key == "curid").then_some(value)
    });
    let id = ids.next()?;
    if id.is_empty() || !id.bytes().all(|byte| byte.is_ascii_digit()) || ids.next().is_some() {
        return None;
    }
    Some(id.to_owned())
}

fn clean_picture_title(title: &str) -> String {
    let name = title.strip_prefix("File:").unwrap_or(title);
    let name = match name.rsplit_once('.') {
        Some((stem, ext)) if matches!(ext.to_ascii_lowercase().as_str(), "png" | "jpg" | "jpeg" | "webp" | "svg" | "gif" | "tif" | "tiff") => stem,
        _ => name,
    };
    let cleaned = collapse_whitespace(&name.replace('_', " "));
    if cleaned.is_empty() { title.to_owned() } else { cleaned }
}

fn other_language(title: &str, query: &str) -> bool {
    const LANGUAGES: &[(&str, &[&str])] = &[
        ("ar", &["arabic"]), ("bn", &["bengali"]), ("de", &["german"]),
        ("es", &["spanish"]), ("fa", &["persian", "farsi"]), ("fr", &["french"]),
        ("he", &["hebrew"]), ("hi", &["hindi"]), ("id", &["indonesian"]),
        ("it", &["italian"]), ("ja", &["japanese"]), ("ko", &["korean"]),
        ("ku", &["kurdish"]), ("ms", &["malay"]), ("my", &["burmese"]),
        ("nl", &["dutch"]), ("pl", &["polish"]), ("pt", &["portuguese"]),
        ("ru", &["russian"]), ("ta", &["tamil"]), ("te", &["telugu"]),
        ("th", &["thai"]), ("tr", &["turkish"]), ("uk", &["ukrainian"]),
        ("ur", &["urdu"]), ("vi", &["vietnamese"]), ("zh", &["chinese"]),
    ];
    let cleaned = clean_picture_title(title);
    let words: Vec<_> = cleaned.split(|c: char| c.is_whitespace() || c == '_' || c == '-')
        .filter(|word| !word.is_empty()).collect();
    let Some(last) = words.last() else { return false; };
    let lower = last.to_ascii_lowercase();
    let query_words: Vec<_> = query.split(|c: char| !c.is_alphabetic())
        .filter(|word| !word.is_empty()).map(str::to_lowercase).collect();
    LANGUAGES.iter().any(|(code, names)| {
        let marked = (words.len() >= 2 && *last == *code) || names.contains(&lower.as_str());
        marked && !query_words.iter().any(|word| word.as_str() == *code || names.contains(&word.as_str()))
    })
}

fn picture_candidates(data: &Value) -> Vec<PictureCandidate> {
    let mut candidates = Vec::new();
    if let Some(pages) = data.pointer("/query/pages") {
        if let Some(object) = pages.as_object() {
            for (ordinal, (pageid, page)) in object.iter().enumerate() {
                if let Some(candidate) = picture_candidate(ordinal, pageid.clone(), page) {
                    candidates.push(candidate);
                }
            }
        } else if let Some(array) = pages.as_array() {
            for (ordinal, page) in array.iter().enumerate() {
                let pageid = page["pageid"].as_i64().unwrap_or(ordinal as i64 + 1);
                if let Some(candidate) = picture_candidate(ordinal, pageid.to_string(), page) {
                    candidates.push(candidate);
                }
            }
        }
    }
    candidates
}

struct PictureCandidate {
    pageid: String,
    ordinal: usize,
    index: i64,
    title: String,
    page: String,
    fetch_url: String,
    declared_mime: String,
    credit: String,
    license: String,
}

fn infer_mime_from_url(url: &str) -> String {
    let path = url
        .split('?')
        .next()
        .unwrap_or(url)
        .rsplit('/')
        .next()
        .unwrap_or("");
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".png") {
        "image/png".into()
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg".into()
    } else if lower.ends_with(".webp") {
        "image/webp".into()
    } else if lower.ends_with(".svg") {
        "image/svg+xml".into()
    } else {
        String::new()
    }
}

fn picture_candidate(ordinal: usize, pageid: String, page_value: &Value) -> Option<PictureCandidate> {
    let title = page_value["title"]
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty())?
        .to_owned();
    let info = page_value["imageinfo"].as_array()?.first()?;
    let thumb_url = info["thumburl"]
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let original_url = info["url"]
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let mut declared_mime = normalize_mime(info["mime"].as_str().unwrap_or(""));
    if declared_mime.is_empty() {
        declared_mime = original_url
            .map(infer_mime_from_url)
            .filter(|value| !value.is_empty())
            .or_else(|| thumb_url.map(infer_mime_from_url))
            .unwrap_or_default();
    }
    if !matches!(
        declared_mime.as_str(),
        "image/png" | "image/jpeg" | "image/webp" | "image/svg+xml"
    ) {
        return None;
    }
    let extmetadata = info.get("extmetadata").unwrap_or(&Value::Null);
    let raw_license = ["LicenseShortName", "License", "UsageTerms"]
        .into_iter()
        .map(|key| ext_value(extmetadata, key))
        .find(|value| !value.trim().is_empty())?;
    if !license_allowed(&raw_license) {
        return None;
    }
    let license = collapse_whitespace(&decode_entities(&strip_tags(&raw_license)));
    let mut credit = clean_credit(&ext_value(extmetadata, "Artist"));
    if credit.is_empty() {
        credit = clean_credit(&ext_value(extmetadata, "Credit"));
    }
    let fetch_url = if declared_mime == "image/svg+xml" {
        thumb_url?.to_owned()
    } else {
        thumb_url.or(original_url)?.to_owned()
    };
    let page = info["descriptionurl"]
        .as_str()
        .or_else(|| page_value["descriptionurl"].as_str())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| {
            format!(
                "https://commons.wikimedia.org/wiki/{}",
                percent_encode_path(&title.replace(' ', "_"))
            )
        });
    Some(PictureCandidate {
        pageid,
        ordinal,
        index: page_value["index"].as_i64().unwrap_or(i64::MAX),
        title,
        page,
        fetch_url,
        declared_mime,
        credit,
        license,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    const JPEG: &[u8] = &[0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00];
    const WEBP: &[u8] = b"RIFF\x00\x00\x00\x00WEBP";

    struct CannedTransport {
        handler: Box<dyn Fn(&str) -> Result<HttpResponse, String> + Send + Sync>,
        calls: Mutex<Vec<String>>,
    }

    impl CannedTransport {
        fn new(
            handler: impl Fn(&str) -> Result<HttpResponse, String> + Send + Sync + 'static,
        ) -> Self {
            Self {
                handler: Box::new(handler),
                calls: Mutex::new(Vec::new()),
            }
        }

        fn calls(&self) -> Vec<String> {
            self.calls.lock().unwrap().clone()
        }
    }

    impl Transport for CannedTransport {
        fn get(&self, url: &str, _max_bytes: usize) -> Result<HttpResponse, String> {
            self.calls.lock().unwrap().push(url.to_owned());
            (self.handler)(url)
        }
    }

    fn response(body: Vec<u8>, content_type: Option<&str>) -> HttpResponse {
        HttpResponse {
            status: 200,
            content_type: content_type.map(str::to_owned),
            location: None,
            body,
        }
    }

    fn json_response(value: Value) -> HttpResponse {
        response(
            serde_json::to_vec(&value).unwrap(),
            Some("application/json"),
        )
    }

    fn busy_response() -> HttpResponse {
        json_response(json!({"error": {"code": "cirrussearch-too-busy-error"}}))
    }

    fn page(
        pageid: i64,
        title: &str,
        mime: &str,
        thumb: Option<&str>,
        original: &str,
        license: &str,
        artist: &str,
    ) -> Value {
        let mut info = json!({
            "descriptionurl": format!("https://commons.wikimedia.org/wiki/{}", title.replace(' ', "_")),
            "mime": mime,
            "url": original,
            "extmetadata": {
                "LicenseShortName": {"value": license},
                "Artist": {"value": artist},
            }
        });
        if let Some(thumb) = thumb {
            info["thumburl"] = json!(thumb);
        }
        json!({
            "pageid": pageid,
            "index": pageid,
            "title": title,
            "imageinfo": [info]
        })
    }

    fn commons_response(pages: Vec<Value>) -> Value {
        let mut object = serde_json::Map::new();
        for page in pages {
            let id = page["pageid"].as_i64().unwrap_or(1).to_string();
            object.insert(id, page);
        }
        json!({"query": {"pages": Value::Object(object)}})
    }

    #[test]
    fn parses_real_video_links_and_rejects_lookalikes() {
        let id = "dQw4w9WgXcQ";
        let canonical = format!("https://www.youtube.com/watch?v={id}");
        for raw in [
            format!("https://www.youtube.com/watch?v={id}"),
            format!("https://www.youtube.com/watch?t=10&v={id}&list=x"),
            format!("https://m.youtube.com/watch?v={id}"),
            format!("https://youtube.com/watch?v={id}"),
            format!("https://youtu.be/{id}?si=abc"),
            format!("https://www.youtu.be/{id}"),
            format!("https://www.youtube.com/shorts/{id}"),
            format!("https://www.youtube.com/embed/{id}"),
            format!("https://www.youtube-nocookie.com/embed/{id}"),
        ] {
            let (parsed_id, watch) = parse_video_url(&raw).unwrap_or_else(|error| panic!("{raw}: {error}"));
            assert_eq!(parsed_id, id);
            assert_eq!(watch, canonical);
        }
        for raw in [
            format!("https://www.youtube.com.evil.test/watch?v={id}"),
            format!("https://evil.test/youtube/watch?v={id}"),
            format!("https://notyoutube.com/watch?v={id}"),
            format!("https://youtube.com@evil.test/watch?v={id}"),
            format!("javascript:alert('{id}')"),
            format!("https://www.youtube.com/watch?v={}", &id[..10]),
            format!("https://www.youtube.com/watch?v={id}X"),
            format!("https://www.youtube.com/watch?v=dQw4w9WgX%Q"),
            format!("https://youtu.be/{id}/extra"),
            format!("https://www.youtube.com/shorts/"),
            format!("https://www.youtube.com/watch"),
            format!("file:///watch?v={id}"),
        ] {
            assert!(parse_video_url(&raw).is_err(), "{raw} should be rejected");
        }
    }

    #[test]
    fn video_check_returns_a_checked_data_url_or_an_error_entry() {
        let oembed_url = "https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQw4w9WgXcQ";
        let thumb_url = "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg";
        let transport = CannedTransport::new(move |url: &str| {
            if url == oembed_url {
                Ok(json_response(json!({
                    "title": "A checked video",
                    "author_name": "A Channel",
                    "thumbnail_url": thumb_url
                })))
            } else if url == thumb_url {
                Ok(response(JPEG.to_vec(), Some("image/jpeg")))
            } else {
                Err(format!("unexpected request {url}"))
            }
        });
        let media = Media::with_retry_delay(transport, Duration::ZERO);
        let results = media
            .check_videos(&[
                "https://youtu.be/dQw4w9WgXcQ".into(),
                "https://www.youtube.com.evil.test/watch?v=dQw4w9WgXcQ".into(),
                "https://www.youtube.com/watch?v=bad".into(),
            ])
            .unwrap();
        assert_eq!(results.len(), 3);
        match &results[0] {
            VideoCheck::Ok {
                id,
                url,
                title,
                channel,
                thumb,
            } => {
                assert_eq!(id, "dQw4w9WgXcQ");
                assert_eq!(url, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
                assert_eq!(title, "A checked video");
                assert_eq!(channel, "A Channel");
                assert!(thumb.starts_with("data:image/jpeg;base64,"));
            }
            other => panic!("expected a checked video, got {other:?}"),
        }
        for result in &results[1..] {
            assert!(matches!(result, VideoCheck::Err { .. }));
        }
        let seven: Vec<String> = (0..7).map(|n| format!("https://youtu.be/dQw4w9WgXc{n}")).collect();
        assert!(media.check_videos(&seven).is_err());
    }

    #[test]
    fn video_check_rejects_a_missing_video_and_an_oversized_thumbnail() {
        let oembed_url = "https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQw4w9WgXcQ";
        let transport = CannedTransport::new(move |url: &str| {
            if url == oembed_url {
                Ok(json_response(json!({
                    "title": "Big picture",
                    "author_name": "Channel",
                    "thumbnail_url": "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"
                })))
            } else {
                let mut large = PNG.to_vec();
                large.resize(THUMB_MAX_BYTES + 1, 0);
                Ok(response(large, Some("image/png")))
            }
        });
        let media = Media::with_retry_delay(transport, Duration::ZERO);
        let results = media
            .check_videos(&["https://www.youtube.com/watch?v=dQw4w9WgXcQ".into()])
            .unwrap();
        assert!(matches!(&results[0], VideoCheck::Err { error, .. } if error.contains("large")));
    }

    #[test]
    fn picture_search_filters_licences_and_cleans_credits() {
        let pages = vec![
            page(
                1,
                "File:Public.png",
                "image/png",
                Some("https://upload.wikimedia.org/a.png"),
                "https://upload.wikimedia.org/a.png",
                "Public domain",
                "<a href=\"//commons.wikimedia.org/wiki/User:Jane\">Jane &amp; Doe</a>",
            ),
            page(
                2,
                "File:Zero.webp",
                "image/webp",
                Some("https://upload.wikimedia.org/b.webp"),
                "https://upload.wikimedia.org/b.webp",
                "CC0 1.0",
                "Someone",
            ),
            page(
                3,
                "File:By.jpg",
                "image/jpeg",
                Some("https://upload.wikimedia.org/c.jpg"),
                "https://upload.wikimedia.org/c.jpg",
                "CC BY 4.0",
                "Author C",
            ),
            page(
                4,
                "File:BySa.png",
                "image/png",
                Some("https://upload.wikimedia.org/d.png"),
                "https://upload.wikimedia.org/d.png",
                "CC BY-SA 4.0",
                "Author D",
            ),
            page(
                5,
                "File:NonCommercial.png",
                "image/png",
                Some("https://upload.wikimedia.org/e.png"),
                "https://upload.wikimedia.org/e.png",
                "CC BY-NC 4.0",
                "Nope",
            ),
            page(
                6,
                "File:Gfdl.png",
                "image/png",
                Some("https://upload.wikimedia.org/f.png"),
                "https://upload.wikimedia.org/f.png",
                "GFDL",
                "Nope",
            ),
        ];
        let transport = CannedTransport::new(move |url: &str| {
            if url.starts_with("https://commons.wikimedia.org/w/api.php?") {
                Ok(json_response(commons_response(pages.clone())))
            } else if url.ends_with("a.png") || url.ends_with("d.png") {
                Ok(response(PNG.to_vec(), Some("image/png")))
            } else if url.ends_with("b.webp") {
                Ok(response(WEBP.to_vec(), Some("image/webp")))
            } else if url.ends_with("c.jpg") {
                Ok(response(JPEG.to_vec(), Some("image/jpeg")))
            } else {
                panic!("rejected picture was requested: {url}")
            }
        });
        let media = Media::with_retry_delay(transport, Duration::ZERO);
        let pictures = media.find_pictures("history pictures", 10).unwrap();
        assert_eq!(pictures.len(), 4);
        assert_eq!(pictures[0].credit, "Jane & Doe");
        assert_eq!(pictures[0].license, "Public domain");
        assert_eq!(pictures[0].mime, "image/png");
        assert!(pictures[0].data.starts_with("data:image/png;base64,"));
        assert_eq!(pictures[1].mime, "image/webp");
        assert_eq!(pictures[2].mime, "image/jpeg");
        assert_eq!(pictures[3].license, "CC BY-SA 4.0");
        let calls = media.transport.calls();
        assert!(calls.iter().all(|url| !url.contains("e.png") && !url.contains("f.png")));
        assert!(calls.iter().filter(|url| url.starts_with("https://commons.wikimedia.org/")).all(|url| {
            url.contains("gsrsearch=history%20pictures") && url.contains("iiurlwidth=500")
        }));
        media.find_pictures("history pictures", 10).unwrap();
        assert_eq!(media.transport.calls().len(), calls.len(), "search result should be cached");
    }

    #[test]
    fn picture_search_uses_the_png_thumbnail_for_svg_files() {
        let thumb = "https://upload.wikimedia.org/svg/thumb.png";
        let original = "https://upload.wikimedia.org/svg/drawing.svg";
        let pages = vec![page(
            1,
            "File:Drawing.svg",
            "image/svg+xml",
            Some(thumb),
            original,
            "CC BY-SA 3.0",
            "Drawer",
        )];
        let transport = CannedTransport::new(move |url: &str| {
            if url.starts_with("https://commons.wikimedia.org/") {
                Ok(json_response(commons_response(pages.clone())))
            } else if url == thumb {
                Ok(response(PNG.to_vec(), Some("image/png")))
            } else {
                panic!("original SVG should never be requested: {url}")
            }
        });
        let media = Media::with_retry_delay(transport, Duration::ZERO);
        let pictures = media.find_pictures("geometry diagram", 4).unwrap();
        assert_eq!(pictures.len(), 1);
        assert_eq!(pictures[0].mime, "image/png");
        assert!(pictures[0].data.starts_with("data:image/png;base64,"));
        assert_eq!(media.transport.calls()[1], thumb);
    }

    #[test]
    fn picture_search_retries_once_when_the_search_is_busy() {
        let attempts = Arc::new(AtomicUsize::new(0));
        let counter = attempts.clone();
        let pages = vec![page(
            1,
            "File:One.png",
            "image/png",
            Some("https://upload.wikimedia.org/one.png"),
            "https://upload.wikimedia.org/one.png",
            "CC0",
            "Author",
        )];
        let transport = CannedTransport::new(move |url: &str| {
            if url.starts_with("https://commons.wikimedia.org/") {
                let attempt = counter.fetch_add(1, Ordering::SeqCst);
                if attempt == 0 {
                    Ok(busy_response())
                } else {
                    Ok(json_response(commons_response(pages.clone())))
                }
            } else if url.ends_with("one.png") {
                Ok(response(PNG.to_vec(), Some("image/png")))
            } else {
                Err(format!("unexpected request {url}"))
            }
        });
        let media = Media::with_retry_delay(transport, Duration::ZERO);
        let pictures = media.find_pictures("one", 4).unwrap();
        assert_eq!(pictures.len(), 1);
        assert_eq!(attempts.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn picture_search_reports_busy_when_the_retry_is_also_busy() {
        let attempts = Arc::new(AtomicUsize::new(0));
        let counter = attempts.clone();
        let transport = CannedTransport::new(move |url: &str| {
            if url.starts_with("https://commons.wikimedia.org/") {
                counter.fetch_add(1, Ordering::SeqCst);
                Ok(busy_response())
            } else {
                Err(format!("unexpected request {url}"))
            }
        });
        let media = Media::with_retry_delay(transport, Duration::ZERO);
        assert_eq!(media.find_pictures("one", 4).unwrap_err(), "busy");
        assert_eq!(attempts.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn picture_search_rejects_oversized_pictures_and_wrong_bytes() {
        let oversized = vec![page(
            1,
            "File:Big.png",
            "image/png",
            Some("https://upload.wikimedia.org/big.png"),
            "https://upload.wikimedia.org/big.png",
            "CC BY 4.0",
            "Author",
        )];
        let media = Media::with_retry_delay(
            CannedTransport::new(move |url: &str| {
                if url.starts_with("https://commons.wikimedia.org/") {
                    Ok(json_response(commons_response(oversized.clone())))
                } else {
                    let mut bytes = PNG.to_vec();
                    bytes.resize(PICTURE_MAX_BYTES + 1, 0);
                    Ok(response(bytes, Some("image/png")))
                }
            }),
            Duration::ZERO,
        );
        assert!(media.find_pictures("big", 4).unwrap_err().contains("large"));

        let wrong = vec![page(
            1,
            "File:Wrong.png",
            "image/png",
            Some("https://upload.wikimedia.org/wrong.png"),
            "https://upload.wikimedia.org/wrong.png",
            "CC BY 4.0",
            "Author",
        )];
        let media = Media::with_retry_delay(
            CannedTransport::new(move |url: &str| {
                if url.starts_with("https://commons.wikimedia.org/") {
                    Ok(json_response(commons_response(wrong.clone())))
                } else {
                    Ok(response(b"<html>not a picture</html>".to_vec(), Some("image/png")))
                }
            }),
            Duration::ZERO,
        );
        assert!(media.find_pictures("wrong", 4).is_err());

        let mismatched = vec![page(
            1,
            "File:Mismatch.png",
            "image/png",
            Some("https://upload.wikimedia.org/mismatch.png"),
            "https://upload.wikimedia.org/mismatch.png",
            "CC BY 4.0",
            "Author",
        )];
        let media = Media::with_retry_delay(
            CannedTransport::new(move |url: &str| {
                if url.starts_with("https://commons.wikimedia.org/") {
                    Ok(json_response(commons_response(mismatched.clone())))
                } else {
                    Ok(response(JPEG.to_vec(), Some("image/jpeg")))
                }
            }),
            Duration::ZERO,
        );
        assert!(media.find_pictures("mismatch", 4).is_err());
    }

    #[test]
    fn picture_search_encodes_the_search_words_and_blocks_offsite_redirects() {
        let transport = CannedTransport::new(|url: &str| {
            if url.starts_with("https://api.openverse.org/") { return Err("unavailable".into()); }
            assert!(!url.contains("&format=xml"), "query must stay in the search field: {url}");
            assert!(url.contains("gsrsearch=cats%26format%3Dxml"));
            Ok(HttpResponse {
                status: 302,
                content_type: None,
                location: Some("https://evil.test/picture.png".into()),
                body: Vec::new(),
            })
        });
        let media = Media::with_retry_delay(transport, Duration::ZERO);
        assert!(media.find_pictures("cats&format=xml", 4).is_err());
    }

    #[test]
    fn openverse_fallback_checks_ids_and_keeps_order() {
        let pages = vec![
            page(1, "File:First.png", "image/png", Some("https://upload.wikimedia.org/1.png"), "https://upload.wikimedia.org/1.png", "CC0", "A"),
            page(2, "File:Second.png", "image/png", Some("https://upload.wikimedia.org/2.png"), "https://upload.wikimedia.org/2.png", "CC0", "B"),
        ];
        let transport = CannedTransport::new(move |url: &str| {
            if url.contains("generator=search") {
                Ok(busy_response())
            } else if url.starts_with("https://api.openverse.org/") {
                assert!(url.contains("page_size=12"));
                Ok(json_response(json!({"results": [
                    {"foreign_landing_url": "https://commons.wikimedia.org/w/index.php?curid=2"},
                    {"foreign_landing_url": "https://evil.test/?curid=3"},
                    {"foreign_landing_url": "https://commons.wikimedia.org.evil.com/?curid=4"},
                    {"foreign_landing_url": "https://commons.wikimedia.org/?curid=5x"},
                    {"foreign_landing_url": "https://commons.wikimedia.org/w/index.php?curid=1"}
                ]})))
            } else if url.contains("pageids=") {
                assert!(url.contains("pageids=2%7C1"));
                Ok(json_response(commons_response(pages.clone())))
            } else {
                assert!(url.starts_with("https://upload.wikimedia.org/"));
                if url.ends_with("2.png") { std::thread::sleep(Duration::from_millis(20)); }
                Ok(response(PNG.to_vec(), Some("image/png")))
            }
        });
        let media = Media::with_retry_delay(transport, Duration::ZERO);
        let pictures = media.find_pictures("test", 2).unwrap();
        assert_eq!(pictures.iter().map(|p| p.title.as_str()).collect::<Vec<_>>(), vec!["Second", "First"]);
        assert_eq!(media.transport.calls().iter().filter(|url| url.starts_with("https://api.openverse.org/")).count(), 1);
    }

    #[test]
    fn picture_titles_and_language_order() {
        assert_eq!(clean_picture_title("File:Triangle__Sides.SVG"), "Triangle Sides");
        assert_eq!(clean_picture_title("File:.png"), "File:.png");
        assert!(other_language("File:Photosynthesis_ta.svg", "photosynthesis diagram"));
        assert!(other_language("File:Photosynthesis Russian.svg", "photosynthesis"));
        assert!(!other_language("File:Photosynthesis_ta.svg", "Tamil photosynthesis"));
        assert!(!other_language("File:Photosynthesis Russian.svg", "ru photosynthesis"));
        assert!(!other_language("File:it.svg", "example"));
        assert!(!other_language("File:Do It.svg", "example"));
    }

    #[test]
    fn picture_search_skips_large_and_does_not_cache_empty() {
        let attempts = Arc::new(AtomicUsize::new(0));
        let count = attempts.clone();
        let transport = CannedTransport::new(move |url: &str| {
            if url.contains("generator=search") {
                if count.fetch_add(1, Ordering::SeqCst) == 0 {
                    return Ok(json_response(commons_response(vec![])));
                }
                Ok(json_response(commons_response(vec![
                    page(1, "File:Big.png", "image/png", Some("https://upload.wikimedia.org/big.png"), "https://upload.wikimedia.org/big.png", "CC0", "A"),
                    page(2, "File:Small.png", "image/png", Some("https://upload.wikimedia.org/small.png"), "https://upload.wikimedia.org/small.png", "CC0", "A"),
                ])))
            } else if url.starts_with("https://api.openverse.org/") {
                Ok(json_response(json!({"results": []})))
            } else if url.ends_with("big.png") {
                let mut bytes = PNG.to_vec();
                bytes.resize(PICTURE_MAX_BYTES + 1, 0);
                Ok(response(bytes, Some("image/png")))
            } else {
                Ok(response(PNG.to_vec(), Some("image/png")))
            }
        });
        let media = Media::with_retry_delay(transport, Duration::ZERO);
        assert!(media.find_pictures("test", 1).unwrap().is_empty());
        let pictures = media.find_pictures("test", 1).unwrap();
        assert_eq!(pictures[0].title, "Small");
        assert!(pictures[0].data.len() <= 300 * 1024);
        assert_eq!(attempts.load(Ordering::SeqCst), 2);
        assert_eq!(media.transport.calls().iter().filter(|url| url.starts_with("https://api.openverse.org/")).count(), 1);
    }

    #[test]
    fn license_filter_accepts_only_the_allowed_licences() {
        for good in [
            "Public domain",
            "PD-USGov",
            "CC0",
            "CC0 1.0",
            "CC BY",
            "CC BY 4.0",
            "CC-BY-SA-3.0",
            "CC BY-SA 4.0",
        ] {
            assert!(license_allowed(good), "{good} should be allowed");
        }
        for bad in [
            "",
            "CC BY-NC 4.0",
            "CC BY-NC-SA 4.0",
            "CC BY-ND 4.0",
            "CC BY-NC-ND 4.0",
            "GFDL",
            "All rights reserved",
            "Copyright",
        ] {
            assert!(!license_allowed(bad), "{bad} should be rejected");
        }
    }

    #[test]
    fn credit_cleaning_removes_html_and_decodes_entities() {
        assert_eq!(
            clean_credit("<a href=\"https://example.test/x\">Jane &amp; Doe</a> &lt;2024&gt;"),
            "Jane & Doe <2024>"
        );
        assert_eq!(clean_credit("<span>  A   Name </span><br/>"), "A Name");
        assert_eq!(clean_credit("&#39;Quoted&#39;"), "'Quoted'");
    }

    #[test]
    fn open_link_refuses_unsafe_urls_and_accepts_ordinary_links() {
        for good in [
            "https://example.com/path?a=1&b=2",
            "http://example.com/",
            "https://example.com:8443/secure",
            "https://example.com/search?q=\"quoted\"&x=1",
        ] {
            assert_eq!(validate_link(good).unwrap(), good);
        }
        let long = format!("https://example.com/{}", "a".repeat(2000));
        for bad in [
            "javascript:alert(1)".to_owned(),
            "data:text/html,<h1>x</h1>".to_owned(),
            "file:///etc/passwd".to_owned(),
            "ftp://example.com/".to_owned(),
            "mailto:someone@example.com".to_owned(),
            "https://user:pass@example.com/".to_owned(),
            "https://user@example.com/".to_owned(),
            "https://example.com/new\nline".into(),
            "https://example.com/tab\there".into(),
            "https://example.com/\u{0000}".into(),
            "https://example.com/a\\b".into(),
            "https://".into(),
            "//example.com/".into(),
            String::new(),
            long,
        ] {
            assert!(validate_link(&bad).is_err(), "{bad:?} should be refused");
        }
    }

    #[test]
    fn maths_render_to_svgs_and_bad_latex_becomes_null() {
        let rendered = render_math_items(vec![
            MathItem {
                latex: r"\bar{x} = \frac{1}{n}\sum_{i=1}^{n} x_i".into(),
                block: true,
            },
            MathItem {
                latex: r"\notarealmacro{{{".into(),
                block: true,
            },
            MathItem {
                latex: r"x^2 + y^2".into(),
                block: false,
            },
            MathItem {
                latex: String::new(),
                block: false,
            },
        ])
        .unwrap();
        assert_eq!(rendered.len(), 4);
        assert!(rendered[0].as_deref().unwrap().contains("<svg"));
        assert!(rendered[1].is_none());
        assert!(rendered[2].as_deref().unwrap().contains("<svg"));
        assert!(rendered[3].is_none());
        let too_many: Vec<MathItem> = (0..101)
            .map(|_| MathItem {
                latex: "x".into(),
                block: false,
            })
            .collect();
        assert!(render_math_items(too_many).is_err());
    }

    #[test]
    #[ignore = "calls the live YouTube and Wikimedia services"]
    fn live_video_and_picture_services_return_checked_media() {
        let media = service();
        let videos = media
            .check_videos(&["https://www.youtube.com/watch?v=dQw4w9WgXcQ".into()])
            .unwrap();
        match &videos[0] {
            VideoCheck::Ok { id, thumb, .. } => {
                assert_eq!(id, "dQw4w9WgXcQ");
                assert!(thumb.starts_with("data:image/"));
            }
            VideoCheck::Err { error, .. } => panic!("live video check failed: {error}"),
        }
        let pictures = media.find_pictures("Pythagorean theorem", 2).unwrap();
        assert!(!pictures.is_empty());
        assert!(pictures.iter().all(|picture| picture.data.starts_with("data:image/")));
    }
}
