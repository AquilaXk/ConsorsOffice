//! Structure and round-trip checks for the `.doc` / `.ppt` writers.

use consorsoffice_formats::{
    LegacyDocPayload, LegacyOle2Codec, LegacyPptPayload, LegacyPptSlide, Ole2ContainerCodec,
};

fn u16_at(d: &[u8], o: usize) -> u16 {
    u16::from_le_bytes([d[o], d[o + 1]])
}

fn u32_at(d: &[u8], o: usize) -> u32 {
    u32::from_le_bytes([d[o], d[o + 1], d[o + 2], d[o + 3]])
}

fn stream(bytes: &[u8], name: &str) -> Vec<u8> {
    Ole2ContainerCodec::unpack(bytes)
        .unwrap()
        .into_iter()
        .find(|s| s.name == name)
        .unwrap_or_else(|| panic!("스트림 {name} 누락"))
        .data
}

fn utf16(d: &[u8]) -> String {
    let units: Vec<u16> = d
        .chunks(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    String::from_utf16(&units).unwrap()
}

fn doc_payload() -> LegacyDocPayload {
    LegacyDocPayload {
        title: "제목 문서".to_string(),
        paragraphs: vec![
            "첫째 문단 Hello".to_string(),
            "둘째 문단입니다 😀".to_string(),
            String::new(),
            "Third paragraph".to_string(),
        ],
        tables: vec![vec![
            vec!["이름".to_string(), "값".to_string()],
            vec!["가".to_string(), "1".to_string()],
        ]],
    }
}

/// FibRgFcLcb97 pair `index` of the template layout (csw 14, cslw 22).
fn fc_lcb(word: &[u8], index: usize) -> (usize, usize) {
    let at = 154 + index * 8;
    (u32_at(word, at) as usize, u32_at(word, at + 4) as usize)
}

#[test]
fn doc_has_spec_streams_fib_clx_and_fkp_pages() {
    let payload = doc_payload();
    let bytes = LegacyOle2Codec::pack_doc(&payload).unwrap();
    let word = stream(&bytes, "WordDocument");
    let table = stream(&bytes, "1Table");
    assert!(!table.is_empty(), "1Table stream present");

    assert_eq!(u16_at(&word, 0), 0xA5EC, "wIdent");
    assert_eq!(u16_at(&word, 2), 0x00C1, "nFib");
    assert_ne!(u16_at(&word, 10) & 0x0200, 0, "fWhichTblStm");
    assert_eq!(u16_at(&word, 10) & 0x0100, 0, "fEncrypted");
    assert!(u32_at(&word, 76) > 0, "ccpText");

    let decoded = LegacyOle2Codec::unpack_doc(&bytes).unwrap();
    assert!(decoded
        .paragraphs
        .iter()
        .any(|p| p.contains("첫째 문단 Hello")));
    assert!(decoded
        .paragraphs
        .iter()
        .any(|p| p.contains("둘째 문단입니다")));
    assert!(decoded
        .paragraphs
        .iter()
        .any(|p| p.contains("Third paragraph")));
}

#[test]
fn doc_text_is_recoverable_through_the_piece_table_alone() {
    let payload = doc_payload();
    let bytes = LegacyOle2Codec::pack_doc(&payload).unwrap();
    let decoded = LegacyOle2Codec::unpack_doc(&bytes).unwrap();
    let joined = decoded.paragraphs.join("\n");
    for needle in ["첫째 문단 Hello", "둘째 문단입니다", "Third paragraph"] {
        assert!(joined.contains(needle), "missing {needle}: {joined}");
    }
}

#[test]
fn doc_roundtrip_covers_empty_and_many_paragraphs() {
    let empty = LegacyDocPayload {
        title: "문서".to_string(),
        paragraphs: vec![],
        tables: vec![],
    };
    let bytes = LegacyOle2Codec::pack_doc(&empty).unwrap();
    let empty_back = LegacyOle2Codec::unpack_doc(&bytes).unwrap();
    assert!(empty_back.paragraphs.is_empty());
    let word = stream(&bytes, "WordDocument");
    assert_eq!(u16_at(&word, 0), 0xA5EC, "wIdent");
    assert!(
        u32_at(&word, 76) >= 1,
        "an empty document still has its paragraph mark"
    );

    let many = LegacyDocPayload {
        title: "긴 문서".to_string(),
        paragraphs: (0..100).map(|i| format!("문단 {i} 한글 text")).collect(),
        tables: vec![],
    };
    let bytes = LegacyOle2Codec::pack_doc(&many).unwrap();
    let many_back = LegacyOle2Codec::unpack_doc(&bytes).unwrap();
    assert_eq!(many_back.paragraphs.len(), 100);
    assert_eq!(many_back.paragraphs[0], "문단 0 한글 text");
    assert_eq!(many_back.paragraphs[99], "문단 99 한글 text");
}

fn slide(title: &str, bullets: &[&str], notes: &str) -> LegacyPptSlide {
    LegacyPptSlide {
        title: title.to_string(),
        bullets: bullets.iter().map(ToString::to_string).collect(),
        notes: notes.to_string(),
        theme: "SignatureLavender".to_string(),
        transition: "Fade".to_string(),
    }
}

struct Rec {
    ver: u16,
    ty: u16,
    start: usize,
    end: usize,
}

fn rec_at(d: &[u8], off: usize) -> Rec {
    let vi = u16_at(d, off);
    let len = u32_at(d, off + 4) as usize;
    assert!(
        off + 8 + len <= d.len(),
        "record at {off} overruns the stream"
    );
    Rec {
        ver: vi & 0xF,
        ty: u16_at(d, off + 2),
        start: off + 8,
        end: off + 8 + len,
    }
}

fn children(d: &[u8], r: &Rec) -> Vec<Rec> {
    assert_eq!(r.ver, 0xF, "not a container");
    let mut out = Vec::new();
    let mut off = r.start;
    while off < r.end {
        let c = rec_at(d, off);
        off = c.end;
        out.push(c);
    }
    assert_eq!(off, r.end);
    out
}

fn collect_text(d: &[u8], r: &Rec, out: &mut Vec<String>) {
    if r.ver == 0xF {
        for c in children(d, r) {
            collect_text(d, &c, out);
        }
    } else if r.ty == 0x0FA0 {
        out.push(utf16(&d[r.start..r.end]));
    }
}

#[test]
fn ppt_current_user_edit_chain_resolves_to_slide_containers() {
    let payload = LegacyPptPayload {
        title: "발표자료".to_string(),
        slides: vec![
            slide("첫 슬라이드", &["항목 하나", "항목 둘"], "메모"),
            slide("Second", &["Alpha", "Beta", "Gamma"], ""),
            slide("제목만", &[], ""),
        ],
    };
    let bytes = LegacyOle2Codec::pack_ppt(&payload).unwrap();
    let cu = stream(&bytes, "Current User");
    let d = stream(&bytes, "PowerPoint Document");

    // Current User -> UserEditAtom
    assert_eq!(u16_at(&cu, 2), 0x0FF6);
    assert_eq!(u32_at(&cu, 8), 0x14);
    assert_eq!(u32_at(&cu, 12), 0xE391_C05F, "header token (not encrypted)");
    let edit_off = u32_at(&cu, 16) as usize;
    let ue = rec_at(&d, edit_off);
    assert_eq!(ue.ty, 0x0FF5);
    assert_eq!(ue.end, d.len(), "UserEditAtom is the last record");
    assert_eq!(u32_at(&d, ue.start + 4), 0x0003_0000, "version");
    assert_eq!(u32_at(&d, ue.start + 8), 0, "offsetLastEdit");
    let dir_off = u32_at(&d, ue.start + 12) as usize;
    let doc_ref = u32_at(&d, ue.start + 16);
    let seed = u32_at(&d, ue.start + 20);
    assert_eq!(doc_ref, 1);
    assert!(
        u32_at(&d, ue.start) >= 256,
        "lastSlideIdRef points to a valid slide id"
    );

    // PersistDirectoryAtom -> offsets
    let dir = rec_at(&d, dir_off);
    assert_eq!(dir.ty, 0x1772);
    assert_eq!(dir.end, edit_off);
    let mut offsets = std::collections::BTreeMap::new();
    let mut p = dir.start;
    while p < dir.end {
        let word = u32_at(&d, p);
        let first = word & 0xF_FFFF;
        let count = (word >> 20) as usize;
        p += 4;
        for i in 0..count {
            offsets.insert(first + i as u32, u32_at(&d, p) as usize);
            p += 4;
        }
    }
    assert_eq!(p, dir.end);
    // Document + MainMaster + 3 SlideContainers + 1 NotesContainer (slide 0 has notes).
    assert_eq!(offsets.len(), 6);
    assert!(
        seed > offsets.len() as u32,
        "persistIdSeed exceeds allocated persist ids"
    );
    assert_eq!(rec_at(&d, offsets[&1]).ty, 0x03E8, "Document");
    assert_eq!(rec_at(&d, offsets[&2]).ty, 0x03F8, "MainMaster");

    // Document -> SlideListWithText (master=1, slides=0, notes=2) agree with the directory.
    let doc = rec_at(&d, offsets[&1]);
    let lists: Vec<Rec> = children(&d, &doc)
        .into_iter()
        .filter(|c| c.ty == 0x0FF0)
        .collect();
    assert_eq!(lists.len(), 3, "master, slide, and notes lists");
    let slide_list = lists
        .iter()
        .find(|l| (u16_at(&d, l.start - 8) >> 4) == 0)
        .expect("slide list (instance 0)");
    let atoms = children(&d, slide_list);
    assert_eq!(atoms.len(), 3);
    let expected_text = [
        vec!["첫 슬라이드", "항목 하나\r항목 둘"],
        vec!["Second", "Alpha\rBeta\rGamma"],
        vec!["제목만"],
    ];
    for (i, a) in atoms.iter().enumerate() {
        assert_eq!(a.ty, 0x03F3);
        let persist_ref = u32_at(&d, a.start);
        assert!(
            offsets.contains_key(&persist_ref),
            "slide persist ref is indexed"
        );
        assert_eq!(u32_at(&d, a.start + 12), 256 + i as u32, "slideId");
        let sl = rec_at(&d, offsets[&persist_ref]);
        assert_eq!(sl.ty, 0x03EE, "persisted object is a SlideContainer");
        let kids = children(&d, &sl);
        assert_eq!(kids[0].ty, 0x03EF, "SlideAtom first");
        assert_eq!(u32_at(&d, kids[0].start + 12), 0x8000_0000);
        let mut texts = Vec::new();
        collect_text(&d, &sl, &mut texts);
        assert_eq!(texts, expected_text[i]);
    }
    let notes_list = lists
        .iter()
        .find(|l| (u16_at(&d, l.start - 8) >> 4) == 2)
        .expect("notes list (instance 2)");
    let notes_atoms = children(&d, notes_list);
    assert_eq!(notes_atoms.len(), 1);
    let notes_ref = u32_at(&d, notes_atoms[0].start);
    let notes_rec = rec_at(&d, offsets[&notes_ref]);
    assert_eq!(
        notes_rec.ty, 0x03F0,
        "persisted notes object is a NotesContainer"
    );
    let mut notes_texts = Vec::new();
    collect_text(&d, &notes_rec, &mut notes_texts);
    assert_eq!(notes_texts, vec!["메모"]);

    assert_eq!(LegacyOle2Codec::unpack_ppt(&bytes).unwrap(), payload);
}

#[test]
fn ppt_roundtrip_covers_zero_and_many_slides() {
    let none = LegacyPptPayload {
        title: "빈 발표".to_string(),
        slides: vec![],
    };
    let bytes = LegacyOle2Codec::pack_ppt(&none).unwrap();
    assert_eq!(LegacyOle2Codec::unpack_ppt(&bytes).unwrap(), none);
    let d = stream(&bytes, "PowerPoint Document");
    let cu = stream(&bytes, "Current User");
    let edit = rec_at(&d, u32_at(&cu, 16) as usize);
    assert_eq!(edit.ty, 0x0FF5);

    let many = LegacyPptPayload {
        title: "긴 발표".to_string(),
        slides: (0..40)
            .map(|i| {
                slide(
                    &format!("슬라이드 {i}"),
                    &["하나", "둘 two"],
                    &format!("노트 {i}"),
                )
            })
            .collect(),
    };
    let bytes = LegacyOle2Codec::pack_ppt(&many).unwrap();
    assert_eq!(LegacyOle2Codec::unpack_ppt(&bytes).unwrap(), many);
}

#[test]
fn ppt_reader_still_accepts_the_previous_nested_layout() {
    // Fallback MS-PPT stream lacking `Current User` / `PersistDirectoryAtom`: linear top-level
    // `RT_Document` + `RT_Slide` + `RT_Notes` walk still extracts title, bullets, notes, and
    // slide transition cleanly.
    fn rec(buf: &mut Vec<u8>, word: u16, ty: u16, body: &[u8]) {
        buf.extend_from_slice(&word.to_le_bytes());
        buf.extend_from_slice(&ty.to_le_bytes());
        buf.extend_from_slice(&(body.len() as u32).to_le_bytes());
        buf.extend_from_slice(body);
    }
    fn u16le(s: &str) -> Vec<u8> {
        s.encode_utf16().flat_map(u16::to_le_bytes).collect()
    }
    let mut slide_kids = Vec::new();
    let mut slide_atom = [0u8; 24];
    slide_atom[12..16].copy_from_slice(&0x8000_0000u32.to_le_bytes());
    rec(&mut slide_kids, 0x0002, 0x03EF, &slide_atom);
    let mut tb_title = Vec::new();
    rec(&mut tb_title, 0x0000, 0x0F9F, &0u32.to_le_bytes());
    rec(&mut tb_title, 0x0000, 0x0FA0, &u16le("옛 제목"));
    rec(&mut slide_kids, 0x000F, 0xF00D, &tb_title);
    let mut tb_body = Vec::new();
    rec(&mut tb_body, 0x0000, 0x0F9F, &1u32.to_le_bytes());
    rec(&mut tb_body, 0x0000, 0x0FA0, &u16le("옛 항목"));
    rec(&mut slide_kids, 0x000F, 0xF00D, &tb_body);
    let mut trans_info = [0u8; 16];
    trans_info[9] = 0x05; // Cut (MS-PPT SlideShowSlideInfoAtom effectType)
    trans_info[10..12].copy_from_slice(&0x0004u16.to_le_bytes());
    rec(&mut slide_kids, 0x0000, 0x03F9, &trans_info);

    let mut notes_kids = Vec::new();
    let mut notes_atom = [0u8; 8];
    notes_atom[0..4].copy_from_slice(&256u32.to_le_bytes());
    rec(&mut notes_kids, 0x0001, 0x03F1, &notes_atom);
    let mut tb_notes = Vec::new();
    rec(&mut tb_notes, 0x0000, 0x0F9F, &2u32.to_le_bytes());
    rec(&mut tb_notes, 0x0000, 0x0FA0, &u16le("옛 노트"));
    rec(&mut notes_kids, 0x000F, 0xF00D, &tb_notes);

    let mut stream_bytes = Vec::new();
    rec(&mut stream_bytes, 0x000F, 0x03E8, &[]);
    rec(&mut stream_bytes, 0x000F, 0x03EE, &slide_kids);
    rec(&mut stream_bytes, 0x000F, 0x03F0, &notes_kids);

    let bytes =
        Ole2ContainerCodec::pack(&[("PowerPoint Document".to_string(), stream_bytes)]).unwrap();
    let decoded = LegacyOle2Codec::unpack_ppt(&bytes).unwrap();
    assert_eq!(decoded.title, "옛 제목");
    assert_eq!(decoded.slides.len(), 1);
    assert_eq!(decoded.slides[0].title, "옛 제목");
    assert_eq!(decoded.slides[0].notes, "옛 노트");
    assert_eq!(decoded.slides[0].bullets, vec!["옛 항목"]);
    assert_eq!(decoded.slides[0].transition, "Cut");
}
