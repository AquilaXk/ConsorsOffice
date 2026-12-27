//! JSON form of a sheet's page setup, shared by the open answer and the save request (PD-213).
//!
//! `page`: `{"landscape": bool, "paper": code, "margins": {"left","right","top","bottom","header","footer"},
//! "scale": {"percent": n} | {"fitWidth": n, "fitHeight": n}, "centerH": bool, "centerV": bool, "grid": bool,
//! "headings": bool, "printArea": ["A1:D10", ...], "titleRows": [first, last], "titleCols": [first, last],
//! "rowBreaks": [row, ...], "colBreaks": [col, ...]}` (the breaks are the first row or column of each new page, 2 or more).
//! Margins are thousandths of an inch (`SheetPage::margins`), rows and columns are 1-based and inclusive,
//! `paper` is the code of `pageSetup@paperSize`, and a fit of `0` leaves that direction as long as it needs.
//! Input past a bound (`SheetPage::within_bounds`: scale 10 to 400, pages across and down, margins, ranges, the
//! repeated rows and columns) is refused, not trimmed.

use std::fmt::Write;

use consorsoffice_formats::{
    base64_codec, CellBox, ConsorsOfficeError, HeaderFooter, HeaderFooterPicture, HfPreset,
    HfSides, HfSlot, PageMargins, PageScale, RichImage, RichImageCrop, RichImageLayout, SheetPage,
    SheetStyling, StrictJsonValue, MAX_FIRST_PAGE_NUMBER, MAX_HF_SIDE_CHARS, MAX_IMAGE_BYTES,
    MAX_PRINT_QUALITY_DPI,
};

const ROWS: u32 = 1_048_576;
const COLS: u32 = 16_384;

fn bad(what: &str) -> ConsorsOfficeError {
    ConsorsOfficeError::InvalidArgument(format!("페이지 설정 JSON이 올바르지 않습니다: {what}"))
}

fn bounds_error() -> ConsorsOfficeError {
    ConsorsOfficeError::ResourceBudgetExceeded(
        "페이지 설정 값(배율·여백·인쇄 영역·반복 행열)이 한도를 초과했습니다.".into(),
    )
}

type Obj<'a> = &'a [(String, StrictJsonValue)];

fn field<'a>(obj: Obj<'a>, key: &str) -> Option<&'a StrictJsonValue> {
    StrictJsonValue::get_field(obj, key)
}

fn flag(obj: Obj<'_>, key: &str) -> Result<bool, ConsorsOfficeError> {
    field(obj, key).map_or(Ok(false), |v| v.as_bool().ok_or_else(|| bad(key)))
}

fn number(v: Option<&StrictJsonValue>, what: &str) -> Result<u32, ConsorsOfficeError> {
    v.and_then(StrictJsonValue::as_u64)
        .and_then(|n| u32::try_from(n).ok())
        .ok_or_else(|| bad(what))
}

fn parse_margins(v: &StrictJsonValue) -> Result<PageMargins, ConsorsOfficeError> {
    let obj = v.as_object().ok_or_else(|| bad("margins"))?;
    let side = |key: &str| number(field(obj, key), key);
    Ok(PageMargins {
        left: side("left")?,
        right: side("right")?,
        top: side("top")?,
        bottom: side("bottom")?,
        header: side("header")?,
        footer: side("footer")?,
    })
}

fn parse_scale(v: &StrictJsonValue) -> Result<PageScale, ConsorsOfficeError> {
    let obj = v.as_object().ok_or_else(|| bad("scale"))?;
    if let Some(p) = field(obj, "percent") {
        let percent =
            u16::try_from(number(Some(p), "scale.percent")?).map_err(|_| bad("scale.percent"))?;
        return Ok(PageScale::Percent(percent));
    }
    let pages = |key: &str| {
        let n = number(field(obj, key), key)?;
        u16::try_from(n).map_err(|_| bad(key))
    };
    Ok(PageScale::Fit {
        width: pages("fitWidth")?,
        height: pages("fitHeight")?,
    })
}

/// `[first, last]` (1-based, inclusive) as a zero-based run of at most `limit` lines.
fn parse_run(
    v: &StrictJsonValue,
    limit: u32,
    what: &str,
) -> Result<(u32, u32), ConsorsOfficeError> {
    let pair = v
        .as_array()
        .filter(|p| p.len() == 2)
        .ok_or_else(|| bad(what))?;
    let at = |i: usize| {
        number(Some(&pair[i]), what)
            .ok()
            .filter(|n| (1..=limit).contains(n))
    };
    match (at(0), at(1)) {
        (Some(a), Some(b)) if a <= b => Ok((a - 1, b - 1)),
        _ => Err(bad(what)),
    }
}

/// `[row, ...]` (1-based, the first line of each new page, so 2 or more) as zero-based lines, sorted and without repeats.
fn parse_breaks(
    v: &StrictJsonValue,
    limit: u32,
    what: &str,
) -> Result<Vec<u32>, ConsorsOfficeError> {
    let items = v.as_array().ok_or_else(|| bad(what))?;
    if items.len() > consorsoffice_formats::MAX_PAGE_BREAKS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "쪽 나누기 수가 한도를 초과했습니다.".into(),
        ));
    }
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let n = number(Some(item), what)?;
        if !(2..=limit).contains(&n) {
            return Err(bad(what));
        }
        out.push(n - 1);
    }
    out.sort_unstable();
    out.dedup();
    Ok(out)
}

