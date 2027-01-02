use super::*;

#[test]
fn test_swar_csv_parser_large_rows_escaped_quotes_crlf_lf_and_korean_utf8() {
    let mut table = Vec::with_capacity(64);
    for r in 0..64 {
        table.push(vec![
            format!("기획조정실_{r:03}"),
            format!("\"예산집행, 1분기 \"\"승인\"\" ({r})\""),
            format!("{}", (r + 1) * 1250),
            format!("\"다중행 메모 1행\n2행 상세내역 {r}\""),
            "디지털행정혁신과".to_string(),
            String::new(),
        ]);
    }

    let crlf_csv = table
        .iter()
        .map(|row| row.join(","))
        .collect::<Vec<_>>()
        .join("\r\n");
    let lf_csv = crlf_csv.replace("\r\n", "\n");

    let parsed_crlf = CsvCodec::parse(&crlf_csv, ',').unwrap();
    let baseline_crlf = CsvCodec::parse_scalar_baseline(&crlf_csv, ',').unwrap();
    let parsed_lf = CsvCodec::parse(&lf_csv, ',').unwrap();

    assert_eq!(parsed_crlf.len(), 64);
    assert_eq!(parsed_crlf, baseline_crlf);
    assert_eq!(parsed_lf, baseline_crlf);
    assert_eq!(parsed_crlf[0][0], "기획조정실_000");
    assert_eq!(parsed_crlf[0][1], "예산집행, 1분기 \"승인\" (0)");
    assert_eq!(parsed_crlf[0][3], "다중행 메모 1행\n2행 상세내역 0");
    assert_eq!(parsed_crlf[0][5], "");

    assert!(CsvCodec::parse("\"unclosed quote", ',').is_err());
    assert!(CsvCodec::parse("unquoted\"quote,val", ',').is_err());

    let mut visited_borrowed = 0usize;
    let mut visited_owned = 0usize;
    let mut visited_rows = vec![Vec::<String>::new()];
    CsvCodec::visit_fields_swar(&crlf_csv, ',', |r_idx, _c_idx, field| {
        while visited_rows.len() <= r_idx {
            visited_rows.push(Vec::new());
        }
        match &field {
            Cow::Borrowed(_) => visited_borrowed += 1,
            Cow::Owned(_) => visited_owned += 1,
        }
        visited_rows[r_idx].push(field.into_owned());
    })
    .unwrap();
    assert_eq!(visited_rows, parsed_crlf);
    assert_eq!(visited_owned, 64);
    assert_eq!(visited_borrowed, 64 * 5);
    assert_eq!(
        crate::rtf_xml_helpers::unescape_xml_single_pass("A&#0;&#x01;&#xFFFE;&#65;B"),
        "A&#0;&#x01;&#xFFFE;AB"
    );
}

