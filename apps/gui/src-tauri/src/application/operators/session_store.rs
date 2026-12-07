//! Idempotent session storage shared by operators.
//!
//! Every operator that keeps per-file state repeats the same pattern:
//! `sessions: Mutex<HashMap<String, T>>` + `key_index: Mutex<HashMap<String, String>>`
//! so that loading the same (report_root, path) twice reuses the session.
//! `SessionStore<T>` extracts that mechanism once.

use std::collections::HashMap;
use std::sync::Mutex;

use crate::application::lock::lock_expect;

pub(crate) struct SessionStore<T> {
    sessions: Mutex<HashMap<String, T>>,
    /// Idempotent index: (report_root, path, variant) -> session_id
    key_index: Mutex<HashMap<String, String>>,
}

impl<T> SessionStore<T> {
    pub fn new() -> Self {
        SessionStore {
            sessions: Mutex::new(HashMap::new()),
            key_index: Mutex::new(HashMap::new()),
        }
    }

    fn session_key(report_root: &str, path: &str, variant: &str) -> String {
        format!("{}::{}::{}", report_root, path, variant)
    }

    /// Idempotent lookup: the existing session_id for (report_root, path),
    /// only if the session it points to is still alive.
    ///
    /// `variant` 恒为 `""` 的等价简写（多数算子同一文件只有一种解释）。
    pub fn find_existing(&self, report_root: &str, path: &str) -> Option<String> {
        self.find_existing_variant(report_root, path, "")
    }

    /// 带**判别变体**的幂等查找。
    ///
    /// variant 用于「同一文件在不同参数下必须得到不同会话」的场景——目前唯一消费者是
    /// text 算子：`source.encoding`（EPI v2 §4.2）不同 → 解码结果不同，不能复用会话，
    /// 否则用户改编码后重载会拿回旧解码（幂等键漏了编码这一维）。
    pub fn find_existing_variant(
        &self,
        report_root: &str,
        path: &str,
        variant: &str,
    ) -> Option<String> {
        let key = Self::session_key(report_root, path, variant);
        let index = lock_expect(&self.key_index, "SessionStore 的 (report_root, path) → session_id 索引");
        let existing_id = index.get(&key)?;
        let sessions = lock_expect(&self.sessions, "SessionStore 的会话表");
        if sessions.contains_key(existing_id) {
            Some(existing_id.clone())
        } else {
            None
        }
    }

    /// Store a new session under a fresh UUID; returns the session_id.
    pub fn insert(&self, report_root: &str, path: &str, value: T) -> String {
        self.insert_variant(report_root, path, "", value)
    }

    /// 带判别变体的插入（与 [`Self::find_existing_variant`] 配对）。
    pub fn insert_variant(&self, report_root: &str, path: &str, variant: &str, value: T) -> String {
        let session_id = uuid::Uuid::new_v4().to_string();
        let key = Self::session_key(report_root, path, variant);
        lock_expect(&self.sessions, "SessionStore 的会话表").insert(session_id.clone(), value);
        lock_expect(&self.key_index, "SessionStore 的 (report_root, path) → session_id 索引").insert(key, session_id.clone());
        session_id
    }

    /// Remove a session by id, returning the removed value (or None if absent).
    ///
    /// Also drops the idempotent key_index entry pointing at this session, so a
    /// later `load` of the same (report_root, path) creates a fresh session.
    pub fn remove_by_id(&self, session_id: &str) -> Option<T> {
        // Never hold both locks at once (find_existing locks key_index then
        // sessions); removing from sessions first keeps the index consistent.
        let removed = {
            let mut sessions = lock_expect(&self.sessions, "SessionStore 的会话表");
            sessions.remove(session_id)
        }?;
        lock_expect(&self.key_index, "SessionStore 的 (report_root, path) → session_id 索引")
            .retain(|_, mapped_id| mapped_id != session_id);
        Some(removed)
    }

    /// Run a closure with shared access to a session, if it exists.
    /// The closure must not re-enter this store (lock is held during the call).
    pub fn with_session<R>(&self, session_id: &str, f: impl FnOnce(&T) -> R) -> Option<R> {
        let sessions = lock_expect(&self.sessions, "SessionStore 的会话表");
        sessions.get(session_id).map(f)
    }

