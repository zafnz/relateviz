//! Embeds the web application's build output, `web/dist/`, in the executable
//! (ADR-0018). Generates `$OUT_DIR/assets.rs`: a table of each file's URL
//! path, content type and bytes, sorted by path.

use std::env;
use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::exit;

/// Content type for each file extension the web build may produce. A file
/// with any other extension fails the build rather than being served with a
/// guessed type; add its extension here.
const CONTENT_TYPES: &[(&str, &str)] = &[
    ("css", "text/css; charset=utf-8"),
    ("html", "text/html; charset=utf-8"),
    ("ico", "image/x-icon"),
    ("js", "text/javascript; charset=utf-8"),
    ("json", "application/json"),
    ("md", "text/markdown; charset=utf-8"),
    ("png", "image/png"),
    ("svg", "image/svg+xml"),
    ("txt", "text/plain; charset=utf-8"),
    ("wasm", "application/wasm"),
    ("woff2", "font/woff2"),
];

fn main() {
    let manifest_dir = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").expect("set by Cargo"));
    let dist = manifest_dir
        .parent()
        .expect("native/ is inside the repository")
        .join("web")
        .join("dist");

    // Rerun when anything under web/dist changes, appears or disappears.
    println!("cargo::rerun-if-changed={}", dist.display());

    if !dist.join("index.html").is_file() {
        fail(&format!(
            "the web application has not been built: {} is missing.\n\
             Build it first, from the repository root:\n\n    \
             npm --prefix web ci\n    npm --prefix web run build\n",
            dist.join("index.html").display()
        ));
    }

    let mut files = Vec::new();
    collect(&dist, &mut files);
    files.sort();

    let mut table = String::from("&[\n");
    for file in &files {
        let relative = file.strip_prefix(&dist).expect("collected under dist");
        let url_path: String = relative
            .components()
            .map(|c| format!("/{}", c.as_os_str().to_string_lossy()))
            .collect();
        let extension = file.extension().and_then(|e| e.to_str()).unwrap_or("");
        let Some((_, content_type)) = CONTENT_TYPES.iter().find(|(ext, _)| *ext == extension)
        else {
            fail(&format!(
                "{} has an extension that native/build.rs has no content type for; \
                 add it to CONTENT_TYPES",
                file.display()
            ));
        };
        let absolute =
            fs::canonicalize(file).unwrap_or_else(|e| fail(&format!("{}: {e}", file.display())));
        writeln!(
            table,
            "    Asset {{ path: {url_path:?}, content_type: {content_type:?}, \
             bytes: include_bytes!({:?}) }},",
            absolute.display().to_string()
        )
        .expect("writing to a String");
    }
    table.push(']');

    let out = PathBuf::from(env::var_os("OUT_DIR").expect("set by Cargo")).join("assets.rs");
    fs::write(&out, table).unwrap_or_else(|e| fail(&format!("{}: {e}", out.display())));
}

/// Every file under `dir`, recursively, telling Cargo to watch each
/// directory so that added and removed files trigger a rebuild.
fn collect(dir: &Path, files: &mut Vec<PathBuf>) {
    println!("cargo::rerun-if-changed={}", dir.display());
    let entries = fs::read_dir(dir).unwrap_or_else(|e| fail(&format!("{}: {e}", dir.display())));
    for entry in entries {
        let path = entry
            .unwrap_or_else(|e| fail(&format!("{}: {e}", dir.display())))
            .path();
        if path.is_dir() {
            collect(&path, files);
        } else {
            println!("cargo::rerun-if-changed={}", path.display());
            files.push(path);
        }
    }
}

fn fail(message: &str) -> ! {
    for line in message.lines() {
        println!("cargo::error={line}");
    }
    exit(1);
}
