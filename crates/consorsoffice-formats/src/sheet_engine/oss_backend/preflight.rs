//! Fail-Closed PD-262 container preflight and OOXML feature-loss auditor executed before
//! handing untrusted bytes to the open-source spreadsheet reader and calculation core.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::decode_budget::DecodeBudget;
use crate::sheet_engine::decode_preflight::{preflight_ods_budget, preflight_xls_and_crypto};
use crate::sheet_engine::{
    MAX_SHEET_COMPRESSION_RATIO, MAX_SHEET_ENTRY_BYTES, MAX_SHEET_TOTAL_BYTES,
    MAX_SHEET_ZIP_ENTRIES,
};
use crate::xml_stream::{local_name, XmlEvent, XmlReader};
use crate::{
    ConsorsOfficeError, ContainerFamily, DocumentFormat, XmlSanitizer, ZipArchiveCodec,
    ZipArchiveEntry, ZipSecurityPolicy,
};

const OLE2_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
const ZIP_MAGIC: [u8; 2] = [0x50, 0x4B];

/// Detected spreadsheet container format for OSS backend ingestion.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpreadsheetContainerKind {
    Xlsx,
    Xlsm,
    Ods,
    Xls,
}

/// Fail-Closed PD-262 security and structural bounds enforced prior to container ingestion.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OssPreflightLimits {
    pub max_input_bytes: usize,
    pub max_zip_entries: usize,
    pub max_compression_ratio: usize,
    pub max_single_entry_bytes: usize,
    pub max_total_uncompressed_bytes: usize,
    pub max_xml_depth: usize,
    pub max_sheets: usize,
    pub max_rows: u32,
    pub max_cols: u32,
    pub max_total_cells: usize,
}

impl Default for OssPreflightLimits {
    fn default() -> Self {
        Self {
            max_input_bytes: MAX_SHEET_ENTRY_BYTES,
            max_zip_entries: MAX_SHEET_ZIP_ENTRIES,
            max_compression_ratio: MAX_SHEET_COMPRESSION_RATIO,
            max_single_entry_bytes: MAX_SHEET_ENTRY_BYTES,
            max_total_uncompressed_bytes: MAX_SHEET_TOTAL_BYTES,
            max_xml_depth: 256,
            max_sheets: 256,
            max_rows: 1_048_576,
            max_cols: 16_384,
            max_total_cells: 500_000,
        }
    }
}

/// Category of spreadsheet feature that cannot be evaluated or round-tripped losslessly by the
/// open-source calculation core and must be surfaced explicitly via [`SheetFeatureLossReport`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UnsupportedFeatureKind {
    Chart,
    ChartSheet,
    PivotTable,
    Drawing,
    Sparkline,
    ConditionalFormatting,
    DataValidation,
    VbaMacro,
    ExternalLink,
}

/// One audited unsupported or degraded feature discovered in an OOXML/spreadsheet package.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UnsupportedSheetFeature {
    pub kind: UnsupportedFeatureKind,
    pub part_path: String,
    pub count: usize,
    pub detail: String,
}

/// Explicit Loss Audit & Warning Policy report produced during ingestion so charts, pivot tables,
/// sparklines, drawings, conditional formatting, data validations, and VBA macros are never
/// silently dropped.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SheetFeatureLossReport {
    pub charts_count: usize,
    pub pivot_tables_count: usize,
    pub drawings_count: usize,
    pub conditional_formatting_count: usize,
    pub sparklines_count: usize,
    pub data_validations_count: usize,
    pub vba_macros_present: bool,
    pub unsupported_elements: Vec<UnsupportedSheetFeature>,
    pub warnings: Vec<String>,
}

impl SheetFeatureLossReport {
    /// Returns `true` when any unsupported or partially preserved feature was detected.
    #[must_use]
    pub fn has_loss(&self) -> bool {
        self.charts_count > 0
            || self.pivot_tables_count > 0
            || self.drawings_count > 0
            || self.conditional_formatting_count > 0
            || self.sparklines_count > 0
            || self.data_validations_count > 0
            || self.vba_macros_present
            || !self.unsupported_elements.is_empty()
    }

