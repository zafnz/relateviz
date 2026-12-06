//! The local database: opening it (ADR-0004) and handing the UI's database
//! connections to the upstream Relate servers in-process (ADR-0002,
//! ADR-0003).
//!
//! Each `/db/` request and each Bolt WebSocket session gets an in-memory pipe.
//! Its far end is served on its own thread by upstream's per-connection entry
//! point, `relate_http::serve_connection` or
//! `relate_bolt::websocket::serve_websocket`.

use std::io::{self, Read, Write};
use std::net::SocketAddr;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use relate::{Database, OpenMode, OpenOptions};
use relate_auth::AuthConfig;
use relate_bolt::protocol::ConnConfig;
use relate_bolt::transport::SocketTimeouts;
use relate_bolt::websocket::WsConfig;
use relate_http::HttpConfig;
use relate_serve::{ConnectionCap, ConnectionPermit};
use tokio::io::{AsyncReadExt, AsyncWriteExt, DuplexStream};
use tokio::runtime::Handle;

/// The name that opens a temporary in-memory database.
pub const MEMORY: &str = ":memory:";

/// Buffer size of each in-memory pipe.
const PIPE_BYTES: usize = 64 * 1024;

/// How the user asked for a local database to be opened.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Access {
    ReadWrite,
    ReadOnly,
    Create,
}

/// Open `target` as ADR-0004 describes: an existing store read-write or
/// read-only, a new store only with `Access::Create`, and `:memory:` empty and
/// writable. The error is a one-line reason naming the path.
pub fn open(target: &str, access: Access) -> Result<Database, String> {
    if target == MEMORY {
        if access == Access::ReadOnly {
            return Err(format!("{MEMORY} cannot be opened read-only"));
        }
        return Database::open(MEMORY).map_err(|e| format!("Could not open {MEMORY}: {e}"));
    }
    // Upstream creates a missing store on a writable open, so existence is
    // checked here.
    let exists = Path::new(target).exists();
    match access {
        Access::Create if exists => {
            return Err(format!(
                "{target} already exists; --create makes a new database only"
            ));
        }
        Access::ReadWrite | Access::ReadOnly if !exists => {
            return Err(format!(
                "{target} does not exist; use --create to make a new database"
            ));
        }
        _ => {}
    }
    let mode = match access {
        Access::ReadOnly => OpenMode::ReadOnly,
        Access::ReadWrite | Access::Create => OpenMode::Writable,
    };
    Database::open_with(target, OpenOptions::with_mode(mode))
        .map_err(|e| format!("Could not open {target}: {e}"))
}

/// The opened database and everything a hand-off needs.
pub struct Hosted {
    db: Arc<Database>,
    /// One configuration for every HTTP hand-off, so an explicit transaction
    /// begun in one request is found by the next.
    http: Arc<HttpConfig>,
    ws: Arc<WsConfig>,
    bolt: ConnConfig,
    /// The UI's own connection cap (ADR-0003). Upstream applies caps only in
    /// its accept loops, which the hand-offs bypass.
    cap: Arc<ConnectionCap>,
}

impl Hosted {
    /// Serve `db` to the UI. `front` is the front server's address, which
    /// Bolt reports to clients as the server address.
    ///
    /// Authentication is off: session credentials (ADR-0007) are not
    /// implemented yet, so any local client that reaches the front server can
    /// use the database.
    pub fn new(db: Database, front: SocketAddr) -> Self {
        let auth = AuthConfig::None;
        let ws = Arc::new(WsConfig::resolve(&[], auth.is_enabled(), 0));
        let bolt = ConnConfig {
            auth: Arc::new(auth.clone()),
            server_identity: relate_bolt::protocol::default_server_identity(),
            local_address: front.to_string(),
            // Each session thread is spawned with the query worker's stack.
            caller_thread_carries_worker_stack: true,
            ..Default::default()
        };
        Self {
            db: Arc::new(db),
            http: Arc::new(HttpConfig::new(auth)),
            ws,
            bolt,
            cap: Arc::new(ConnectionCap::new(relate_serve::DEFAULT_MAX_CONNECTIONS)),
        }
    }

    pub fn read_only(&self) -> bool {
        self.db.is_read_only()
    }

