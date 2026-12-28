//! PD-1099: pictures, charts and shapes keep their anchor cells, offsets, pixels and edit kind
//! through an XLSX save and reopen.

use consorsoffice_app::ConsorsOfficeIpcRouter;
use consorsoffice_formats::{base64_codec, deflate_zlib, IeeeCrc32, StrictJsonValue};

fn png_chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut out = (data.len() as u32).to_be_bytes().to_vec();
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    let crc = IeeeCrc32::update(IeeeCrc32::checksum(kind), data);
    out.extend_from_slice(&crc.to_be_bytes());
    out
}

fn png_b64() -> String {
    let raw = [
        0u8, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255,
    ];
    let mut ihdr = Vec::new();
    ihdr.extend_from_slice(&2u32.to_be_bytes());
    ihdr.extend_from_slice(&2u32.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
    let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    png.extend(png_chunk(b"IHDR", &ihdr));
    png.extend(png_chunk(b"IDAT", &deflate_zlib(&raw)));
    png.extend(png_chunk(b"IEND", &[]));
    base64_codec::encode(&png)
}

fn field<'a>(v: &'a StrictJsonValue, key: &str) -> &'a StrictJsonValue {
    StrictJsonValue::get_field(v.as_object().unwrap(), key)
        .unwrap_or_else(|| panic!("missing {key}"))
}

fn num(v: &StrictJsonValue, key: &str) -> u64 {
    field(v, key)
        .as_u64()
        .unwrap_or_else(|| panic!("no number {key}"))
}

fn edit_as(anchor: &StrictJsonValue) -> &str {
    StrictJsonValue::get_field(anchor.as_object().unwrap(), "editAs")
        .and_then(StrictJsonValue::as_str)
        .unwrap_or("twoCell")
}

fn assert_anchor(kind: &str, got: &StrictJsonValue, want: &StrictJsonValue) {
    let size = |v: &StrictJsonValue, key: &str| num(v, key);
    let (l, t, w, h) = if kind == "chart" {
        ("left", "top", "width", "height")
    } else {
        ("leftPx", "topPx", "widthPx", "heightPx")
    };
    assert_eq!(edit_as(got), edit_as(want), "{kind} editAs");
    assert_eq!(
        (
            num(got, "fromCol"),
            num(got, "fromRow"),
            num(got, "colOffEmu"),
            num(got, "rowOffEmu"),
            num(got, "toCol"),
            num(got, "toRow"),
            num(got, "toColOffEmu"),
            num(got, "toRowOffEmu"),
        ),
        (
            num(want, "fromCol"),
            num(want, "fromRow"),
            num(want, "colOffEmu"),
            num(want, "rowOffEmu"),
            num(want, "toCol"),
            num(want, "toRow"),
            num(want, "toColOffEmu"),
            num(want, "toRowOffEmu"),
        ),
        "{kind} anchor cells"
    );
    assert_eq!(
        (size(got, l), size(got, t), size(got, w), size(got, h)),
        (size(want, l), size(want, t), size(want, w), size(want, h)),
        "{kind} anchor pixels"
    );
}

