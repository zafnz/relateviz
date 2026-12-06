//! Browser tab tracking (L03). Each open tab holds one heartbeat response
//! open; the process exits once no tab has been connected for the grace
//! period, unless `--keep-alive` is set.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub struct Lifecycle {
    active: AtomicUsize,
    ever_connected: AtomicBool,
    idle_since: Mutex<Instant>,
}

/// Held for as long as one tab's heartbeat response is open.
pub struct TabGuard(Arc<Lifecycle>);

impl Lifecycle {
    pub fn new() -> Arc<Self> {
        Arc::new(Self { active: AtomicUsize::new(0), ever_connected: AtomicBool::new(false), idle_since: Mutex::new(Instant::now()) })
    }

    pub fn connect(self: &Arc<Self>) -> TabGuard {
        self.active.fetch_add(1, Ordering::SeqCst);
        self.ever_connected.store(true, Ordering::SeqCst);
        TabGuard(Arc::clone(self))
    }

    pub fn active(&self) -> usize {
        self.active.load(Ordering::SeqCst)
    }

    /// Resolves when the process should exit: no tab within `startup` of
    /// launch, or none for `grace` after the last one disconnected.
    pub async fn wait_until_idle(&self, startup: Duration, grace: Duration) -> String {
        loop {
            tokio::time::sleep(Duration::from_millis(250)).await;
            if self.active() > 0 {
                continue;
            }
            let idle = self.idle_since.lock().unwrap().elapsed();
            let ever = self.ever_connected.load(Ordering::SeqCst);
            let limit = if ever { grace } else { startup };
            if idle >= limit {
                return if ever {
                    format!("no browser tab connected for {}s", limit.as_secs())
                } else {
                    format!("no browser tab connected within {}s of starting", limit.as_secs())
                };
            }
        }
    }
}

impl Drop for TabGuard {
    fn drop(&mut self) {
        if self.0.active.fetch_sub(1, Ordering::SeqCst) == 1 {
            *self.0.idle_since.lock().unwrap() = Instant::now();
        }
    }
}