    /// A pipe whose far end is one `/db/` HTTP connection, or `None` when the
    /// UI's connection cap is full.
    pub fn http_pipe(&self) -> io::Result<Option<DuplexStream>> {
        let Some(permit) = self.cap.try_acquire() else {
            return Ok(None);
        };
        let (near, far) = tokio::io::duplex(PIPE_BYTES);
        let (db, config, rt) = (
            Arc::clone(&self.db),
            Arc::clone(&self.http),
            Handle::current(),
        );
        std::thread::Builder::new()
            .name("relate-http".into())
            .stack_size(relate_serve::DEFAULT_CONNECTION_STACK_BYTES)
            .spawn(move || {
                let _permit: ConnectionPermit = permit;
                let stream = BlockingPipe {
                    io: far,
                    rt,
                    read_timeout: Some(config.read_timeout),
                    write_timeout: Some(config.write_timeout),
                };
                if let Err(e) = relate_http::serve_connection(&db, stream, &config) {
                    eprintln!("Database HTTP connection failed: {e}");
                }
            })?;
        Ok(Some(near))
    }

    /// A pipe whose far end is one Bolt WebSocket session, or `None` when the
    /// UI's connection cap is full.
    pub fn bolt_pipe(&self) -> io::Result<Option<DuplexStream>> {
        let Some(permit) = self.cap.try_acquire() else {
            return Ok(None);
        };
        let (near, far) = tokio::io::duplex(PIPE_BYTES);
        let (db, ws, config, rt) = (
            Arc::clone(&self.db),
            Arc::clone(&self.ws),
            self.bolt.clone(),
            Handle::current(),
        );
        std::thread::Builder::new()
            .name("relate-bolt".into())
            .stack_size(relate::QUERY_WORKER_STACK_BYTES)
            .spawn(move || {
                let _permit: ConnectionPermit = permit;
                let deadline = config.limits.handshake_timeout.map(|t| Instant::now() + t);
                let stream = BlockingPipe {
                    io: far,
                    rt,
                    read_timeout: None,
                    write_timeout: None,
                };
                if let Err(e) =
                    relate_bolt::websocket::serve_websocket(stream, &ws, db, config, deadline)
                {
                    eprintln!("Database Bolt session failed: {e}");
                }
            })?;
        Ok(Some(near))
    }
}

/// The blocking end of an in-memory pipe, for upstream entry points that
/// take a blocking stream. It honours the read and write timeouts upstream
/// sets, as a socket would, so upstream's deadlines still apply.
struct BlockingPipe {
    io: DuplexStream,
    rt: Handle,
    read_timeout: Option<Duration>,
    write_timeout: Option<Duration>,
}

fn timed_out() -> io::Error {
    io::Error::new(io::ErrorKind::TimedOut, "timed out")
}

impl Read for BlockingPipe {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let (io, limit) = (&mut self.io, self.read_timeout);
        self.rt.block_on(async move {
            match limit {
                Some(d) => tokio::time::timeout(d, io.read(buf))
                    .await
                    .map_err(|_| timed_out())?,
                None => io.read(buf).await,
            }
        })
    }
}

impl Write for BlockingPipe {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let (io, limit) = (&mut self.io, self.write_timeout);
        self.rt.block_on(async move {
            match limit {
                Some(d) => tokio::time::timeout(d, io.write(buf))
                    .await
                    .map_err(|_| timed_out())?,
                None => io.write(buf).await,
            }
        })
    }

    fn flush(&mut self) -> io::Result<()> {
        let io = &mut self.io;
        self.rt.block_on(io.flush())
    }
}

impl SocketTimeouts for BlockingPipe {
    fn set_read_timeout(&mut self, timeout: Option<Duration>) -> io::Result<()> {
        self.read_timeout = timeout;
        Ok(())
    }

    fn set_write_timeout(&mut self, timeout: Option<Duration>) -> io::Result<()> {
        self.write_timeout = timeout;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("relateviz-test-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn missing_store_is_not_created() {
        let dir = scratch("missing");
        let store = dir.join("absent.rl");
        let path = store.to_str().unwrap();
        for access in [Access::ReadWrite, Access::ReadOnly] {
            let error = open(path, access).err().unwrap();
            assert!(error.contains("does not exist"), "{error}");
        }
        assert!(!store.exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn create_refuses_an_existing_path_and_makes_a_new_one() {
        let dir = scratch("create");
        let store = dir.join("new.rl");
        let path = store.to_str().unwrap();
        drop(open(path, Access::Create).unwrap());
        assert!(store.exists());
        let error = open(path, Access::Create).err().unwrap();
        assert!(error.contains("already exists"), "{error}");
        let db = open(path, Access::ReadOnly).unwrap();
        assert!(db.is_read_only());
        drop(db);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn memory_is_writable_only() {
        assert!(!open(MEMORY, Access::ReadWrite).unwrap().is_read_only());
        assert!(open(MEMORY, Access::ReadOnly).is_err());
    }
}
