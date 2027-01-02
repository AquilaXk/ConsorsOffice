//! Error types for the `rhwp`-backed HWP engine adapter.

use std::fmt;

/// Result alias for HWP engine operations.
pub type Result<T> = std::result::Result<T, HwpEngineError>;

/// Structured error returned by the `rhwp`-backed HWP engine.
#[derive(Debug, Clone)]
pub enum HwpEngineError {
    Io(String),
    InvalidFormat(String),
    InvalidIndex(String),
    Command(String),
    Json(String),
    PasswordRequired(String),
    WrongPassword(String),
    LimitExceeded(String),
    SecurityViolation(String),
    Unsupported(String),
    EditError(String),
    RenderError(String),
}

const MSG_LIMIT_EXCEEDED: &str = "문서 크기 또는 리소스 한도를 초과했습니다.";
const MSG_SECURITY_VIOLATION: &str = "문서 보안 검사에 실패했습니다.";
const MSG_PASSWORD_REQUIRED: &str = "암호로 보호된 문서입니다. 암호를 입력해 주세요.";
const MSG_WRONG_PASSWORD: &str = "암호가 일치하지 않습니다.";
const MSG_ENCRYPTED_OPEN_FAILED: &str = "암호화된 HWP 문서를 열지 못했습니다.";
const MSG_UNSUPPORTED_FORMAT: &str = "지원하지 않는 파일 형식입니다.";
const MSG_READ_FAILED: &str = "HWP 문서를 읽지 못했습니다.";
const MSG_SAVE_FAILED: &str = "HWP 문서를 저장하지 못했습니다.";

fn classify_message(msg: &str) -> HwpEngineError {
    let lower = msg.to_ascii_lowercase();
    if lower.contains("traversal")
        || lower.contains("zip-slip")
        || lower.contains("dtd")
        || lower.contains("doctype")
        || lower.contains("entity")
        || lower.contains("security violation")
    {
        return HwpEngineError::SecurityViolation(MSG_SECURITY_VIOLATION.to_string());
    }
    if lower.contains("password required") || msg.contains("비밀번호가 필요") {
        return HwpEngineError::PasswordRequired(MSG_PASSWORD_REQUIRED.to_string());
    }
    if lower.contains("wrongpassword")
        || lower.contains("wrong password")
        || msg.contains("비밀번호가 일치하지")
        || lower.contains("checksum mismatch")
        || lower.contains("invalid pkcs#7 padding")
        || lower.contains("failed to inflate hwpx entry")
        || lower.contains("decryption failed")
    {
        return HwpEngineError::WrongPassword(MSG_WRONG_PASSWORD.to_string());
    }
    if lower.contains("limit")
        || lower.contains("exceed")
        || lower.contains("ratio")
        || msg.contains("상한")
        || msg.contains("제한")
        || msg.contains("압축비")
    {
        return HwpEngineError::LimitExceeded(MSG_LIMIT_EXCEEDED.to_string());
    }
    if lower.contains("unsupported_file_format")
        || msg.contains("지원하지 않는 포맷")
        || msg.contains("알 수 없는 파일 형식")
    {
        return HwpEngineError::InvalidFormat(MSG_UNSUPPORTED_FORMAT.to_string());
    }
    HwpEngineError::InvalidFormat(MSG_READ_FAILED.to_string())
}

impl HwpEngineError {
    pub fn is_password_required(&self) -> bool {
        matches!(self, Self::PasswordRequired(_))
    }

    pub fn is_limit_exceeded(&self) -> bool {
        matches!(self, Self::LimitExceeded(_))
    }

    pub fn is_security_violation(&self) -> bool {
        matches!(self, Self::SecurityViolation(_))
    }

    pub fn is_wrong_password(&self) -> bool {
        matches!(self, Self::WrongPassword(_))
    }

    pub fn root_cause(&self) -> &Self {
        self
    }

