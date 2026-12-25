#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_window_state::StateFlags;
use discord_rich_presence::{activity, DiscordIpc, DiscordIpcClient};
use std::{collections::BTreeMap, fs, io::Read, path::{Path, PathBuf}, sync::Mutex};
use tauri::{menu::{Menu, MenuItem}, tray::{MouseButton, TrayIconBuilder, TrayIconEvent}};
use tauri::{webview::PageLoadEvent, AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

#[derive(Serialize, Deserialize, Clone)]
#[serde(default)]
struct Config { binds: BTreeMap<String, String>, bg: String, dim: u8, blur: u8, accent: String, ru: bool, icon: String, art: bool, discord: String, zoom: u8 }

impl Default for Config {
    fn default() -> Self {
        let binds = [("play", "Control+Alt+Space"), ("next", "Control+Alt+ArrowRight"),
            ("prev", "Control+Alt+ArrowLeft"), ("like", "Control+Alt+KeyL"),
            ("volUp", "Control+Alt+ArrowUp"), ("volDown", "Control+Alt+ArrowDown"),
            ("settings", "Control+Alt+KeyO")];
        Config { binds: binds.iter().map(|(a, k)| (a.to_string(), k.to_string())).collect(),
            bg: String::new(), dim: 55, blur: 0, accent: "#ff5500".into(), ru: true, icon: "#ff5500".into(), art: false, discord: String::new(), zoom: 90 }
    }
}

fn file(app: &AppHandle) -> PathBuf { app.path().app_config_dir().unwrap().join("config.json") }
fn load(app: &AppHandle) -> Config {
    fs::read(file(app)).ok().and_then(|d| serde_json::from_slice(&d).ok()).unwrap_or_default()
}

fn run(app: &AppHandle, action: &str) {
    if let Some(w) = app.get_webview_window("main") {
        if action == "settings" { show(app); }
        let _ = w.eval(&format!("window.scdesk&&window.scdesk.run({})", serde_json::json!(action)));
    }
}

fn bind(app: &AppHandle) -> Vec<String> {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    let mut list: Vec<(String, String)> = load(app).binds.into_iter().collect();
    for (a, k) in [("play", "MediaPlayPause"), ("next", "MediaTrackNext"), ("prev", "MediaTrackPrevious")] {
        list.push((a.into(), k.into()));
    }
    let mut failed = Vec::new();
    for (action, key) in list.into_iter().filter(|(_, k)| !k.is_empty()) {
        let ok = gs.on_shortcut(key.as_str(), move |app, _, e| {
            if e.state == ShortcutState::Pressed { run(app, &action) }
        });
        if ok.is_err() && !key.starts_with("Media") { failed.push(key); }
    }
    failed
}

// значок окна и панели задач рисуется выбранным цветом
fn set_icon(app: &AppHandle) {
    let Some(w) = app.get_webview_window("main") else { return };
    let n = u32::from_str_radix(load(app).icon.trim_start_matches('#'), 16).unwrap_or(0xff5500);
    let mut px = Vec::with_capacity(64 * 64 * 4);
    let bars = [14i32, 28, 40, 26, 18];
    for y in 0..64i32 {
        for x in 0..64i32 {
            let (dx, dy) = ((x - x.clamp(14, 49)), (y - y.clamp(14, 49)));
            let bar = (0..5).any(|i| x >= 12 + i * 9 && x < 17 + i * 9 && (y - 32).abs() <= bars[i as usize] / 2);
            let c = if bar { [255, 255, 255, 255] }
                else if dx * dx + dy * dy <= 196 { [(n >> 16) as u8, (n >> 8) as u8, n as u8, 255] }
                else { [0; 4] };
            px.extend_from_slice(&c);
        }
    }
    if let Some(tray) = app.tray_by_id("tray") { let _ = tray.set_icon(Some(tauri::image::Image::new_owned(px.clone(), 64, 64))); }
    let _ = w.set_icon(tauri::image::Image::new_owned(px, 64, 64));
}

// встроенные анимированные фоны
const PRESETS: [&[u8]; 7] = [include_bytes!("../backgrounds/1.mp4"), include_bytes!("../backgrounds/2.mp4"),
    include_bytes!("../backgrounds/3.mp4"), include_bytes!("../backgrounds/4.mp4"), include_bytes!("../backgrounds/5.mp4"),
    include_bytes!("../backgrounds/6.mp4"), include_bytes!("../backgrounds/7.mp4")];

fn preset(bg: &str) -> Option<&'static [u8]> {
    let n: usize = bg.strip_prefix("builtin:")?.parse().ok()?;
    PRESETS.get(n.checked_sub(1)?).copied()
}

