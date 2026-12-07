pub mod decompress;

/// 互斥锁取用约定（lock_recover / lock_expect）。见模块文档。
pub(crate) mod lock;
pub mod manifest_service;
pub mod process_evidence_service;
pub mod archive_service;
pub mod text_decoder;
pub mod text_store;
pub mod evtx_analysis;
pub mod sqlite_store;

// New operator system
pub mod operator_manager;
pub mod operators;

// Stage-01 对拍探针（仅测试构建参与编译）
#[cfg(test)]
mod parity_probe_csv;

// Stage-02 对拍探针（仅测试构建参与编译）
#[cfg(test)]
mod parity_probe_text;

// Stage-03 对拍探针（仅测试构建参与编译）
#[cfg(test)]
mod parity_probe_json;

// Stage-04 对拍探针（仅测试构建参与编译）
#[cfg(test)]
mod parity_probe_reg;

// Stage-05 对拍探针（仅测试构建参与编译）
#[cfg(test)]
mod parity_probe_evtx;

// Stage-07 SDK 契约矩阵 + 证据包端到端（仅测试构建参与编译）
#[cfg(test)]
mod sdk_contract_e2e;

// Stage-09 总体集成验收（仅测试构建参与编译）
#[cfg(test)]
mod integration_adversarial;