    /// Total number of audited unsupported/degraded feature items.
    #[must_use]
    pub fn total_unsupported_items(&self) -> usize {
        self.unsupported_elements.iter().map(|e| e.count).sum()
    }
}

/// Summary returned by [`preflight_and_audit_spreadsheet`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OssPreflightSummary {
    pub kind: SpreadsheetContainerKind,
    pub entry_count: usize,
    pub uncompressed_bytes: usize,
    pub sheet_count_hint: usize,
    pub loss_report: SheetFeatureLossReport,
}

#[inline]
fn is_xml_part(path: &str) -> bool {
    let b = path.as_bytes();
    let ends =
        |ext: &[u8]| b.len() >= ext.len() && b[b.len() - ext.len()..].eq_ignore_ascii_case(ext);
    ends(b".xml") || ends(b".rels")
}

/// Detects spreadsheet container family from magic bytes and ZIP entries without trusting file
/// extensions.
pub fn detect_container_kind(bytes: &[u8]) -> Result<SpreadsheetContainerKind, ConsorsOfficeError> {
    if bytes.len() < 4 {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "스프레드시트 입력이 너무 짧습니다.".to_string(),
        ));
    }
    if bytes.len() >= OLE2_MAGIC.len() && bytes[..8] == OLE2_MAGIC {
        return Ok(SpreadsheetContainerKind::Xls);
    }
    if bytes[..2] != ZIP_MAGIC {
        return Err(ConsorsOfficeError::SignatureMismatch {
            expected: ContainerFamily::ZipOoxml,
            detail: "ZIP 또는 OLE2 스프레드시트 시그니처가 아닙니다.".to_string(),
        });
    }
    let paths = ZipArchiveCodec::verify(bytes, &ZipSecurityPolicy::default())?;
    if paths.iter().any(|p| p == "mimetype" || p == "content.xml") {
        return Ok(SpreadsheetContainerKind::Ods);
    }
    if paths
        .iter()
        .any(|p| p.eq_ignore_ascii_case("xl/workbook.xml"))
    {
        if paths
            .iter()
            .any(|p| p.eq_ignore_ascii_case("xl/vbaProject.bin"))
        {
            return Ok(SpreadsheetContainerKind::Xlsm);
        }
        return Ok(SpreadsheetContainerKind::Xlsx);
    }
    Err(ConsorsOfficeError::CorruptedContainer(
        "유효한 XLSX/XLSM/ODS 워크북 파트가 없는 ZIP 컨테이너입니다.".to_string(),
    ))
}

/// Runs Fail-Closed PD-262 preflights and OOXML feature-loss auditing on an `.xlsx`/`.xlsm`
/// payload using [`OssPreflightLimits::default`].
pub fn preflight_and_audit_xlsx(bytes: &[u8]) -> Result<OssPreflightSummary, ConsorsOfficeError> {
    let summary = preflight_and_audit_spreadsheet(bytes, &OssPreflightLimits::default())?;
    match summary.kind {
        SpreadsheetContainerKind::Xlsx | SpreadsheetContainerKind::Xlsm => Ok(summary),
        other => Err(ConsorsOfficeError::SignatureMismatch {
            expected: ContainerFamily::ZipOoxml,
            detail: format!("XLSX/XLSM 컨테이너가 아니라 {other:?} 형식입니다."),
        }),
    }
}

