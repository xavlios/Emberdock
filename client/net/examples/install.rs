//! Installs one game without the UI, using exactly the code the app uses. Used by the end-to-end
//! test (e2e/), and handy for debugging a build:
//!   cargo run -p emberdock-net --example install -- <api-url> <session-token> <app-id> <dir> <signing-key>

use std::sync::atomic::AtomicBool;

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [api_url, token, app_id, dir, key] = args.as_slice() else {
        eprintln!("usage: install <api-url> <session-token> <app-id> <dir> <signing-key>");
        std::process::exit(2);
    };
    let api = emberdock_net::Api::new(api_url).with_token(token.clone());
    let result = async {
        let dl = api.download(app_id).await?;
        let signed =
            emberdock_core::verify_manifest(&dl.signed_manifest, &dl.signature, key, app_id)
                .map_err(|e| e.to_string())?;
        let (app_id, dir) = (app_id.clone(), dir.clone());
        tokio::task::spawn_blocking(move || {
            let fetcher = api.chunk_fetcher(&app_id, &signed);
            emberdock_core::install(
                &signed,
                dir.as_ref(),
                &fetcher,
                &mut |_, _| {},
                &AtomicBool::new(false),
            )
            .map(|()| signed.build_id)
            .map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| e.to_string())?
    }
    .await;
    match result {
        Ok(build_id) => println!("installed {build_id}"),
        Err(e) => {
            eprintln!("error: {e}");
            std::process::exit(1);
        }
    }
}
