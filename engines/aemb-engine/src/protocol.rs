//! NDJSON request envelope parser for protocol v1.

use crate::model::{EngineError, EngineGenerateInput, PROTOCOL_VERSION};
use serde_json::Value;

#[derive(Debug, Clone)]
pub enum IncomingRequest {
    Ping {
        request_id: String,
    },
    Describe {
        request_id: String,
    },
    Generate {
        request_id: String,
        input: EngineGenerateInput,
    },
    /// Explicit non-production minimal demo request (P5.4 running-polyline).
    Demo {
        request_id: String,
        input: EngineGenerateInput,
    },
    Cancel {
        request_id: String,
        target_request_id: String,
    },
    Shutdown {
        request_id: String,
    },
}

impl IncomingRequest {
    pub fn request_id(&self) -> &str {
        match self {
            IncomingRequest::Ping { request_id }
            | IncomingRequest::Describe { request_id }
            | IncomingRequest::Generate { request_id, .. }
            | IncomingRequest::Demo { request_id, .. }
            | IncomingRequest::Cancel { request_id, .. }
            | IncomingRequest::Shutdown { request_id } => request_id,
        }
    }
}

#[derive(Debug, Clone)]
pub struct RequestParseError {
    pub code: &'static str,
    pub message: String,
    pub request_id: Option<String>,
}

impl RequestParseError {
    fn new(code: &'static str, message: impl Into<String>, request_id: Option<String>) -> Self {
        Self {
            code,
            message: message.into(),
            request_id,
        }
    }

    pub fn as_engine_error(&self) -> EngineError {
        EngineError::new(self.code, self.message.clone())
    }
}

pub fn is_valid_request_id(value: &str) -> bool {
    let mut chars = value.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !first.is_ascii_alphanumeric() || value.len() > 128 {
        return false;
    }
    chars.all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '_' | '.' | ':' | '-'))
}

fn reject_unknown_fields(
    object: &serde_json::Map<String, Value>,
    allowed: &[&str],
    request_id: Option<&str>,
) -> Result<(), RequestParseError> {
    for key in object.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(RequestParseError::new(
                "protocol-invalid",
                format!("unknown envelope field \"{key}\""),
                request_id.map(str::to_string),
            ));
        }
    }
    Ok(())
}

fn require_request_id(
    object: &serde_json::Map<String, Value>,
) -> Result<String, RequestParseError> {
    match object.get("requestId") {
        Some(Value::String(value)) if is_valid_request_id(value) => Ok(value.clone()),
        _ => Err(RequestParseError::new(
            "protocol-invalid",
            "requestId must match ^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$",
            None,
        )),
    }
}

pub fn parse_request_line(line: &str) -> Result<IncomingRequest, RequestParseError> {
    let value: Value = serde_json::from_str(line)
        .map_err(|error| RequestParseError::new("protocol-invalid", format!("invalid JSON: {error}"), None))?;
    let object = value.as_object().ok_or_else(|| {
        RequestParseError::new("protocol-invalid", "protocol message must be a JSON object", None)
    })?;

    let candidate_id = object
        .get("requestId")
        .and_then(Value::as_str)
        .filter(|value| is_valid_request_id(value))
        .map(str::to_string);

    match object.get("protocolVersion").and_then(Value::as_u64) {
        Some(version) if version == u64::from(PROTOCOL_VERSION) => {}
        Some(version) => {
            return Err(RequestParseError::new(
                "protocol-version-unsupported",
                format!("unsupported protocolVersion {version}; expected {PROTOCOL_VERSION}"),
                candidate_id,
            ));
        }
        None => {
            return Err(RequestParseError::new(
                "protocol-invalid",
                "protocolVersion is required and must be an integer",
                candidate_id,
            ));
        }
    }

    let message_type = object.get("type").and_then(Value::as_str).ok_or_else(|| {
        RequestParseError::new("protocol-invalid", "type is required and must be a string", candidate_id.clone())
    })?;

    match message_type {
        "ping" => {
            reject_unknown_fields(object, &["protocolVersion", "type", "requestId"], candidate_id.as_deref())?;
            Ok(IncomingRequest::Ping {
                request_id: require_request_id(object)?,
            })
        }
        "describe" => {
            reject_unknown_fields(object, &["protocolVersion", "type", "requestId"], candidate_id.as_deref())?;
            Ok(IncomingRequest::Describe {
                request_id: require_request_id(object)?,
            })
        }
        "generate" | "demo" => {
            reject_unknown_fields(
                object,
                &["protocolVersion", "type", "requestId", "input"],
                candidate_id.as_deref(),
            )?;
            let request_id = require_request_id(object)?;
            let raw_input = object.get("input").cloned().ok_or_else(|| {
                RequestParseError::new(
                    "invalid-input",
                    format!("{message_type}.input is required"),
                    Some(request_id.clone()),
                )
            })?;
            let input: EngineGenerateInput = serde_json::from_value(raw_input).map_err(|error| {
                RequestParseError::new(
                    "invalid-input",
                    format!(
                        "{message_type}.input does not match the canonical input contract: {error}"
                    ),
                    Some(request_id.clone()),
                )
            })?;
            if message_type == "demo" {
                Ok(IncomingRequest::Demo { request_id, input })
            } else {
                Ok(IncomingRequest::Generate { request_id, input })
            }
        }
        "cancel" => {
            reject_unknown_fields(
                object,
                &["protocolVersion", "type", "requestId", "targetRequestId"],
                candidate_id.as_deref(),
            )?;
            let request_id = require_request_id(object)?;
            let target_request_id = object
                .get("targetRequestId")
                .and_then(Value::as_str)
                .filter(|value| is_valid_request_id(value))
                .map(str::to_string)
                .ok_or_else(|| {
                    RequestParseError::new(
                        "protocol-invalid",
                        "targetRequestId must be a valid request id",
                        Some(request_id.clone()),
                    )
                })?;
            Ok(IncomingRequest::Cancel {
                request_id,
                target_request_id,
            })
        }
        "shutdown" => {
            reject_unknown_fields(object, &["protocolVersion", "type", "requestId"], candidate_id.as_deref())?;
            Ok(IncomingRequest::Shutdown {
                request_id: require_request_id(object)?,
            })
        }
        other => Err(RequestParseError::new(
            "protocol-unsupported-message",
            format!("unsupported message type \"{other}\""),
            candidate_id,
        )),
    }
}