/// Runs Fail-Closed PD-262 security preflights and feature-loss auditing across `.xlsx`, `.xlsm`,
/// `.ods`, and `.xls` byte streams before delegating to the reader backend.
pub fn preflight_and_audit_spreadsheet(
    bytes: &[u8],
    limits: &OssPreflightLimits,
) -> Result<OssPreflightSummary, ConsorsOfficeError> {
    if bytes.is_empty() {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "빈 스프레드시트 입력은 열 수 없습니다.".to_string(),
        ));
    }
    if bytes.len() > limits.max_input_bytes {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "스프레드시트 입력 크기({} bytes)가 상한({} bytes)을 초과했습니다.",
            bytes.len(),
            limits.max_input_bytes
        )));
    }

    if bytes.len() >= OLE2_MAGIC.len() && bytes[..8] == OLE2_MAGIC {
        let streams = preflight_xls_and_crypto(bytes)?;
        let total_bytes: usize = streams.iter().map(|s| s.data.len()).sum();
        return Ok(OssPreflightSummary {
            kind: SpreadsheetContainerKind::Xls,
            entry_count: streams.len(),
            uncompressed_bytes: total_bytes,
            sheet_count_hint: 0,
            loss_report: SheetFeatureLossReport::default(),
        });
    }

    if bytes.len() < 4 || bytes[..2] != ZIP_MAGIC {
        return Err(ConsorsOfficeError::SignatureMismatch {
            expected: ContainerFamily::ZipOoxml,
            detail: "ZIP 또는 OLE2 스프레드시트 컨테이너가 아닙니다.".to_string(),
        });
    }

    let policy = ZipSecurityPolicy {
        max_entries: limits.max_zip_entries,
        max_single_entry_uncompressed_bytes: limits.max_single_entry_bytes as u64,
        max_total_uncompressed_bytes: limits.max_total_uncompressed_bytes as u64,
        max_compression_ratio: limits.max_compression_ratio as f64,
        ..ZipSecurityPolicy::default()
    };
    let entries = ZipArchiveCodec::unpack(bytes, &policy)?;
    let uncompressed_bytes: usize = entries.iter().map(|e| e.data.len()).sum();

    if entries.iter().any(|e| {
        e.path.eq_ignore_ascii_case("EncryptionInfo")
            || e.path.eq_ignore_ascii_case("EncryptedPackage")
    }) {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            DocumentFormat::Xlsx,
        ));
    }

    let is_ods = entries
        .iter()
        .any(|e| e.path == "mimetype" || e.path == "content.xml")
        && !entries
            .iter()
            .any(|e| e.path.eq_ignore_ascii_case("xl/workbook.xml"));
    if is_ods {
        preflight_ods_budget(&entries)?;
        return Ok(OssPreflightSummary {
            kind: SpreadsheetContainerKind::Ods,
            entry_count: entries.len(),
            uncompressed_bytes,
            sheet_count_hint: 0,
            loss_report: SheetFeatureLossReport::default(),
        });
    }

    preflight_ooxml_entries(&entries, limits, uncompressed_bytes)
}

