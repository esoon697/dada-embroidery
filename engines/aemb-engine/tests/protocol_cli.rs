use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

struct Sidecar {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

impl Sidecar {
    fn start() -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_aemb-engine"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn aemb-engine");
        let stdin = child.stdin.take().expect("stdin");
        let stdout = BufReader::new(child.stdout.take().expect("stdout"));
        Self { child, stdin, stdout }
    }

    fn read_json(&mut self) -> Value {
        let mut line = String::new();
        let read = self.stdout.read_line(&mut line).expect("read sidecar line");
        assert!(read > 0, "sidecar closed stdout unexpectedly");
        serde_json::from_str(&line).unwrap_or_else(|error| panic!("bad JSON line {line:?}: {error}"))
    }

    fn send(&mut self, message: &Value) {
        let line = serde_json::to_string(message).expect("serialize request");
        writeln!(self.stdin, "{line}").expect("write request");
        self.stdin.flush().expect("flush request");
    }

    fn send_raw(&mut self, line: &str) {
        writeln!(self.stdin, "{line}").expect("write raw request");
        self.stdin.flush().expect("flush request");
    }
}

impl Drop for Sidecar {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn sample_input() -> Value {
    json!({
        "inputDigest": "0123456789abcdef",
        "snapshot": {
            "hashVersion": 2,
            "engine": { "id": "aemb-engine", "version": env!("CARGO_PKG_VERSION") },
            "canvas": { "widthMm": 120.0, "heightMm": 120.0 },
            "fabric": { "id": "fabric_cotton_woven", "name": "Cotton", "maxStitchLengthMm": 7, "defaultPullCompensationMm": 0.2, "notes": "" },
            "objects": [{
                "embroideryObjectId": "emb_1",
                "designObjectId": "obj_1",
                "sequence": 0,
                "zOrder": 0,
                "stitchType": "fill",
                "threadColorId": "th_red",
                "parameters": {
                    "densityMm": 0.4,
                    "angleDeg": 45,
                    "underlay": "none",
                    "pullCompensationMm": 0,
                    "maxStitchLengthMm": 7,
                    "minStitchLengthMm": 0.6,
                    "satinSpacingMm": 0.45,
                    "satinLeanDeg": 0,
                    "runningStitchLengthMm": 2.5
                },
                "rings": [[[20.0, 20.0], [60.0, 20.0], [60.0, 60.0], [20.0, 60.0]]],
                "startPoint": null,
                "endPoint": null,
                "trimBefore": true,
                "trimAfter": false,
                "stopAfter": false
            }]
        }
    })
}

fn demo_input() -> Value {
    json!({
        "inputDigest": "fedcba9876543210",
        "snapshot": {
            "hashVersion": 2,
            "engine": { "id": "aemb-engine", "version": env!("CARGO_PKG_VERSION") },
            "canvas": { "widthMm": 120.0, "heightMm": 120.0 },
            "fabric": { "id": "fabric_cotton_woven", "name": "Cotton", "maxStitchLengthMm": 7, "defaultPullCompensationMm": 0.2, "notes": "" },
            "objects": [{
                "embroideryObjectId": "emb_line",
                "designObjectId": "obj_line",
                "sequence": 0,
                "zOrder": 0,
                "stitchType": "running",
                "threadColorId": "th_red",
                "parameters": {
                    "densityMm": 0.4,
                    "angleDeg": 45,
                    "underlay": "none",
                    "pullCompensationMm": 0,
                    "maxStitchLengthMm": 7,
                    "minStitchLengthMm": 0.6,
                    "satinSpacingMm": 0.45,
                    "satinLeanDeg": 0,
                    "runningStitchLengthMm": 2.5
                },
                "rings": [[[20.0, 20.0], [50.0, 30.0], [80.0, 25.0], [100.0, 50.0]]],
                "openContours": true,
                "startPoint": null,
                "endPoint": null,
                "trimBefore": true,
                "trimAfter": false,
                "stopAfter": false
            }]
        }
    })
}

#[test]
fn handshake_ping_describe_shutdown_roundtrip() {
    let mut sidecar = Sidecar::start();
    let ready = sidecar.read_json();
    assert_eq!(ready["protocolVersion"], 1);
    assert_eq!(ready["type"], "ready");
    assert_eq!(ready["descriptor"]["engine"]["id"], "aemb-engine");
    assert_eq!(ready["descriptor"]["implementation"], "production");
    assert_eq!(
        ready["descriptor"]["stitchTypes"],
        json!(["running", "tatami", "fill", "satin", "bean", "doubleRun", "sculpture", "zigzag", "blanket", "stem"])
    );

    sidecar.send(&json!({"protocolVersion": 1, "type": "ping", "requestId": "ping_1"}));
    let pong = sidecar.read_json();
    assert_eq!(pong["type"], "pong");
    assert_eq!(pong["requestId"], "ping_1");
    assert_eq!(pong["engine"]["id"], "aemb-engine");

    sidecar.send(&json!({"protocolVersion": 1, "type": "describe", "requestId": "desc_1"}));
    let described = sidecar.read_json();
    assert_eq!(described["type"], "describeResult");
    assert_eq!(described["requestId"], "desc_1");
    assert_eq!(described["descriptor"]["protocolVersions"], json!([1]));

    sidecar.send(&json!({"protocolVersion": 1, "type": "shutdown", "requestId": "bye_1"}));
    let ack = sidecar.read_json();
    assert_eq!(ack["type"], "shutdownAck");
    assert_eq!(ack["requestId"], "bye_1");
    let status = sidecar.child.wait().expect("wait sidecar");
    assert!(status.success());
}

#[test]
fn generate_returns_production_plan_with_progress() {
    let mut sidecar = Sidecar::start();
    let _ready = sidecar.read_json();
    sidecar.send(&json!({
        "protocolVersion": 1,
        "type": "generate",
        "requestId": "gen_1",
        "input": sample_input()
    }));

    let mut progress = Vec::new();
    let result = loop {
        let message = sidecar.read_json();
        match message["type"].as_str() {
            Some("progress") => {
                assert_eq!(message["requestId"], "gen_1");
                progress.push(message["progress"].as_f64().unwrap());
            }
            Some("result") => break message,
            other => panic!("unexpected message while waiting for result: {other:?} {message}"),
        }
    };
    assert!(!progress.is_empty());
    assert_eq!(progress.last().copied(), Some(1.0));
    assert!(progress.windows(2).all(|pair| pair[0] <= pair[1]));

    let plan = &result["plan"];
    assert_eq!(plan["schemaVersion"], 1);
    assert_eq!(plan["engine"]["id"], "aemb-engine");
    assert_eq!(plan["inputDigest"], "0123456789abcdef");
    assert_eq!(plan["units"], "mm");
    assert_eq!(plan["origin"], "top-left");
    assert_eq!(plan["yAxis"], "down");
    assert!(plan["stitches"].as_array().unwrap().len() > 20);
    assert!(plan["statistics"]["normal"].as_u64().unwrap() > 20);
    assert!(plan["colorBlocks"].as_array().unwrap().len() >= 1);
    assert_eq!(plan["partial"], false);
    assert!(!plan["diagnostics"]
        .as_array()
        .unwrap()
        .iter()
        .any(|item| item["code"] == "engine-stub-no-stitches"));
}

fn read_until_terminal(sidecar: &mut Sidecar, request_id: &str) -> Value {
    loop {
        let message = sidecar.read_json();
        if message["type"] == "progress" {
            assert_eq!(message["requestId"], request_id);
            continue;
        }
        assert_eq!(message["requestId"], request_id, "unexpected message: {message}");
        return message;
    }
}

#[test]
fn generate_rejects_out_of_range_density_without_poisoning_connection() {
    let mut sidecar = Sidecar::start();
    let _ready = sidecar.read_json();
    let mut bad = sample_input();
    bad["snapshot"]["objects"][0]["parameters"]["densityMm"] = json!(5.0);
    sidecar.send(&json!({
        "protocolVersion": 1,
        "type": "generate",
        "requestId": "bad_density",
        "input": bad
    }));
    let error = read_until_terminal(&mut sidecar, "bad_density");
    assert_eq!(error["type"], "error");
    assert_eq!(error["error"]["code"], "invalid-input");
    assert!(error["error"]["message"].as_str().unwrap().contains("densityMm"));

    sidecar.send(&json!({"protocolVersion": 1, "type": "ping", "requestId": "after_bad_density"}));
    assert_eq!(sidecar.read_json()["type"], "pong");
}

#[test]
fn demo_generates_running_plan_and_generate_uses_production_pipeline() {
    let mut sidecar = Sidecar::start();
    let ready = sidecar.read_json();
    assert_eq!(ready["descriptor"]["demoAlgorithms"], json!(["running-polyline"]));
    assert_eq!(ready["descriptor"]["implementation"], "production");
    assert!(ready["descriptor"]["stitchTypes"]
        .as_array()
        .unwrap()
        .iter()
        .any(|item| item == "running"));
    assert!(ready["descriptor"]["stitchTypes"]
        .as_array()
        .unwrap()
        .iter()
        .any(|item| item == "bean"));

    sidecar.send(&json!({
        "protocolVersion": 1,
        "type": "demo",
        "requestId": "demo_1",
        "input": demo_input()
    }));
    let result = read_until_terminal(&mut sidecar, "demo_1");
    assert_eq!(result["type"], "result");
    let plan = &result["plan"];
    assert_eq!(plan["schemaVersion"], 1);
    assert_eq!(plan["engine"]["id"], "aemb-engine");
    assert_eq!(plan["partial"], false);
    assert!(plan["statistics"]["normal"].as_u64().unwrap() > 10);
    assert_eq!(plan["colorBlocks"][0]["threadColorId"], "th_red");
    assert_eq!(plan["stitches"][0]["kind"], "jump");
    assert_eq!(plan["stitches"].as_array().unwrap().last().unwrap()["kind"], "end");
    assert_eq!(plan["diagnostics"][0]["code"], "demo-only-running-polyline");

    // Production `generate` now runs the real fill pipeline on the same connection.
    sidecar.send(&json!({
        "protocolVersion": 1,
        "type": "generate",
        "requestId": "gen_after_demo",
        "input": sample_input()
    }));
    let production = read_until_terminal(&mut sidecar, "gen_after_demo");
    assert_eq!(production["type"], "result");
    assert!(production["plan"]["statistics"]["normal"].as_u64().unwrap() > 20);
    assert!(production["plan"]["diagnostics"]
        .as_array()
        .unwrap()
        .iter()
        .all(|item| item["code"] != "demo-only-running-polyline"));
}

#[test]
fn demo_rejects_unsupported_objects_without_poisoning_connection() {
    let mut sidecar = Sidecar::start();
    let _ready = sidecar.read_json();
    sidecar.send(&json!({
        "protocolVersion": 1,
        "type": "demo",
        "requestId": "demo_bad",
        "input": sample_input()
    }));
    let error = read_until_terminal(&mut sidecar, "demo_bad");
    assert_eq!(error["type"], "error");
    assert_eq!(error["error"]["code"], "unsupported-feature");
    assert_eq!(error["error"]["details"]["stitchType"], "fill");

    sidecar.send(&json!({"protocolVersion": 1, "type": "ping", "requestId": "after_demo_error"}));
    let pong = sidecar.read_json();
    assert_eq!(pong["type"], "pong");
}

#[test]
fn accepts_sequential_generate_requests_on_one_connection() {
    let mut sidecar = Sidecar::start();
    let _ready = sidecar.read_json();
    for (index, request_id) in ["seq_1", "seq_2", "seq_3"].iter().enumerate() {
        let mut input = sample_input();
        input["inputDigest"] = json!(format!("{:016x}", index + 1));
        sidecar.send(&json!({
            "protocolVersion": 1,
            "type": "generate",
            "requestId": request_id,
            "input": input
        }));
        loop {
            let message = sidecar.read_json();
            match message["type"].as_str() {
                Some("progress") => continue,
                Some("result") => {
                    assert_eq!(message["requestId"], *request_id);
                    assert_eq!(message["plan"]["inputDigest"], json!(format!("{:016x}", index + 1)));
                    break;
                }
                other => panic!("unexpected message for {request_id}: {other:?} {message}"),
            }
        }
    }
    sidecar.send(&json!({"protocolVersion": 1, "type": "shutdown", "requestId": "seq_bye"}));
    assert_eq!(sidecar.read_json()["type"], "shutdownAck");
}

#[test]
fn protocol_errors_are_structured_and_connection_recovers() {
    let mut sidecar = Sidecar::start();
    let _ready = sidecar.read_json();

    sidecar.send_raw("{not json");
    let malformed = sidecar.read_json();
    assert_eq!(malformed["type"], "error");
    assert_eq!(malformed["error"]["code"], "protocol-invalid");
    assert_eq!(malformed["requestId"], Value::Null);

    sidecar.send(&json!({"protocolVersion": 2, "type": "ping", "requestId": "wrong_ver"}));
    let unsupported = sidecar.read_json();
    assert_eq!(unsupported["error"]["code"], "protocol-version-unsupported");
    assert_eq!(unsupported["requestId"], "wrong_ver");

    sidecar.send(&json!({"protocolVersion": 1, "type": "launch-missiles", "requestId": "bad_type"}));
    let unknown = sidecar.read_json();
    assert_eq!(unknown["error"]["code"], "protocol-unsupported-message");
    assert_eq!(unknown["requestId"], "bad_type");

    // Invalid input returns a structured error and the sidecar stays usable.
    let mut bad_input = sample_input();
    bad_input["snapshot"]["engine"]["version"] = json!("9.9.9");
    sidecar.send(&json!({"protocolVersion": 1, "type": "generate", "requestId": "bad_input", "input": bad_input}));
    let first = sidecar.read_json();
    let error = loop {
        if first["type"] == "error" {
            break first;
        }
        let next = sidecar.read_json();
        if next["type"] == "error" {
            break next;
        }
    };
    assert_eq!(error["error"]["code"], "invalid-input");
    assert_eq!(error["requestId"], "bad_input");

    sidecar.send(&json!({"protocolVersion": 1, "type": "ping", "requestId": "still_alive"}));
    let pong = sidecar.read_json();
    assert_eq!(pong["type"], "pong");
    assert_eq!(pong["requestId"], "still_alive");

    // Cancel for a non-active request is acknowledged with cancelled=false.
    sidecar.send(&json!({"protocolVersion": 1, "type": "cancel", "requestId": "cancel_1", "targetRequestId": "nothing"}));
    let ack = sidecar.read_json();
    assert_eq!(ack["type"], "cancelAck");
    assert_eq!(ack["cancelled"], false);
}
