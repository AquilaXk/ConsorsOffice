//! PD-1195: nested chart enumeration/editing, chart kind changes, and protected/distribution
//! chart export round trips.

use consorsoffice_formats::hwp_engine::model::{
    ApplyPageTarget, ChartKind, ChartObject, ChartSeries, Document, FootnoteObject, HeaderFooter,
    InlineControl, Paragraph, Run, Table, TextBoxObject, TextWrapMode,
};
use consorsoffice_formats::hwp_engine::HwpUnit;
use consorsoffice_formats::hwp_engine::{
    HwpDistributionOptions, HwpEditorSession, HwpSecurityLevel, HWP5_LICENSE_COPY_PROTECT,
    HWP5_LICENSE_PRINT_PROTECT,
};
use consorsoffice_formats::{
    Ole2ContainerCodec, Ole2SecurityGuard, ZipArchiveCodec, ZipSecurityPolicy,
};
use serde_json::{json, Value};

fn chart(
    title: &str,
    kind: ChartKind,
    categories: &[&str],
    series: &[(&str, &[f64])],
) -> ChartObject {
    ChartObject {
        title: title.to_string(),
        kind,
        categories: categories.iter().map(|c| (*c).to_string()).collect(),
        series: series
            .iter()
            .map(|(name, values)| ChartSeries {
                name: (*name).to_string(),
                values: values.to_vec(),
                color: None,
            })
            .collect(),
        width: HwpUnit::from_mm(90.0),
        height: HwpUnit::from_mm(55.0),
    }
}

fn chart_paragraph(chart: ChartObject) -> Paragraph {
    let mut paragraph = Paragraph::default();
    paragraph
        .runs
        .push(Run::control(0, InlineControl::Chart(Box::new(chart))));
    paragraph
}

fn table_with_chart(chart: ChartObject) -> Table {
    let mut table = Table::new_grid(7, 1, 1, HwpUnit::from_mm(80.0));
    let cell = table.cell_mut(0, 0).expect("cell");
    cell.paragraphs = vec![chart_paragraph(chart)];
    table
}

fn textbox_with_chart(chart: ChartObject) -> TextBoxObject {
    TextBoxObject {
        width: HwpUnit::from_mm(70.0),
        height: HwpUnit::from_mm(45.0),
        border_fill_id: 1,
        treat_as_char: false,
        wrap_mode: TextWrapMode::Square,
        paragraphs: vec![chart_paragraph(chart)],
    }
}

fn footnote_with_chart(chart: ChartObject) -> FootnoteObject {
    FootnoteObject {
        number: 1,
        is_endnote: false,
        paragraphs: vec![chart_paragraph(chart)],
    }
}

/// Builds headers → footers → body paragraph (body chart, cell chart, textbox chart, note chart).
fn nested_chart_session() -> HwpEditorSession {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let section = &mut doc.sections[0];
        section.headers.push(HeaderFooter {
            is_footer: false,
            target: ApplyPageTarget::Both,
            paragraphs: vec![chart_paragraph(chart(
                "머리말 차트",
                ChartKind::Bar,
                &["H1", "H2"],
                &[("머리말 계열", &[11.0, 12.0])],
            ))],
        });
        section.footers.push(HeaderFooter {
            is_footer: true,
            target: ApplyPageTarget::Both,
            paragraphs: vec![chart_paragraph(chart(
                "꼬리말 차트",
                ChartKind::Column,
                &["F1", "F2"],
                &[("꼬리말 계열", &[21.0, 22.0])],
            ))],
        });
        let body = &mut section.paragraphs[0];
        body.runs.push(Run::control(
            0,
            InlineControl::Chart(Box::new(chart(
                "본문 차트",
                ChartKind::Line,
                &["B1", "B2"],
                &[("본문 계열", &[31.0, 32.0])],
            ))),
        ));
        body.runs.push(Run::control(
            0,
            InlineControl::Table(Box::new(table_with_chart(chart(
                "셀 차트",
                ChartKind::Pie,
                &["C1", "C2"],
                &[("셀 계열", &[41.0, 42.0])],
            )))),
        ));
        body.runs.push(Run::control(
            0,
            InlineControl::TextBox(Box::new(textbox_with_chart(chart(
                "글상자 차트",
                ChartKind::Column,
                &["T1", "T2"],
                &[("글상자 계열", &[51.0, 52.0])],
            )))),
        ));
        body.runs.push(Run::control(
            0,
            InlineControl::Footnote(Box::new(footnote_with_chart(chart(
                "각주 차트",
                ChartKind::Bar,
                &["N1", "N2"],
                &[("각주 계열", &[61.0, 62.0])],
            )))),
        ));
    }
    session.editor_mut().core_mut().invalidate_caches();
    session
}