fn parse_print_area(v: &StrictJsonValue) -> Result<Vec<CellBox>, ConsorsOfficeError> {
    let items = v.as_array().ok_or_else(|| bad("printArea"))?;
    if items.len() > consorsoffice_formats::MAX_PRINT_RANGES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "인쇄 영역 수가 한도를 초과했습니다.".into(),
        ));
    }
    items
        .iter()
        .map(|item| {
            item.as_str()
                .and_then(CellBox::parse)
                .ok_or_else(|| bad("printArea"))
        })
        .collect()
}

fn parse_hf_sides(v: &StrictJsonValue, what: &str) -> Result<HfSides, ConsorsOfficeError> {
    let obj = v.as_object().ok_or_else(|| bad(what))?;
    let side = |key: &str| -> Result<String, ConsorsOfficeError> {
        let Some(value) = field(obj, key) else {
            return Ok(String::new());
        };
        let text = value.as_str().ok_or_else(|| bad(what))?;
        let clean: String = text.chars().filter(|c| !c.is_control()).collect();
        if clean.chars().count() > MAX_HF_SIDE_CHARS {
            return Err(bad(what));
        }
        Ok(clean)
    };
    Ok(HfSides {
        left: side("left")?,
        center: side("center")?,
        right: side("right")?,
    })
}

fn signed_number(v: &StrictJsonValue, what: &str) -> Result<i64, ConsorsOfficeError> {
    v.to_scalar_string()
        .and_then(|text| text.parse::<i64>().ok())
        .ok_or_else(|| bad(what))
}

fn parse_hf_picture(v: &StrictJsonValue) -> Result<HeaderFooterPicture, ConsorsOfficeError> {
    let obj = v.as_object().ok_or_else(|| bad("headerFooter.picture"))?;
    let data = field(obj, "data")
        .and_then(StrictJsonValue::as_str)
        .ok_or_else(|| bad("headerFooter.picture"))?;
    let max_b64_len = (MAX_IMAGE_BYTES / 3 + 2) * 4;
    if data.len() > max_b64_len {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "머리글/바닥글 그림 바이트 크기가 허용 상한을 초과했습니다.".into(),
        ));
    }
    let bytes = base64_codec::decode(data).ok_or_else(|| bad("headerFooter.picture"))?;
    let image = RichImage::new(bytes, "").map_err(|_| bad("headerFooter.picture"))?;
    if let Some(mime) = field(obj, "mime").and_then(StrictJsonValue::as_str) {
        if image.format().mime() != mime {
            return Err(bad("headerFooter.picture.mime"));
        }
    }
    let mut picture = HeaderFooterPicture {
        image,
        brightness: 0,
    };
    if let Some(width) = field(obj, "widthPx") {
        let width = number(Some(width), "headerFooter.picture.widthPx")?;
        let height = number(field(obj, "heightPx"), "headerFooter.picture.heightPx")?;
        let emu = |px: u32| u64::from(px) * 9_525;
        picture
            .image
            .set_display_emu(emu(width), emu(height))
            .map_err(|_| bad("headerFooter.picture"))?;
    } else if field(obj, "heightPx").is_some() {
        return Err(bad("headerFooter.picture.widthPx"));
    }
    if let Some(crop_value) = field(obj, "crop") {
        let crop_obj = crop_value
            .as_object()
            .ok_or_else(|| bad("headerFooter.picture.crop"))?;
        let side = |key: &str| -> Result<u32, ConsorsOfficeError> {
            number(field(crop_obj, key), "headerFooter.picture.crop")
        };
        let crop = RichImageCrop {
            left: side("left")?,
            top: side("top")?,
            right: side("right")?,
            bottom: side("bottom")?,
        };
        if !crop.is_valid() {
            return Err(bad("headerFooter.picture.crop"));
        }
        picture
            .image
            .set_layout(RichImageLayout {
                crop,
                ..RichImageLayout::default()
            })
            .map_err(|_| bad("headerFooter.picture.crop"))?;
    }
    if let Some(value) = field(obj, "brightness") {
        let brightness = signed_number(value, "headerFooter.picture.brightness")?;
        if !(-100..=100).contains(&brightness) {
            return Err(bad("headerFooter.picture.brightness"));
        }
        picture.brightness = brightness as i16;
    }
    Ok(picture)
}