fn preflight_ooxml_entries(
    entries: &[ZipArchiveEntry],
    limits: &OssPreflightLimits,
    uncompressed_bytes: usize,
) -> Result<OssPreflightSummary, ConsorsOfficeError> {
    let has_workbook = entries
        .iter()
        .any(|e| e.path.eq_ignore_ascii_case("xl/workbook.xml"));
    if !has_workbook {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "XLSX 패키지에 필수 파트 'xl/workbook.xml'이 없습니다.".to_string(),
        ));
    }

    let entry_paths: HashSet<&str> = entries.iter().map(|e| e.path.as_str()).collect();
    let mut sheet_count_hint: usize = 0;
    let mut total_cells: usize = 0;
    let mut budget = DecodeBudget::new();
    let mut loss = SheetFeatureLossReport::default();

    for entry in entries {
        let lower = entry.path.to_ascii_lowercase();

        if lower == "xl/vbaproject.bin" {
            loss.vba_macros_present = true;
            loss.unsupported_elements.push(UnsupportedSheetFeature {
                kind: UnsupportedFeatureKind::VbaMacro,
                part_path: entry.path.clone(),
                count: 1,
                detail:
                    "VBA 매크로 바이너리(xl/vbaProject.bin)는 실행되지 않으며 저장 시 제거됩니다."
                        .to_string(),
            });
            continue;
        }

        if is_chart_part(&lower) {
            loss.charts_count += 1;
            loss.unsupported_elements.push(UnsupportedSheetFeature {
                kind: UnsupportedFeatureKind::Chart,
                part_path: entry.path.clone(),
                count: 1,
                detail: "임베드 OOXML 차트는 OSS 수식 코어에서 평가/왕복 저장되지 않습니다."
                    .to_string(),
            });
        } else if is_chartsheet_part(&lower) {
            loss.charts_count += 1;
            loss.unsupported_elements.push(UnsupportedSheetFeature {
                kind: UnsupportedFeatureKind::ChartSheet,
                part_path: entry.path.clone(),
                count: 1,
                detail: "차트 시트는 OSS 수식 코어에서 표로 표현되지 않습니다.".to_string(),
            });
        } else if is_pivot_table_part(&lower) {
            loss.pivot_tables_count += 1;
            loss.unsupported_elements.push(UnsupportedSheetFeature {
                kind: UnsupportedFeatureKind::PivotTable,
                part_path: entry.path.clone(),
                count: 1,
                detail: "OOXML 피벗 테이블 정의는 OSS 수식 코어에서 재계산되지 않습니다."
                    .to_string(),
            });
        } else if is_drawing_part(&lower) {
            loss.drawings_count += 1;
            loss.unsupported_elements.push(UnsupportedSheetFeature {
                kind: UnsupportedFeatureKind::Drawing,
                part_path: entry.path.clone(),
                count: 1,
                detail: "드로잉/이미지/도형 파트는 그리드 수식 코어에서 보존되지 않습니다."
                    .to_string(),
            });
        } else if lower.starts_with("xl/externallinks/") && lower.ends_with(".xml") {
            loss.unsupported_elements.push(UnsupportedSheetFeature {
                kind: UnsupportedFeatureKind::ExternalLink,
                part_path: entry.path.clone(),
                count: 1,
                detail: "외부 통합 문서 링크는 오프라인 보안 정책에 따라 자동 갱신되지 않습니다."
                    .to_string(),
            });
        }

        if !is_xml_part(&entry.path) {
            continue;
        }

        let xml = std::str::from_utf8(&entry.data).map_err(|_| {
            ConsorsOfficeError::InvalidUtf8(format!("OOXML UTF-8 디코딩 오류: {}", entry.path))
        })?;
        XmlSanitizer::validate_safe_xml(xml)?;
        validate_xml_depth(xml, &entry.path, limits.max_xml_depth)?;

        if lower.ends_with(".rels") {
            validate_critical_rels(&entry.path, xml, &entry_paths)?;
        } else if lower == "xl/workbook.xml" {
            sheet_count_hint = count_workbook_sheets(xml)?;
            if sheet_count_hint == 0 {
                return Err(ConsorsOfficeError::CorruptedContainer(
                    "xl/workbook.xml에 시트 정의가 없습니다.".to_string(),
                ));
            }
            if sheet_count_hint > limits.max_sheets {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "시트 수({sheet_count_hint})가 허용 상한({})을 초과했습니다.",
                    limits.max_sheets
                )));
            }
        } else if is_worksheet_xml(&lower) {
            audit_worksheet_xml(
                &entry.path,
                xml,
                limits,
                &mut total_cells,
                &mut budget,
                &mut loss,
            )?;
        }
    }

    finalize_loss_warnings(&mut loss);

    let kind = if loss.vba_macros_present {
        SpreadsheetContainerKind::Xlsm
    } else {
        SpreadsheetContainerKind::Xlsx
    };

    Ok(OssPreflightSummary {
        kind,
        entry_count: entries.len(),
        uncompressed_bytes,
        sheet_count_hint,
        loss_report: loss,
    })
}

