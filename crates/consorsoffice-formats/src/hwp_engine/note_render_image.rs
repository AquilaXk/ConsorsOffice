//! PD-1199: pixel transforms for note-scoped pictures (crop, tone effects, flip and rotation).
//!
//! The transformed bitmap is encoded back to PNG in the inline `drawImage` op, so the studio
//! Canvas2D renderer, v2 SVG/PNG/PDF output and control-layout boxes all agree without adding
//! new op types to shared renderers.

use base64::Engine as _;
use image::{imageops, Rgba, RgbaImage};
use serde_json::{json, Map, Value};

use super::note_props::encode_png_bytes;

const MAX_IMAGE_BASE64_CHARS: usize = 24 * 1024 * 1024;
const MAX_IMAGE_SIDE_PX: u32 = 8192;
const MAX_IMAGE_PIXELS: u64 = 32_000_000;
const ROTATE_SUPERSAMPLE: f64 = 2.0;
const MAX_ROTATE_TARGET_PX: u32 = 4_096;

fn fnum(props: &Map<String, Value>, key: &str) -> f64 {
    props.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

fn shift_op(op: &mut Map<String, Value>, dx: f64, dy: f64) {
    for (key, add) in [("x", dx), ("y", dy)] {
        if let Some(value) = op.get_mut(key) {
            if let Some(number) = value.as_f64() {
                *value = json!(number + add);
            }
        }
    }
}

fn crop_image(image: RgbaImage, props: &Map<String, Value>, model_size: (i32, i32)) -> RgbaImage {
    let (w, h) = (image.width(), image.height());
    let orig_w = {
        let stored = fnum(props, "originalWidth");
        if stored > 0.0 {
            stored
        } else {
            f64::from(model_size.0.max(1))
        }
    };
    let orig_h = {
        let stored = fnum(props, "originalHeight");
        if stored > 0.0 {
            stored
        } else {
            f64::from(model_size.1.max(1))
        }
    };
    let fraction =
        |key: &str, orig: f64| -> f64 { (fnum(props, key) / orig.max(1.0)).clamp(0.0, 0.95) };
    let left = (fraction("cropLeft", orig_w) * f64::from(w)).round() as u32;
    let right = (fraction("cropRight", orig_w) * f64::from(w)).round() as u32;
    let top = (fraction("cropTop", orig_h) * f64::from(h)).round() as u32;
    let bottom = (fraction("cropBottom", orig_h) * f64::from(h)).round() as u32;
    if left + right >= w || top + bottom >= h || (left | right | top | bottom) == 0 {
        return image;
    }
    let crop_w = (w - left - right).max(1);
    let crop_h = (h - top - bottom).max(1);
    imageops::crop_imm(&image, left, top, crop_w, crop_h).to_image()
}

fn apply_effects(image: &mut RgbaImage, props: &Map<String, Value>) {
    let effect = props
        .get("effect")
        .and_then(Value::as_str)
        .unwrap_or("RealPic")
        .to_ascii_lowercase();
    let gray = effect == "grayscale";
    let black_white = effect == "blackwhite";
    let brightness = fnum(props, "brightness").clamp(-100.0, 100.0) * 2.55;
    let contrast = fnum(props, "contrast").clamp(-100.0, 100.0);
    let contrast_factor = (259.0 * (contrast + 255.0)) / (255.0 * (259.0 - contrast));
    let transparency = fnum(props, "transparency").clamp(0.0, 100.0);
    if !gray
        && !black_white
        && brightness.abs() < 1e-9
        && contrast.abs() < 1e-9
        && transparency <= 0.0
    {
        return;
    }
    for pixel in image.pixels_mut() {
        let [r, g, b, a] = pixel.0;
        let (mut nr, mut ng, mut nb) = (f64::from(r), f64::from(g), f64::from(b));
        if gray || black_white {
            let luma = 0.299 * nr + 0.587 * ng + 0.114 * nb;
            if black_white {
                let value = if luma >= 128.0 { 255.0 } else { 0.0 };
                nr = value;
                ng = value;
                nb = value;
            } else {
                nr = luma;
                ng = luma;
                nb = luma;
            }
        }
        if brightness.abs() > 1e-9 || contrast.abs() > 1e-9 {
            nr = (nr - 128.0) * contrast_factor + 128.0 + brightness;
            ng = (ng - 128.0) * contrast_factor + 128.0 + brightness;
            nb = (nb - 128.0) * contrast_factor + 128.0 + brightness;
        }
        let alpha = if transparency > 0.0 {
            (f64::from(a) * (100.0 - transparency) / 100.0).round()
        } else {
            f64::from(a)
        };
        *pixel = Rgba([
            nr.round().clamp(0.0, 255.0) as u8,
            ng.round().clamp(0.0, 255.0) as u8,
            nb.round().clamp(0.0, 255.0) as u8,
            alpha.clamp(0.0, 255.0) as u8,
        ]);
    }
}

fn sample_bilinear(image: &RgbaImage, x: f64, y: f64) -> [u8; 4] {
    let (w, h) = (image.width() as f64, image.height() as f64);
    if x < -0.5 || y < -0.5 || x > w - 0.5 || y > h - 0.5 {
        return [0, 0, 0, 0];
    }
    let x = x.clamp(0.0, w - 1.0);
    let y = y.clamp(0.0, h - 1.0);
    let x0 = x.floor() as u32;
    let y0 = y.floor() as u32;
    let x1 = (x0 + 1).min(image.width().saturating_sub(1));
    let y1 = (y0 + 1).min(image.height().saturating_sub(1));
    let fx = x - f64::from(x0);
    let fy = y - f64::from(y0);
    let p00 = image.get_pixel(x0, y0).0;
    let p10 = image.get_pixel(x1, y0).0;
    let p01 = image.get_pixel(x0, y1).0;
    let p11 = image.get_pixel(x1, y1).0;
    let mut out = [0u8; 4];
    for channel in 0..4 {
        let top = f64::from(p00[channel]) * (1.0 - fx) + f64::from(p10[channel]) * fx;
        let bottom = f64::from(p01[channel]) * (1.0 - fx) + f64::from(p11[channel]) * fx;
        out[channel] = (top * (1.0 - fy) + bottom * fy).round().clamp(0.0, 255.0) as u8;
    }
    out
}

fn rotate_rgba(image: RgbaImage, angle_deg: f64) -> RgbaImage {
    let angle = angle_deg.rem_euclid(360.0);
    if angle.abs() < 1e-6 || (angle - 360.0).abs() < 1e-6 {
        return image;
    }
    let rad = angle.to_radians();
    let (sin, cos) = rad.sin_cos();
    let (w, h) = (image.width(), image.height());
    let new_w = ((f64::from(w) * cos.abs()) + (f64::from(h) * sin.abs()))
        .ceil()
        .max(1.0) as u32;
    let new_h = ((f64::from(w) * sin.abs()) + (f64::from(h) * cos.abs()))
        .ceil()
        .max(1.0) as u32;
    let mut out = RgbaImage::new(new_w, new_h);
    let cx = (f64::from(w) - 1.0) * 0.5;
    let cy = (f64::from(h) - 1.0) * 0.5;
    let ncx = (f64::from(new_w) - 1.0) * 0.5;
    let ncy = (f64::from(new_h) - 1.0) * 0.5;
    for y in 0..new_h {
        let dy = f64::from(y) - ncy;
        for x in 0..new_w {
            let dx = f64::from(x) - ncx;
            let sx = dx * cos + dy * sin + cx;
            let sy = -dx * sin + dy * cos + cy;
            out.put_pixel(x, y, Rgba(sample_bilinear(&image, sx, sy)));
        }
    }
    out
}

/// Applies crop/effects/flip/rotation/shift to one `drawImage` op in place. Unsupported image
/// data leaves the pixels untouched and still applies the offset shift.
pub(crate) fn transform_picture_op(
    op: &mut Map<String, Value>,
    props: &Map<String, Value>,
    shift_x: f64,
    shift_y: f64,
    model_size: (i32, i32),
) {
    let mime = op.get("mime").and_then(Value::as_str).unwrap_or("");
    let encoded = op
        .get("data_base64")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if encoded.is_empty() || encoded.len() > MAX_IMAGE_BASE64_CHARS {
        shift_op(op, shift_x, shift_y);
        return;
    }
    let Some(bytes) = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .ok()
    else {
        shift_op(op, shift_x, shift_y);
        return;
    };
    let lower_mime = mime.to_ascii_lowercase();
    if !matches!(
        lower_mime.as_str(),
        "image/png" | "image/jpeg" | "image/jpg" | "image/bmp" | "image/x-ms-bmp"
    ) {
        shift_op(op, shift_x, shift_y);
        return;
    }
    let Ok(decoded) = image::load_from_memory(&bytes) else {
        shift_op(op, shift_x, shift_y);
        return;
    };
    if decoded.width() == 0
        || decoded.height() == 0
        || decoded.width() > MAX_IMAGE_SIDE_PX
        || decoded.height() > MAX_IMAGE_SIDE_PX
        || u64::from(decoded.width()) * u64::from(decoded.height()) > MAX_IMAGE_PIXELS
    {
        shift_op(op, shift_x, shift_y);
        return;
    }
    let original = decoded.to_rgba8();
    let cropped = crop_image(original, props, model_size);
    let mut processed = cropped;
    apply_effects(&mut processed, props);
    if props
        .get("horzFlip")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        processed = imageops::flip_horizontal(&processed);
    }
    if props
        .get("vertFlip")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        processed = imageops::flip_vertical(&processed);
    }

    let rotation = fnum(props, "rotationAngle");
    let (Some(orig_x), Some(orig_y), Some(orig_w), Some(orig_h)) = (
        op.get("x").and_then(Value::as_f64),
        op.get("y").and_then(Value::as_f64),
        op.get("width").and_then(Value::as_f64),
        op.get("height").and_then(Value::as_f64),
    ) else {
        shift_op(op, shift_x, shift_y);
        return;
    };
    let rotated = if rotation.abs() > 1e-6 {
        let target_w = (orig_w * ROTATE_SUPERSAMPLE)
            .round()
            .clamp(1.0, f64::from(MAX_ROTATE_TARGET_PX)) as u32;
        let target_h = (orig_h * ROTATE_SUPERSAMPLE)
            .round()
            .clamp(1.0, f64::from(MAX_ROTATE_TARGET_PX)) as u32;
        let resized = if processed.width() == target_w && processed.height() == target_h {
            processed
        } else {
            imageops::resize(
                &processed,
                target_w,
                target_h,
                imageops::FilterType::Triangle,
            )
        };
        let rotated = rotate_rgba(resized, rotation);
        let draw_w = f64::from(rotated.width()) / ROTATE_SUPERSAMPLE;
        let draw_h = f64::from(rotated.height()) / ROTATE_SUPERSAMPLE;
        let center_x = orig_x + orig_w * 0.5 + shift_x;
        let center_y = orig_y + orig_h * 0.5 + shift_y;
        op.insert("x".to_string(), json!(center_x - draw_w * 0.5));
        op.insert("y".to_string(), json!(center_y - draw_h * 0.5));
        op.insert("width".to_string(), json!(draw_w));
        op.insert("height".to_string(), json!(draw_h));
        rotated
    } else {
        shift_op(op, shift_x, shift_y);
        processed
    };
    if let Some(png) = encode_png_bytes(&rotated) {
        op.insert("mime".to_string(), json!("image/png"));
        op.insert(
            "data_base64".to_string(),
            json!(base64::engine::general_purpose::STANDARD.encode(png)),
        );
    }
}
