use consorsoffice_formats::{
    pack_dotx_rich, ConsorsOfficeError, DecodedContent, DocumentFormat, RichBlock, RichDocument,
    RichFormControl, RichParagraph, RichRun, UniversalFormatConverter, ZipArchiveCodec,
    ZipSecurityPolicy, MAX_FORM_CONTROLS_PER_DOC, MAX_FORM_DROPDOWN_OPTIONS, MAX_FORM_FIELD_BYTES,
};

#[test]
fn dotx_template_writes_template_content_type_and_decodes_cleanly() {
    let doc = RichDocument {
        title: "보고서 서식".to_string(),
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            heading_level: 1,
            runs: vec![RichRun {
                text: "업무 보고서".to_string(),
                bold: true,
                ..RichRun::default()
            }],
            ..RichParagraph::default()
        }))],
        ..RichDocument::default()
    };
    let dotx = pack_dotx_rich(&doc).expect("pack dotx");
    let entries = ZipArchiveCodec::unpack(&dotx, &ZipSecurityPolicy::default()).expect("unpack");
    let ct = entries
        .iter()
        .find(|e| e.path == "[Content_Types].xml")
        .expect("content types");
    let ct_xml = String::from_utf8_lossy(&ct.data);
    assert!(
        ct_xml.contains("wordprocessingml.template.main+xml"),
        "expected template main content type: {ct_xml}"
    );
    assert!(!ct_xml.contains("wordprocessingml.document.main+xml"));

    let decoded = UniversalFormatConverter::decode_rich(&dotx, Some("report.dotx")).expect("read");
    assert_eq!(decoded.format, DocumentFormat::Docx);
    let DecodedContent::Document(out) = decoded.content else {
        panic!("expected document");
    };
    assert_eq!(out.blocks.len(), 1);
}

#[test]
fn docx_form_controls_checkbox_dropdown_and_text_roundtrip() {
    let controls = [
        RichFormControl::CheckBox {
            name: "AgreeCheck".to_string(),
            checked: true,
            label: "개인정보 동의".to_string(),
        },
        RichFormControl::DropDown {
            name: "StatusList".to_string(),
            options: vec!["승인".to_string(), "보류".to_string(), "반려".to_string()],
            selected: 1,
        },
        RichFormControl::TextInput {
            name: "ApplicantName".to_string(),
            value: "홍길동".to_string(),
            default_text: "성명".to_string(),
        },
    ];
    let doc = RichDocument {
        title: "양식 문서".to_string(),
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            runs: controls
                .iter()
                .map(|c| RichRun {
                    text: c.display_text(),
                    form_control: Some(Box::new(c.clone())),
                    ..RichRun::default()
                })
                .collect(),
            ..RichParagraph::default()
        }))],
        ..RichDocument::default()
    };
    let docx = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None)
        .expect("encode docx");
    let decoded = UniversalFormatConverter::decode_rich(&docx, Some("form.docx")).expect("decode");
    let DecodedContent::Document(out) = decoded.content else {
        panic!("expected document");
    };
    let RichBlock::Paragraph(p) = &out.blocks[0] else {
        panic!("expected paragraph");
    };
    let back: Vec<&RichFormControl> = p
        .runs
        .iter()
        .filter_map(|r| r.form_control.as_deref())
        .collect();
    assert_eq!(back.len(), 3);
    assert_eq!(back[0], &controls[0]);
    assert_eq!(back[1], &controls[1]);
    assert_eq!(back[2], &controls[2]);
}

