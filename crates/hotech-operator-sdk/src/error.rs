//! Error types for the operator system.

use thiserror::Error;

/// Errors that can occur in operator operations.
#[derive(Error, Debug)]
pub enum OperatorError {
    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),

    #[error("Parse error: {0}")]
    Parse(String),

    #[error("Query error: {0}")]
    Query(String),

    #[error("Session not found: {0}")]
    SessionNotFound(String),

    #[error("Operator not found: {0}")]
    OperatorNotFound(String),

    #[error("Unsupported file type: {0}")]
    UnsupportedFileType(String),

    #[error("Internal error: {0}")]
    Internal(String),
}