fn is_chart_part(lower: &str) -> bool {
    lower.starts_with("xl/charts/") && lower.ends_with(".xml") && !lower.contains("/_rels/")
}

fn is_chartsheet_part(lower: &str) -> bool {
    lower.starts_with("xl/chartsheets/") && lower.ends_with(".xml") && !lower.contains("/_rels/")
}

fn is_pivot_table_part(lower: &str) -> bool {
    lower.ends_with(".xml")
        && !lower.contains("/_rels/")
        && (lower.starts_with("xl/pivottables/pivottable")
            || lower.starts_with("pivottables/pivottable")
            || (lower.starts_with("pivottable") && !lower.contains('/')))
}

fn is_drawing_part(lower: &str) -> bool {
    lower.starts_with("xl/drawings/") && lower.ends_with(".xml") && !lower.contains("/_rels/")
}

fn is_worksheet_xml(lower: &str) -> bool {
    lower.ends_with(".xml")
        && !lower.contains("/_rels/")
        && (lower.starts_with("xl/worksheets/sheet")
            || (lower.starts_with("xl/sheet") && !lower.contains("styles"))
            || (lower.starts_with("sheet") && !lower.contains('/')))
}

fn validate_xml_depth(xml: &str, part: &str, max_depth: usize) -> Result<(), ConsorsOfficeError> {
    let mut reader = XmlReader::new(xml);
    let mut depth: usize = 0;
    while let Some(ev) = reader.next_event()? {
        match ev {
            XmlEvent::Start { .. } => {
                depth += 1;
                if depth > max_depth {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "{part} XML 중첩 깊이({depth})가 상한({max_depth})을 초과했습니다."
                    )));
                }
            }
            XmlEvent::End(_) => {
                depth = depth.saturating_sub(1);
            }
            XmlEvent::Text(_) => {}
        }
    }
    Ok(())
}

/// Verifies that internal `.rels` relationships for critical OOXML parts (`officeDocument`,
/// `worksheet`, `pivotCacheDefinition`, `pivotCacheRecords`) resolve to existing archive entries.
/// Rejects malformed or dangling pivot packages (such as `xlsx-09`) Fail-Closed.
fn validate_critical_rels(
    rels_path: &str,
    xml: &str,
    entry_paths: &HashSet<&str>,
) -> Result<(), ConsorsOfficeError> {
    let owner_dir = rels_owner_dir(rels_path);
    let mut reader = XmlReader::new(xml);
    while let Some(ev) = reader.next_event()? {
        let XmlEvent::Start { name, attrs } = ev else {
            continue;
        };
        if local_name(name) != "Relationship" {
            continue;
        }
        if attrs
            .get("TargetMode")
            .is_some_and(|m| m.eq_ignore_ascii_case("External"))
        {
            continue;
        }
        let Some(rel_type) = attrs.get("Type") else {
            continue;
        };
        let Some(target) = attrs.get("Target") else {
            continue;
        };
        let type_tail = rel_type.rsplit('/').next().unwrap_or("");
        let is_critical = matches!(
            type_tail,
            "officeDocument" | "worksheet" | "pivotCacheDefinition" | "pivotCacheRecords"
        );
        if !is_critical {
            continue;
        }
        let Some(resolved) = resolve_opc_target(owner_dir, &target) else {
            return Err(ConsorsOfficeError::SecurityViolation(format!(
                "{rels_path} 관계 대상('{target}')이 패키지 루트를 벗어납니다."
            )));
        };
        if !entry_paths.contains(resolved.as_str()) {
            return Err(ConsorsOfficeError::CorruptedContainer(format!(
                "{rels_path}의 필수 OOXML 관계 대상('{resolved}', 유형: {type_tail})이 패키지에 없습니다."
            )));
        }
    }
    Ok(())
}