    pub fn from_rhwp_error(err: rhwp::HwpError) -> Self {
        let msg = err.to_string();
        eprintln!("hwp engine error: {msg}");
        if matches!(err, rhwp::HwpError::ResourceLimit(_)) {
            return Self::LimitExceeded(MSG_LIMIT_EXCEEDED.to_string());
        }
        classify_message(&msg)
    }

    pub fn from_parse_error(err: rhwp::parser::ParseError) -> Self {
        let msg = err.to_string();
        eprintln!("hwp parse error: {msg}");
        match &err {
            rhwp::parser::ParseError::EncryptedDocument => {
                Self::PasswordRequired(MSG_PASSWORD_REQUIRED.to_string())
            }
            rhwp::parser::ParseError::UnsupportedFormat { .. } => {
                Self::InvalidFormat(MSG_UNSUPPORTED_FORMAT.to_string())
            }
            rhwp::parser::ParseError::CfbError(
                rhwp::parser::cfb_reader::CfbError::LimitExceeded(_),
            ) => Self::LimitExceeded(MSG_LIMIT_EXCEEDED.to_string()),
            rhwp::parser::ParseError::CryptoError(ce) => match ce {
                rhwp::parser::crypto::CryptoError::DecompressedStreamLimitExceeded { .. } => {
                    Self::LimitExceeded(MSG_LIMIT_EXCEEDED.to_string())
                }
                rhwp::parser::crypto::CryptoError::WrongPassword => {
                    Self::WrongPassword(MSG_WRONG_PASSWORD.to_string())
                }
                _ => {
                    let lower = msg.to_ascii_lowercase();
                    if lower.contains("password")
                        || msg.contains("비밀번호")
                        || lower.contains("wrong")
                        || lower.contains("padding")
                        || lower.contains("checksum")
                        || lower.contains("decryption failed")
                    {
                        Self::WrongPassword(MSG_WRONG_PASSWORD.to_string())
                    } else if lower.contains("limit")
                        || lower.contains("exceed")
                        || msg.contains("상한")
                        || msg.contains("제한")
                    {
                        Self::LimitExceeded(MSG_LIMIT_EXCEEDED.to_string())
                    } else {
                        Self::InvalidFormat(MSG_ENCRYPTED_OPEN_FAILED.to_string())
                    }
                }
            },
            rhwp::parser::ParseError::HwpxError(he) => match he {
                rhwp::parser::hwpx::HwpxError::DecryptedEntryLimitExceeded { .. }
                | rhwp::parser::hwpx::HwpxError::XmlReadBudgetExceeded { .. } => {
                    Self::LimitExceeded(MSG_LIMIT_EXCEEDED.to_string())
                }
                rhwp::parser::hwpx::HwpxError::Encrypted(_)
                | rhwp::parser::hwpx::HwpxError::DistributionProtected(_) => {
                    Self::PasswordRequired(MSG_PASSWORD_REQUIRED.to_string())
                }
                rhwp::parser::hwpx::HwpxError::WrongPasswordOrCorruptPayload => {
                    Self::WrongPassword(MSG_WRONG_PASSWORD.to_string())
                }
                _ => classify_message(&msg),
            },
            _ => classify_message(&msg),
        }
    }

    pub fn from_serialize_error(err: rhwp::serializer::SerializeError) -> Self {
        eprintln!("hwp serialize error: {err}");
        Self::InvalidFormat(MSG_SAVE_FAILED.to_string())
    }

