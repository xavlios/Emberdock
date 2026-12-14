use super::*;
use ed25519_dalek::{Signer, SigningKey};
use std::collections::HashMap;

const KEY: [u8; 32] = [7; 32];

struct MemFetcher(HashMap<String, Vec<u8>>);
impl Fetcher for MemFetcher {
    fn fetch(&self, hash: &str) -> std::result::Result<Vec<u8>, String> {
        self.0
            .get(hash)
            .cloned()
            .ok_or_else(|| format!("no chunk {hash}"))
    }
}

/// Build a signed manifest + fetcher for these files, the way the API and CLI would.
fn build(
    app_id: &str,
    build_id: &str,
    files: &[(&str, Vec<u8>)],
) -> (String, String, String, MemFetcher) {
    let mut chunks = HashMap::new();
    let files: Vec<ManifestFile> = files
        .iter()
        .map(|(path, data)| ManifestFile {
            path: path.to_string(),
            size: data.len() as u64,
            chunks: data
                .chunks(CHUNK_SIZE as usize)
                .map(|c| {
                    let h = hex_sha256(c);
                    chunks.insert(h.clone(), c.to_vec());
                    h
                })
                .collect(),
        })
        .collect();
    let launch = Launch {
        windows: files[0].path.clone(),
        args: vec![],
    };
    let signed = SignedManifest {
        app_id: app_id.into(),
        build_id: build_id.into(),
        manifest: Manifest {
            format: 1,
            launch,
            files,
        },
    };
    let json = serde_json::to_string(&signed).unwrap();
    let key = SigningKey::from_bytes(&KEY);
    let sig = B64.encode(key.sign(json.as_bytes()).to_bytes());
    (
        json,
        sig,
        B64.encode(key.verifying_key().to_bytes()),
        MemFetcher(chunks),
    )
}

fn run_install(s: &SignedManifest, dir: &Path, f: &dyn Fetcher) -> Result<()> {
    install(s, dir, f, &mut |_, _| {}, &AtomicBool::new(false))
}

#[test]
fn safe_paths_match_the_typescript_rules() {
    for ok in [
        "game.exe",
        "data/level1.pak",
        "Assets/Textures/rock_01.png",
        ".config/settings.json",
    ] {
        assert!(is_safe_relative_path(ok), "{ok}");
    }
    for bad in [
        "",
        "/etc/passwd",
        "../outside.dll",
        "data/../../outside.dll",
        "data/./file",
        "data//file",
        "C:/Windows/evil.dll",
        "data\\..\\evil.dll",
        "file.txt:stream",
        "nul",
        "data/CON.txt",
        "COM1",
        "lpt9.log",
        "trailing.",
        "trailing ",
        "bad\0name",
    ] {
        assert!(!is_safe_relative_path(bad), "{bad:?}");
    }
}

#[test]
fn installs_a_verified_build_and_uninstalls_only_its_own_files() {
    let big = vec![3u8; CHUNK_SIZE as usize + 10];
    let (json, sig, key, fetcher) = build(
        "app_A",
        "bld_1",
        &[
            ("Game.exe", big.clone()),
            ("data/level.pak", b"lvl".to_vec()),
        ],
    );
    let signed = verify_manifest(&json, &sig, &key, "app_A").unwrap();
    let dir = tempfile::tempdir().unwrap();
    let game = dir.path().join("game");

    let mut seen = vec![];
    install(
        &signed,
        &game,
        &fetcher,
        &mut |d, t| seen.push((d, t)),
        &AtomicBool::new(false),
    )
    .unwrap();
    assert_eq!(fs::read(game.join("Game.exe")).unwrap(), big);
    assert_eq!(
        seen.last(),
        Some(&(big.len() as u64 + 3, big.len() as u64 + 3))
    );
    assert_eq!(installed_build(&game).as_deref(), Some("bld_1"));
    assert_eq!(launch_target(&game).unwrap().0, game.join("Game.exe"));
    assert!(verify_install(&signed.manifest, &game).unwrap().is_empty());

    // A save file the player made must survive uninstall.
    fs::write(game.join("data/save.dat"), b"mine").unwrap();
    uninstall(&game).unwrap();
    assert!(!game.join("Game.exe").exists());
    assert_eq!(fs::read(game.join("data/save.dat")).unwrap(), b"mine");
}

#[test]
fn rejects_tampered_manifests_and_signatures() {
    let (json, sig, key, _) = build("app_A", "bld_1", &[("Game.exe", b"x".to_vec())]);
    let tampered = json.replace("Game.exe", "Evil.exe");
    assert!(matches!(
        verify_manifest(&tampered, &sig, &key, "app_A"),
        Err(Error::BadSignature)
    ));
    let other_key = B64.encode(SigningKey::from_bytes(&[9; 32]).verifying_key().to_bytes());
    assert!(matches!(
        verify_manifest(&json, &sig, &other_key, "app_A"),
        Err(Error::BadSignature)
    ));
    // A genuine manifest for a different game can't be swapped in.
    assert!(matches!(
        verify_manifest(&json, &sig, &key, "app_B"),
        Err(Error::BadManifest(_))
    ));
}