fn parse_header_footer(v: &StrictJsonValue) -> Result<HeaderFooter, ConsorsOfficeError> {
    let obj = v.as_object().ok_or_else(|| bad("headerFooter"))?;
    let mut hf = HeaderFooter::default();
    if let Some(value) = field(obj, "firstPageDifferent") {
        hf.first_page_different = value.as_bool().ok_or_else(|| bad("headerFooter"))?;
    }
    if let Some(value) = field(obj, "oddEvenDifferent") {
        hf.odd_even_different = value.as_bool().ok_or_else(|| bad("headerFooter"))?;
    }
    if let Some(value) = field(obj, "scaleWithDoc") {
        hf.scale_with_doc = value.as_bool().ok_or_else(|| bad("headerFooter"))?;
    }
    if let Some(value) = field(obj, "alignWithMargins") {
        hf.align_with_margins = value.as_bool().ok_or_else(|| bad("headerFooter"))?;
    }
    let preset = |key: &str| -> Result<Option<HfPreset>, ConsorsOfficeError> {
        let Some(value) = field(obj, key) else {
            return Ok(None);
        };
        let text = value.as_str().ok_or_else(|| bad("headerFooter"))?;
        if text == "none" {
            return Ok(None);
        }
        HfPreset::parse(text)
            .map(Some)
            .ok_or_else(|| bad("headerFooter"))
    };
    hf.header_preset = preset("headerPreset")?;
    hf.footer_preset = preset("footerPreset")?;
    hf.even_header_preset = preset("evenHeaderPreset")?;
    hf.even_footer_preset = preset("evenFooterPreset")?;
    hf.first_header_preset = preset("firstHeaderPreset")?;
    hf.first_footer_preset = preset("firstFooterPreset")?;
    for (key, sides) in [
        ("header", &mut hf.header),
        ("footer", &mut hf.footer),
        ("evenHeader", &mut hf.even_header),
        ("evenFooter", &mut hf.even_footer),
        ("firstHeader", &mut hf.first_header),
        ("firstFooter", &mut hf.first_footer),
    ] {
        if let Some(value) = field(obj, key) {
            *sides = parse_hf_sides(value, &format!("headerFooter.{key}"))?;
        }
    }
    if let Some(value) = field(obj, "pictures").filter(|v| !matches!(v, StrictJsonValue::Null)) {
        let pictures = value
            .as_object()
            .ok_or_else(|| bad("headerFooter.pictures"))?;
        for (variant, variant_value) in pictures {
            if !HfSlot::VARIANTS.contains(&variant.as_str()) {
                return Err(bad("headerFooter.pictures"));
            }
            let sides = variant_value
                .as_object()
                .ok_or_else(|| bad("headerFooter.pictures"))?;
            for (side, picture_value) in sides {
                if !HfSlot::SIDES.contains(&side.as_str()) {
                    return Err(bad("headerFooter.pictures"));
                }
                if matches!(picture_value, StrictJsonValue::Null) {
                    continue;
                }
                let slot = HfSlot::from_variant_side(variant, side)
                    .ok_or_else(|| bad("headerFooter.pictures"))?;
                hf.pictures.insert(slot, parse_hf_picture(picture_value)?);
            }
        }
    }
    if let Some(value) = field(obj, "picture").filter(|v| !matches!(v, StrictJsonValue::Null)) {
        let legacy = parse_hf_picture(value)?;
        let slots = hf.picture_token_slots();
        if slots.is_empty() {
            if hf.pictures.is_empty() {
                hf.pictures.insert(HfSlot::HeaderLeft, legacy);
            }
        } else {
            for slot in slots {
                hf.pictures.entry(slot).or_insert_with(|| legacy.clone());
            }
        }
    }
    if !hf.within_bounds() {
        return Err(bounds_error());
    }
    Ok(hf)
}

/// Reads the `page` object of a sheet into `styling`.
pub(crate) fn parse_page(
    obj: Obj<'_>,
    styling: &mut SheetStyling,
) -> Result<(), ConsorsOfficeError> {
    let Some(value) = field(obj, "page") else {
        return Ok(());
    };
    let page_obj = value.as_object().ok_or_else(|| bad("page"))?;
    let mut page = SheetPage {
        landscape: flag(page_obj, "landscape")?,
        center_horizontal: flag(page_obj, "centerH")?,
        center_vertical: flag(page_obj, "centerV")?,
        grid_lines: flag(page_obj, "grid")?,
        headings: flag(page_obj, "headings")?,
        ..SheetPage::default()
    };
    if let Some(v) = field(page_obj, "paper") {
        page.paper = Some(u16::try_from(number(Some(v), "paper")?).map_err(|_| bad("paper"))?);
    }
    if let Some(v) = field(page_obj, "margins") {
        page.margins = Some(parse_margins(v)?);
    }
    if let Some(v) = field(page_obj, "scale") {
        page.scale = parse_scale(v)?;
    }
    if let Some(v) = field(page_obj, "printArea") {
        page.print_area = parse_print_area(v)?;
    }
    if let Some(v) = field(page_obj, "titleRows") {
        page.title_rows = Some(parse_run(v, ROWS, "titleRows")?);
    }
    if let Some(v) = field(page_obj, "titleCols") {
        page.title_cols = Some(parse_run(v, COLS, "titleCols")?);
    }
    if let Some(v) = field(page_obj, "rowBreaks") {
        page.row_breaks = parse_breaks(v, ROWS, "rowBreaks")?;
    }
    if let Some(v) = field(page_obj, "colBreaks") {
        page.col_breaks = parse_breaks(v, COLS, "colBreaks")?;
    }
    if let Some(v) = field(page_obj, "firstPageNumber") {
        let n = number(Some(v), "firstPageNumber")?;
        if !(1..=MAX_FIRST_PAGE_NUMBER).contains(&n) {
            return Err(bad("firstPageNumber"));
        }
        page.first_page_number = Some(n);
    }
    if let Some(v) = field(page_obj, "printQuality") {
        let q = u16::try_from(number(Some(v), "printQuality")?).map_err(|_| bad("printQuality"))?;
        if !(1..=MAX_PRINT_QUALITY_DPI).contains(&q) {
            return Err(bad("printQuality"));
        }
        page.print_quality = Some(q);
    }
    if let Some(v) = field(page_obj, "headerFooter") {
        let hf = parse_header_footer(v)?;
        page.header_footer = (!hf.is_default()).then_some(hf);
    } else {
        // The page-layout inline editor writes the same header and footer at the top level too.
        let header = field(page_obj, "header");
        let footer = field(page_obj, "footer");
        if header.is_some() || footer.is_some() {
            let mut hf = HeaderFooter::default();
            if let Some(v) = header {
                hf.header = parse_hf_sides(v, "header")?;
            }
            if let Some(v) = footer {
                hf.footer = parse_hf_sides(v, "footer")?;
            }
            if !hf.within_bounds() {
                return Err(bounds_error());
            }
            page.header_footer = (!hf.is_default()).then_some(hf);
        }
    }
    if !page.within_bounds(ROWS, COLS) {
        return Err(bounds_error());
    }
    styling.page = page;
    Ok(())
}