#[test]
fn hostile_form_control_bounds_fail_closed() {
    let over_opts = RichFormControl::DropDown {
        name: "BigList".to_string(),
        options: (0..=MAX_FORM_DROPDOWN_OPTIONS)
            .map(|i| format!("항목{i}"))
            .collect(),
        selected: 0,
    };
    assert!(over_opts.checked().is_none());

    let bad_name = RichFormControl::CheckBox {
        name: "bad\0name".to_string(),
        checked: false,
        label: "ok".to_string(),
    };
    assert!(bad_name.checked().is_none());

    let bad_label = RichFormControl::CheckBox {
        name: "Agree".to_string(),
        checked: false,
        label: "동의\n".to_string(),
    };
    assert!(bad_label.checked().is_none());

    let bad_option = RichFormControl::DropDown {
        name: "State".to_string(),
        options: vec!["승인".to_string(), "보\u{0000}류".to_string()],
        selected: 0,
    };
    assert!(bad_option.checked().is_none());

    let bad_value = RichFormControl::TextInput {
        name: "Name".to_string(),
        value: "홍길동\u{0000}".to_string(),
        default_text: String::new(),
    };
    assert!(bad_value.checked().is_none());

    let bad_default = RichFormControl::TextInput {
        name: "Name".to_string(),
        value: String::new(),
        default_text: "성명\u{0007}".to_string(),
    };
    assert!(bad_default.checked().is_none());
}

fn document_with_controls(controls: Vec<RichFormControl>) -> RichDocument {
    RichDocument {
        title: "양식 계약".to_string(),
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            runs: controls
                .into_iter()
                .map(|ctrl| RichRun {
                    text: ctrl.display_text(),
                    form_control: Some(Box::new(ctrl)),
                    ..RichRun::default()
                })
                .collect(),
            ..RichParagraph::default()
        }))],
        ..RichDocument::default()
    }
}

fn rewrite_docx_document_xml(
    docx: &[u8],
    edit: impl Fn(&str) -> String,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut entries = ZipArchiveCodec::unpack(docx, &ZipSecurityPolicy::default())?;
    for entry in &mut entries {
        if entry.path == "word/document.xml" {
            let xml = String::from_utf8_lossy(&entry.data);
            entry.data = edit(&xml).into_bytes();
        }
    }
    ZipArchiveCodec::pack_compressed(&entries)
}

