//! Checks on what a release is made of: the locked libraries, the updater settings and the
//! permission list. They read the same files the build does, so a change there that would
//! weaken a release fails here.

use tauri::test::mock_builder;
use tauri_plugin_updater::UpdaterExt;

const LOCK: &str = include_str!("../Cargo.lock");

/// Every locked version of a crate, as numbers.
fn locked(lock: &str, name: &str) -> Vec<(u64, u64, u64)> {
    let head = format!("name = \"{name}\"\nversion = \"");
    lock.match_indices(&head)
        .map(|(at, _)| {
            let v = lock[at + head.len()..].split('"').next().unwrap();
            let mut n = v.split(['.', '-', '+']).map(|p| p.parse().unwrap_or(0));
            (n.next().unwrap(), n.next().unwrap(), n.next().unwrap())
        })
        .collect()
}

/// The app brings its own list of certificate issuers. Older versions of these two trust an
/// issuer whose keys are public (RUSTSEC-2026-0381 and -0382).
#[test]
fn the_certificate_libraries_know_the_blocked_issuer() {
    for (name, least) in [("rustls-webpki", (0, 103, 16)), ("webpki-roots", (1, 0, 10))] {
        let found = locked(LOCK, name);
        assert!(!found.is_empty(), "{name} is not in Cargo.lock");
        assert!(found.iter().all(|v| *v >= least), "{name} {found:?} is older than {least:?}");
    }
}

// Two files signed with a key made for this test and thrown away. OLDER is an update the way
// it was signed before the version was part of the signature, OLDER_SIGNED the same file signed
// as 0.2.60, NEWER is signed as 99.0.0.
const TEST_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDAwRUREQTAzMUQxN0Y5QjYKUldTMitSY2RBOXJ0QUlpbjdBWmtEL29hNVBFOWNWU3k3b21paXFYc3R5ZXpTZ1BYdktVR0FuUjEK";
const OLDER: &str = "focusbox update test: an older release";
const OLDER_SIG: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTMitSY2RBOXJ0QUZoOHEvVURaanpKckNsWHR0aTJsdEx6eXhWWjNnaEM0ZDAvZXBiRk5TZ2MvRk03R2RiUTY4aU5xYmx5d1I0U24wcGdxd29HZWpGWi9uUEtJdjJzSUFJPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4MDg2NTkwCWZpbGU6b2xkZXIuYmluCkQ1Vk5sY2V1K3RITGpRZ2pkajVVcU5sRFF4eE1wVFdWM3FNSnEvc2JCYXZPWEJqdW56ZCs5dCtwVWdwejIwVnJpSHE4MXpSQkMrQk83Z3NVaVkwWUNnPT0K";
const OLDER_SIGNED_SIG: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTMitSY2RBOXJ0QUF4MkpJV3lhdXZDejVCQzdPSktKaHY0bHlFYW5makFIVEFnNDV2ck1pcllxZUQ0NmFuYyt4MG5xa0JsbEVSUnZZcUIzTHNjQzM2dHBOY1VVV09sU2dNPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4MDg2NTkwCWZpbGU6b2xkZXIuYmluCXZlcnNpb246MC4yLjYwCjNEVndCM2lUeEpQaTVmRVYxUGZOSmNCZ1lkVkRIUS9iYjZwR0ptZTZOQUJXQ0ZuVW5mWkV5VlhkTm1kQnZ0YkVodmtzby9ORG42ZFhsOFZMTVZsdERnPT0K";
const NEWER: &str = "focusbox update test: the announced release";
const NEWER_SIG: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTMitSY2RBOXJ0QURRUHZZQkVxb3FIWHB4TmlWMkkvWDdZT3FCUENrOHRJNkFRcHZVc1pkUGlXRmlBZXVJRXN0cEl2QnhQZXgwTHh2ZWhzaXdHMWdrZmoyem42MkRlSHdFPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4MDg2NTkwCWZpbGU6bmV3ZXIuYmluCXZlcnNpb246OTkuMC4wCkc2VGphcHFUdnFMZEl0OFZmdW1tTzhyVTIweHcrSVE1UW1Tek1YcGhzQ3YxbGZYSHIvZS9oUSs1VGo3ZGJZRU9LTFQyaFU5RTlnQVJmYnJiR1ZYa0JBPT0K";