fn page_json(page: &SheetPage) -> String {
    let mut out = String::from("{");
    let mut sep = "";
    let mut put = |out: &mut String, text: String| {
        let _ = write!(out, "{sep}{text}");
        sep = ",";
    };
    for (key, on) in [
        ("landscape", page.landscape),
        ("centerH", page.center_horizontal),
        ("centerV", page.center_vertical),
        ("grid", page.grid_lines),
        ("headings", page.headings),
    ] {
        if on {
            put(&mut out, format!("\"{key}\":true"));
        }
    }
    if let Some(code) = page.paper {
        put(&mut out, format!("\"paper\":{code}"));
    }
    if let Some(m) = page.margins {
        put(
            &mut out,
            format!(
                "\"margins\":{{\"left\":{},\"right\":{},\"top\":{},\"bottom\":{},\"header\":{},\"footer\":{}}}",
                m.left, m.right, m.top, m.bottom, m.header, m.footer
            ),
        );
    }
    match page.scale {
        PageScale::Percent(100) => {}
        PageScale::Percent(p) => put(&mut out, format!("\"scale\":{{\"percent\":{p}}}")),
        PageScale::Fit { width, height } => {
            put(
                &mut out,
                format!("\"scale\":{{\"fitWidth\":{width},\"fitHeight\":{height}}}"),
            );
        }
    }
    if let Some(n) = page.first_page_number {
        put(&mut out, format!("\"firstPageNumber\":{n}"));
    }
    if let Some(q) = page.print_quality {
        put(&mut out, format!("\"printQuality\":{q}"));
    }
    if let Some(hf) = &page.header_footer {
        put(
            &mut out,
            format!("\"headerFooter\":{}", header_footer_json(hf)),
        );
    }
    if !page.print_area.is_empty() {
        let items: Vec<String> = page
            .print_area
            .iter()
            .map(|b| format!("\"{}\"", b.to_a1()))
            .collect();
        put(&mut out, format!("\"printArea\":[{}]", items.join(",")));
    }
    if let Some((a, b)) = page.title_rows {
        put(&mut out, format!("\"titleRows\":[{},{}]", a + 1, b + 1));
    }
    if let Some((a, b)) = page.title_cols {
        put(&mut out, format!("\"titleCols\":[{},{}]", a + 1, b + 1));
    }
    for (key, breaks) in [
        ("rowBreaks", &page.row_breaks),
        ("colBreaks", &page.col_breaks),
    ] {
        if !breaks.is_empty() {
            let items: Vec<String> = breaks.iter().map(|b| (b + 1).to_string()).collect();
            put(&mut out, format!("\"{key}\":[{}]", items.join(",")));
        }
    }
    out.push('}');
    out
}

fn sides_json(sides: &HfSides) -> String {
    format!(
        "{{\"left\":{},\"center\":{},\"right\":{}}}",
        json_str(&sides.left),
        json_str(&sides.center),
        json_str(&sides.right)
    )
}

fn json_str(text: &str) -> String {
    let mut out = String::new();
    consorsoffice_formats::json_out::push_json_string(&mut out, text);
    out
}

fn header_footer_picture_json(picture: &HeaderFooterPicture) -> String {
    let (w, h) = picture.image.display_emu();
    let px = |emu: u64| ((emu + 4_762) / 9_525).max(1);
    let mut out = format!(
        "{{\"mime\":{},\"data\":{},\"widthPx\":{},\"heightPx\":{}",
        json_str(picture.image.format().mime()),
        json_str(&base64_codec::encode(picture.image.bytes())),
        px(w),
        px(h)
    );
    let crop = picture.image.layout().crop;
    if !crop.is_none() {
        let _ = write!(
            out,
            ",\"crop\":{{\"left\":{},\"top\":{},\"right\":{},\"bottom\":{}}}",
            crop.left, crop.top, crop.right, crop.bottom
        );
    }
    if picture.brightness != 0 {
        let _ = write!(out, ",\"brightness\":{}", picture.brightness);
    }
    out.push('}');
    out
}