#[test]
fn hostile_form_control_values_and_write_bounds_fail_closed() {
    assert!(!RichFormControl::DropDown {
        name: "Dup".to_string(),
        options: vec!["A".to_string(), "A".to_string()],
        selected: 0,
    }
    .is_valid());
    assert!(!RichFormControl::DropDown {
        name: "Empty".to_string(),
        options: vec!["".to_string()],
        selected: 0,
    }
    .is_valid());
    assert!(!RichFormControl::DropDown {
        name: "Range".to_string(),
        options: vec!["A".to_string(), "B".to_string()],
        selected: 2,
    }
    .is_valid());

    let overlong = "a".repeat(MAX_FORM_FIELD_BYTES + 1);
    for ctrl in [
        RichFormControl::CheckBox {
            name: "ok".to_string(),
            checked: false,
            label: "bad\u{0007}".to_string(),
        },
        RichFormControl::CheckBox {
            name: "ok".to_string(),
            checked: false,
            label: overlong.clone(),
        },
        RichFormControl::TextInput {
            name: "ok".to_string(),
            value: "bad\nvalue".to_string(),
            default_text: String::new(),
        },
        RichFormControl::DropDown {
            name: "ok".to_string(),
            options: vec!["ok".to_string(), "bad\u{0001}".to_string()],
            selected: 0,
        },
    ] {
        assert!(!ctrl.is_valid(), "control must fail closed: {ctrl:?}");
    }

    let bad_selected = document_with_controls(vec![RichFormControl::DropDown {
        name: "Pick".to_string(),
        options: vec!["A".to_string(), "B".to_string()],
        selected: 2,
    }]);
    assert!(
        UniversalFormatConverter::encode_rich(&bad_selected, DocumentFormat::Docx, None).is_err()
    );

    let mut many = Vec::with_capacity(MAX_FORM_CONTROLS_PER_DOC + 1);
    for i in 0..=MAX_FORM_CONTROLS_PER_DOC {
        many.push(RichFormControl::CheckBox {
            name: format!("Check{i}"),
            checked: false,
            label: String::new(),
        });
    }
    let too_many = document_with_controls(many);
    assert!(matches!(
        UniversalFormatConverter::encode_rich(&too_many, DocumentFormat::Docx, None),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}

#[test]
fn text_default_and_label_whitespace_survive_roundtrip() {
    let controls = vec![
        RichFormControl::TextInput {
            name: "Name".to_string(),
            value: String::new(),
            default_text: "성명".to_string(),
        },
        RichFormControl::CheckBox {
            name: "Agree".to_string(),
            checked: false,
            label: "  앞 공백".to_string(),
        },
    ];
    let doc = document_with_controls(controls.clone());
    let docx = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None)
        .expect("encode docx");
    let decoded = UniversalFormatConverter::decode_rich(&docx, Some("form.docx")).expect("decode");
    let DecodedContent::Document(out) = decoded.content else {
        panic!("expected document");
    };
    let RichBlock::Paragraph(p) = &out.blocks[0] else {
        panic!("expected paragraph");
    };
    let back: Vec<RichFormControl> = p
        .runs
        .iter()
        .filter_map(|r| r.form_control.as_deref().cloned())
        .collect();
    assert_eq!(back, controls);
}

#[test]
fn hostile_docx_form_control_xml_fails_closed() {
    let dropdown = document_with_controls(vec![RichFormControl::DropDown {
        name: "Pick".to_string(),
        options: vec!["A".to_string(), "B".to_string()],
        selected: 1,
    }]);
    let docx = UniversalFormatConverter::encode_rich(&dropdown, DocumentFormat::Docx, None)
        .expect("encode dropdown");
    type HostileXmlCase = (&'static str, fn(&str) -> String);
    let cases: [HostileXmlCase; 9] = [
        ("range", |xml| {
            xml.replace("<w:result w:val=\"1\"/>", "<w:result w:val=\"9\"/>")
        }),
        ("negative", |xml| {
            xml.replace("<w:result w:val=\"1\"/>", "<w:result w:val=\"-1\"/>")
        }),
        ("fraction", |xml| {
            xml.replace("<w:result w:val=\"1\"/>", "<w:result w:val=\"1.5\"/>")
        }),
        ("missing-result-val", |xml| {
            xml.replace("<w:result w:val=\"1\"/>", "<w:result/>")
        }),
        ("exponent", |xml| {
            xml.replace("<w:result w:val=\"1\"/>", "<w:result w:val=\"1e0\"/>")
        }),
        ("duplicate-option", |xml| {
            xml.replace(
                "<w:listEntry w:val=\"A\"/>",
                "<w:listEntry w:val=\"A\"/><w:listEntry w:val=\"A\"/>",
            )
        }),
        ("missing-option-val", |xml| {
            xml.replace("<w:listEntry w:val=\"B\"/>", "<w:listEntry/>")
        }),
        ("missing-kind", |xml| {
            xml.replace("<w:ddList>", "<w:x>")
                .replace("</w:ddList>", "</w:x>")
        }),
        ("conflicting-kind", |xml| {
            xml.replace("<w:ddList>", "<w:textInput><w:ddList>")
                .replace("</w:ddList>", "</w:ddList></w:textInput>")
        }),
    ];
    for (label, hostile) in cases {
        let broken = rewrite_docx_document_xml(&docx, hostile).expect("rewrite");
        assert!(
            UniversalFormatConverter::decode_rich(&broken, Some("form.docx")).is_err(),
            "malformed form control DOCX ({label}) must fail closed"
        );
    }

    let checkbox = document_with_controls(vec![RichFormControl::CheckBox {
        name: "Agree".to_string(),
        checked: true,
        label: "ok".to_string(),
    }]);
    let docx = UniversalFormatConverter::encode_rich(&checkbox, DocumentFormat::Docx, None)
        .expect("encode checkbox");
    let broken = rewrite_docx_document_xml(&docx, |xml| {
        xml.replace("<w:checked w:val=\"1\"/>", "<w:checked w:val=\"bogus\"/>")
    })
    .expect("rewrite checkbox");
    assert!(UniversalFormatConverter::decode_rich(&broken, Some("form.docx")).is_err());
}