pub fn error_message_json(request_id: Option<&str>, error: &EngineError) -> String {
    let mut payload = serde_json::Map::new();
    payload.insert("code".into(), Value::String(error.code.to_string()));
    payload.insert("message".into(), Value::String(error.message.clone()));
    payload.insert("retryable".into(), Value::Bool(error.retryable));
    if let Some(details) = &error.details {
        let mut map = serde_json::Map::new();
        for (key, value) in details {
            map.insert(key.clone(), value.clone());
        }
        payload.insert("details".into(), Value::Object(map));
    }
    serde_json::json!({
        "protocolVersion": PROTOCOL_VERSION,
        "type": "error",
        "requestId": request_id,
        "error": Value::Object(payload),
    })
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_ping_and_validates_request_id() {
        let request = parse_request_line(r#"{"protocolVersion":1,"type":"ping","requestId":"req_1"}"#)
            .expect("ping should parse");
        assert!(matches!(request, IncomingRequest::Ping { ref request_id } if request_id == "req_1"));
        let error = parse_request_line(r#"{"protocolVersion":1,"type":"ping","requestId":" bad"}"#)
            .expect_err("invalid request id must be rejected");
        assert_eq!(error.code, "protocol-invalid");
    }

    #[test]
    fn rejects_unsupported_protocol_version_with_request_id() {
        let error = parse_request_line(r#"{"protocolVersion":2,"type":"ping","requestId":"req_1"}"#)
            .expect_err("version 2 must be rejected");
        assert_eq!(error.code, "protocol-version-unsupported");
        assert_eq!(error.request_id.as_deref(), Some("req_1"));
    }

    #[test]
    fn rejects_unknown_message_type_and_unknown_fields() {
        let unknown = parse_request_line(r#"{"protocolVersion":1,"type":"pick-engine","requestId":"req_1"}"#)
            .expect_err("unknown type must be rejected");
        assert_eq!(unknown.code, "protocol-unsupported-message");
        let extra = parse_request_line(r#"{"protocolVersion":1,"type":"ping","requestId":"req_1","engine":"other"}"#)
            .expect_err("unknown envelope field must be rejected");
        assert_eq!(extra.code, "protocol-invalid");
    }

    #[test]
    fn rejects_malformed_json_and_non_object() {
        assert_eq!(parse_request_line("{").expect_err("bad json").code, "protocol-invalid");
        assert_eq!(parse_request_line("[]").expect_err("array").code, "protocol-invalid");
    }

    #[test]
    fn parses_shutdown_and_cancel() {
        assert!(matches!(
            parse_request_line(r#"{"protocolVersion":1,"type":"shutdown","requestId":"s1"}"#).unwrap(),
            IncomingRequest::Shutdown { .. }
        ));
        let cancel = parse_request_line(
            r#"{"protocolVersion":1,"type":"cancel","requestId":"c1","targetRequestId":"g1"}"#,
        )
        .unwrap();
        match cancel {
            IncomingRequest::Cancel { request_id, target_request_id } => {
                assert_eq!(request_id, "c1");
                assert_eq!(target_request_id, "g1");
            }
            _ => panic!("expected cancel"),
        }
    }

    #[test]
    fn error_envelope_is_structured() {
        let value: Value = serde_json::from_str(&error_message_json(
            Some("g1"),
            &EngineError::new("invalid-input", "bad"),
        ))
        .unwrap();
        assert_eq!(value, json!({
            "protocolVersion": 1,
            "type": "error",
            "requestId": "g1",
            "error": {"code": "invalid-input", "message": "bad", "retryable": false}
        }));
    }
}
