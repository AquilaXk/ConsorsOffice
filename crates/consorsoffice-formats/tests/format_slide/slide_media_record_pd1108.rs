//! PD-1108: a recorded slide audio clip (the standard `M4A ` ISO brand and a 16-bit PCM WAV) survives PPTX and ODP
//! round trips with its bytes, and the `M4A ` brand with its space is accepted as an ISO base media file.

use consorsoffice_formats::{
    media_poster, ElementFx, MediaClip, MediaFormat, MediaKind, OdfCodec, OoxmlCodec, RichSlide,
    RichSlideDeck, SlideBox, SlideElement, SlideExt, SlideMasterLayout, ZipArchiveCodec,
    ZipSecurityPolicy,
};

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

fn deck(clip: MediaClip) -> RichSlideDeck {
    let mut fx = ElementFx::new("a");
    fx.media = Some(clip);
    RichSlideDeck {
        slides: vec![RichSlide {
            layout: SlideMasterLayout::Blank,
            elements: vec![SlideElement::Image {
                id: "a".into(),
                rect: SlideBox {
                    x: 40.0,
                    y: 60.0,
                    w: 96.0,
                    h: 96.0,
                },
                image: media_poster(MediaKind::Audio),
                alt: "녹음".into(),
            }],
            ext: SlideExt {
                fx: vec![fx],
                ..SlideExt::default()
            },
            ..RichSlide::default()
        }],
        ..RichSlideDeck::default()
    }
}

fn part(bytes: &[u8], path: &str) -> String {
    let entries = ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).unwrap();
    let entry = entries.iter().find(|e| e.path == path).unwrap();
    String::from_utf8_lossy(&entry.data).into_owned()
}

#[test]
fn the_m4a_brand_with_a_space_is_an_iso_media_file() {
    assert!(MediaFormat::M4a.matches(&m4a(64)));
    assert!(MediaClip::new(m4a(64), MediaFormat::M4a).is_ok());
    let mut broken = m4a(64);
    broken[8] = 0;
    assert!(!MediaFormat::M4a.matches(&broken));
}

#[test]
fn a_recorded_m4a_clip_round_trips_through_pptx_and_odp_with_its_bytes() {
    let clip = MediaClip::new(m4a(320), MediaFormat::M4a).unwrap();
    let pptx = OoxmlCodec::pack_pptx_rich(&deck(clip.clone()), false).unwrap();
    let types = part(&pptx, "[Content_Types].xml");
    assert!(types.contains("Extension=\"m4a\" ContentType=\"audio/mp4\""));
    let entries = ZipArchiveCodec::unpack(&pptx, &ZipSecurityPolicy::default()).unwrap();
    let media = entries
        .iter()
        .find(|e| e.path == "ppt/media/media1.m4a")
        .unwrap();
    assert_eq!(media.data, clip.bytes());
    let back = OoxmlCodec::unpack_pptx_rich(&pptx).unwrap();
    assert_eq!(
        back.slides[0].ext.fx_of("a").unwrap().media,
        Some(clip.clone())
    );

    let odp = OdfCodec::pack_odp_rich(&deck(clip.clone())).unwrap();
    let content = part(&odp, "content.xml");
    assert!(content.contains("Media/media1.m4a"));
    assert!(content.contains("draw:mime-type=\"audio/mp4\""));
    let back = OdfCodec::unpack_odp_rich(&odp).unwrap();
    assert_eq!(back.slides[0].ext.fx_of("a").unwrap().media, Some(clip));
}

#[test]
fn a_recorded_pcm_wav_clip_round_trips_through_pptx_and_odp_with_its_bytes() {
    let clip = MediaClip::new(recorded_wav(), MediaFormat::Wav).unwrap();
    let pptx = OoxmlCodec::pack_pptx_rich(&deck(clip.clone()), false).unwrap();
    let back = OoxmlCodec::unpack_pptx_rich(&pptx).unwrap();
    assert_eq!(
        back.slides[0].ext.fx_of("a").unwrap().media,
        Some(clip.clone())
    );

    let odp = OdfCodec::pack_odp_rich(&deck(clip.clone())).unwrap();
    let content = part(&odp, "content.xml");
    assert!(content.contains("draw:mime-type=\"audio/wav\""));
    let back = OdfCodec::unpack_odp_rich(&odp).unwrap();
    assert_eq!(back.slides[0].ext.fx_of("a").unwrap().media, Some(clip));
}