fn all_charts(doc: &Document) -> Vec<ChartObject> {
    fn walk(paragraph: &Paragraph, out: &mut Vec<ChartObject>) {
        for run in &paragraph.runs {
            let Some(control) = &run.control else {
                continue;
            };
            match control {
                InlineControl::Chart(chart) => out.push((**chart).clone()),
                InlineControl::Table(table) => {
                    for row in &table.rows {
                        for cell in &row.cells {
                            for paragraph in &cell.paragraphs {
                                walk(paragraph, out);
                            }
                        }
                    }
                }
                InlineControl::TextBox(text_box) => {
                    for paragraph in &text_box.paragraphs {
                        walk(paragraph, out);
                    }
                }
                InlineControl::Shape(shape) => {
                    for paragraph in &shape.paragraphs {
                        walk(paragraph, out);
                    }
                }
                InlineControl::Footnote(note) => {
                    for paragraph in &note.paragraphs {
                        walk(paragraph, out);
                    }
                }
                _ => {}
            }
        }
    }
    let mut out = Vec::new();
    for section in &doc.sections {
        for header in &section.headers {
            for paragraph in &header.paragraphs {
                walk(paragraph, &mut out);
            }
        }
        for footer in &section.footers {
            for paragraph in &footer.paragraphs {
                walk(paragraph, &mut out);
            }
        }
        for paragraph in &section.paragraphs {
            walk(paragraph, &mut out);
        }
    }
    out
}

fn list_of(session: &HwpEditorSession) -> Value {
    serde_json::from_str(&session.list_charts_json()).expect("list json")
}

fn data_of(session: &HwpEditorSession, index: usize) -> Value {
    serde_json::from_str(&session.get_chart_data_json(index)).expect("chart data json")
}

fn edit(session: &mut HwpEditorSession, index: usize, edits: &Value) -> Value {
    let raw = session
        .set_chart_data_json(index, &edits.to_string())
        .expect("set chart data");
    serde_json::from_str(&raw).expect("set result json")
}

fn file_header_flags(bytes: &[u8]) -> (u32, u32, u32, Vec<u8>) {
    let streams = Ole2ContainerCodec::unpack(bytes).expect("ole2 streams");
    let header = streams
        .iter()
        .find(|stream| stream.name.eq_ignore_ascii_case("FileHeader"))
        .expect("FileHeader");
    let flags = u32::from_le_bytes([
        header.data[36],
        header.data[37],
        header.data[38],
        header.data[39],
    ]);
    let license = u32::from_le_bytes([
        header.data[40],
        header.data[41],
        header.data[42],
        header.data[43],
    ]);
    let version = u32::from_le_bytes([
        header.data[44],
        header.data[45],
        header.data[46],
        header.data[47],
    ]);
    (flags, license, version, header.data.clone())
}