fn header_footer_json(hf: &HeaderFooter) -> String {
    let mut out = String::from("{");
    let mut sep = "";
    let mut put = |out: &mut String, text: String| {
        let _ = write!(out, "{sep}{text}");
        sep = ",";
    };
    if hf.first_page_different {
        put(&mut out, "\"firstPageDifferent\":true".into());
    }
    if hf.odd_even_different {
        put(&mut out, "\"oddEvenDifferent\":true".into());
    }
    if !hf.scale_with_doc {
        put(&mut out, "\"scaleWithDoc\":false".into());
    }
    if !hf.align_with_margins {
        put(&mut out, "\"alignWithMargins\":false".into());
    }
    if let Some(p) = hf.header_preset {
        put(
            &mut out,
            format!("\"headerPreset\":{}", json_str(p.as_str())),
        );
    }
    if let Some(p) = hf.footer_preset {
        put(
            &mut out,
            format!("\"footerPreset\":{}", json_str(p.as_str())),
        );
    }
    for (key, preset) in [
        ("evenHeaderPreset", hf.even_header_preset),
        ("evenFooterPreset", hf.even_footer_preset),
        ("firstHeaderPreset", hf.first_header_preset),
        ("firstFooterPreset", hf.first_footer_preset),
    ] {
        if let Some(p) = preset {
            put(&mut out, format!("\"{key}\":{}", json_str(p.as_str())));
        }
    }
    for (key, sides) in [
        ("header", &hf.header),
        ("footer", &hf.footer),
        ("evenHeader", &hf.even_header),
        ("evenFooter", &hf.even_footer),
        ("firstHeader", &hf.first_header),
        ("firstFooter", &hf.first_footer),
    ] {
        if !sides.is_empty() {
            put(&mut out, format!("\"{key}\":{}", sides_json(sides)));
        }
    }
    if !hf.pictures.is_empty() {
        let mut variants = String::new();
        for variant in HfSlot::VARIANTS {
            let mut sides = String::new();
            for side in HfSlot::SIDES {
                let Some(slot) = HfSlot::from_variant_side(variant, side) else {
                    continue;
                };
                let Some(picture) = hf.pictures.get(&slot) else {
                    continue;
                };
                if !sides.is_empty() {
                    sides.push(',');
                }
                let _ = write!(sides, "\"{side}\":{}", header_footer_picture_json(picture));
            }
            if sides.is_empty() {
                continue;
            }
            if !variants.is_empty() {
                variants.push(',');
            }
            let _ = write!(variants, "\"{variant}\":{{{sides}}}");
        }
        put(&mut out, format!("\"pictures\":{{{variants}}}"));
    }
    out.push('}');
    out
}

/// The `page` of a request as JSON after `edit`: the print area and the repeated rows and columns follow the cells
/// (a range the edit shrinks to nothing is left out, as a deleted row leaves a merge).
pub(crate) fn moved_page_json(
    value: &StrictJsonValue,
    edit: &consorsoffice_formats::sheet_engine::AxisEdit,
) -> Result<String, ConsorsOfficeError> {
    let holder = vec![("page".to_string(), value.clone())];
    let mut styling = SheetStyling::default();
    parse_page(&holder, &mut styling)?;
    let page = &mut styling.page;
    page.print_area =
        consorsoffice_formats::sheet_engine::shift_boxes(&page.print_area, edit, false);
    // A repeated run is one contiguous block: an insertion inside it widens the block, not splits it. A scoped cell
    // edit leaves it alone, as it leaves whole-line breaks.
    let on_axis = |run: Option<(u32, u32)>, axis| {
        run.and_then(|r| {
            if edit.axis == axis && edit.cross.is_none() {
                edit.shift_span(r.0, r.1)
            } else {
                Some(r)
            }
        })
    };
    page.title_rows = on_axis(
        page.title_rows,
        consorsoffice_formats::sheet_engine::Axis::Row,
    );
    page.title_cols = on_axis(
        page.title_cols,
        consorsoffice_formats::sheet_engine::Axis::Col,
    );
    // A break sits before a line: it moves with the line and goes with it when the line is deleted. A column-bounded edit
    // leaves the breaks of whole lines alone. A break that lands on the first line (the lines above it were deleted) or past the
    // sheet is no break: the page reads its own output again, and only lines 2 and after are accepted.
    let moved = |breaks: &[u32], axis, limit: u32| -> Vec<u32> {
        if edit.axis != axis {
            return breaks.to_vec();
        }
        let mut out: Vec<u32> = breaks
            .iter()
            .filter_map(|&b| {
                consorsoffice_formats::sheet_engine::shift_runs(&[(b, b)], edit)
                    .first()
                    .map(|run| run.0)
            })
            .filter(|&b| (1..limit).contains(&b))
            .collect();
        out.sort_unstable();
        out.dedup();
        out
    };
    page.row_breaks = moved(
        &page.row_breaks,
        consorsoffice_formats::sheet_engine::Axis::Row,
        ROWS,
    );
    page.col_breaks = moved(
        &page.col_breaks,
        consorsoffice_formats::sheet_engine::Axis::Col,
        COLS,
    );
    if !page.within_bounds(ROWS, COLS) {
        return Err(bounds_error());
    }
    Ok(page_json(page))
}