fn rels_owner_dir(rels_path: &str) -> &str {
    let Some((parent, _file)) = rels_path.rsplit_once('/') else {
        return "";
    };
    if parent == "_rels" {
        return "";
    }
    if let Some(prefix) = parent.strip_suffix("/_rels") {
        return prefix;
    }
    parent
}

fn resolve_opc_target(owner_dir: &str, target: &str) -> Option<String> {
    let raw = target.trim();
    if raw.is_empty() {
        return None;
    }
    let mut parts: Vec<&str> = Vec::new();
    let is_abs = raw.starts_with('/');
    if !is_abs && !owner_dir.is_empty() {
        for seg in owner_dir.split('/') {
            if !seg.is_empty() {
                parts.push(seg);
            }
        }
    }
    for seg in raw.trim_start_matches('/').split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            normal => parts.push(normal),
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

fn count_workbook_sheets(xml: &str) -> Result<usize, ConsorsOfficeError> {
    let mut reader = XmlReader::new(xml);
    let mut count = 0usize;
    while let Some(ev) = reader.next_event()? {
        if let XmlEvent::Start { name, .. } = ev {
            if local_name(name) == "sheet" {
                count += 1;
            }
        }
    }
    Ok(count)
}

fn audit_worksheet_xml(
    part: &str,
    xml: &str,
    limits: &OssPreflightLimits,
    total_cells: &mut usize,
    budget: &mut DecodeBudget,
    loss: &mut SheetFeatureLossReport,
) -> Result<(), ConsorsOfficeError> {
    let mut reader = XmlReader::new(xml);
    let mut cf_count = 0usize;
    let mut sparkline_count = 0usize;
    let mut dv_count = 0usize;

    while let Some(ev) = reader.next_event()? {
        let XmlEvent::Start { name, attrs } = ev else {
            continue;
        };
        match local_name(name) {
            "dimension" => {
                if let Some(dim_ref) = attrs.get("ref") {
                    validate_dimension_ref(part, &dim_ref, limits)?;
                }
            }
            "c" => {
                *total_cells = total_cells.saturating_add(1);
                if *total_cells > limits.max_total_cells {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "워크북 총 셀 수({})가 허용 상한({})을 초과했습니다.",
                        *total_cells, limits.max_total_cells
                    )));
                }
                if let Some(cell_ref) = attrs.get("r") {
                    if let Some((row1, col1)) = parse_a1_1based(&cell_ref) {
                        if row1 > limits.max_rows || col1 > limits.max_cols {
                            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                                "{part} 셀 좌표({cell_ref})가 허용 그리드 상한({}행 x {}열)을 초과했습니다.",
                                limits.max_rows, limits.max_cols
                            )));
                        }
                    }
                }
                budget.charge_cell(0, "XLSX preflight cell")?;
            }
            "conditionalFormatting" => {
                cf_count += 1;
            }
            "sparklineGroup" => {
                sparkline_count += 1;
            }
            "dataValidation" => {
                dv_count += 1;
            }
            _ => {}
        }
    }

    if cf_count > 0 {
        loss.conditional_formatting_count += cf_count;
        loss.unsupported_elements.push(UnsupportedSheetFeature {
            kind: UnsupportedFeatureKind::ConditionalFormatting,
            part_path: part.to_string(),
            count: cf_count,
            detail: format!("{part}에 조건부 서식 블록 {cf_count}건이 있습니다."),
        });
    }
    if sparkline_count > 0 {
        loss.sparklines_count += sparkline_count;
        loss.unsupported_elements.push(UnsupportedSheetFeature {
            kind: UnsupportedFeatureKind::Sparkline,
            part_path: part.to_string(),
            count: sparkline_count,
            detail: format!("{part}에 스파크라인 그룹 {sparkline_count}건이 있습니다."),
        });
    }
    if dv_count > 0 {
        loss.data_validations_count += dv_count;
        loss.unsupported_elements.push(UnsupportedSheetFeature {
            kind: UnsupportedFeatureKind::DataValidation,
            part_path: part.to_string(),
            count: dv_count,
            detail: format!("{part}에 데이터 유효성 검사 규칙 {dv_count}건이 있습니다."),
        });
    }

    Ok(())
}