#[test]
fn refuses_path_traversal_even_when_signed() {
    let (json, sig, key, _) = build("app_A", "bld_1", &[("../../escape.exe", b"x".to_vec())]);
    assert!(matches!(
        verify_manifest(&json, &sig, &key, "app_A"),
        Err(Error::UnsafePath(_))
    ));
}

#[test]
fn refuses_corrupted_chunks_and_leaves_no_partial_file() {
    let (json, sig, key, mut fetcher) =
        build("app_A", "bld_1", &[("Game.exe", b"real bytes".to_vec())]);
    let signed = verify_manifest(&json, &sig, &key, "app_A").unwrap();
    for v in fetcher.0.values_mut() {
        *v = b"evil bytes".to_vec();
    }
    let dir = tempfile::tempdir().unwrap();
    assert!(matches!(
        run_install(&signed, dir.path(), &fetcher),
        Err(Error::BadChunk(_))
    ));
    assert!(!dir.path().join("Game.exe").exists());
    assert!(!dir.path().join("Game.exe.edk-part").exists());
}

#[cfg(unix)]
#[test]
fn will_not_write_through_a_symlink_in_the_install_folder() {
    let (json, sig, key, fetcher) = build(
        "app_A",
        "bld_1",
        &[("Game.exe", b"x".to_vec()), ("data/x.pak", b"y".to_vec())],
    );
    let signed = verify_manifest(&json, &sig, &key, "app_A").unwrap();
    let dir = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    std::os::unix::fs::symlink(outside.path(), dir.path().join("data")).unwrap();
    assert!(matches!(
        run_install(&signed, dir.path(), &fetcher),
        Err(Error::UnsafePath(_))
    ));
    assert!(fs::read_dir(outside.path()).unwrap().next().is_none());
}

#[test]
fn updates_only_download_changed_files_and_remove_dropped_ones() {
    let dir = tempfile::tempdir().unwrap();
    let (j1, s1, key, f1) = build(
        "app_A",
        "bld_1",
        &[("Game.exe", b"v1".to_vec()), ("old.dat", b"bye".to_vec())],
    );
    run_install(
        &verify_manifest(&j1, &s1, &key, "app_A").unwrap(),
        dir.path(),
        &f1,
    )
    .unwrap();

    let (j2, s2, _, mut f2) = build(
        "app_A",
        "bld_2",
        &[("Game.exe", b"v1".to_vec()), ("new.dat", b"hi".to_vec())],
    );
    // Remove Game.exe's chunk from the fetcher: if the updater tried to re-download it, install would fail.
    f2.0.retain(|_, v| v != b"v1");
    run_install(
        &verify_manifest(&j2, &s2, &key, "app_A").unwrap(),
        dir.path(),
        &f2,
    )
    .unwrap();
    assert!(!dir.path().join("old.dat").exists());
    assert_eq!(fs::read(dir.path().join("new.dat")).unwrap(), b"hi");
    assert_eq!(installed_build(dir.path()).as_deref(), Some("bld_2"));
}

#[test]
fn cancelling_stops_cleanly() {
    let (json, sig, key, fetcher) = build("app_A", "bld_1", &[("Game.exe", b"x".to_vec())]);
    let signed = verify_manifest(&json, &sig, &key, "app_A").unwrap();
    let dir = tempfile::tempdir().unwrap();
    let res = install(
        &signed,
        dir.path(),
        &fetcher,
        &mut |_, _| {},
        &AtomicBool::new(true),
    );
    assert!(matches!(res, Err(Error::Cancelled)));
    assert!(installed_build(dir.path()).is_none());
}

#[test]
fn uninstall_refuses_folders_that_are_not_installs() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("important.txt"), b"keep").unwrap();
    assert!(uninstall(dir.path()).is_err());
    assert!(dir.path().join("important.txt").exists());
}

/// Signed by Node's crypto.sign (what the API uses), verified here: the two sides must agree.
#[test]
fn verifies_a_signature_made_by_the_node_api() {
    let msg = "{\"app_id\":\"app_X\",\"build_id\":\"bld_1\",\"manifest\":{\"format\":1,\"launch\":{\"windows\":\"Game.exe\",\"args\":[]},\"files\":[{\"path\":\"Game.exe\",\"size\":1,\"chunks\":[\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\"]}]}}";
    let signed = verify_manifest(
        msg,
        "ljJ/t0Oa97nYCIAI8MI/Cpd3X+kplsi9rYI01Ux5pvfJ2dOVpoO4/JNH/ymXv6bjTjZbGntadEFLgFbuQZtzDg==",
        "GT+uvXufhHwNkYNXrj1cUnDl4B+IaZaN54w28CJ+BKc=",
        "app_X",
    )
    .unwrap();
    assert_eq!(signed.build_id, "bld_1");
}
