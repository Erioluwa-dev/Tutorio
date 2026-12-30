//! Independent, shared agent detection.
use std::collections::HashMap;
use std::sync::{Arc, Condvar, Mutex};

#[derive(Clone)]
pub(super) enum State<T> {
    Pending,
    Ready(T),
}

pub(super) struct Cache<T> {
    inner: Mutex<(u64, HashMap<&'static str, State<T>>)>,
    changed: Condvar,
}

impl<T: Clone + Send + 'static> Cache<T> {
    pub(super) fn new() -> Arc<Self> {
        Arc::new(Self { inner: Mutex::new((0, HashMap::new())), changed: Condvar::new() })
    }

    pub(super) fn invalidate(&self) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.0 = guard.0.wrapping_add(1);
        guard.1.clear();
        self.changed.notify_all();
    }

    pub(super) fn start(self: &Arc<Self>, id: &'static str, check: impl FnOnce() -> T + Send + 'static, notify: impl FnOnce() + Send + 'static) {
        let generation = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if guard.1.contains_key(id) { return; }
            guard.1.insert(id, State::Pending);
            guard.0
        };
        let cache = Arc::clone(self);
        std::thread::spawn(move || {
            let result = check();
            let mut guard = cache.inner.lock().unwrap_or_else(|e| e.into_inner());
            if guard.0 != generation { return; }
            guard.1.insert(id, State::Ready(result));
            cache.changed.notify_all();
            drop(guard);
            notify();
        });
    }

    pub(super) fn get(&self, id: &str) -> Option<State<T>> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner()).1.get(id).cloned()
    }

    pub(super) fn wait(&self, id: &str) -> Option<T> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            match guard.1.get(id) {
                Some(State::Ready(value)) => return Some(value.clone()),
                None => return None,
                Some(State::Pending) => guard = self.changed.wait(guard).unwrap_or_else(|e| e.into_inner()),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::{Duration, Instant};

    #[test]
    fn independent_checks_share_one_job() {
        let cache = Cache::new();
        let count = Arc::new(AtomicUsize::new(0));
        cache.start("slow", || { std::thread::sleep(Duration::from_secs(3)); 1 }, || {});
        for _ in 0..2 {
            let count = Arc::clone(&count);
            cache.start("fast", move || { count.fetch_add(1, Ordering::SeqCst); 2 }, || {});
        }
        let start = Instant::now();
        assert_eq!(cache.wait("fast"), Some(2));
        assert!(start.elapsed() < Duration::from_secs(2));
        assert_eq!(count.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn invalidation_discards_old_result() {
        let cache = Cache::new();
        let (send, receive) = std::sync::mpsc::channel();
        cache.start("a", move || { receive.recv().unwrap(); 1 }, || {});
        cache.invalidate();
        cache.start("a", || 2, || {});
        send.send(()).unwrap();
        assert_eq!(cache.wait("a"), Some(2));
    }
}