/// `,"page":{..}` when the setup is not the default.
pub(crate) fn write_page(out: &mut String, styling: &SheetStyling) {
    if !styling.page.is_default() {
        let _ = write!(out, ",\"page\":{}", page_json(&styling.page));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(text: &str) -> Result<SheetStyling, ConsorsOfficeError> {
        let json = StrictJsonValue::parse(text).unwrap();
        let mut styling = SheetStyling::default();
        parse_page(json.as_object().unwrap(), &mut styling).map(|()| styling)
    }

    const FULL: &str = r#"{"page":{"landscape":true,"centerH":true,"centerV":true,"grid":true,"headings":true,"paper":8,"margins":{"left":500,"right":600,"top":800,"bottom":900,"header":250,"footer":350},"scale":{"fitWidth":1,"fitHeight":0},"printArea":["A1:D10","F15"],"titleRows":[1,2],"titleCols":[1,1]}}"#;

    #[test]
    fn a_setup_round_trips_through_json() {
        let styling = read(FULL).unwrap();
        assert!(styling.page.landscape);
        assert_eq!(
            styling.page.scale,
            PageScale::Fit {
                width: 1,
                height: 0
            }
        );
        assert_eq!(styling.page.print_area.len(), 2);
        let mut out = String::new();
        write_page(&mut out, &styling);
        assert_eq!(out, format!(",{}", &FULL[1..FULL.len() - 1]));
        assert_eq!(read(&format!("{{{}}}", &out[1..])).unwrap(), styling);
        let mut none = String::new();
        write_page(&mut none, &SheetStyling::default());
        assert_eq!(none, "");
    }

    #[test]
    fn hostile_setups_are_refused() {
        for text in [
            r#"{"page":[]}"#,
            r#"{"page":{"landscape":1}}"#,
            r#"{"page":{"scale":{"percent":9}}}"#,
            r#"{"page":{"scale":{"percent":401}}}"#,
            r#"{"page":{"scale":{"percent":-5}}}"#,
            r#"{"page":{"scale":{"percent":1.5}}}"#,
            r#"{"page":{"scale":{"fitWidth":1}}}"#,
            r#"{"page":{"scale":{"fitWidth":1001,"fitHeight":1}}}"#,
            r#"{"page":{"scale":{"fitWidth":70000,"fitHeight":1}}}"#,
            r#"{"page":{"paper":0}}"#,
            r#"{"page":{"paper":119}}"#,
            r#"{"page":{"paper":70000}}"#,
            r#"{"page":{"margins":{"left":-1,"right":1,"top":1,"bottom":1,"header":1,"footer":1}}}"#,
            r#"{"page":{"margins":{"left":22001,"right":1,"top":1,"bottom":1,"header":1,"footer":1}}}"#,
            r#"{"page":{"margins":{"left":1}}}"#,
            r#"{"page":{"margins":[1,2,3,4,5,6]}}"#,
            r#"{"page":{"printArea":"A1"}}"#,
            r#"{"page":{"printArea":["A1:"]}}"#,
            r#"{"page":{"printArea":["B2:A1:C3"]}}"#,
            r#"{"page":{"printArea":[7]}}"#,
            r#"{"page":{"titleRows":[3,2]}}"#,
            r#"{"page":{"titleRows":[0,2]}}"#,
            r#"{"page":{"titleRows":[1,1048577]}}"#,
            r#"{"page":{"titleRows":[1,257]}}"#,
            r#"{"page":{"titleRows":[1,5000]}}"#,
            r#"{"page":{"titleCols":[1,65]}}"#,
            r#"{"page":{"titleCols":[1]}}"#,
            r#"{"page":{"titleCols":["A","B"]}}"#,
        ] {
            assert!(read(text).is_err(), "{text}");
        }
        let many = (0..65)
            .map(|i| format!("\"A{}\"", i + 1))
            .collect::<Vec<_>>()
            .join(",");
        assert!(read(&format!("{{\"page\":{{\"printArea\":[{many}]}}}}")).is_err());
        let edge = (0..64)
            .map(|i| format!("\"A{}\"", i + 1))
            .collect::<Vec<_>>()
            .join(",");
        assert!(read(&format!("{{\"page\":{{\"printArea\":[{edge}]}}}}")).is_ok());
        assert!(read(
            r#"{"page":{"titleRows":[1,256],"titleCols":[1,64],"scale":{"percent":400}}}"#
        )
        .is_ok());
    }

    #[test]
    fn manual_breaks_round_trip_sorted_and_hostile_lists_are_refused() {
        let styling = read(r#"{"page":{"rowBreaks":[31,11,11],"colBreaks":[5]}}"#).unwrap();
        assert_eq!(styling.page.row_breaks, vec![10, 30]);
        assert_eq!(styling.page.col_breaks, vec![4]);
        assert_eq!(
            page_json(&styling.page),
            r#"{"rowBreaks":[11,31],"colBreaks":[5]}"#
        );
        for text in [
            r#"{"page":{"rowBreaks":[1]}}"#,
            r#"{"page":{"rowBreaks":[0]}}"#,
            r#"{"page":{"rowBreaks":[1048577]}}"#,
            r#"{"page":{"colBreaks":[16385]}}"#,
            r#"{"page":{"rowBreaks":"7"}}"#,
            r#"{"page":{"rowBreaks":["x"]}}"#,
        ] {
            assert!(read(text).is_err(), "{text}");
        }
        let many = (2..=1030)
            .map(|i| i.to_string())
            .collect::<Vec<_>>()
            .join(",");
        assert!(read(&format!("{{\"page\":{{\"rowBreaks\":[{many}]}}}}")).is_err());
    }

    #[test]
    fn manual_breaks_move_with_their_lines_when_rows_or_columns_are_edited() {
        use consorsoffice_formats::sheet_engine::{Axis, AxisEdit, EditKind};
        let page = StrictJsonValue::parse(r#"{"rowBreaks":[11,21],"colBreaks":[5]}"#).unwrap();
        let moved = |axis, kind, at, count| {
            moved_page_json(&page, &AxisEdit::new(axis, kind, at, count).unwrap()).unwrap()
        };
        assert_eq!(
            moved(Axis::Row, EditKind::Insert, 5, 2),
            r#"{"rowBreaks":[13,23],"colBreaks":[5]}"#
        );
        assert_eq!(
            moved(Axis::Row, EditKind::Delete, 10, 1),
            r#"{"rowBreaks":[20],"colBreaks":[5]}"#
        );
        assert_eq!(
            moved(Axis::Col, EditKind::Insert, 0, 1),
            r#"{"rowBreaks":[11,21],"colBreaks":[6]}"#
        );
    }

    #[test]
    fn a_break_that_reaches_the_first_line_goes_so_the_answer_can_be_read_again() {
        use consorsoffice_formats::sheet_engine::{Axis, AxisEdit, EditKind};
        // rowBreaks [3] (before row 3), rows 1 and 2 deleted: the break would be before row 1
        let page = StrictJsonValue::parse(r#"{"rowBreaks":[3,9],"colBreaks":[3]}"#).unwrap();
        let moved = |axis, kind, at, count| {
            moved_page_json(&page, &AxisEdit::new(axis, kind, at, count).unwrap()).unwrap()
        };
        let rows = moved(Axis::Row, EditKind::Delete, 0, 2);
        assert_eq!(rows, r#"{"rowBreaks":[7],"colBreaks":[3]}"#);
        let cols = moved(Axis::Col, EditKind::Delete, 0, 2);
        assert_eq!(cols, r#"{"rowBreaks":[3,9]}"#);
        // what the edit answers is accepted by the next read
        for text in [rows, cols] {
            let json = StrictJsonValue::parse(&format!("{{\"page\":{text}}}")).unwrap();
            let mut styling = SheetStyling::default();
            assert!(
                parse_page(json.as_object().unwrap(), &mut styling).is_ok(),
                "{text}"
            );
        }
    }

    #[test]
    fn the_print_area_and_repeated_lines_follow_an_edit_of_the_rows_and_columns() {
        use consorsoffice_formats::sheet_engine::{Axis, AxisEdit, EditKind};
        let page = StrictJsonValue::parse(
            r#"{"printArea":["B2:D10"],"titleRows":[1,2],"titleCols":[2,3],"landscape":true}"#,
        )
        .unwrap();
        let moved = |axis, kind, at, count| {
            moved_page_json(&page, &AxisEdit::new(axis, kind, at, count).unwrap()).unwrap()
        };
        // two rows inserted above row 3 (0-based 2): the area grows by two rows, the title rows (1-2) stay
        assert_eq!(
            moved(Axis::Row, EditKind::Insert, 2, 2),
            r#"{"landscape":true,"printArea":["B2:D12"],"titleRows":[1,2],"titleCols":[2,3]}"#
        );
        // the first row deleted: the area and the titles move up
        assert_eq!(
            moved(Axis::Row, EditKind::Delete, 0, 1),
            r#"{"landscape":true,"printArea":["B1:D9"],"titleRows":[1,1],"titleCols":[2,3]}"#
        );
        // both title rows deleted: the repeated rows are gone
        assert_eq!(
            moved(Axis::Row, EditKind::Delete, 0, 2),
            r#"{"landscape":true,"printArea":["B1:D8"],"titleCols":[2,3]}"#
        );
        // a column inserted before B: the area and the title columns move right
        assert_eq!(
            moved(Axis::Col, EditKind::Insert, 0, 1),
            r#"{"landscape":true,"printArea":["C2:E10"],"titleRows":[1,2],"titleCols":[3,4]}"#
        );
        // rows inserted inside the repeated rows widen them instead of dropping the tail of the block
        let wide = StrictJsonValue::parse(
            r#"{"titleRows":[1,3],"titleCols":[1,3],"printArea":["A1:C3"]}"#,
        )
        .unwrap();
        let moved_wide = |axis, kind, at, count| {
            moved_page_json(&wide, &AxisEdit::new(axis, kind, at, count).unwrap()).unwrap()
        };
        assert_eq!(
            moved_wide(Axis::Row, EditKind::Insert, 1, 2),
            r#"{"printArea":["A1:C5"],"titleRows":[1,5],"titleCols":[1,3]}"#
        );
        assert_eq!(
            moved_wide(Axis::Col, EditKind::Insert, 1, 1),
            r#"{"printArea":["A1:D3"],"titleRows":[1,3],"titleCols":[1,4]}"#
        );
        // a scoped cell edit moves neither the repeated rows nor their columns
        let scoped = AxisEdit::new(Axis::Row, EditKind::Insert, 1, 1)
            .unwrap()
            .with_cols(0, 0)
            .unwrap();
        assert_eq!(
            moved_page_json(&wide, &scoped).unwrap(),
            r#"{"printArea":["A1:C3"],"titleRows":[1,3],"titleCols":[1,3]}"#
        );
        // an insertion that would grow the block past its bound is refused, not written out unreadable
        let full = StrictJsonValue::parse(r#"{"titleRows":[1,256],"titleCols":[1,64]}"#).unwrap();
        let over = AxisEdit::new(Axis::Row, EditKind::Insert, 10, 1).unwrap();
        assert!(moved_page_json(&full, &over).is_err());
        let shifted = AxisEdit::new(Axis::Row, EditKind::Insert, 0, 1).unwrap();
        assert_eq!(
            moved_page_json(&full, &shifted).unwrap(),
            r#"{"titleRows":[2,257],"titleCols":[1,64]}"#
        );
        let err = read(r#"{"page":{"scale":{"percent":9}}}"#).unwrap_err();
        assert!(err.to_string().contains("페이지 설정"));
    }

    const PNG_1X1: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

    #[test]
    fn header_footer_pictures_round_trip_by_slot_and_legacy_single_picture_expands_to_tokens() {
        let json = format!(
            r#"{{"page":{{"headerFooter":{{"header":{{"left":"&[그림]","center":"","right":"&[그림]"}},"footer":{{"left":"","center":"&[그림]","right":""}},"pictures":{{"header":{{"left":{{"mime":"image/png","data":"{png}","widthPx":40,"heightPx":20,"brightness":25}}}},"footer":{{"center":{{"mime":"image/png","data":"{png}","widthPx":12,"heightPx":8}}}}}}}}}}}}"#,
            png = PNG_1X1
        );
        let styling = read(&json).unwrap();
        let hf = styling.page.header_footer.as_ref().unwrap();
        assert_eq!(hf.pictures.len(), 2);
        assert_eq!(hf.pictures[&HfSlot::HeaderLeft].brightness, 25);
        assert_eq!(
            hf.pictures[&HfSlot::FooterCenter].image.display_emu(),
            (12 * 9_525, 8 * 9_525)
        );
        let mut out = String::new();
        write_page(&mut out, &styling);
        assert!(
            out.contains(r#""pictures":{"header":{"left":{"mime":"image/png""#),
            "{out}"
        );
        assert!(
            out.contains(r#""footer":{"center":{"mime":"image/png""#),
            "{out}"
        );
        let again = read(&format!("{{{}}}", &out[1..])).unwrap();
        assert_eq!(again, styling);

        let legacy = format!(
            r#"{{"page":{{"headerFooter":{{"header":{{"left":"&[그림]"}},"footer":{{"center":"&[그림]"}},"picture":{{"mime":"image/png","data":"{png}","widthPx":30,"heightPx":15}}}}}}}}"#,
            png = PNG_1X1
        );
        let styling = read(&legacy).unwrap();
        let hf = styling.page.header_footer.as_ref().unwrap();
        assert_eq!(hf.pictures.len(), 2);
        assert!(hf.pictures.contains_key(&HfSlot::HeaderLeft));
        assert!(hf.pictures.contains_key(&HfSlot::FooterCenter));
        assert_eq!(
            hf.pictures[&HfSlot::HeaderLeft].image.display_emu(),
            (30 * 9_525, 15 * 9_525)
        );
    }

    #[test]
    fn hostile_header_footer_picture_maps_are_refused() {
        for text in [
            r#"{"page":{"headerFooter":{"pictures":[]}}}"#.to_string(),
            format!(
                r#"{{"page":{{"headerFooter":{{"pictures":{{"bogus":{{"left":{{"mime":"image/png","data":"{PNG_1X1}"}}}}}}}}}}}}"#
            ),
            format!(
                r#"{{"page":{{"headerFooter":{{"pictures":{{"header":{{"middle":{{"mime":"image/png","data":"{PNG_1X1}"}}}}}}}}}}}}"#
            ),
            r#"{"page":{"headerFooter":{"pictures":{"header":{"left":{"mime":"image/png","data":"not base64!"}}}}}}"#
                .to_string(),
        ] {
            assert!(read(&text).is_err(), "{text}");
        }
    }
}
