//! OperatorRegistry: manages all registered operators.

use crate::Operator;
use std::sync::Arc;

/// Registry of all operators.
///
/// Operators are registered at startup and can be looked up by ID or file extension.
pub struct OperatorRegistry {
    operators: Vec<Arc<dyn Operator>>,
}

impl OperatorRegistry {
    /// Create a new empty registry.
    pub fn new() -> Self {
        OperatorRegistry {
            operators: Vec::new(),
        }
    }

    /// Register an operator.
    ///
    /// Returns self for chaining (CsvOperator 等为应用侧类型，示例仅示意):
    /// ```ignore
    /// use hotech_operator_sdk::OperatorRegistry;
    /// let registry = OperatorRegistry::new()
    ///     .register(CsvOperator::new())
    ///     .register(EvtxOperator::new());
    /// ```
    pub fn register(mut self, op: impl Operator + 'static) -> Self {
        self.operators.push(Arc::new(op));
        self
    }

    /// Find an operator by ID.
    pub fn find_by_id(&self, id: &str) -> Option<Arc<dyn Operator>> {
        self.operators.iter().find(|op| op.id() == id).cloned()
    }

    /// Find an operator by file extension.
    pub fn find_by_extension(&self, ext: &str) -> Option<Arc<dyn Operator>> {
        let ext_lower = ext.to_lowercase();
        self.operators
            .iter()
            .find(|op| op.extensions().iter().any(|e| e.to_lowercase() == ext_lower))
            .cloned()
    }

    /// List all registered operators.
    pub fn list(&self) -> &[Arc<dyn Operator>] {
        &self.operators
    }

    /// Get all operator IDs.
    pub fn ids(&self) -> Vec<&str> {
        self.operators.iter().map(|op| op.id()).collect()
    }
}

impl Default for OperatorRegistry {
    fn default() -> Self {
        Self::new()
    }
}