fn validate_dimension_ref(
    part: &str,
    dim_ref: &str,
    limits: &OssPreflightLimits,
) -> Result<(), ConsorsOfficeError> {
    let trimmed = dim_ref.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    let end_part = trimmed.rsplit(':').next().unwrap_or(trimmed);
    if let Some((row1, col1)) = parse_a1_1based(end_part) {
        if row1 > limits.max_rows || col1 > limits.max_cols {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "{part} 시트 차원('{trimmed}')이 허용 그리드 상한({}행 x {}열)을 초과했습니다.",
                limits.max_rows, limits.max_cols
            )));
        }
    }
    Ok(())
}

/// Parses an A1 reference (such as `"AB123"`) into 1-based `(row, col)`.
pub(crate) fn parse_a1_1based(raw: &str) -> Option<(u32, u32)> {
    let s = raw.trim().trim_start_matches('$');
    let bytes = s.as_bytes();
    let mut i = 0usize;
    let mut col: u32 = 0;
    while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
        let v = u32::from(bytes[i].to_ascii_uppercase() - b'A') + 1;
        col = col.checked_mul(26)?.checked_add(v)?;
        i += 1;
    }
    if col == 0 {
        return None;
    }
    if i < bytes.len() && bytes[i] == b'$' {
        i += 1;
    }
    let row_str = &s[i..];
    if row_str.is_empty() || !row_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let row = row_str.parse::<u32>().ok()?;
    if row == 0 {
        return None;
    }
    Some((row, col))
}

