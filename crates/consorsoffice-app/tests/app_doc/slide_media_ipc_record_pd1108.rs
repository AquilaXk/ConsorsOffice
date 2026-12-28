//! PD-1108: a recorded audio clip saved from the slide editor (an `m4a` with the standard `M4A ` brand or a 16-bit
//! PCM `wav`) crosses the structured save wire and comes back from PPTX and ODP with its bytes.

use consorsoffice_app::ConsorsOfficeIpcRouter;
use consorsoffice_formats::{base64_codec, StrictJsonValue};

const PNG_B64: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

fn m4a(len: usize) -> Vec<u8> {
    let mut b = vec![0, 0, 0, 20];
    b.extend_from_slice(b"ftypM4A ");
    b.extend_from_slice(&[0, 0, 0, 0, b'M', b'4', b'A', b' ']);
    b.resize(len.max(20), 7);
    b
}

fn recorded_wav() -> Vec<u8> {
    let mut b = vec![0u8; 44 + 8];
    b[0..4].copy_from_slice(b"RIFF");
    b[4..8].copy_from_slice(&(36u32 + 8).to_le_bytes());
    b[8..12].copy_from_slice(b"WAVE");
    b[12..16].copy_from_slice(b"fmt ");
    b[16..20].copy_from_slice(&16u32.to_le_bytes());
    b[20..22].copy_from_slice(&1u16.to_le_bytes());
    b[22..24].copy_from_slice(&1u16.to_le_bytes());
    b[24..28].copy_from_slice(&16000u32.to_le_bytes());
    b[28..32].copy_from_slice(&32000u32.to_le_bytes());
    b[32..34].copy_from_slice(&2u16.to_le_bytes());
    b[34..36].copy_from_slice(&16u16.to_le_bytes());
    b[36..40].copy_from_slice(b"data");
    b[40..44].copy_from_slice(&8u32.to_le_bytes());
    b
}

fn field<'a>(obj: &'a [(String, StrictJsonValue)], key: &str) -> &'a StrictJsonValue {
    StrictJsonValue::get_field(obj, key).unwrap_or_else(|| panic!("missing JSON field '{key}'"))
}

fn request(target: &str, ext: &str, bytes: &[u8]) -> String {
    format!(
        r#"{{"sourceFormat":"pptx","targetFormat":"{target}","title":"녹음","aspect":"16:9","media":[{{"id":"med-1","ext":"{ext}","dataBase64":"{}"}}],"slides":[{{"title":"","bullets":[],"notes":"","layout":"blank","transition":"none","elements":[{{"id":"p1","x":40,"y":60,"w":96,"h":96,"kind":"image","mime":"image/png","data":"{PNG_B64}","alt":"녹음","mediaRef":"med-1"}}]}}]}}"#,
        base64_codec::encode(bytes)
    )
}

fn decoded(target: &str, req: &str) -> Vec<(String, StrictJsonValue)> {
    let save = ConsorsOfficeIpcRouter::dispatch("convert_document_format", req).unwrap();
    let parsed = StrictJsonValue::parse(&save).unwrap();
    let b64 = field(parsed.as_object().unwrap(), "convertedBase64")
        .as_str()
        .unwrap()
        .to_string();
    let dec = ConsorsOfficeIpcRouter::dispatch(
        "convert_document_format",
        &format!(r#"{{"action":"decode","fileName":"m.{target}","sourceBase64":"{b64}"}}"#),
    )
    .unwrap();
    StrictJsonValue::parse(&dec)
        .unwrap()
        .as_object()
        .unwrap()
        .to_vec()
}

#[test]
fn recorded_m4a_and_wav_clips_round_trip_through_ipc_pptx_and_odp() {
    for (ext, clip, mime) in [
        ("m4a", m4a(300), "audio/mp4"),
        ("wav", recorded_wav(), "audio/wav"),
    ] {
        for target in ["pptx", "odp"] {
            let deck = decoded(target, &request(target, ext, &clip));
            let media = field(&deck, "media").as_array().unwrap();
            let entry = media[0].as_object().unwrap();
            assert_eq!(field(entry, "ext").as_str().unwrap(), ext, "{target}");
            assert_eq!(field(entry, "mime").as_str().unwrap(), mime, "{target}");
            assert_eq!(field(entry, "kind").as_str().unwrap(), "audio", "{target}");
            assert_eq!(
                base64_codec::decode(field(entry, "dataBase64").as_str().unwrap()).unwrap(),
                clip,
                "{target} {ext}"
            );
            let slides = field(&deck, "slides").as_array().unwrap();
            let el = field(slides[0].as_object().unwrap(), "elements")
                .as_array()
                .unwrap()[0]
                .as_object()
                .unwrap();
            assert_eq!(
                field(el, "mediaRef").as_str().unwrap(),
                "med-1",
                "{target} {ext}"
            );
        }
    }
}
