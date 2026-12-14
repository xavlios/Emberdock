//! The security-critical part of the Emberdock client: checking a build's signed manifest,
//! downloading and verifying its chunks, and writing files only inside the install folder.
//! Network and UI live in the app; this crate gets chunks through the [`Fetcher`] trait.

use base64::{Engine, engine::general_purpose::STANDARD as B64};
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

/// Every chunk is exactly this size except the last one of each file (matches the API).
pub const CHUNK_SIZE: u64 = 1024 * 1024;
/// Install bookkeeping lives here, inside the game folder.
pub const MARKER_DIR: &str = ".emberdock";
const MARKER_FILE: &str = "install.json";

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("the build's signature is not valid; refusing to install it")]
    BadSignature,
    #[error("the build manifest is invalid: {0}")]
    BadManifest(String),
    #[error("chunk {0} didn't match its hash; the download was corrupted or tampered with")]
    BadChunk(String),
    #[error("refusing to write outside the install folder: {0}")]
    UnsafePath(String),
    #[error("download cancelled")]
    Cancelled,
    #[error("download failed: {0}")]
    Fetch(String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Launch {
    pub windows: String,
    #[serde(default)]
    pub args: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ManifestFile {
    pub path: String,
    pub size: u64,
    pub chunks: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Manifest {
    pub format: u32,
    pub launch: Launch,
    pub files: Vec<ManifestFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SignedManifest {
    pub app_id: String,
    pub build_id: String,
    pub manifest: Manifest,
}

/// Same rule as `isSafeRelativePath` in packages/shared: a "/"-separated relative path that stays
/// inside the install folder on every OS.
pub fn is_safe_relative_path(path: &str) -> bool {
    const RESERVED: [&str; 4] = ["con", "prn", "aux", "nul"];
    if path.is_empty() || path.len() > 1024 || path.starts_with('/') {
        return false;
    }
    if path
        .chars()
        .any(|c| c.is_control() || matches!(c, '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
    {
        return false;
    }
    path.split('/').all(|seg| {
        let stem = seg.split('.').next().unwrap_or("").to_ascii_lowercase();
        let device = RESERVED.contains(&stem.as_str())
            || ((stem.starts_with("com") || stem.starts_with("lpt"))
                && stem.len() == 4
                && stem.as_bytes()[3].is_ascii_digit());
        !seg.is_empty() && seg != "." && seg != ".." && !seg.ends_with(['.', ' ']) && !device
    })
}

/// Check the signature over the exact bytes the server signed, then check the manifest itself.
/// Nothing in the manifest is trusted until this returns Ok.
pub fn verify_manifest(
    signed_json: &str,
    signature_b64: &str,
    public_key_b64: &str,
    expected_app_id: &str,
) -> Result<SignedManifest> {
    let key: [u8; 32] = B64
        .decode(public_key_b64)
        .ok()
        .and_then(|k| k.try_into().ok())
        .ok_or(Error::BadSignature)?;
    let key = VerifyingKey::from_bytes(&key).map_err(|_| Error::BadSignature)?;
    let sig = B64
        .decode(signature_b64)
        .ok()
        .and_then(|s| Signature::from_slice(&s).ok())
        .ok_or(Error::BadSignature)?;
    key.verify(signed_json.as_bytes(), &sig)
        .map_err(|_| Error::BadSignature)?;

    let signed: SignedManifest =
        serde_json::from_str(signed_json).map_err(|e| Error::BadManifest(e.to_string()))?;
    if signed.app_id != expected_app_id {
        return Err(Error::BadManifest(format!(
            "manifest is for {}, not {expected_app_id}",
            signed.app_id
        )));
    }
    check_manifest(&signed.manifest)?;
    Ok(signed)
}

fn check_manifest(m: &Manifest) -> Result<()> {
    let bad = |msg: String| Err(Error::BadManifest(msg));
    if m.format != 1 {
        return bad(format!("unknown format {}", m.format));
    }
    let mut seen = HashSet::new();
    for f in &m.files {
        if !is_safe_relative_path(&f.path) {
            return Err(Error::UnsafePath(f.path.clone()));
        }
        if !seen.insert(f.path.to_ascii_lowercase()) {
            return bad(format!("duplicate path {}", f.path));
        }
        if f.chunks.len() as u64 != f.size.div_ceil(CHUNK_SIZE) {
            return bad(format!("{}: wrong number of chunks", f.path));
        }
        if let Some(h) = f
            .chunks
            .iter()
            .find(|h| h.len() != 64 || !h.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
        {
            return bad(format!("{}: bad chunk hash {h}", f.path));
        }
    }
    if !seen.contains(&m.launch.windows.to_ascii_lowercase()) {
        return bad(format!(
            "launch file {} isn't in the build",
            m.launch.windows
        ));
    }
    Ok(())
}

/// Join a manifest path onto the install folder, refusing anything that could land outside it,
/// including through a symlink someone placed inside the folder.
pub fn safe_join(dir: &Path, rel: &str) -> Result<PathBuf> {
    if !is_safe_relative_path(rel) {
        return Err(Error::UnsafePath(rel.into()));
    }
    let mut p = dir.to_path_buf();
    for seg in rel.split('/') {
        p.push(seg);
        if fs::symlink_metadata(&p)
            .map(|m| m.file_type().is_symlink())
            .unwrap_or(false)
        {
            return Err(Error::UnsafePath(format!("{rel} (goes through a symlink)")));
        }
    }
    Ok(p)
}

/// Supplies chunk bytes, e.g. by downloading them. The bytes are verified here, never trusted.
pub trait Fetcher {
    fn fetch(&self, hash: &str) -> std::result::Result<Vec<u8>, String>;
}

#[derive(Debug, Serialize, Deserialize)]
struct Marker {
    app_id: String,
    build_id: String,
    files: Vec<String>,
    #[serde(default)]
    launch: Option<Launch>,
}

fn read_marker(dir: &Path) -> Option<Marker> {
    let text = fs::read_to_string(dir.join(MARKER_DIR).join(MARKER_FILE)).ok()?;
    serde_json::from_str(&text).ok()
}

/// Download and install a verified build into `dir`, or update an existing install in place.
/// Files that already match are kept, so a patch only downloads what changed and an interrupted
/// install resumes. `progress(done, total)` is in bytes.
pub fn install(
    signed: &SignedManifest,
    dir: &Path,
    fetcher: &dyn Fetcher,
    progress: &mut dyn FnMut(u64, u64),
    cancel: &AtomicBool,
) -> Result<()> {
    check_manifest(&signed.manifest)?;
    fs::create_dir_all(dir)?;
    let total: u64 = signed.manifest.files.iter().map(|f| f.size).sum();
    let mut done = 0u64;
    progress(done, total);

    for f in &signed.manifest.files {
        let target = safe_join(dir, &f.path)?;
        if file_matches(&target, f)? {
            done += f.size;
            progress(done, total);
            continue;
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        // Write to a temporary file and rename, so a crash never leaves a half-written file in place.
        let part = target.with_file_name(format!(
            "{}.edk-part",
            target.file_name().unwrap_or_default().to_string_lossy()
        ));
        let mut out = fs::File::create(&part)?;
        for (i, hash) in f.chunks.iter().enumerate() {
            if cancel.load(Ordering::Relaxed) {
                drop(out);
                let _ = fs::remove_file(&part);
                return Err(Error::Cancelled);
            }
            let bytes = fetcher.fetch(hash).map_err(Error::Fetch)?;
            let expected = if i + 1 < f.chunks.len() {
                CHUNK_SIZE
            } else {
                f.size - CHUNK_SIZE * i as u64
            };
            if bytes.len() as u64 != expected || hex_sha256(&bytes) != *hash {
                drop(out);
                let _ = fs::remove_file(&part);
                return Err(Error::BadChunk(hash.clone()));
            }
            out.write_all(&bytes)?;
            done += bytes.len() as u64;
            progress(done, total);
        }
        out.sync_all()?;
        drop(out);
        fs::rename(&part, &target)?;
    }

    // After an update, remove files the old build had and the new one doesn't (only ones we installed).
    let keep: HashSet<String> = signed
        .manifest
        .files
        .iter()
        .map(|f| f.path.to_ascii_lowercase())
        .collect();
    if let Some(old) = read_marker(dir) {
        for path in old
            .files
            .iter()
            .filter(|p| !keep.contains(&p.to_ascii_lowercase()))
        {
            if let Ok(p) = safe_join(dir, path) {
                let _ = fs::remove_file(p);
            }
        }
    }
    let marker = Marker {
        app_id: signed.app_id.clone(),
        build_id: signed.build_id.clone(),
        files: signed
            .manifest
            .files
            .iter()
            .map(|f| f.path.clone())
            .collect(),
        launch: Some(signed.manifest.launch.clone()),
    };
    fs::create_dir_all(dir.join(MARKER_DIR))?;
    fs::write(
        dir.join(MARKER_DIR).join(MARKER_FILE),
        serde_json::to_vec_pretty(&marker).expect("serializable"),
    )?;
    Ok(())
}

/// Which files are missing or don't match the manifest (for "verify / repair").
pub fn verify_install(manifest: &Manifest, dir: &Path) -> Result<Vec<String>> {
    let mut bad = Vec::new();
    for f in &manifest.files {
        if !file_matches(&safe_join(dir, &f.path)?, f)? {
            bad.push(f.path.clone());
        }
    }
    Ok(bad)
}

/// The installed build id, if `dir` holds an Emberdock install.
pub fn installed_build(dir: &Path) -> Option<String> {
    read_marker(dir).map(|m| m.build_id)
}

/// The executable to run (inside `dir`, symlink-checked) and its arguments, if `dir` holds an install.
pub fn launch_target(dir: &Path) -> Result<(PathBuf, Vec<String>)> {
    let launch = read_marker(dir).and_then(|m| m.launch).ok_or_else(|| {
        Error::BadManifest(format!("{} isn't an Emberdock install", dir.display()))
    })?;
    Ok((safe_join(dir, &launch.windows)?, launch.args))
}

/// Remove only the files Emberdock installed (per the marker), then any folders left empty.
/// Anything else the player put there, like saves or mods, stays.
pub fn uninstall(dir: &Path) -> Result<()> {
    let Some(marker) = read_marker(dir) else {
        return Err(Error::BadManifest(format!(
            "{} isn't an Emberdock install",
            dir.display()
        )));
    };
    for path in &marker.files {
        if let Ok(p) = safe_join(dir, path) {
            let _ = fs::remove_file(&p);
            // Remove now-empty parent folders up to (not including) the install folder.
            let mut parent = p.parent();
            while let Some(d) = parent {
                if d == dir || fs::remove_dir(d).is_err() {
                    break;
                }
                parent = d.parent();
            }
        }
    }
    fs::remove_dir_all(dir.join(MARKER_DIR))?;
    let _ = fs::remove_dir(dir); // only succeeds if nothing else is left
    Ok(())
}

fn file_matches(path: &Path, f: &ManifestFile) -> Result<bool> {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return Ok(false);
    };
    if !meta.is_file() || meta.len() != f.size {
        return Ok(false);
    }
    let mut file = fs::File::open(path)?;
    let mut buf = vec![0u8; CHUNK_SIZE as usize];
    for hash in &f.chunks {
        let mut n = 0;
        while n < buf.len() {
            let r = file.read(&mut buf[n..])?;
            if r == 0 {
                break;
            }
            n += r;
        }
        if hex_sha256(&buf[..n]) != *hash {
            return Ok(false);
        }
    }
    Ok(true)
}

fn hex_sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

#[cfg(test)]
mod tests;
