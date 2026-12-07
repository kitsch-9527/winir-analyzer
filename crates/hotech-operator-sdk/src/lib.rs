//! hotech-operator-sdk: Unified operator trait and types for HotEC plugin system.
//!
//! All data source operators implement the `Operator` trait.
//! The OperatorRegistry manages all registered operators.

pub mod types;
pub mod registry;
pub mod error;

pub use types::*;
pub use registry::OperatorRegistry;
pub use error::OperatorError;

/// Unified operator trait for all data source operators.
///
/// Every data source (CSV, EVTX, HRLog, Reg, Text, SQLite, etc.)
/// must implement this trait to be part of the plugin system.
pub trait Operator: Send + Sync {
    /// Unique identifier for this operator (e.g., "csv-table", "evtx-view")
    fn id(&self) -> &str;

    /// Display name (e.g., "CSV 表格", "事件日志")
    fn name(&self) -> &str;

    /// File extensions this operator can handle (e.g., ["csv"], ["evtx"])
    fn extensions(&self) -> &[&str];

    /// Suggested renderer type。**默认等于 [`Operator::id`]**。
    ///
    /// 2026-09-18 起降为默认方法：实践中五个算子返回的字符串与 `id()` **逐字相同**，
    /// 让每个实现各写一遍等于制造两处真相。只有"算子的 id 与它想用的渲染器不同名"时才需覆盖。
    fn render_type(&self) -> &str {
        self.id()
    }

    /// Load a file and produce structured data.
    ///
    /// The operator reads the file, processes it, and writes to SQLite.
    /// Returns a LoadResult with the SQLite path and metadata.
    fn load(
        &self,
        input: &OperatorInput,
        progress: &dyn Fn(ProgressEvent),
    ) -> Result<LoadResult, OperatorError>;

    /// Query loaded data (paginated).
    ///
    /// The operator queries its SQLite database and returns a QueryResult
    /// that can be consumed by the renderer.
    fn query(
        &self,
        session: &str,
        params: &QueryParams,
    ) -> Result<QueryResult, OperatorError>;

    // ── Extended methods (optional, default empty) ──

    /// Tree navigation query for hierarchical data sources (registry, folder trees).
    /// Returns None if the operator doesn't support tree navigation.
    fn tree_query(
        &self,
        _session: &str,
        _action: &TreeAction,
    ) -> Result<Option<TreeQueryResult>, OperatorError> {
        Ok(None)
    }

    /// Return metadata for a loaded session (line count, encoding, size, etc.).
    /// Returns None if the operator doesn't support meta queries.
    fn meta(&self, _session: &str) -> Result<Option<serde_json::Value>, OperatorError> {
        Ok(None)
    }

    /// Execute a search operation on loaded data.
    /// Returns None if the operator doesn't support search.
    fn search(
        &self,
        _session: &str,
        _query: &str,
        _options: &SearchOptions,
    ) -> Result<Option<SearchResult>, OperatorError> {
        Ok(None)
    }

    /// Cancel an ongoing search operation.
    /// Default is a no-op.
    fn cancel_search(&self, _session: &str) -> Result<(), OperatorError> {
        Ok(())
    }

    /// Close a session and release any operator-owned resources for it.
    ///
    /// Returns `Ok(true)` when a session was found and released, and
    /// `Ok(false)` when the operator doesn't support closing or the session
    /// doesn't exist. Operators must never delete user data files here
    /// (report contents, analysis databases, source files) — only resources
    /// the operator itself created for the session.
    fn close(&self, _session_id: &str) -> Result<bool, OperatorError> {
        Ok(false)
    }

    // ── Sigma 预留（阶段 3，默认空实现）──

    /// Field schema for Sigma rule consumption
    fn field_schema(&self) -> Vec<FieldDef> {
        vec![]
    }

    /// Sigma rules provided by this operator
    fn sigma_rules(&self) -> Vec<SigmaRule> {
        vec![]
    }

    /// Normalize a raw event to the unified event schema
    fn normalize_event(&self, _event: &serde_json::Value) -> Option<NormalizedEvent> {
        None
    }
}