// ---------- статус в Discord ----------
#[derive(Default)]
struct Discord(Mutex<Option<(String, DiscordIpcClient)>>);

fn presence(app: &AppHandle, title: &str, artist: &str) {
    let (app, title, artist) = (app.clone(), title.to_string(), artist.to_string());
    std::thread::spawn(move || {
        let id = load(&app).discord;
        let state = app.state::<Discord>();
        let Ok(mut slot) = state.0.lock() else { return };
        if slot.as_ref().is_some_and(|(old, _)| *old != id) { *slot = None; }
        if id.is_empty() { return; }
        if slot.is_none() {
            let Ok(mut client) = DiscordIpcClient::new(&id) else { return };
            if client.connect().is_err() { return; }
            *slot = Some((id, client));
        }
        let Some((_, client)) = slot.as_mut() else { return };
        let short = |s: &str| format!("{} ", s.chars().take(120).collect::<String>());
        let (details, by) = (short(&title), short(&artist));
        let result = if title.is_empty() { client.clear_activity() }
            else { client.set_activity(activity::Activity::new().details(&details).state(&by)) };
        if result.is_err() { *slot = None; }
    });
}

// ---------- автообновление из релизов твоего репозитория ----------
const BUILD: &str = match option_env!("BUILD") { Some(v) => v, None => "0" };
const REPO: Option<&str> = option_env!("GITHUB_REPOSITORY");

#[derive(Default)]
struct Update(Mutex<Option<(u64, String)>>);

fn find_update() -> Option<(u64, String)> {
    let repo = REPO?;
    let json: serde_json::Value = ureq::get(&format!("https://api.github.com/repos/{repo}/releases/latest"))
        .set("User-Agent", "SoundCloudDesk").call().ok()?.into_json().ok()?;
    let n: u64 = json["tag_name"].as_str()?.strip_prefix('v')?.parse().ok()?;
    let url = json["assets"][0]["browser_download_url"].as_str()?;
    let ours = url.starts_with(&format!("https://github.com/{repo}/releases/download/"));
    (ours && n > BUILD.parse::<u64>().ok()?).then(|| (n, url.to_string()))
}

fn say(app: &AppHandle, js: String) {
    if let Some(w) = app.get_webview_window("main") { let _ = w.eval(&js); }
}

fn offer_update(app: &AppHandle) {
    let found = app.state::<Update>().0.lock().ok().and_then(|u| u.clone());
    if let Some((n, _)) = found { say(app, format!("window.scdesk&&window.scdesk.update({n})")); }
}

fn download(url: &str) -> Result<(), Box<dyn std::error::Error>> {
    let mut data = Vec::new();
    ureq::get(url).set("User-Agent", "SoundCloudDesk").call()?.into_reader().take(200_000_000).read_to_end(&mut data)?;
    if !data.starts_with(b"MZ") { return Err("это не программа".into()); }
    let new = std::env::temp_dir().join("scdesk-update.exe");
    fs::write(&new, data)?;
    self_replace::self_replace(&new)?;
    let _ = fs::remove_file(new);
    Ok(())
}

fn install_update(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let found = app.state::<Update>().0.lock().ok().and_then(|u| u.clone());
        let Some((_, url)) = found else { return };
        match download(&url) {
            Ok(()) => app.restart(),
            Err(_) => say(&app, "window.scdesk&&window.scdesk.toast('Не получилось обновить')".into()),
        }
    });
}