#[test]
fn nested_container_charts_are_listed_edited_and_roundtrip_hwpx_and_hwp() {
    let mut session = nested_chart_session();
    let refs = list_of(&session)["charts"].clone();
    assert_eq!(
        refs,
        json!([
            {
                "index": 0,
                "section": 0,
                "paragraph": 4294967295u64,
                "control": 0,
                "container": [{ "kind": "header", "control": 0, "paragraph": 0 }]
            },
            {
                "index": 1,
                "section": 0,
                "paragraph": 4294967295u64,
                "control": 0,
                "container": [{ "kind": "footer", "control": 0, "paragraph": 0 }]
            },
            { "index": 2, "section": 0, "paragraph": 0, "control": 0 },
            {
                "index": 3,
                "section": 0,
                "paragraph": 0,
                "control": 0,
                "container": [{ "kind": "tableCell", "control": 0, "paragraph": 0, "cell": 0 }]
            },
            {
                "index": 4,
                "section": 0,
                "paragraph": 0,
                "control": 0,
                "container": [{ "kind": "textbox", "control": 0, "paragraph": 0 }]
            },
            {
                "index": 5,
                "section": 0,
                "paragraph": 0,
                "control": 0,
                "container": [{ "kind": "footnote", "control": 0, "paragraph": 0 }]
            }
        ])
    );
    for index in 0..6 {
        assert_eq!(data_of(&session, index)["ok"], true, "chart {index}");
    }
    assert_eq!(data_of(&session, 0)["labels"], json!(["H1", "H2"]));
    assert_eq!(data_of(&session, 3)["labels"], json!(["C1", "C2"]));
    assert_eq!(data_of(&session, 4)["labels"], json!(["T1", "T2"]));
    assert_eq!(data_of(&session, 5)["labels"], json!(["N1", "N2"]));

    // Edit the table-cell chart data and the text-box chart kind.
    let cell_edit = edit(
        &mut session,
        3,
        &json!({
            "labels": ["C1", "C2", "C3"],
            "series": [{ "name": "셀 계열", "values": ["41", "42", "43"] }],
            "structure": true,
        }),
    );
    assert_eq!(cell_edit["ok"], true, "{cell_edit}");
    let kind_edit = edit(
        &mut session,
        4,
        &json!({
            "kind": "pie",
            "series": [{ "values": ["51", "52"] }],
        }),
    );
    assert_eq!(kind_edit["ok"], true, "{kind_edit}");
    assert_eq!(kind_edit["kind"], "pie");
    assert_eq!(data_of(&session, 4)["kind"], "pie");
    assert_eq!(data_of(&session, 4)["plot"], "pie");

    let hwpx = session.export_hwpx().expect("export hwpx");
    let hwp5 = session.export_hwp().expect("export hwp");
    for (label, bytes) in [("hwpx", hwpx), ("hwp5", hwp5)] {
        let reopened = HwpEditorSession::open_bytes(&bytes, None, None)
            .unwrap_or_else(|err| panic!("{label} reopen failed: {err}"));
        let round_refs = list_of(&reopened)["charts"].clone();
        assert_eq!(
            round_refs.as_array().map(Vec::len),
            Some(6),
            "{label} refs: {round_refs}"
        );
        let kinds: Vec<String> = round_refs
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| {
                entry["container"]
                    .as_array()
                    .and_then(|c| c.first())
                    .and_then(|step| step["kind"].as_str())
                    .unwrap_or("body")
                    .to_string()
            })
            .collect();
        assert_eq!(
            kinds,
            vec![
                "header",
                "footer",
                "body",
                "tableCell",
                "textbox",
                "footnote"
            ],
            "{label} container order"
        );
        let charts = all_charts(reopened.editor().document());
        let titles: Vec<&str> = charts.iter().map(|chart| chart.title.as_str()).collect();
        assert_eq!(
            titles,
            vec![
                "머리말 차트",
                "꼬리말 차트",
                "본문 차트",
                "셀 차트",
                "글상자 차트",
                "각주 차트"
            ],
            "{label} titles"
        );
        let round_cell = data_of(&reopened, 3);
        assert_eq!(
            round_cell["labels"],
            json!(["C1", "C2", "C3"]),
            "{label} cell labels"
        );
        assert_eq!(
            round_cell["series"],
            json!([{ "name": "셀 계열", "values": ["41", "42", "43"] }]),
            "{label} cell series"
        );
        let round_tb = data_of(&reopened, 4);
        assert_eq!(round_tb["kind"], "pie", "{label} textbox kind");
        assert_eq!(round_tb["plot"], "pie", "{label} textbox plot");
        assert_eq!(
            round_tb["labels"],
            json!(["T1", "T2"]),
            "{label} textbox labels"
        );
        assert_eq!(charts[4].kind, ChartKind::Pie, "{label} model kind");
        assert_eq!(
            data_of(&reopened, 0)["labels"],
            json!(["H1", "H2"]),
            "{label} header data"
        );
        assert_eq!(
            data_of(&reopened, 5)["labels"],
            json!(["N1", "N2"]),
            "{label} note data"
        );
    }
}

