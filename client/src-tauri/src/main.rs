// No console window behind the app in release builds on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use emberdock_core as core;
use emberdock_net::{Api, LibraryGame, User};
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;

/// Baked in at build time. Release builds must pin the manifest signing key, so a compromised or
/// spoofed API can't hand the client a different one.
const API_URL: &str = match option_env!("EMBERDOCK_API_URL") {
    Some(u) => u,
    None => "http://localhost:3000",
};
const STORE_URL: &str = match option_env!("EMBERDOCK_STORE_URL") {
    Some(u) => u,
    None => "http://localhost:3001",
};
const SIGNING_KEY: Option<&str> = option_env!("EMBERDOCK_SIGNING_KEY");

const KEYRING_SERVICE: &str = "com.emberdock.client";
const KEYRING_USER: &str = "session";

struct AppState {
    api: Mutex<Api>,
    games_dir: PathBuf,
    playtime_file: PathBuf,
    downloads: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

#[derive(Clone, Serialize)]
struct Progress {
    app_id: String,
    done: u64,
    total: u64,
}

type CmdResult<T> = Result<T, String>;

fn keyring() -> Option<keyring::Entry> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER).ok()
}

fn game_dir(state: &AppState, app_id: &str) -> CmdResult<PathBuf> {
    // App ids come from the UI; only ever use well-formed ones as folder names.
    let ok = app_id.len() == 16
        && app_id.starts_with("app_")
        && app_id[4..].bytes().all(|b| b.is_ascii_alphanumeric());
    if !ok {
        return Err("invalid app id".into());
    }
    Ok(state.games_dir.join(app_id))
}