/// Look for an update and download it with the updater settings the app ships with; only the
/// key and the address are the test's own. The feed announces `version`.
fn update(version: &str, sig: &str, file: &'static str) -> Result<Vec<u8>, String> {
    let app = mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(tauri::generate_context!(test = true))
        .expect("build mock app");
    let (version, sig) = (version.to_string(), sig.to_string());
    let server = crate::today::tests::mock(move |head, _| {
        if head.starts_with("GET /file") {
            return (200, file.to_string());
        }
        let host = head.lines().find_map(|l| l.strip_prefix("host: ").or(l.strip_prefix("Host: "))).unwrap();
        let platforms = serde_json::json!({ "test": { "url": format!("http://{host}/file"), "signature": sig } });
        (200, serde_json::json!({ "version": version, "platforms": platforms }).to_string())
    });
    let feed = format!("{}/latest.json", server.base).parse().unwrap();
    let updater = app
        .updater_builder()
        .pubkey(TEST_KEY)
        .target("test")
        .endpoints(vec![feed])
        .and_then(|b| b.build())
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::block_on(async {
        let found = updater.check().await.map_err(|e| e.to_string())?.ok_or("no update offered")?;
        found.download(|_, _| {}, || {}).await.map_err(|e| e.to_string())
    })
}

#[test]
fn an_update_signed_for_the_announced_version_is_accepted() {
    assert_eq!(update("99.0.0", NEWER_SIG, NEWER), Ok(NEWER.into()));
}

#[test]
fn an_older_release_announced_as_new_is_refused() {
    let e = update("99.0.0", OLDER_SIGNED_SIG, OLDER).unwrap_err();
    assert!(e.contains("signed for version 0.2.60"), "{e}");
    // Everything released up to 0.2.66 looks like this one.
    let e = update("99.0.0", OLDER_SIG, OLDER).unwrap_err();
    assert!(e.contains("does not specify the version"), "{e}");
}

#[test]
fn a_changed_file_is_refused() {
    assert!(update("99.0.0", NEWER_SIG, OLDER).is_err());
}

fn allowed(permission: &str) -> Vec<String> {
    let main: serde_json::Value = serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
    main["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["identifier"] == permission)
        .and_then(|p| p["allow"].as_array())
        .unwrap()
        .iter()
        .map(|a| a["url"].as_str().unwrap().to_string())
        .collect()
}

/// The opener plugin compares the whole address with each entry as plain text, so a `*` in the
/// host part also matches other sites.
#[test]
fn links_open_only_at_the_exact_addresses() {
    let entries: Vec<_> = allowed("opener:allow-open-url").iter().map(|u| glob::Pattern::new(u).unwrap()).collect();
    let opens = |url: &str| entries.iter().any(|p| p.matches(url));
    for good in [
        "https://checkout.stripe.com/c/pay/cs_test_a1#fid",
        "https://billing.stripe.com/p/session/test_a1",
        "https://buy.stripe.com/00w7sNcd1aCY6lEazB6g80O",
        "mailto:info@momentumminds.net",
        "https://focusbox.net/privacy#google",
        "https://focusbox.net/terms",
        "https://focusbox.net/privacy",
        "https://focusbox.net/withdraw",
    ] {
        assert!(opens(good), "{good}");
    }
    for bad in [
        "https://example.org/a.stripe.com/b",
        "https://example.org/?x=.stripe.com/",
        "https://checkout.stripe.com\\@example.org/.stripe.com/x",
        "https://checkout.stripe.com.example.org/",
        "https://dashboard.stripe.com/",
        "http://checkout.stripe.com/",
        "https://focusbox.net/",
        "https://focusbox.net/privacy#google/../x",
        "https://focusbox.net/terms/../x",
        "https://focusbox.net/privacy.example.org/",
    ] {
        assert!(!opens(bad), "{bad}");
    }
}

#[test]
fn a_release_talks_to_the_sync_server_only() {
    assert_eq!(allowed("http:default"), ["https://api.focusbox.net/*"]);
}

/// The same through the real plugin, for the kind of build the tests run as: a development
/// build also reaches a sync server on this machine (capabilities-dev/), a release does not
/// (`cargo test --features tauri/custom-protocol`). `fetch` only prepares a request, so nothing
/// is sent.
#[test]
fn a_local_sync_server_is_for_development_builds_only() {
    let app = mock_builder()
        .plugin(tauri_plugin_http::init())
        .build(tauri::generate_context!(test = true))
        .expect("build mock app");
    let main = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
    let fetch = |url: &str| {
        let body = serde_json::json!({ "clientConfig": { "method": "GET", "url": url, "headers": [] } });
        crate::acl_tests::call_with(&main, "plugin:http|fetch", body)
    };
    assert!(fetch("https://api.focusbox.net/health").is_ok());
    assert_eq!(fetch("http://localhost:8000/health").is_ok(), cfg!(dev));
    assert!(fetch("http://localhost:9000/health").is_err());
    assert!(fetch("https://example.org/").is_err());
}
