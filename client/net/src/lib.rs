//! Calls to the Emberdock API. The async client is for the app's commands; chunk downloads run on
//! a blocking thread (inside `emberdock_core::install`) with their own blocking client.

use emberdock_core::{Fetcher, SignedManifest};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::json;
use std::collections::HashMap;
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct User {
    pub id: String,
    pub email: String,
    pub role: String,
    pub email_verified: bool,
    pub totp_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryGame {
    pub app_id: String,
    pub name: String,
    pub developer: String,
    pub tags: Vec<String>,
    pub description: String,
    pub size: Option<u64>,
}

#[derive(Debug, Deserialize)]
pub struct Download {
    pub signed_manifest: String,
    pub signature: String,
}

#[derive(Debug, Deserialize)]
struct SignedRequest {
    url: String,
    headers: HashMap<String, String>,
}

#[derive(Deserialize)]
struct ApiErrorBody {
    error: ApiErrorInner,
}
#[derive(Deserialize)]
struct ApiErrorInner {
    message: String,
}

#[derive(Clone)]
pub struct Api {
    base: String,
    token: Option<String>,
    http: reqwest::Client,
}

async fn parse<T: DeserializeOwned>(res: reqwest::Response) -> Result<T, String> {
    let status = res.status();
    if status.is_success() {
        return res.json().await.map_err(|e| e.to_string());
    }
    Err(match res.json::<ApiErrorBody>().await {
        Ok(b) => b.error.message,
        Err(_) => format!("request failed ({status})"),
    })
}

impl Api {
    pub fn new(base: &str) -> Self {
        Self {
            base: base.trim_end_matches('/').into(),
            token: None,
            http: reqwest::Client::new(),
        }
    }

    pub fn with_token(&self, token: String) -> Self {
        Self {
            token: Some(token),
            ..self.clone()
        }
    }

    fn req(&self, method: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
        let r = self.http.request(method, format!("{}{path}", self.base));
        match &self.token {
            Some(t) => r.bearer_auth(t),
            None => r,
        }
    }

    pub async fn me(&self) -> Result<User, String> {
        parse(
            self.req(reqwest::Method::GET, "/v1/me")
                .send()
                .await
                .map_err(net)?,
        )
        .await
    }

    pub async fn login(
        &self,
        email: &str,
        password: &str,
        totp: Option<&str>,
    ) -> Result<(String, User), String> {
        #[derive(Deserialize)]
        struct Res {
            token: String,
            user: User,
        }
        let mut body = json!({ "email": email, "password": password, "client": "device" });
        if let Some(code) = totp.filter(|c| !c.is_empty()) {
            body["totp_code"] = json!(code);
        }
        let res: Res = parse(
            self.req(reqwest::Method::POST, "/v1/auth/login")
                .json(&body)
                .send()
                .await
                .map_err(net)?,
        )
        .await?;
        Ok((res.token, res.user))
    }

    pub async fn logout(&self) -> Result<(), String> {
        self.req(reqwest::Method::POST, "/v1/auth/logout")
            .json(&json!({}))
            .send()
            .await
            .map_err(net)?;
        Ok(())
    }

    pub async fn library(&self) -> Result<Vec<LibraryGame>, String> {
        parse(
            self.req(reqwest::Method::GET, "/v1/library")
                .send()
                .await
                .map_err(net)?,
        )
        .await
    }

    pub async fn signing_key(&self) -> Result<String, String> {
        #[derive(Deserialize)]
        struct Res {
            public_key: String,
        }
        let r: Res = parse(
            self.req(reqwest::Method::GET, "/v1/signing-key")
                .send()
                .await
                .map_err(net)?,
        )
        .await?;
        Ok(r.public_key)
    }

    pub async fn download(&self, app_id: &str) -> Result<Download, String> {
        parse(
            self.req(
                reqwest::Method::GET,
                &format!("/v1/library/{app_id}/download"),
            )
            .send()
            .await
            .map_err(net)?,
        )
        .await
    }

    /// Downloads chunks for one build. Must be created and used on a blocking thread.
    pub fn chunk_fetcher(&self, app_id: &str, signed: &SignedManifest) -> ChunkFetcher {
        let mut order = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for f in &signed.manifest.files {
            for h in &f.chunks {
                if seen.insert(h.clone()) {
                    order.push(h.clone());
                }
            }
        }
        ChunkFetcher {
            http: reqwest::blocking::Client::new(),
            base: self.base.clone(),
            token: self.token.clone().unwrap_or_default(),
            app_id: app_id.into(),
            build_id: signed.build_id.clone(),
            order,
            urls: Mutex::new(HashMap::new()),
        }
    }
}

fn net(e: reqwest::Error) -> String {
    if e.is_connect() || e.is_timeout() {
        "can't reach Emberdock. Check your connection.".into()
    } else {
        e.to_string()
    }
}

pub struct ChunkFetcher {
    http: reqwest::blocking::Client,
    base: String,
    token: String,
    app_id: String,
    build_id: String,
    /// Every chunk of the build in download order, so URLs can be fetched 1,000 at a time ahead of use.
    order: Vec<String>,
    urls: Mutex<HashMap<String, SignedRequest>>,
}

impl ChunkFetcher {
    fn load_urls_from(&self, hash: &str) -> Result<(), String> {
        let start = self
            .order
            .iter()
            .position(|h| h == hash)
            .ok_or("chunk not in this build")?;
        let batch: Vec<&String> = self.order[start..].iter().take(1000).collect();
        #[derive(Deserialize)]
        struct Res {
            urls: HashMap<String, SignedRequest>,
        }
        let res = self
            .http
            .post(format!(
                "{}/v1/library/{}/chunk-urls",
                self.base, self.app_id
            ))
            .bearer_auth(&self.token)
            .json(&json!({ "build_id": self.build_id, "hashes": batch }))
            .send()
            .map_err(|e| e.to_string())?;
        if !res.status().is_success() {
            return Err(format!("couldn't get download links ({})", res.status()));
        }
        let res: Res = res.json().map_err(|e| e.to_string())?;
        self.urls.lock().unwrap().extend(res.urls);
        Ok(())
    }
}

impl Fetcher for ChunkFetcher {
    fn fetch(&self, hash: &str) -> Result<Vec<u8>, String> {
        let mut last_err = String::new();
        for _attempt in 0..3 {
            if !self.urls.lock().unwrap().contains_key(hash) {
                self.load_urls_from(hash)?;
            }
            let (url, headers) = {
                let urls = self.urls.lock().unwrap();
                let r = urls.get(hash).ok_or("no download link")?;
                (r.url.clone(), r.headers.clone())
            };
            let mut req = self.http.get(url);
            for (k, v) in headers {
                req = req.header(k, v);
            }
            match req
                .send()
                .and_then(|r| r.error_for_status())
                .and_then(|r| r.bytes())
            {
                // The bytes are checked against the hash in core::install, not here.
                Ok(b) => return Ok(b.to_vec()),
                Err(e) => {
                    // Links expire after 15 minutes; drop it so the next attempt gets a fresh one.
                    self.urls.lock().unwrap().remove(hash);
                    last_err = e.to_string();
                }
            }
        }
        Err(last_err)
    }
}
