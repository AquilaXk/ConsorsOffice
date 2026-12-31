//! Fail-Closed error type shared across format detection, security guards, and codecs.

use crate::{ContainerFamily, DocumentFormat};
use std::fmt;

/// Fail-Closed error type shared across format detection, security guards, and codecs.
#[derive(Debug, Clone, PartialEq)]
pub enum ConsorsOfficeError {
    EmptyPayload,
    PayloadTooLarge {
        actual: usize,
        max: usize,
    },
    UnsupportedExtension(String),
    SignatureMismatch {
        expected: ContainerFamily,
        detail: String,
    },
    InvalidUtf8(String),
    CorruptedContainer(String),
    SecurityViolation(String),
    DecompressionBombDetected {
        ratio: f64,
        max_ratio: f64,
    },
    ResourceBudgetExceeded(String),
    EncryptedDocumentUnsupported(DocumentFormat),
    /// Extension-less `[MS-OFFCRYPTO]` OLE2 wrapper whose inner OOXML kind cannot be read without decryption (PD-416).
    EncryptedOoxmlUnknownKind,
    /// Password supplied to decrypt an encrypted container did not match its verifier.
    WrongPassword,
    XxeOrExternalEntityDetected,
    FormulaError(String),
    InvalidArgument(String),
}

impl fmt::Display for ConsorsOfficeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptyPayload => {
                write!(f, "파일 데이터가 비어 있어 열 수 없습니다.")
            }
            Self::PayloadTooLarge { actual, max } => write!(
                f,
                "파일 크기({actual} bytes)가 최대 허용 한도({max} bytes, {:.1} MiB)를 초과했습니다.",
                *max as f64 / (1024.0 * 1024.0)
            ),
            Self::UnsupportedExtension(ext) => write!(f, "지원하지 않는 확장자입니다: {ext}"),
            Self::SignatureMismatch { expected, detail } => write!(
                f,
                "매직 바이트 시그니처가 기대된 컨테이너({})와 일치하지 않습니다: {detail}",
                expected.as_str()
            ),
            Self::InvalidUtf8(detail) => write!(f, "유효하지 않은 UTF-8 텍스트입니다: {detail}"),
            Self::CorruptedContainer(detail) => {
                write!(f, "컨테이너 무결성 검증에 실패했습니다: {detail}")
            }
            Self::SecurityViolation(detail) => {
                write!(
                    f,
                    "보안 정책 위반이 감지되어 파일을 열 수 없습니다: {detail}"
                )
            }
            Self::DecompressionBombDetected { ratio, max_ratio } => write!(
                f,
                "압축 해제 비율({ratio:.1}x)이 허용 상한({max_ratio:.1}x)을 초과하여 차단했습니다."
            ),
            Self::ResourceBudgetExceeded(detail) => {
                write!(f, "리소스 한도를 초과해 파일을 열 수 없습니다: {detail}")
            }
            Self::EncryptedDocumentUnsupported(fmt_kind) => write!(
                f,
                "암호화되거나 배포 제한된 문서({})는 복호화 키 없이 열 수 없습니다.",
                fmt_kind.extension().to_ascii_uppercase()
            ),
            Self::EncryptedOoxmlUnknownKind => write!(
                f,
                "암호화되거나 배포 제한된 OOXML 문서(종류 미상)는 복호화 키 없이 열 수 없습니다."
            ),
            Self::WrongPassword => write!(f, "암호가 올바르지 않습니다."),
            Self::XxeOrExternalEntityDetected => write!(
                f,
                "XML 외부 엔티티(XXE) 또는 DTD 선언이 감지되어 파싱을 차단했습니다."
            ),
            Self::FormulaError(detail) => write!(f, "수식 오류: {detail}"),
            Self::InvalidArgument(detail) => write!(f, "잘못된 인자: {detail}"),
        }
    }
}

impl std::error::Error for ConsorsOfficeError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn user_messages_never_show_internal_gate_terms() {
        let samples = [
            ConsorsOfficeError::EmptyPayload,
            ConsorsOfficeError::PayloadTooLarge { actual: 2, max: 1 },
            ConsorsOfficeError::UnsupportedExtension("exe".to_string()),
            ConsorsOfficeError::SignatureMismatch {
                expected: ContainerFamily::ZipOoxml,
                detail: "header".to_string(),
            },
            ConsorsOfficeError::InvalidUtf8("bytes".to_string()),
            ConsorsOfficeError::CorruptedContainer("stream".to_string()),
            ConsorsOfficeError::SecurityViolation("entry".to_string()),
            ConsorsOfficeError::DecompressionBombDetected {
                ratio: 120.0,
                max_ratio: 100.0,
            },
            ConsorsOfficeError::ResourceBudgetExceeded("limit".to_string()),
            ConsorsOfficeError::EncryptedDocumentUnsupported(DocumentFormat::Hwpx),
            ConsorsOfficeError::EncryptedOoxmlUnknownKind,
            ConsorsOfficeError::WrongPassword,
            ConsorsOfficeError::XxeOrExternalEntityDetected,
            ConsorsOfficeError::FormulaError("ref".to_string()),
            ConsorsOfficeError::InvalidArgument("field".to_string()),
        ];
        for error in samples {
            let text = error.to_string();
            assert!(!text.is_empty());
            assert!(!text.contains("Fail-Closed"), "{text}");
            assert!(!text.contains("한도 초과 (Fail"), "{text}");
        }
    }
}