fn show(app: &AppHandle) {
    awake(app, true);
    if let Some(w) = app.get_webview_window("main") { let _ = w.show(); let _ = w.unminimize(); let _ = w.set_focus(); }
}

// свёрнутое окно: видео замирает
fn awake(app: &AppHandle, on: bool) { say(app, format!("window.scdesk&&window.scdesk.awake({on})")); }

// ---------- мини-плеер поверх всех окон ----------
#[derive(Default)]
struct Mini(Mutex<Option<(tauri::PhysicalSize<u32>, bool)>>);

fn mini(app: &AppHandle, on: bool) {
    let Some(w) = app.get_webview_window("main") else { return };
    let state = app.state::<Mini>();
    let Ok(mut old) = state.0.lock() else { return };
    if on && old.is_none() {
        let max = w.is_maximized().unwrap_or(false);
        if max { let _ = w.unmaximize(); }
        let Ok(size) = w.inner_size() else { return };
        *old = Some((size, max));
        let _ = w.set_always_on_top(true);
        let _ = w.set_size(tauri::LogicalSize::new(340.0, 540.0));
    } else if !on {
        let Some((size, max)) = old.take() else { return };
        let _ = w.set_always_on_top(false);
        let _ = w.set_size(size);
        if max { let _ = w.maximize(); }
    }
}

fn theme(app: &AppHandle, with_data: bool) {
    let Some(w) = app.get_webview_window("main") else { return };
    let c = load(app);
    let ext = Path::new(&c.bg).extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    let mime = match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg", "png" => "image/png", "gif" => "image/gif",
        "webp" => "image/webp", "mp4" => "video/mp4", "webm" => "video/webm", _ => "",
    };
    // key меняется вместе с фоном; сами байты шлём, только если страница их ещё не сохранила
    let stamp = fs::metadata(&c.bg).and_then(|m| Ok((m.len(), m.modified()?)));
    let key = if c.bg.is_empty() { String::new() } else { format!("{}|{:?}|{}", c.bg, stamp.as_ref().ok(), BUILD) };
    let builtin = preset(&c.bg);
    let mime = if builtin.is_some() { "video/mp4" } else { mime };
    let data = match builtin {
        _ if !with_data => String::new(),
        Some(b) => STANDARD.encode(b),
        None if !mime.is_empty() && stamp.is_ok_and(|s| s.0 <= 40_000_000) => fs::read(&c.bg).map(|d| STANDARD.encode(d)).unwrap_or_default(),
        None => String::new(),
    };
    let _ = w.set_zoom(f64::from(c.zoom.clamp(60, 120)) / 100.0);
    let args = serde_json::json!({ "key": key, "data": data, "mime": mime, "dim": c.dim, "blur": c.blur, "accent": c.accent,
        "ru": c.ru, "art": c.art, "discord": c.discord, "build": BUILD, "autostart": app.autolaunch().is_enabled().unwrap_or(false), "zoom": c.zoom, "icon": c.icon,
        "binds": c.binds, "name": Path::new(&c.bg).file_name().and_then(|n| n.to_str()).unwrap_or(&c.bg) });
    let _ = w.eval(&format!("window.scdesk&&window.scdesk.theme({args})"));
}

fn store(app: &AppHandle, c: &Config) {
    let path = file(app);
    if let Some(dir) = path.parent() { let _ = fs::create_dir_all(dir); }
    if let Ok(data) = serde_json::to_vec(c) { let _ = fs::write(path, data); }
}

