use aemb_engine::model::{EngineError, PROTOCOL_VERSION};
use aemb_engine::protocol::{error_message_json, parse_request_line, IncomingRequest};
use aemb_engine::{describe, engine_ref, generate_demo_plan, pipeline::LocalObjectCache};
use serde::Serialize;
use serde_json::json;
use std::io::{self, BufRead, BufReader, BufWriter, Write};
use std::panic::{self, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::{self, JoinHandle};

type SharedWriter = Arc<Mutex<BufWriter<io::Stdout>>>;

struct ActiveJob {
    request_id: String,
    cancel: Arc<AtomicBool>,
    done: Arc<AtomicBool>,
    handle: JoinHandle<()>,
}

impl ActiveJob {
    fn is_finished(&self) -> bool {
        self.done.load(Ordering::SeqCst) || self.handle.is_finished()
    }
}

fn lock_writer(writer: &SharedWriter) -> MutexGuard<'_, BufWriter<io::Stdout>> {
    match writer.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

fn write_line(writer: &SharedWriter, line: &str) {
    let mut guard = lock_writer(writer);
    if writeln!(guard, "{line}").is_ok() {
        let _ = guard.flush();
    }
}

fn send_serializable<T: Serialize>(writer: &SharedWriter, value: &T) {
    match serde_json::to_string(value) {
        Ok(line) => write_line(writer, &line),
        Err(error) => {
            let message = format!("failed to serialize response: {error}");
            write_line(
                writer,
                &error_message_json(None, &EngineError::new("internal-error", message)),
            );
        }
    }
}

fn send_error(writer: &SharedWriter, request_id: Option<&str>, error: &EngineError) {
    write_line(writer, &error_message_json(request_id, error));
}

fn reap_finished(active: &mut Option<ActiveJob>) {
    let finished = active.as_ref().map(ActiveJob::is_finished).unwrap_or(false);
    if finished {
        if let Some(job) = active.take() {
            let _ = job.handle.join();
        }
    }
}

fn cancel_and_join(active: &mut Option<ActiveJob>) {
    if let Some(job) = active.take() {
        job.cancel.store(true, Ordering::SeqCst);
        let _ = job.handle.join();
    }
}

#[derive(Debug, Clone, Copy)]
enum JobMode {
    Production,
    RunningDemo,
}

fn run_generate(
    writer: SharedWriter,
    request_id: String,
    input: aemb_engine::EngineGenerateInput,
    cancel: Arc<AtomicBool>,
    done: Arc<AtomicBool>,
    mode: JobMode,
    cache: Arc<Mutex<LocalObjectCache>>,
) {
    let outcome = panic::catch_unwind(AssertUnwindSafe(|| {
        let progress = |value: f64, stage: &str| {
            let clamped = value.clamp(0.0, 1.0);
            send_serializable(
                &writer,
                &json!({
                    "protocolVersion": PROTOCOL_VERSION,
                    "type": "progress",
                    "requestId": request_id,
                    "progress": clamped,
                    "stage": stage,
                }),
            );
        };
        match mode {
            JobMode::Production => cache.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
                .generate(&input, &cancel, &progress),
            JobMode::RunningDemo => generate_demo_plan(&input, &cancel, &progress),
        }
    }));

    let result: Result<aemb_engine::CanonicalStitchPlan, EngineError> = match outcome {
        Ok(result) => result,
        Err(_) => Err(EngineError::new(
            "internal-error",
            "engine worker panicked while generating",
        )),
    };
    // Mark the job complete before writing the terminal frame: once the host
    // receives the terminal frame, a new generate must never observe engine-busy.
    done.store(true, Ordering::SeqCst);
    match result {
        Ok(plan) => send_serializable(
            &writer,
            &json!({
                "protocolVersion": PROTOCOL_VERSION,
                "type": "result",
                "requestId": request_id,
                "plan": plan,
            }),
        ),
        Err(error) => write_line(&writer, &error_message_json(Some(&request_id), &error)),
    }
}

fn start_job(
    cache: &Arc<Mutex<LocalObjectCache>>,
    writer: &SharedWriter,
    active: &mut Option<ActiveJob>,
    request_id: String,
    input: aemb_engine::EngineGenerateInput,
    mode: JobMode,
) {
    if active.is_some() {
        send_error(
            writer,
            Some(&request_id),
            &EngineError::new(
                "engine-busy",
                "one generate/demo request is already active on this sidecar",
            ),
        );
        return;
    }
    let cancel = Arc::new(AtomicBool::new(false));
    let done = Arc::new(AtomicBool::new(false));
    let cache = Arc::clone(cache);
    let worker_writer = Arc::clone(writer);
    let worker_cancel = Arc::clone(&cancel);
    let worker_done = Arc::clone(&done);
    let worker_request_id = request_id.clone();
    let handle = thread::Builder::new()
        .name("aemb-job".to_string())
        .spawn(move || {
            run_generate(
                worker_writer,
                worker_request_id,
                input,
                worker_cancel,
                worker_done,
                mode,
                cache,
            )
        })
        .expect("spawn engine worker");
    *active = Some(ActiveJob {
        request_id,
        cancel,
        done,
        handle,
    });
}

fn print_cli_help() {
    println!(
        "aemb-engine {} — single digitizing engine sidecar (P5.3 empty scaffold)\n\n\
         USAGE:\n  aemb-engine            run NDJSON protocol v1 on stdin/stdout\n  \
         aemb-engine --version  print version\n  \
         aemb-engine --describe print engine descriptor JSON\n  \
         aemb-engine --help     print this help",
        aemb_engine::ENGINE_VERSION
    );
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        None => {}
        Some("--version") => {
            println!("aemb-engine {}", aemb_engine::ENGINE_VERSION);
            return;
        }
        Some("--describe") => {
            println!(
                "{}",
                serde_json::to_string_pretty(&describe()).expect("descriptor serializes")
            );
            return;
        }
        Some("--help" | "-h") => {
            print_cli_help();
            return;
        }
        Some(other) => {
            eprintln!("aemb-engine: unknown argument \"{other}\" (try --help)");
            std::process::exit(2);
        }
    }

    let stdout = io::stdout();
    let writer: SharedWriter = Arc::new(Mutex::new(BufWriter::new(stdout)));
    send_serializable(
        &writer,
        &json!({
            "protocolVersion": PROTOCOL_VERSION,
            "type": "ready",
            "descriptor": describe(),
        }),
    );

    let stdin = io::stdin();
    let mut reader = BufReader::new(stdin.lock());
    let mut line = String::new();
    let mut active: Option<ActiveJob> = None;
    let cache = Arc::new(Mutex::new(LocalObjectCache::default()));

    loop {
        line.clear();
        let bytes_read = match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(count) => count,
            Err(error) => {
                eprintln!("aemb-engine: failed to read stdin: {error}");
                break;
            }
        };

        if bytes_read > aemb_engine::MAX_LINE_BYTES + 1 {
            send_error(
                &writer,
                None,
                &EngineError::new(
                    "protocol-invalid",
                    format!("message exceeds {} bytes", aemb_engine::MAX_LINE_BYTES),
                ),
            );
            continue;
        }

        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.trim().is_empty() {
            send_error(
                &writer,
                None,
                &EngineError::new("protocol-invalid", "empty protocol line"),
            );
            continue;
        }

        reap_finished(&mut active);

        let request = match parse_request_line(trimmed) {
            Ok(request) => request,
            Err(error) => {
                send_error(&writer, error.request_id.as_deref(), &error.as_engine_error());
                continue;
            }
        };
        match request {
            IncomingRequest::Ping { request_id } => {
                send_serializable(
                    &writer,
                    &json!({
                        "protocolVersion": PROTOCOL_VERSION,
                        "type": "pong",
                        "requestId": request_id,
                        "engine": engine_ref(),
                    }),
                );
            }
            IncomingRequest::Describe { request_id } => {
                send_serializable(
                    &writer,
                    &json!({
                        "protocolVersion": PROTOCOL_VERSION,
                        "type": "describeResult",
                        "requestId": request_id,
                        "descriptor": describe(),
                    }),
                );
            }
            IncomingRequest::Generate { request_id, input } => {
                start_job(&cache, &writer, &mut active, request_id, input, JobMode::Production);
            }
            IncomingRequest::Demo { request_id, input } => {
                start_job(&cache, &writer, &mut active, request_id, input, JobMode::RunningDemo);
            }
            IncomingRequest::Cancel {
                request_id,
                target_request_id,
            } => {
                let cancelled = match active.as_ref() {
                    Some(job) if job.request_id == target_request_id && !job.is_finished() => {
                        job.cancel.store(true, Ordering::SeqCst);
                        true
                    }
                    _ => false,
                };
                send_serializable(
                    &writer,
                    &json!({
                        "protocolVersion": PROTOCOL_VERSION,
                        "type": "cancelAck",
                        "requestId": request_id,
                        "targetRequestId": target_request_id,
                        "cancelled": cancelled,
                    }),
                );
            }
            IncomingRequest::Shutdown { request_id } => {
                cancel_and_join(&mut active);
                send_serializable(
                    &writer,
                    &json!({
                        "protocolVersion": PROTOCOL_VERSION,
                        "type": "shutdownAck",
                        "requestId": request_id,
                    }),
                );
                break;
            }
        }
    }

    cancel_and_join(&mut active);
}
