//! ODS sheet names containing XML markup characters stay well-formed through round-trip via `xlsx6` (PD-957).

use consorsoffice_formats::{
    CellBox, CfKind, CfRule, CfStyle, Cmp, OdfCodec, SheetRules, SheetStyling,
};

#[test]
fn a_sheet_name_with_markup_characters_keeps_the_content_well_formed() {
    let name = "A & B <C> \"D\" 'E'".to_string();
    let st = SheetStyling {
        rules: SheetRules {
            cf: vec![CfRule {
                ranges: vec![CellBox::parse("A1:A3").unwrap()],
                priority: 1,
                stop_if_true: false,
                kind: CfKind::CellIs {
                    cmp: Cmp::Greater,
                    a: "0".into(),
                    b: String::new(),
                },
                style: CfStyle::default(),
            }],
            ..SheetRules::default()
        },
        ..SheetStyling::default()
    };
    let bytes = OdfCodec::pack_ods_multi_styled(&[(name.clone(), vec![(0, 0, "1".into())])], &[st])
        .expect("pack ods");
    let (back_sheets, _) = OdfCodec::unpack_ods_with_styling(&bytes).expect("unpack ods");
    assert_eq!(back_sheets[0].0, name);
    assert_eq!(back_sheets[0].1[0].2, "1");
}