fn finalize_loss_warnings(loss: &mut SheetFeatureLossReport) {
    if loss.charts_count > 0 {
        loss.warnings.push(format!(
            "차트 {}건이 감지되었습니다. OSS 수식 백엔드는 셀 값과 수식만 평가하며 차트는 손실 경고 대상으로 표시됩니다.",
            loss.charts_count
        ));
    }
    if loss.pivot_tables_count > 0 {
        loss.warnings.push(format!(
            "피벗 테이블 {}건이 감지되었습니다. 원본 피벗 구조는 OSS 백엔드에서 재계산되지 않으며 경고로 표시됩니다.",
            loss.pivot_tables_count
        ));
    }
    if loss.drawings_count > 0 {
        loss.warnings.push(format!(
            "드로잉/이미지 파트 {}건이 감지되었습니다. 그리드 내보내기 시 일부 개체가 생략될 수 있습니다.",
            loss.drawings_count
        ));
    }
    if loss.conditional_formatting_count > 0 {
        loss.warnings.push(format!(
            "조건부 서식 블록 {}건이 감지되었습니다. 값/수식은 유지되나 일부 시각 규칙은 OSS 저장 시 재적용이 필요합니다.",
            loss.conditional_formatting_count
        ));
    }
    if loss.sparklines_count > 0 {
        loss.warnings.push(format!(
            "스파크라인 {}건이 감지되었습니다. OSS 백엔드에서 스파크라인 렌더링은 지원되지 않습니다.",
            loss.sparklines_count
        ));
    }
    if loss.data_validations_count > 0 {
        loss.warnings.push(format!(
            "데이터 유효성 검사 {}건이 감지되었습니다. 셀 값과 수식은 보존되나 일부 입력 제약은 별도 적용이 필요합니다.",
            loss.data_validations_count
        ));
    }
    if loss.vba_macros_present {
        loss.warnings.push(
            "VBA 매크로(xl/vbaProject.bin)가 포함되어 있습니다. 보안 정책에 따라 매크로는 실행되지 않습니다."
                .to_string(),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write as _;

    fn minimal_xlsx_entries() -> Vec<(String, Vec<u8>)> {
        vec![
            (
                "[Content_Types].xml".to_string(),
                br#"<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>"#.to_vec(),
            ),
            (
                "xl/workbook.xml".to_string(),
                br#"<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/></sheets></workbook>"#.to_vec(),
            ),
            (
                "xl/worksheets/sheet1.xml".to_string(),
                br#"<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>42</v></c></row></sheetData></worksheet>"#.to_vec(),
            ),
        ]
    }

    #[test]
    fn detect_container_kind_distinguishes_xlsx_xlsm_ods_xls_and_rejects_empty() {
        assert!(matches!(
            detect_container_kind(&[]),
            Err(ConsorsOfficeError::CorruptedContainer(_))
        ));
        assert!(matches!(
            detect_container_kind(b"plain text"),
            Err(ConsorsOfficeError::SignatureMismatch { .. })
        ));

        let xlsx = ZipArchiveCodec::pack(&minimal_xlsx_entries()).expect("pack xlsx");
        assert_eq!(
            detect_container_kind(&xlsx).expect("detect xlsx"),
            SpreadsheetContainerKind::Xlsx
        );

        let mut xlsm_entries = minimal_xlsx_entries();
        xlsm_entries.push(("xl/vbaProject.bin".to_string(), b"macro".to_vec()));
        let xlsm = ZipArchiveCodec::pack(&xlsm_entries).expect("pack xlsm");
        assert_eq!(
            detect_container_kind(&xlsm).expect("detect xlsm"),
            SpreadsheetContainerKind::Xlsm
        );

        let ods = ZipArchiveCodec::pack(&[
            (
                "mimetype".to_string(),
                b"application/vnd.oasis.opendocument.spreadsheet".to_vec(),
            ),
            (
                "content.xml".to_string(),
                br#"<?xml version="1.0"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"/>"#.to_vec(),
            ),
        ])
        .expect("pack ods");
        assert_eq!(
            detect_container_kind(&ods).expect("detect ods"),
            SpreadsheetContainerKind::Ods
        );

        let mut ole2_head = vec![0u8; 16];
        ole2_head[..8].copy_from_slice(&OLE2_MAGIC);
        assert_eq!(
            detect_container_kind(&ole2_head).expect("detect xls"),
            SpreadsheetContainerKind::Xls
        );
    }

    #[test]
    fn preflight_audits_unsupported_ooxml_features_and_rejects_zip_bomb() {
        let mut entries = minimal_xlsx_entries();
        entries.push((
            "xl/charts/chart1.xml".to_string(),
            b"<chartSpace/>".to_vec(),
        ));
        entries.push((
            "xl/pivotTables/pivotTable1.xml".to_string(),
            b"<pivotTableDefinition/>".to_vec(),
        ));
        entries.push(("xl/vbaProject.bin".to_string(), b"vba".to_vec()));
        let rich = ZipArchiveCodec::pack(&entries).expect("pack rich xlsx");
        let summary = preflight_and_audit_xlsx(&rich).expect("preflight rich xlsx");
        assert!(summary.loss_report.has_loss());
        assert_eq!(summary.loss_report.charts_count, 1);
        assert_eq!(summary.loss_report.pivot_tables_count, 1);
        assert!(summary.loss_report.vba_macros_present);
        assert!(summary.loss_report.warnings.len() >= 3);

        // ZIP bomb (>100:1) fails closed before calculation core
        let mut cursor = std::io::Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut cursor);
            let opts = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            writer
                .start_file("xl/worksheets/sheet1.xml", opts)
                .expect("start bomb");
            writer
                .write_all(&vec![b'0'; 512 * 1024])
                .expect("write bomb");
            writer.finish().expect("finish bomb");
        }
        let bomb = cursor.into_inner();
        assert!(
            preflight_and_audit_xlsx(&bomb).is_err(),
            "ZIP bomb must fail preflight"
        );
    }
}
