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
    Unsupported(String),
    EditError(String),
    RenderError(String),
}

impl HwpEngineError {
    pub fn is_password_required(&self) -> bool {
        matches!(self, Self::PasswordRequired(_))
    }

    pub fn is_limit_exceeded(&self) -> bool {
        matches!(self, Self::LimitExceeded(_))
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
            return Self::LimitExceeded("문서 크기 또는 리소스 한도를 초과했습니다.".to_string());
        }
        let lower = msg.to_ascii_lowercase();
        if lower.contains("password required") || lower.contains("비밀번호가 필요") {
            return Self::PasswordRequired(
                "암호로 보호된 문서입니다. 암호를 입력해 주세요.".to_string(),
            );
        }
        if lower.contains("wrong password") || lower.contains("비밀번호가 일치하지") {
            return Self::WrongPassword("암호가 일치하지 않습니다.".to_string());
        }
        if lower.contains("limit") || lower.contains("exceed") || lower.contains("상한") {
            return Self::LimitExceeded("문서 크기 또는 리소스 한도를 초과했습니다.".to_string());
        }
        if lower.contains("unsupported_file_format")
            || msg.contains("지원하지 않는 포맷")
            || msg.contains("알 수 없는 파일 형식")
        {
            return Self::InvalidFormat("지원하지 않는 파일 형식입니다.".to_string());
        }
        Self::InvalidFormat("HWP 문서를 읽지 못했습니다.".to_string())
    }

    pub fn from_parse_error(err: rhwp::parser::ParseError) -> Self {
        let msg = err.to_string();
        eprintln!("hwp parse error: {msg}");
        match &err {
            rhwp::parser::ParseError::EncryptedDocument => Self::PasswordRequired(
                "암호로 보호된 문서입니다. 암호를 입력해 주세요.".to_string(),
            ),
            rhwp::parser::ParseError::CfbError(
                rhwp::parser::cfb_reader::CfbError::LimitExceeded(_),
            ) => Self::LimitExceeded("문서 크기 또는 리소스 한도를 초과했습니다.".to_string()),
            rhwp::parser::ParseError::CryptoError(_) => {
                let lower = msg.to_ascii_lowercase();
                if lower.contains("password")
                    || lower.contains("비밀번호")
                    || lower.contains("wrong")
                {
                    Self::WrongPassword("암호가 일치하지 않습니다.".to_string())
                } else {
                    Self::InvalidFormat("암호화된 HWP 문서를 열지 못했습니다.".to_string())
                }
            }
            _ => {
                let lower = msg.to_ascii_lowercase();
                if lower.contains("password required") || lower.contains("비밀번호가 필요") {
                    Self::PasswordRequired(
                        "암호로 보호된 문서입니다. 암호를 입력해 주세요.".to_string(),
                    )
                } else if lower.contains("wrong password") || lower.contains("비밀번호가 일치하지")
                {
                    Self::WrongPassword("암호가 일치하지 않습니다.".to_string())
                } else if lower.contains("limit")
                    || lower.contains("exceed")
                    || lower.contains("상한")
                {
                    Self::LimitExceeded("문서 크기 또는 리소스 한도를 초과했습니다.".to_string())
                } else if lower.contains("unsupported_file_format")
                    || msg.contains("지원하지 않는 포맷")
                    || msg.contains("알 수 없는 파일 형식")
                {
                    Self::InvalidFormat("지원하지 않는 파일 형식입니다.".to_string())
                } else {
                    Self::InvalidFormat("HWP 문서를 읽지 못했습니다.".to_string())
                }
            }
        }
    }

    pub fn from_serialize_error(err: rhwp::serializer::SerializeError) -> Self {
        eprintln!("hwp serialize error: {err}");
        Self::InvalidFormat("HWP 문서를 저장하지 못했습니다.".to_string())
    }

    pub(crate) fn from_consors_error(err: crate::ConsorsOfficeError) -> Self {
        match err {
            crate::ConsorsOfficeError::EncryptedDocumentUnsupported(_) => {
                Self::PasswordRequired(err.to_string())
            }
            crate::ConsorsOfficeError::WrongPassword => Self::WrongPassword(err.to_string()),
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
                    Self::InvalidFormat(format!("security violation: {msg}"))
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
            | Self::Unsupported(m)
            | Self::EditError(m)
            | Self::RenderError(m) => f.write_str(m),
        }
    }
}

impl std::error::Error for HwpEngineError {}