#[test]
fn chart_kind_change_updates_session_preview_and_reopen() {
    let mut session = HwpEditorSession::create_blank(None);
    session
        .insert_chart_json(
            &json!({
                "section": 0,
                "paragraph": 0,
                "title": "종류 변경",
                "kind": "column",
                "categories": ["1분기", "2분기"],
                "series": [{ "name": "매출", "values": [10.0, 20.0] }],
                "widthMm": 100,
                "heightMm": 60
            })
            .to_string(),
        )
        .expect("insert chart");
    let before_svg = session
        .editor()
        .render_page_svg(0, false)
        .expect("render before");
    let dry = edit(
        &mut session,
        0,
        &json!({
            "dryRun": true,
            "kind": "pie",
            "series": [{ "values": ["10", "20"] }]
        }),
    );
    assert_eq!(dry["ok"], true, "{dry}");
    assert_eq!(dry["kind"], "pie");
    assert_eq!(data_of(&session, 0)["kind"], "column", "dryRun keeps kind");

    let applied = edit(
        &mut session,
        0,
        &json!({
            "kind": "pie",
            "labels": ["가", "나"],
            "series": [{ "name": "매출", "values": ["10", "20"] }],
            "structure": true
        }),
    );
    assert_eq!(applied["ok"], true, "{applied}");
    assert_eq!(applied["kind"], "pie");
    assert_eq!(data_of(&session, 0)["kind"], "pie");
    assert_eq!(data_of(&session, 0)["plot"], "pie");
    assert_eq!(data_of(&session, 0)["labels"], json!(["가", "나"]));
    let after_svg = session
        .editor()
        .render_page_svg(0, false)
        .expect("render after");
    assert_ne!(
        before_svg, after_svg,
        "session preview reflects the new kind"
    );

    for bytes in [
        session.export_hwpx().unwrap(),
        session.export_hwp().unwrap(),
    ] {
        let reopened = HwpEditorSession::open_bytes(&bytes, None, None).expect("reopen");
        let chart = all_charts(reopened.editor().document())
            .into_iter()
            .next()
            .expect("reopened chart");
        assert_eq!(chart.kind, ChartKind::Pie);
        assert_eq!(chart.title, "종류 변경");
        assert_eq!(chart.categories, vec!["가", "나"]);
        assert_eq!(chart.series[0].values, vec![10.0, 20.0]);
        assert_eq!(data_of(&reopened, 0)["kind"], "pie");
    }
}