fn read_playtime(state: &AppState) -> HashMap<String, u64> {
    std::fs::read(&state.playtime_file)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// Restores the saved session from the OS keychain, if it's still valid.
#[tauri::command]
async fn session(state: State<'_, AppState>) -> CmdResult<Option<User>> {
    let Some(token) = keyring().and_then(|k| k.get_password().ok()) else {
        return Ok(None);
    };
    let api = state.api.lock().unwrap().with_token(token);
    match api.me().await {
        Ok(user) => {
            *state.api.lock().unwrap() = api;
            Ok(Some(user))
        }
        Err(_) => Ok(None),
    }
}

#[tauri::command]
async fn login(
    state: State<'_, AppState>,
    email: String,
    password: String,
    totp_code: Option<String>,
) -> CmdResult<User> {
    let anon = state.api.lock().unwrap().clone();
    let (token, user) = anon.login(&email, &password, totp_code.as_deref()).await?;
    // The token lives in the OS keychain (Windows Credential Manager / macOS Keychain), never in a file.
    if let Some(k) = keyring() {
        k.set_password(&token)
            .map_err(|e| format!("couldn't save your sign-in: {e}"))?;
    }
    *state.api.lock().unwrap() = anon.with_token(token);
    Ok(user)
}

#[tauri::command]
async fn logout(state: State<'_, AppState>) -> CmdResult<()> {
    let api = state.api.lock().unwrap().clone();
    let _ = api.logout().await;
    if let Some(k) = keyring() {
        let _ = k.delete_credential();
    }
    *state.api.lock().unwrap() = Api::new(API_URL);
    Ok(())
}

#[derive(Serialize)]
struct Game {
    #[serde(flatten)]
    info: LibraryGame,
    installed_build: Option<String>,
    playtime_seconds: u64,
}

#[tauri::command]
async fn library(state: State<'_, AppState>) -> CmdResult<Vec<Game>> {
    let api = state.api.lock().unwrap().clone();
    let games = api.library().await?;
    let playtime = read_playtime(&state);
    Ok(games
        .into_iter()
        .map(|info| {
            let dir = game_dir(&state, &info.app_id).ok();
            Game {
                installed_build: dir.and_then(|d| core::installed_build(&d)),
                playtime_seconds: playtime.get(&info.app_id).copied().unwrap_or(0),
                info,
            }
        })
        .collect())
}

/// Install, update or repair: files that already match are kept, so all three are the same call.
#[tauri::command]
async fn install(app: AppHandle, state: State<'_, AppState>, app_id: String) -> CmdResult<String> {
    let dir = game_dir(&state, &app_id)?;
    let api = state.api.lock().unwrap().clone();
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut downloads = state.downloads.lock().unwrap();
        if downloads.contains_key(&app_id) {
            return Err("already downloading".into());
        }
        downloads.insert(app_id.clone(), cancel.clone());
    }

    let id = app_id.clone();
    let prepared = async {
        let key = match SIGNING_KEY {
            Some(k) => k.to_string(),
            // Debug builds only: fetch the key so local development works without baking one in.
            None if cfg!(debug_assertions) => api.signing_key().await?,
            None => {
                return Err("this build has no pinned signing key; refusing to install".to_string());
            }
        };
        let dl = api.download(&id).await?;
        core::verify_manifest(&dl.signed_manifest, &dl.signature, &key, &id)
            .map_err(|e| e.to_string())
    }
    .await;
    let signed = match prepared {
        Ok(s) => s,
        Err(e) => {
            state.downloads.lock().unwrap().remove(&app_id);
            return Err(e);
        }
    };
    let result = tauri::async_runtime::spawn_blocking(move || -> CmdResult<String> {
        let fetcher = api.chunk_fetcher(&id, &signed);
        let mut last = Instant::now();
        core::install(
            &signed,
            &dir,
            &fetcher,
            &mut |done, total| {
                // Throttle progress events to ~10 a second.
                if done == total || last.elapsed().as_millis() > 100 {
                    last = Instant::now();
                    let _ = app.emit(
                        "download-progress",
                        Progress {
                            app_id: id.clone(),
                            done,
                            total,
                        },
                    );
                }
            },
            &cancel,
        )
        .map_err(|e| e.to_string())?;
        Ok(signed.build_id)
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|r| r);

    state.downloads.lock().unwrap().remove(&app_id);
    result
}

#[tauri::command]
async fn cancel_install(state: State<'_, AppState>, app_id: String) -> CmdResult<()> {
    if let Some(flag) = state.downloads.lock().unwrap().get(&app_id) {
        flag.store(true, Ordering::Relaxed);
    }
    Ok(())
}

#[tauri::command]
async fn uninstall(state: State<'_, AppState>, app_id: String) -> CmdResult<()> {
    let dir = game_dir(&state, &app_id)?;
    core::uninstall(&dir).map_err(|e| e.to_string())
}

/// Starts the game and, when it exits, adds the session to its playtime.
#[tauri::command]
async fn launch(app: AppHandle, state: State<'_, AppState>, app_id: String) -> CmdResult<()> {
    let dir = game_dir(&state, &app_id)?;
    let (exe, args) = core::launch_target(&dir).map_err(|e| e.to_string())?;
    let mut child = std::process::Command::new(&exe)
        .args(args)
        .current_dir(&dir)
        .spawn()
        .map_err(|e| format!("couldn't start the game: {e}"))?;
    let started = Instant::now();
    std::thread::spawn(move || {
        let _ = child.wait();
        let state = app.state::<AppState>();
        let mut playtime = read_playtime(&state);
        *playtime.entry(app_id.clone()).or_default() += started.elapsed().as_secs();
        let _ = std::fs::write(
            &state.playtime_file,
            serde_json::to_vec(&playtime).unwrap_or_default(),
        );
        let _ = app.emit("game-exited", &app_id);
    });
    Ok(())
}

/// Opens the web store in the player's browser (`path` is a store path like "/app/app_...").
#[tauri::command]
async fn open_store(app: AppHandle, path: String) -> CmdResult<()> {
    if !path.starts_with('/') || path.starts_with("//") {
        return Err("invalid store path".into());
    }
    app.opener()
        .open_url(format!("{STORE_URL}{path}"), None::<&str>)
        .map_err(|e| e.to_string())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let data = app.path().app_local_data_dir()?;
            std::fs::create_dir_all(data.join("games"))?;
            app.manage(AppState {
                api: Mutex::new(Api::new(API_URL)),
                games_dir: data.join("games"),
                playtime_file: data.join("playtime.json"),
                downloads: Mutex::new(HashMap::new()),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            session,
            login,
            logout,
            library,
            install,
            cancel_install,
            uninstall,
            launch,
            open_store
        ])
        .run(tauri::generate_context!())
        .expect("error while running Emberdock");
}