// Команды из панели настроек. Путь к фону берётся только из диалога выбора файла.
fn act(app: &AppHandle, url: &tauri::Url) {
    let q: BTreeMap<String, String> = url.query_pairs().into_owned().collect();
    match q.get("do").map(String::as_str) {
        Some("pause") => { let _ = app.global_shortcut().unregister_all(); }
        Some("resume") => { bind(app); }
        Some("clear") => { let mut c = load(app); c.bg.clear(); store(app, &c); theme(app, false); }
        Some("ready") => { theme(app, false); offer_update(app); }
        Some("need") => theme(app, true),
        Some("mini-on") => mini(app, true),
        Some("mini-off") => mini(app, false),
        Some("auto-on") => { let _ = app.autolaunch().enable(); theme(app, false); }
        Some("auto-off") => { let _ = app.autolaunch().disable(); theme(app, false); }
        Some("update") => install_update(app),
        Some("track") => {
            let t: serde_json::Value = q.get("c").and_then(|v| serde_json::from_str(v).ok()).unwrap_or_default();
            presence(app, t["t"].as_str().unwrap_or(""), t["a"].as_str().unwrap_or(""));
        }
        Some("preset") => {
            let bg = format!("builtin:{}", q.get("c").map(String::as_str).unwrap_or(""));
            if preset(&bg).is_some() { let mut c = load(app); c.bg = bg; store(app, &c); theme(app, true); }
        }
        Some("pick") => {
            let app = app.clone();
            app.clone().dialog().file().add_filter("Фон", &["jpg", "jpeg", "png", "gif", "webp", "mp4", "webm"])
                .pick_file(move |p| {
                    if let Some(p) = p.and_then(|p| p.into_path().ok()) {
                        let mut c = load(&app);
                        c.bg = p.display().to_string();
                        store(&app, &c);
                        theme(&app, true);
                    }
                });
        }
        Some("save") => {
            if let Some(mut new) = q.get("c").and_then(|v| serde_json::from_str::<Config>(v).ok()) {
                new.bg = load(app).bg;
                store(app, &new);
                set_icon(app);
                theme(app, false);
            }
        }
        _ => {}
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)))
        .manage(Discord::default())
        .manage(Mini::default())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
        // запоминаем размер и место окна
        .plugin(tauri_plugin_window_state::Builder::new()
            .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED).build())
        .manage(Update::default())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let h = app.handle().clone();
            let nav = h.clone();
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External("https://soundcloud.com".parse()?))
                .title("SoundCloudDesk").inner_size(1280.0, 800.0)
                .initialization_script(include_str!("inject.js"))
                // разрешаем волне включать музыку без клика
                .additional_browser_args("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required")
                .on_navigation(move |url| {
                    if url.host_str() == Some("scdesk.act") { act(&nav, url); return false; }
                    true
                })
                .on_page_load(|w, p| if matches!(p.event(), PageLoadEvent::Finished) {
                    theme(w.app_handle(), false);
                    bind(w.app_handle());
                })
                .build()?;
            bind(&h);
            let menu = Menu::with_items(app, &[
                &MenuItem::with_id(app, "show", "Открыть", true, None::<&str>)?,
                &MenuItem::with_id(app, "play", "Пауза / играть", true, None::<&str>)?,
                &MenuItem::with_id(app, "next", "Следующий", true, None::<&str>)?,
                &MenuItem::with_id(app, "quit", "Выход", true, None::<&str>)?,
            ])?;
            TrayIconBuilder::with_id("tray").tooltip("SoundCloudDesk").menu(&menu).show_menu_on_left_click(false)
                .on_menu_event(|app, e| match e.id().as_ref() {
                    "show" => show(app),
                    "quit" => { mini(app, false); app.exit(0) }
                    action => run(app, action),
                })
                .on_tray_icon_event(|tray, e| if let TrayIconEvent::Click { button: MouseButton::Left, .. } = e { show(tray.app_handle()) })
                .build(app)?;
            set_icon(&h);
            let up = h.clone();
            std::thread::spawn(move || {
                if let Some(found) = find_update() {
                    if let Ok(mut u) = up.state::<Update>().0.lock() { *u = Some(found); }
                    offer_update(&up);
                }
            });
            Ok(())
        })
        // крестик прячет окно в трей, музыка продолжает играть
        .on_window_event(|w, e| match e {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = w.hide();
                awake(w.app_handle(), false);
            }
            WindowEvent::Resized(_) => awake(w.app_handle(), !w.is_minimized().unwrap_or(false)),
            _ => {}
        })
        .run(tauri::generate_context!())
        .expect("не удалось запустить приложение");
}
