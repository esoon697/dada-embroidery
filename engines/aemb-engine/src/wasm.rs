//! One synchronous transaction per worker. JS only holds a view between
//! calls: vec storage and deallocation stay entirely on the Rust side.
use crate::{describe, pipeline::LocalObjectCache, EngineError, EngineGenerateInput, MAX_LINE_BYTES};
use std::cell::RefCell;
use std::sync::atomic::AtomicBool;

thread_local! {
    static CACHE: RefCell<LocalObjectCache> = RefCell::new(LocalObjectCache::default());
    static BUFFER: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[no_mangle]
pub extern "C" fn prepare(len: usize) -> *mut u8 {
    if len > MAX_LINE_BYTES {
        return std::ptr::null_mut();
    }
    BUFFER.with(|storage| {
        let mut bytes = storage.borrow_mut();
        bytes.resize(len, 0);
        bytes.as_mut_ptr()
    })
}

fn execute(bytes: &[u8]) -> Result<Vec<u8>, EngineError> {
    if bytes.is_empty() {
        return Ok(serde_json::to_vec(&describe()).unwrap());
    }
    let input: EngineGenerateInput = serde_json::from_slice(bytes)
        .map_err(|e| EngineError::new("invalid-input", e.to_string()))?;
    let plan = CACHE.with(|cache| cache.borrow_mut().generate(&input, &AtomicBool::new(false), |_, _| {}))?;
    let output = serde_json::to_vec(&plan)
        .map_err(|e| EngineError::new("invalid-plan", e.to_string()))?;
    if output.len() > MAX_LINE_BYTES {
        return Err(EngineError::new("invalid-plan", "针迹数据超过 64 MiB，请缩小绣幅或分区制版"));
    }
    Ok(output)
}

#[no_mangle]
pub extern "C" fn run() -> *const u8 {
    BUFFER.with(|storage| {
        let mut bytes = storage.borrow_mut();
        *bytes = execute(&bytes).unwrap_or_else(|e| serde_json::to_vec(&e).unwrap());
        bytes.as_ptr()
    })
}

#[no_mangle]
pub extern "C" fn output_len() -> usize {
    BUFFER.with(|storage| storage.borrow().len())
}