#[test]
fn protected_exports_keep_chart_data_and_password_protection() {
    let password = "chart-pass-2027";
    let mut session = HwpEditorSession::create_blank(Some("protected-chart.hwp".to_string()));
    session
        .insert_chart_json(
            &json!({
                "section": 0,
                "paragraph": 0,
                "title": "보호 차트",
                "kind": "line",
                "categories": ["1분기", "2분기"],
                "series": [{ "name": "매출", "values": [10.0, 20.0] }],
                "widthMm": 100,
                "heightMm": 60
            })
            .to_string(),
        )
        .expect("insert chart");
    let edited = edit(
        &mut session,
        0,
        &json!({
            "kind": "bar",
            "labels": ["상반기", "하반기"],
            "series": [{ "name": "매출액", "values": ["15", "25"] }],
            "structure": true
        }),
    );
    assert_eq!(edited["ok"], true, "{edited}");
    session
        .set_save_password(password, None, Some(HwpSecurityLevel::High))
        .expect("set save password");

    for (label, bytes, is_hwpx) in [
        (
            "hwp",
            session
                .export_hwp_protected(None)
                .expect("export protected hwp"),
            false,
        ),
        (
            "hwpx",
            session
                .export_hwpx_protected(None)
                .expect("export protected hwpx"),
            true,
        ),
    ] {
        assert!(
            HwpEditorSession::open_bytes(&bytes, None, None).is_err(),
            "{label} opens only with a password"
        );
        assert!(
            HwpEditorSession::open_bytes(&bytes, Some("wrong-password"), None).is_err(),
            "{label} rejects a wrong password"
        );
        let report = session
            .verify_protected_bytes(&bytes)
            .expect("verify protected");
        assert!(report.is_password_protected, "{label} protected report");
        if is_hwpx {
            let policy = ZipSecurityPolicy {
                max_compression_ratio: f64::INFINITY,
                ..ZipSecurityPolicy::default()
            };
            let entries = ZipArchiveCodec::unpack(&bytes, &policy).expect("hwpx entries");
            let manifest = entries
                .iter()
                .find(|entry| entry.path == "META-INF/manifest.xml")
                .expect("manifest");
            let manifest_text = String::from_utf8_lossy(&manifest.data);
            assert!(
                manifest_text.contains("encryption-data"),
                "manifest declares encryption"
            );
            assert!(
                manifest_text.contains("aes256-cbc"),
                "high security uses AES-256"
            );
            assert!(entries.iter().any(|entry| entry.path == "Chart/chart1.xml"));
        } else {
            let (flags, _license, version, header) = file_header_flags(&bytes);
            assert_ne!(
                flags & Ole2SecurityGuard::HWP5_FLAG_ENCRYPTED,
                0,
                "{label} encrypted flag"
            );
            assert_eq!(version, 4, "{label} EncryptVersion");
            let key_bits = u32::from_le_bytes([header[52], header[53], header[54], header[55]]);
            assert_eq!(key_bits, 256, "{label} key bits");
        }
        let reopened = HwpEditorSession::open_bytes(&bytes, Some(password), None)
            .unwrap_or_else(|err| panic!("{label} reopen failed: {err}"));
        assert!(
            reopened.save_protection().is_password_protected,
            "{label} stays protected"
        );
        let data = data_of(&reopened, 0);
        assert_eq!(data["ok"], true, "{label}: {data}");
        assert_eq!(data["kind"], "bar", "{label} kind");
        assert_eq!(data["plot"], "bar", "{label} plot");
        assert_eq!(
            data["labels"],
            json!(["상반기", "하반기"]),
            "{label} labels"
        );
        assert_eq!(
            data["series"],
            json!([{ "name": "매출액", "values": ["15", "25"] }]),
            "{label} series"
        );
        let chart = all_charts(reopened.editor().document())
            .into_iter()
            .next()
            .expect("reopened chart");
        assert_eq!(chart.title, "보호 차트", "{label} title");
        assert_eq!(chart.kind, ChartKind::Bar, "{label} model kind");
    }
}

#[test]
fn distribution_export_keeps_chart_data_and_protection_flags() {
    let mut session = HwpEditorSession::create_blank(Some("distributed-chart.hwp".to_string()));
    session
        .insert_chart_json(
            &json!({
                "section": 0,
                "paragraph": 0,
                "title": "배포 차트",
                "kind": "column",
                "categories": ["A", "B"],
                "series": [{ "name": "값", "values": [1.0, 2.0] }],
                "widthMm": 100,
                "heightMm": 60
            })
            .to_string(),
        )
        .expect("insert chart");
    let edited = edit(
        &mut session,
        0,
        &json!({
            "kind": "pie",
            "labels": ["가", "나", "다"],
            "series": [{ "name": "항목", "values": ["3", "4", "5"] }],
            "structure": true
        }),
    );
    assert_eq!(edited["ok"], true, "{edited}");
    let bytes = session
        .export_hwp_distribution_with_options(HwpDistributionOptions {
            print_protect: true,
            copy_protect: true,
        })
        .expect("export distribution");
    let (flags, license, _version, _header) = file_header_flags(&bytes);
    assert_ne!(
        flags & Ole2SecurityGuard::HWP5_FLAG_DISTRIBUTION,
        0,
        "distribution flag"
    );
    assert_ne!(
        license & HWP5_LICENSE_PRINT_PROTECT,
        0,
        "print protect flag"
    );
    assert_ne!(license & HWP5_LICENSE_COPY_PROTECT, 0, "copy protect flag");
    let reopened = HwpEditorSession::open_bytes(&bytes, None, None).expect("reopen distribution");
    assert!(
        reopened.editor().is_distribution(),
        "reopened document is distribution"
    );
    let data = data_of(&reopened, 0);
    assert_eq!(data["ok"], true, "{data}");
    assert_eq!(data["kind"], "pie");
    assert_eq!(data["plot"], "pie");
    assert_eq!(data["labels"], json!(["가", "나", "다"]));
    assert_eq!(
        data["series"],
        json!([{ "name": "항목", "values": ["3", "4", "5"] }])
    );
    let chart = all_charts(reopened.editor().document())
        .into_iter()
        .next()
        .expect("reopened chart");
    assert_eq!(chart.title, "배포 차트");
    assert_eq!(chart.kind, ChartKind::Pie);
}

