//! 互斥锁的取用约定（2026-09-18）
//!
//! `Mutex` 中毒意味着**曾有 panic 发生在持有该锁期间**。本仓不允许用
//! `.lock().unwrap()` 把这件事藏进 `PoisonError`——取锁时必须显式选择策略：
//!
//! | 锁护的东西 | 策略 | 用什么 |
//! |---|---|---|
//! | **纯缓存**（内容可重算） | 恢复并继续 | [`lock_recover`] |
//! | **应用状态**（会话表 / 注册表） | 带解释地失败 | [`lock_expect`] |
//!
//! **为什么缓存要恢复**：缓存错了最多重算一次，**不该因为别处一次无关的 panic 让用户拿不到数据**。
//! **为什么状态要失败**：静默恢复等于在"可能半更新"的状态上继续服务——那正是"制造一种本可不存在的错误"。
//!
//! 既有例外（保留，不必改）：`manifest_service` 有三处缓存读写成
//! `if let Ok(cache) = MANIFEST_CACHE.lock()`，语义等价于"读不到缓存就跳过缓存"，
//! 是缓存类的另一种自说明写法。新代码统一用本模块的两个函数。

use std::sync::{Mutex, MutexGuard};

/// 取锁；若已中毒则**恢复**继续。
///
/// 用于**纯缓存**：内容可重算，中毒不影响正确性，继续服务比失败更有价值。
pub(crate) fn lock_recover<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 取锁；若已中毒则**带解释 panic**。
///
/// 用于**应用状态**：中毒说明状态可能半更新，宁可在调用点显式失败。
/// `invariant` 要写清"这把锁护的是什么"，让下一个看到 panic 的人立刻知道后果。
pub(crate) fn lock_expect<'a, T>(m: &'a Mutex<T>, invariant: &str) -> MutexGuard<'a, T> {
    match m.lock() {
        Ok(guard) => guard,
        Err(_) => panic!(
            "互斥锁中毒：{invariant}。中毒说明曾有 panic 在持有本锁时发生，其保护的状态可能半更新；\
             宁可在调用点显式失败也不静默继续。取锁约定见 application/lock.rs。"
        ),
    }
}