    /// Run a closure with mutable access to a session, if it exists.
    pub fn with_session_mut<R>(
        &self,
        session_id: &str,
        f: impl FnOnce(&mut T) -> R,
    ) -> Option<R> {
        let mut sessions = lock_expect(&self.sessions, "SessionStore 的会话表");
        sessions.get_mut(session_id).map(f)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn insert_returns_fresh_id_and_session_is_readable() {
        let store: SessionStore<String> = SessionStore::new();

        let id = store.insert("root", "a.csv", "data".to_string());

        assert!(!id.is_empty());
        assert_eq!(
            store.with_session(&id, |s| s.clone()),
            Some("data".to_string())
        );
    }

    #[test]
    fn find_existing_returns_same_session_for_same_key() {
        let store: SessionStore<String> = SessionStore::new();

        // Operator idempotency sequence: find first, insert only when absent
        assert_eq!(store.find_existing("root", "a.csv"), None);
        let id1 = store.insert("root", "a.csv", "v1".to_string());
        assert_eq!(store.find_existing("root", "a.csv"), Some(id1.clone()));

        // A different file gets a different session
        let id2 = store.insert("root", "b.csv", "v2".to_string());
        assert_ne!(id1, id2);
        assert_eq!(store.find_existing("root", "b.csv"), Some(id2));
        assert_eq!(store.find_existing("root", "a.csv"), Some(id1));
    }

    #[test]
    fn find_existing_unknown_key_returns_none() {
        let store: SessionStore<String> = SessionStore::new();
        assert_eq!(store.find_existing("root", "missing.csv"), None);
    }

    /// 判别变体（EPI v2 §4.2 encoding）：同文件不同变体 = 不同会话，缺省变体 "" 与
    /// 显式变体互不相通（旧调用方行为不变）。
    #[test]
    fn variant_keying_separates_sessions_for_same_file() {
        let store: SessionStore<String> = SessionStore::new();

        let gbk = store.insert_variant("root", "log.txt", "gbk", "gbk-decoded".to_string());
        assert_eq!(
            store.find_existing_variant("root", "log.txt", "gbk"),
            Some(gbk.clone())
        );
        assert_eq!(store.find_existing_variant("root", "log.txt", "utf-8"), None);
        assert_eq!(store.find_existing("root", "log.txt"), None); // 缺省变体 ""

        let utf8 = store.insert_variant("root", "log.txt", "utf-8", "utf8-decoded".to_string());
        assert_ne!(gbk, utf8);
        assert_eq!(store.with_session(&gbk, |s| s.clone()), Some("gbk-decoded".to_string()));
        assert_eq!(store.with_session(&utf8, |s| s.clone()), Some("utf8-decoded".to_string()));

        // 关闭一个变体不影响另一个
        store.remove_by_id(&gbk);
        assert_eq!(store.find_existing_variant("root", "log.txt", "gbk"), None);
        assert_eq!(
            store.find_existing_variant("root", "log.txt", "utf-8"),
            Some(utf8)
        );
    }

    #[test]
    fn with_session_mut_allows_mutation() {
        let store: SessionStore<Vec<u32>> = SessionStore::new();
        let id = store.insert("root", "a", vec![1]);

        store.with_session_mut(&id, |v| v.push(2));

        assert_eq!(store.with_session(&id, |v| v.len()), Some(2));
    }

    #[test]
    fn with_session_unknown_id_returns_none() {
        let store: SessionStore<String> = SessionStore::new();
        assert_eq!(store.with_session("nope", |s| s.clone()), None);
    }

    #[test]
    fn remove_by_id_drops_session_and_clears_key_index() {
        let store: SessionStore<String> = SessionStore::new();
        let id = store.insert("root", "a.csv", "v1".to_string());

        let removed = store.remove_by_id(&id);

        assert_eq!(removed, Some("v1".to_string()));
        assert_eq!(store.with_session(&id, |s| s.clone()), None);
        // key_index must no longer point at the removed session
        assert_eq!(store.find_existing("root", "a.csv"), None);
    }

    #[test]
    fn remove_by_id_only_clears_the_matching_key() {
        let store: SessionStore<String> = SessionStore::new();
        let id_a = store.insert("root", "a.csv", "va".to_string());
        let id_b = store.insert("root", "b.csv", "vb".to_string());

        store.remove_by_id(&id_a);

        assert_eq!(store.find_existing("root", "a.csv"), None);
        assert_eq!(store.find_existing("root", "b.csv"), Some(id_b.clone()));
        assert_eq!(store.with_session(&id_b, |s| s.clone()), Some("vb".to_string()));
    }

    #[test]
    fn remove_by_id_unknown_returns_none() {
        let store: SessionStore<String> = SessionStore::new();
        assert_eq!(store.remove_by_id("nope"), None);
    }

    /// Session value mimicking an operator-owned temp dir: its Drop removes
    /// the directory. Task-2 relies on `remove_by_id` releasing such values —
    /// currently no operator owns one, but the store must still do it.
    struct TempDirGuard {
        path: std::path::PathBuf,
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn remove_by_id_releases_session_owned_temp_dir() {
        let dir = std::env::temp_dir().join(format!(
            "session_store_guard_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(dir.exists());

        let store: SessionStore<TempDirGuard> = SessionStore::new();
        let id = store.insert("root", "x", TempDirGuard { path: dir.clone() });

        let removed = store.remove_by_id(&id);
        assert!(removed.is_some(), "close 应移除会话并交回其持有的值");

        // 值（连同其 Drop）离开 store 后，算子自建临时目录应消失
        drop(removed);
        assert!(!dir.exists(), "close 后算子自建临时目录应消失");
    }
}