#[test]
fn picture_chart_and_shape_anchors_survive_xlsx_round_trip_by_kind() {
    let png = png_b64();
    let image_anchors = [
        r#"{"fromCol":1,"fromRow":2,"colOffEmu":0,"rowOffEmu":0,"toCol":4,"toRow":6,"toColOffEmu":0,"toRowOffEmu":0,"leftPx":72,"topPx":44,"widthPx":216,"heightPx":88,"editAs":"twoCell"}"#,
        r#"{"fromCol":2,"fromRow":3,"colOffEmu":9525,"rowOffEmu":0,"toCol":3,"toRow":6,"toColOffEmu":276225,"toRowOffEmu":133350,"leftPx":145,"topPx":66,"widthPx":100,"heightPx":80,"editAs":"oneCell"}"#,
        r#"{"fromCol":2,"fromRow":4,"colOffEmu":57150,"rowOffEmu":114300,"toCol":3,"toRow":8,"toColOffEmu":323850,"toRowOffEmu":38100,"leftPx":150,"topPx":100,"widthPx":100,"heightPx":80,"editAs":"absolute"}"#,
    ];
    let chart_anchors = [
        r#"{"fromCol":1,"fromRow":2,"colOffEmu":0,"rowOffEmu":0,"toCol":4,"toRow":6,"toColOffEmu":0,"toRowOffEmu":0,"left":72,"top":44,"width":216,"height":88,"editAs":"twoCell"}"#,
        r#"{"fromCol":2,"fromRow":3,"colOffEmu":9525,"rowOffEmu":0,"toCol":3,"toRow":6,"toColOffEmu":276225,"toRowOffEmu":133350,"left":145,"top":66,"width":100,"height":80,"editAs":"oneCell"}"#,
        r#"{"fromCol":2,"fromRow":4,"colOffEmu":57150,"rowOffEmu":114300,"toCol":3,"toRow":8,"toColOffEmu":323850,"toRowOffEmu":38100,"left":150,"top":100,"width":100,"height":80,"editAs":"absolute"}"#,
    ];
    let shape_anchors = image_anchors;

    let objects = |kind: &str| -> Vec<String> {
        match kind {
            "image" => image_anchors
                .iter()
                .enumerate()
                .map(|(i, anchor)| {
                    format!(
                        r#"{{"id":"pic-{}","name":"그림 {}","alt":"","mime":"image/png","data":"{png}","anchor":{anchor}}}"#,
                        i + 1,
                        i + 1
                    )
                })
                .collect(),
            "chart" => chart_anchors
                .iter()
                .enumerate()
                .map(|(i, anchor)| {
                    format!(
                        r#"{{"id":"chart-{}","chartType":"column","title":"청구서","dataRange":"A1:B3","anchor":{anchor}}}"#,
                        i + 1
                    )
                })
                .collect(),
            "shape" => shape_anchors
                .iter()
                .enumerate()
                .map(|(i, anchor)| {
                    format!(
                        r#"{{"id":"shape-{}","kind":"rect","text":"A","anchor":{anchor}}}"#,
                        i + 1
                    )
                })
                .collect(),
            _ => unreachable!(),
        }
    };
    let payload = format!(
        r#"{{"sourceFormat":"xlsx","targetFormat":"xlsx","forSave":true,"title":"anchors","sheets":[{{"name":"Sheet1","cells":[{{"ref":"A1","raw":"1"}}],"images":[{}],"charts":[{}],"shapes":[{}]}}]}}"#,
        objects("image").join(","),
        objects("chart").join(","),
        objects("shape").join(",")
    );
    let saved =
        ConsorsOfficeIpcRouter::dispatch("convert_document_format", &payload).expect("save xlsx");
    let saved_json = StrictJsonValue::parse(&saved).unwrap();
    let b64 = field(&saved_json, "convertedBase64").as_str().unwrap();

    let req = format!(r#"{{"action":"decode","fileName":"anchors.xlsx","sourceBase64":"{b64}"}}"#);
    let decoded =
        ConsorsOfficeIpcRouter::dispatch("convert_document_format", &req).expect("decode xlsx");
    let decoded_json = StrictJsonValue::parse(&decoded).unwrap();
    let sheet = &field(&decoded_json, "sheets").as_array().unwrap()[0];

    for (kind, key, want) in [
        ("image", "images", image_anchors),
        ("chart", "charts", chart_anchors),
        ("shape", "shapes", shape_anchors),
    ] {
        let got = field(sheet, key).as_array().unwrap();
        assert_eq!(got.len(), 3, "{kind} count");
        for (i, want_text) in want.iter().enumerate() {
            let want = StrictJsonValue::parse(want_text).unwrap();
            assert_anchor(kind, field(&got[i], "anchor"), &want);
        }
    }
}

/// Saves the decoded XLSX a second time to make sure the round trip is stable.
#[test]
fn anchor_round_trip_is_stable_on_a_second_save() {
    let png = png_b64();
    let anchor = r#"{"fromCol":2,"fromRow":3,"colOffEmu":9525,"rowOffEmu":0,"toCol":4,"toRow":6,"toColOffEmu":0,"toRowOffEmu":0,"leftPx":145,"topPx":66,"widthPx":100,"heightPx":80,"editAs":"oneCell"}"#;
    let payload = format!(
        r#"{{"sourceFormat":"xlsx","targetFormat":"xlsx","title":"anchors2","sheets":[{{"name":"Sheet1","cells":[{{"ref":"A1","raw":"1"}}],"images":[{{"id":"pic-1","name":"그림 1","alt":"","mime":"image/png","data":"{png}","anchor":{anchor}}}],"charts":[{{"id":"chart-1","chartType":"column","title":"청구서","dataRange":"A1:B3","anchor":{anchor}}}],"shapes":[{{"id":"shape-1","kind":"rect","text":"A","anchor":{anchor}}}]}}]}}"#
    );
    let saved = ConsorsOfficeIpcRouter::dispatch("convert_document_format", &payload).unwrap();
    let b64 = field(&StrictJsonValue::parse(&saved).unwrap(), "convertedBase64")
        .as_str()
        .unwrap()
        .to_string();
    let once = format!(r#"{{"action":"decode","fileName":"a.xlsx","sourceBase64":"{b64}"}}"#);
    let decoded_once = StrictJsonValue::parse(
        &ConsorsOfficeIpcRouter::dispatch("convert_document_format", &once).unwrap(),
    )
    .unwrap();
    let sheet = &field(&decoded_once, "sheets").as_array().unwrap()[0];
    let anchors_once: Vec<String> = ["images", "charts", "shapes"]
        .iter()
        .map(|k| field(sheet, k).as_array().unwrap()[0].to_json_string())
        .collect();
    assert!(
        anchors_once[0].contains(r#""editAs":"oneCell""#),
        "{:?}",
        anchors_once
    );
    assert!(
        anchors_once[1].contains(r#""editAs":"oneCell""#),
        "{:?}",
        anchors_once
    );
    assert!(
        anchors_once[2].contains(r#""editAs":"oneCell""#),
        "{:?}",
        anchors_once
    );
}