#[test]
fn test_f14_csv_scalar_baseline_enforces_max_cols() {
    let too_many_cols = "a,".repeat(CsvCodec::MAX_COLS + 1);
    assert!(matches!(
        CsvCodec::parse_scalar_baseline(&too_many_cols, ','),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}

#[test]
fn hostile_csv_exceeding_max_grid_cells_fails_closed() {
    let row = format!("{}\n", "a,".repeat(2_000));
    let csv = row.repeat(1_001);
    assert!(matches!(
        CsvCodec::visit_fields_swar(&csv, ',', |_, _, _| {}),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
    assert!(matches!(
        CsvCodec::parse(&csv, ','),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}

#[test]
fn serialize_with_bom_and_one_pass_quoting_round_trip() {
    let long_prefix = format!("{}\"quoted\"{}", "x".repeat(47), "y".repeat(29));
    let rows = vec![
        vec![
            "plain".to_string(),
            "has,comma".to_string(),
            "has\"quote\"twice".to_string(),
            long_prefix,
            "\"\"".to_string(),
            "line1\nline2".to_string(),
            "cr\rinside".to_string(),
        ],
        vec!["가나다".to_string(), "탭\t포함".to_string()],
    ];
    let with_bom = CsvCodec::serialize_with_bom(&rows, ',');
    assert!(with_bom.starts_with(CsvCodec::UTF8_BOM));
    let body = CsvCodec::serialize(&rows, ',');
    assert_eq!(&with_bom[3..], body.as_bytes());
    let bom_str = std::str::from_utf8(&with_bom).unwrap();
    let reparsed = CsvCodec::parse(bom_str, ',').unwrap();
    assert_eq!(reparsed, rows);

    let mut visited = Vec::new();
    CsvCodec::visit_fields_swar(bom_str, ',', |r, c, v| visited.push((r, c, v.into_owned())))
        .unwrap();
    assert_eq!(visited.first().map(|x| x.2.as_str()), Some("plain"));

    // Non-ASCII delimiter single-pass quoting parity.
    let mut visited_non_ascii = Vec::new();
    let non_ascii_ser = CsvCodec::serialize(&rows, '§');
    assert_eq!(CsvCodec::parse(&non_ascii_ser, '§').unwrap(), rows);
    CsvCodec::visit_fields_swar(&format!("\u{FEFF}{non_ascii_ser}"), '§', |r, c, v| {
        visited_non_ascii.push((r, c, v.into_owned()))
    })
    .unwrap();
    assert_eq!(
        visited_non_ascii.first().map(|x| x.2.as_str()),
        Some("plain")
    );
}

#[test]
fn hostile_markdown_table_exceeding_max_grid_cells_fails_closed() {
    let cols = 2_000usize;
    let header = format!("{}|\n{}|\n", "|a".repeat(cols), "|---".repeat(cols));
    let row = format!("{}|\n", "|a".repeat(cols));
    let mut md = header;
    for _ in 0..1_001 {
        md.push_str(&row);
    }
    assert!(matches!(
        CommonMarkCodec::parse(&md),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}

#[test]
fn decode_bytes_detects_utf8_bom_utf8_euckr_cp949_and_profiles_leading_zeros() {
    // 1. UTF-8 BOM with Korean public-sector identifiers (phone, postal, biz-reg, zero-padded ID, general numbers)
    let sample = concat!(
        "기관명,전화번호,우편번호,사업자등록번호,관리코드,예산액,비율\r\n",
        "행정안전부,010-1234-5678,03171,012-34-56789,00042,1250000,0.5\r\n",
        "기획재정부,02-123-4567,01234,001-82-00001,00108,0,0\r\n",
    );
    let mut utf8_bom = CsvCodec::UTF8_BOM.to_vec();
    utf8_bom.extend_from_slice(sample.as_bytes());
    let decoded_bom = CsvCodec::decode_bytes(&utf8_bom, ',').unwrap();
    assert_eq!(decoded_bom.encoding, DetectedTextEncoding::Utf8Bom);
    assert_eq!(decoded_bom.rows.len(), 3);
    assert_eq!(decoded_bom.rows[1][1], "010-1234-5678");
    assert_eq!(decoded_bom.rows[1][2], "03171");
    assert_eq!(decoded_bom.rows[1][3], "012-34-56789");
    assert_eq!(decoded_bom.rows[1][4], "00042");

    assert_eq!(decoded_bom.column_profiles.len(), 7);
    assert_eq!(decoded_bom.column_profiles[0].kind, CsvColumnKind::General);
    assert_eq!(
        decoded_bom.column_profiles[1].kind,
        CsvColumnKind::TextLeadingZero
    );
    assert_eq!(
        decoded_bom.column_profiles[1].reason,
        Some(LeadingZeroColumnReason::PhoneKr)
    );
    assert_eq!(
        decoded_bom.column_profiles[2].kind,
        CsvColumnKind::TextLeadingZero
    );
    assert_eq!(
        decoded_bom.column_profiles[2].reason,
        Some(LeadingZeroColumnReason::PostalCodeKr)
    );
    assert_eq!(
        decoded_bom.column_profiles[3].kind,
        CsvColumnKind::TextLeadingZero
    );
    assert_eq!(
        decoded_bom.column_profiles[3].reason,
        Some(LeadingZeroColumnReason::BusinessRegKr)
    );
    assert_eq!(
        decoded_bom.column_profiles[4].kind,
        CsvColumnKind::TextLeadingZero
    );
    assert_eq!(
        decoded_bom.column_profiles[4].reason,
        Some(LeadingZeroColumnReason::LeadingZeroDigits)
    );
    // Regular integers, bare "0", and decimals "0.5" stay General.
    assert_eq!(decoded_bom.column_profiles[5].kind, CsvColumnKind::General);
    assert_eq!(decoded_bom.column_profiles[6].kind, CsvColumnKind::General);

    // 2. Plain UTF-8 without BOM
    let decoded_utf8 = CsvCodec::decode_bytes(sample.as_bytes(), ',').unwrap();
    assert_eq!(decoded_utf8.encoding, DetectedTextEncoding::Utf8);
    assert_eq!(decoded_utf8.rows, decoded_bom.rows);

    // 3. Standard KS X 1001 EUC-KR bytes ("이름,우편번호\n가나,01234\n")
    let euckr_bytes: &[u8] = &[
        0xC0, 0xCC, 0xB8, 0xA7, b',', 0xBF, 0xEC, 0xC6, 0xED, 0xB9, 0xF8, 0xC8, 0xA3, b'\n', 0xB0,
        0xA1, 0xB3, 0xAA, b',', b'0', b'1', b'2', b'3', b'4', b'\n',
    ];
    let decoded_euckr = CsvCodec::decode_bytes(euckr_bytes, ',').unwrap();
    assert_eq!(decoded_euckr.encoding, DetectedTextEncoding::EucKr);
    assert_eq!(decoded_euckr.rows[0], vec!["이름", "우편번호"]);
    assert_eq!(decoded_euckr.rows[1], vec!["가나", "01234"]);
    assert_eq!(
        decoded_euckr.column_profiles[1].kind,
        CsvColumnKind::TextLeadingZero
    );

    // 4. Extended CP949/UHC bytes (0x81 0x41 = '갂', outside KS X 1001 0xA1..=0xFE)
    let cp949_bytes: &[u8] = &[
        0x81, 0x41, b',', b'0', b'1', b'0', b'-', b'1', b'2', b'3', b'4', b'-', b'5', b'6', b'7',
        b'8', b'\n',
    ];
    let decoded_cp949 = CsvCodec::decode_bytes(cp949_bytes, ',').unwrap();
    assert_eq!(decoded_cp949.encoding, DetectedTextEncoding::Cp949);
    assert_eq!(decoded_cp949.rows[0], vec!["갂", "010-1234-5678"]);
    assert_eq!(
        decoded_cp949.column_profiles[1].kind,
        CsvColumnKind::TextLeadingZero
    );
    assert_eq!(
        decoded_cp949.column_profiles[1].reason,
        Some(LeadingZeroColumnReason::PhoneKr)
    );
}

#[test]
fn decode_bytes_rejects_malicious_truncated_and_nul_sequences_fail_closed() {
    // Truncated CP949 lead byte at EOF
    assert!(matches!(
        CsvCodec::decode_bytes(&[b'a', b',', 0xB0], ','),
        Err(ConsorsOfficeError::InvalidUtf8(_))
    ));
    // Unassigned CP949 pair (0xC9 0xA1)
    assert!(matches!(
        CsvCodec::decode_bytes(&[0xB0, 0xA1, b',', 0xC9, 0xA1], ','),
        Err(ConsorsOfficeError::InvalidUtf8(_))
    ));
    // UTF-8 BOM followed by CP949 bytes must NOT silently reinterpret as CP949
    assert!(matches!(
        CsvCodec::decode_bytes(&[0xEF, 0xBB, 0xBF, 0xB0, 0xA1], ','),
        Err(ConsorsOfficeError::InvalidUtf8(_))
    ));
    // Embedded NUL byte in valid UTF-8 CSV
    assert!(matches!(
        CsvCodec::decode_bytes(b"col1,col2\nval1,val\x002\n", ','),
        Err(ConsorsOfficeError::InvalidUtf8(_))
    ));
    // Odd-length UTF-16LE BOM and lone surrogate UTF-16BE BOM
    assert!(matches!(
        CsvCodec::decode_bytes(&[0xFF, 0xFE, 0x41], ','),
        Err(ConsorsOfficeError::InvalidUtf8(_))
    ));
    assert!(matches!(
        CsvCodec::decode_bytes(&[0xFE, 0xFF, 0xD8, 0x3D, 0x00, 0x41], ','),
        Err(ConsorsOfficeError::InvalidUtf8(_))
    ));
    // Invalid standalone lead bytes 0x80 / 0xFF
    assert!(matches!(
        CsvCodec::decode_bytes(&[0x80, 0x41], ','),
        Err(ConsorsOfficeError::InvalidUtf8(_))
    ));
    assert!(matches!(
        CsvCodec::decode_bytes(&[0xFF, 0xA1], ','),
        Err(ConsorsOfficeError::InvalidUtf8(_))
    ));
    // Malformed unclosed quote in CP949 CSV
    assert!(matches!(
        CsvCodec::decode_bytes(&[b'"', 0xB0, 0xA1, b',', b'1'], ','),
        Err(ConsorsOfficeError::CorruptedContainer(_))
    ));
}
