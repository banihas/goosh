//! Goosh core: pure, deterministic plumbing shared by the web (WASM) and
//! desktop (native) clients.

pub mod chunking;
pub mod code_detection;
pub mod export;
pub mod extraction;
pub mod hash;
pub mod search;
pub mod sync;
pub mod text_filter;
pub mod types;
pub mod util;

#[cfg(feature = "wasm")]
mod wasm;