#[test]
fn inserted_chart_surfaces_in_control_layout_and_delta_cache() {
    let mut session = HwpEditorSession::create_blank(None);
    session
        .insert_chart_json(
            &json!({
                "section": 0,
                "paragraph": 0,
                "title": "레이아웃 차트",
                "kind": "column",
                "categories": ["A", "B"],
                "series": [{ "name": "값", "values": [1.0, 2.0] }],
                "widthMm": 110,
                "heightMm": 65
            })
            .to_string(),
        )
        .expect("insert chart");
    let items = session.get_page_control_layout(0).expect("control layout");
    let ole = items
        .iter()
        .find(|item| item.kind == "ole")
        .unwrap_or_else(|| panic!("chart ole item missing: {items:?}"));
    assert_eq!(ole.sec_idx, Some(0));
    assert_eq!(ole.para_idx, Some(0));
    assert_eq!(ole.control_idx, Some(0));
    let delta = session.build_edit_turn_delta(None, 4, None, true);
    let layouts = delta.dirty_control_layouts.expect("dirty control layouts");
    let page0 = layouts.get(&0).expect("page 0 layouts");
    assert!(
        page0.iter().any(|item| item.kind == "ole"),
        "delta layouts contain the chart: {page0:?}"
    );
}

#[test]
fn doubly_nested_table_cell_chart_address_and_roundtrip() {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let mut inner = Table::new_grid(8, 1, 1, HwpUnit::from_mm(50.0));
        inner.cell_mut(0, 0).expect("inner cell").paragraphs = vec![chart_paragraph(chart(
            "중첩 표 차트",
            ChartKind::Line,
            &["N1", "N2"],
            &[("중첩 계열", &[71.0, 72.0])],
        ))];
        let mut outer = Table::new_grid(9, 1, 1, HwpUnit::from_mm(90.0));
        let inner_para = Paragraph::with_table(inner);
        outer.cell_mut(0, 0).expect("outer cell").paragraphs = vec![inner_para];
        doc.sections[0].paragraphs[0]
            .runs
            .push(Run::control(0, InlineControl::Table(Box::new(outer))));
    }
    session.editor_mut().core_mut().invalidate_caches();
    let refs = list_of(&session)["charts"].clone();
    assert_eq!(
        refs,
        json!([{
            "index": 0,
            "section": 0,
            "paragraph": 0,
            "control": 0,
            "container": [
                { "kind": "tableCell", "control": 0, "paragraph": 0, "cell": 0 },
                { "kind": "tableCell", "control": 0, "paragraph": 0, "cell": 0 }
            ]
        }])
    );
    let applied = edit(
        &mut session,
        0,
        &json!({
            "labels": ["N1", "N2"],
            "series": [{ "name": "중첩 계열", "values": ["71", "72"] }],
            "kind": "bar"
        }),
    );
    assert_eq!(applied["ok"], true, "{applied}");
    for bytes in [
        session.export_hwpx().unwrap(),
        session.export_hwp().unwrap(),
    ] {
        let reopened = HwpEditorSession::open_bytes(&bytes, None, None).expect("reopen");
        let refs = list_of(&reopened)["charts"].clone();
        assert_eq!(refs.as_array().map(Vec::len), Some(1), "{refs}");
        assert_eq!(
            refs[0]["container"].as_array().map(Vec::len),
            Some(2),
            "nested table keeps two container steps: {refs}"
        );
        let data = data_of(&reopened, 0);
        assert_eq!(data["kind"], "bar", "{data}");
        assert_eq!(data["series"][0]["values"], json!(["71", "72"]));
    }
}
