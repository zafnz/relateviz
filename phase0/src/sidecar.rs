//! Visualisation configuration file access (S01). The browser never names a
//! path: the native host serves only the file selected on the command line or
//! derived from the local store path.

use std::io::Write;
use std::path::{Path, PathBuf};

pub struct Sidecar {
    pub path: PathBuf,
    /// Selected with `--ui-format`, rather than derived from the store path.
    pub explicit: bool,
}

pub enum Loaded {
    Absent,
    Malformed(String),
    Json(Vec<u8>),
}

impl Sidecar {
    /// `<store>.relateviz.json` beside a file or directory store.
    pub fn adjacent(store: &str) -> Option<Self> {
        if store == ":memory:" {
            return None;
        }
        let trimmed = store.trim_end_matches(['/', '\\']);
        Some(Self { path: PathBuf::from(format!("{trimmed}.relateviz.json")), explicit: false })
    }

    pub fn exists(&self) -> bool {
        self.path.is_file()
    }

    pub fn load(&self) -> Result<Loaded, String> {
        let bytes = match std::fs::read(&self.path) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Loaded::Absent),
            Err(e) => return Err(format!("cannot read {}: {e}", self.path.display())),
        };
        match serde_json::from_slice::<serde_json::Value>(&bytes) {
            Ok(_) => Ok(Loaded::Json(bytes)),
            Err(e) => Ok(Loaded::Malformed(e.to_string())),
        }
    }

    /// Replace the file with `bytes`, which must be valid JSON. An existing
    /// file that is not valid JSON is kept unless `replace_malformed` is set.
    /// The new content is written to a temporary file in the same directory
    /// and renamed over the target, so a failed save leaves the original.
    pub fn save(&self, bytes: &[u8], replace_malformed: bool) -> Result<(), String> {
        serde_json::from_slice::<serde_json::Value>(bytes).map_err(|e| format!("not valid JSON: {e}"))?;
        if let Loaded::Malformed(e) = self.load()? {
            if !replace_malformed {
                return Err(format!("existing file is not valid JSON ({e}); not replaced"));
            }
        }
        // The rename below would replace a read-only file, since it needs only
        // directory permission; respect the file's own read-only flag.
        if let Ok(meta) = std::fs::metadata(&self.path) {
            if meta.permissions().readonly() {
                return Err(format!("{} is read-only; not replaced", self.path.display()));
            }
        }
        let dir = self.path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
        let name = self.path.file_name().ok_or("configuration path has no file name")?.to_string_lossy();
        let temp = dir.join(format!(".{name}.{}.tmp", std::process::id()));
        let result = (|| {
            let mut file = std::fs::File::create(&temp)?;
            file.write_all(bytes)?;
            file.sync_all()?;
            std::fs::rename(&temp, &self.path)
        })();
        result.map_err(|e| {
            let _ = std::fs::remove_file(&temp);
            format!("cannot write {}: {e}", self.path.display())
        })
    }
}