    pub(crate) fn from_consors_error(err: crate::ConsorsOfficeError) -> Self {
        match err {
            crate::ConsorsOfficeError::EncryptedDocumentUnsupported(_) => {
                Self::PasswordRequired(MSG_PASSWORD_REQUIRED.to_string())
            }
            crate::ConsorsOfficeError::WrongPassword => {
                Self::WrongPassword(MSG_WRONG_PASSWORD.to_string())
            }
            crate::ConsorsOfficeError::ResourceBudgetExceeded(msg) => Self::LimitExceeded(msg),
            crate::ConsorsOfficeError::SecurityViolation(msg) => {
                let lower = msg.to_ascii_lowercase();
                if msg.contains("상한")
                    || msg.contains("초과")
                    || msg.contains("압축비")
                    || lower.contains("limit")
                    || lower.contains("exceed")
                    || lower.contains("ratio")
                {
                    Self::LimitExceeded(msg)
                } else {
                    Self::SecurityViolation(msg)
                }
            }
            other => Self::InvalidFormat(other.to_string()),
        }
    }
}

impl fmt::Display for HwpEngineError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io(m)
            | Self::InvalidFormat(m)
            | Self::InvalidIndex(m)
            | Self::Command(m)
            | Self::Json(m)
            | Self::PasswordRequired(m)
            | Self::WrongPassword(m)
            | Self::LimitExceeded(m)
            | Self::SecurityViolation(m)
            | Self::Unsupported(m)
            | Self::EditError(m)
            | Self::RenderError(m) => f.write_str(m),
        }
    }
}

impl std::error::Error for HwpEngineError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn from_parse_error_preserves_structured_limit_encryption_and_security_classification() {
        let lim_crypto = HwpEngineError::from_parse_error(rhwp::parser::ParseError::CryptoError(
            rhwp::parser::crypto::CryptoError::DecompressedStreamLimitExceeded { max_bytes: 1024 },
        ));
        assert!(lim_crypto.is_limit_exceeded(), "got {lim_crypto:?}");

        let wrong_crypto = HwpEngineError::from_parse_error(rhwp::parser::ParseError::CryptoError(
            rhwp::parser::crypto::CryptoError::WrongPassword,
        ));
        assert!(wrong_crypto.is_wrong_password(), "got {wrong_crypto:?}");

        let lim_hwpx = HwpEngineError::from_parse_error(rhwp::parser::ParseError::HwpxError(
            rhwp::parser::hwpx::HwpxError::DecryptedEntryLimitExceeded {
                path: "Contents/section0.xml".to_string(),
                max_bytes: 1024,
            },
        ));
        assert!(lim_hwpx.is_limit_exceeded(), "got {lim_hwpx:?}");

        let xml_budget = HwpEngineError::from_parse_error(rhwp::parser::ParseError::HwpxError(
            rhwp::parser::hwpx::HwpxError::XmlReadBudgetExceeded {
                path: "Contents/section0.xml".to_string(),
                max_bytes: 1024,
            },
        ));
        assert!(xml_budget.is_limit_exceeded(), "got {xml_budget:?}");

        let enc_hwpx = HwpEngineError::from_parse_error(rhwp::parser::ParseError::HwpxError(
            rhwp::parser::hwpx::HwpxError::Encrypted("aes".to_string()),
        ));
        assert!(enc_hwpx.is_password_required(), "got {enc_hwpx:?}");

        let wrong_hwpx = HwpEngineError::from_parse_error(rhwp::parser::ParseError::HwpxError(
            rhwp::parser::hwpx::HwpxError::WrongPasswordOrCorruptPayload,
        ));
        assert!(wrong_hwpx.is_wrong_password(), "got {wrong_hwpx:?}");

        let xxe_hwpx = HwpEngineError::from_parse_error(rhwp::parser::ParseError::HwpxError(
            rhwp::parser::hwpx::HwpxError::XmlError("DOCTYPE is forbidden".to_string()),
        ));
        assert!(xxe_hwpx.is_security_violation(), "got {xxe_hwpx:?}");
        assert!(!xxe_hwpx.to_string().contains("DOCTYPE"));

        let slip_hwpx = HwpEngineError::from_parse_error(rhwp::parser::ParseError::HwpxError(
            rhwp::parser::hwpx::HwpxError::ZipError("zip-slip traversal".to_string()),
        ));
        assert!(slip_hwpx.is_security_violation(), "got {slip_hwpx:?}");
    }
}
