//! PDF image XObjects for [`crate::RichImage`]: JPEG streams pass through as `DCTDecode`; PNG
//! `IDAT` data of opaque images passes through as `FlateDecode` with PNG predictors; PNG images
//! with an alpha channel are split into a color stream and a `/SMask` gray stream. Palette,
//! interlaced and 16-bit PNG files (and CMYK JPEG) are not embedded; the caller prints the
//! alternative text instead.

use crate::rich_image_probe::{
    png_idat_stream, probe_jpeg, probe_png, PngHeader, PNG_COLOR_PALETTE,
};
use crate::{deflate_zlib, inflate_zlib, RichImage, RichImageFormat};
use ::pdf_writer::types::Predictor;
use ::pdf_writer::{Filter, Finish, Pdf, Ref};

/// Largest pixel count whose alpha channel is decoded and split (bounds decode memory).
const PDF_MAX_ALPHA_PIXELS: u64 = 16_000_000;
const GRAY_COMPONENTS: u8 = 1;
const RGB_COMPONENTS: u8 = 3;
const PNG_FILTER_NONE: u8 = 0;
const PNG_FILTER_SUB: u8 = 1;
const PNG_FILTER_UP: u8 = 2;
const PNG_FILTER_AVERAGE: u8 = 3;
const PNG_FILTER_PAETH: u8 = 4;

/// How the samples of an image XObject are compressed.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum ImageCodec {
    /// A JPEG file's bytes, as they are.
    Dct,
    /// Deflate data; `predictor` is set when it still carries PNG scanline filters.
    Flate { predictor: Option<PngPredictor> },
}

/// The `/DecodeParms` of PNG data passed through with its scanline filters.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) struct PngPredictor {
    pub colors: u8,
    pub columns: u32,
}

/// An image XObject: its sample format, stream bytes and optional soft mask.
pub(crate) struct PdfImageObject {
    pub width: u32,
    pub height: u32,
    pub gray: bool,
    pub bits: u8,
    pub codec: ImageCodec,
    pub data: Vec<u8>,
    pub soft_mask: Option<Box<PdfImageObject>>,
}

impl PdfImageObject {
    /// Writes the picture as object `id`, pointing at `mask` for its soft mask, and the soft mask
    /// itself as object `mask`.
    pub(crate) fn write(&self, pdf: &mut Pdf, id: Ref, mask: Option<Ref>) {
        let mut image = pdf.image_xobject(id, &self.data);
        image.width(to_i32(self.width)).height(to_i32(self.height));
        if self.gray {
            image.color_space().device_gray();
        } else {
            image.color_space().device_rgb();
        }
        image.bits_per_component(i32::from(self.bits));
        match self.codec {
            ImageCodec::Dct => {
                image.filter(Filter::DctDecode);
            }
            ImageCodec::Flate { predictor } => {
                image.filter(Filter::FlateDecode);
                if let Some(predictor) = predictor {
                    image
                        .decode_parms()
                        .predictor(Predictor::PngOptimum)
                        .colors(i32::from(predictor.colors))
                        .bits_per_component(i32::from(self.bits))
                        .columns(to_i32(predictor.columns));
                }
            }
        }
        if let Some(mask) = mask {
            image.s_mask(mask);
        }
        image.finish();
        if let (Some(mask), Some(soft)) = (mask, self.soft_mask.as_deref()) {
            soft.write(pdf, mask, None);
        }
    }
}

/// Picture sizes are bounded by the probes (`rich_image_probe.rs`), far below `i32::MAX`.
fn to_i32(value: u32) -> i32 {
    i32::try_from(value).unwrap_or(i32::MAX)
}

/// Optional monochrome tone applied when embedding an 8-bit PNG XObject into slide PDFs.
#[derive(Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum PdfImageTone {
    #[default]
    Color,
    Grayscale,
    BlackAndWhite,
}

/// Builds the XObject for `img`, or `None` when the picture must be replaced by its alt text.
pub(crate) fn pdf_image_object(img: &RichImage) -> Option<PdfImageObject> {
    pdf_image_object_with_tone(img, PdfImageTone::Color)
}

/// Builds the XObject for `img`, converting 8-bit PNGs to `DeviceGray` (luma or 160-threshold B&W)
/// when requested. Pass-through `DCTDecode` JPEGs and oversized/sub-8-bit PNGs stay lossless.
pub(crate) fn pdf_image_object_with_tone(
    img: &RichImage,
    tone: PdfImageTone,
) -> Option<PdfImageObject> {
    match img.format() {
        RichImageFormat::Jpeg => jpeg_object(img.bytes()),
        RichImageFormat::Png => png_object_with_tone(img.bytes(), tone),
    }
}

fn jpeg_object(bytes: &[u8]) -> Option<PdfImageObject> {
    let header = probe_jpeg(bytes).ok()?;
    let gray = match header.components {
        GRAY_COMPONENTS => true,
        RGB_COMPONENTS => false,
        _ => return None,
    };
    Some(PdfImageObject {
        width: header.width,
        height: header.height,
        gray,
        bits: 8,
        codec: ImageCodec::Dct,
        data: bytes.to_vec(),
        soft_mask: None,
    })
}

fn png_object_with_tone(bytes: &[u8], tone: PdfImageTone) -> Option<PdfImageObject> {
    let header = probe_png(bytes).ok()?;
    if header.interlaced || header.color_type == PNG_COLOR_PALETTE || header.bit_depth > 8 {
        return None;
    }
    if tone != PdfImageTone::Color
        && header.bit_depth == 8
        && u64::from(header.width) * u64::from(header.height) <= PDF_MAX_ALPHA_PIXELS
    {
        return png_monochrome_object(bytes, &header, tone);
    }
    if header.has_alpha_channel() {
        png_alpha_object(bytes, &header)
    } else {
        Some(png_opaque_object(bytes, &header))
    }
}

fn png_monochrome_object(
    bytes: &[u8],
    header: &PngHeader,
    tone: PdfImageTone,
) -> Option<PdfImageObject> {
    let bytes_per_pixel = header.channels();
    let row_bytes = header.row_bytes()?;
    let stride = row_bytes.checked_add(1)?;
    let expected = stride.checked_mul(header.height as usize)?;
    let mut raw = inflate_zlib(&png_idat_stream(bytes), expected).ok()?;
    if raw.len() != expected {
        return None;
    }
    unfilter_scanlines(&mut raw, row_bytes, bytes_per_pixel)?;
    let has_alpha = header.has_alpha_channel();
    let color_channels = if has_alpha {
        bytes_per_pixel.checked_sub(1)?
    } else {
        bytes_per_pixel
    };
    let rows = raw.len() / stride;
    let pixels_per_row = (stride - 1) / bytes_per_pixel;
    let mut gray = Vec::with_capacity(rows * pixels_per_row);
    let mut alpha = if has_alpha {
        Vec::with_capacity(rows * pixels_per_row)
    } else {
        Vec::new()
    };
    for row in raw.chunks_exact(stride) {
        for pixel in row[1..].chunks_exact(bytes_per_pixel) {
            let luma = if color_channels >= 3 {
                ((u16::from(pixel[0]) * 77 + u16::from(pixel[1]) * 150 + u16::from(pixel[2]) * 29)
                    >> 8) as u8
            } else {
                pixel[0]
            };
            let mapped = match tone {
                PdfImageTone::Color | PdfImageTone::Grayscale => luma,
                PdfImageTone::BlackAndWhite => {
                    if luma >= 160 {
                        255
                    } else {
                        0
                    }
                }
            };
            gray.push(mapped);
            if has_alpha {
                alpha.push(pixel[bytes_per_pixel - 1]);
            }
        }
    }
    let soft_mask = has_alpha.then(|| {
        Box::new(PdfImageObject {
            width: header.width,
            height: header.height,
            gray: true,
            bits: 8,
            codec: ImageCodec::Flate { predictor: None },
            data: deflate_zlib(&alpha),
            soft_mask: None,
        })
    });
    Some(PdfImageObject {
        width: header.width,
        height: header.height,
        gray: true,
        bits: 8,
        codec: ImageCodec::Flate { predictor: None },
        data: deflate_zlib(&gray),
        soft_mask,
    })
}

fn png_opaque_object(bytes: &[u8], header: &PngHeader) -> PdfImageObject {
    let colors = header.channels();
    PdfImageObject {
        width: header.width,
        height: header.height,
        gray: colors == 1,
        bits: header.bit_depth,
        codec: ImageCodec::Flate {
            predictor: Some(PngPredictor {
                colors: colors as u8,
                columns: header.width,
            }),
        },
        data: png_idat_stream(bytes),
        soft_mask: None,
    }
}

fn png_alpha_object(bytes: &[u8], header: &PngHeader) -> Option<PdfImageObject> {
    if u64::from(header.width) * u64::from(header.height) > PDF_MAX_ALPHA_PIXELS {
        return None;
    }
    let bytes_per_pixel = header.channels();
    let row_bytes = header.row_bytes()?;
    let stride = row_bytes.checked_add(1)?;
    let expected = stride.checked_mul(header.height as usize)?;
    let mut raw = inflate_zlib(&png_idat_stream(bytes), expected).ok()?;
    if raw.len() != expected {
        return None;
    }
    unfilter_scanlines(&mut raw, row_bytes, bytes_per_pixel)?;
    let (color, alpha) = split_alpha(&raw, stride, bytes_per_pixel);
    let plane = |gray: bool, samples: &[u8], soft_mask| PdfImageObject {
        width: header.width,
        height: header.height,
        gray,
        bits: 8,
        codec: ImageCodec::Flate { predictor: None },
        data: deflate_zlib(samples),
        soft_mask,
    };
    let mask = plane(true, &alpha, None);
    Some(plane(bytes_per_pixel == 2, &color, Some(Box::new(mask))))
}

/// Separates unfiltered `[color..., alpha]` pixels into a color plane and an alpha plane.
fn split_alpha(raw: &[u8], stride: usize, bytes_per_pixel: usize) -> (Vec<u8>, Vec<u8>) {
    let rows = raw.len() / stride;
    let pixels_per_row = (stride - 1) / bytes_per_pixel;
    let mut color = Vec::with_capacity(rows * pixels_per_row * (bytes_per_pixel - 1));
    let mut alpha = Vec::with_capacity(rows * pixels_per_row);
    for row in raw.chunks_exact(stride) {
        for pixel in row[1..].chunks_exact(bytes_per_pixel) {
            color.extend_from_slice(&pixel[..bytes_per_pixel - 1]);
            alpha.push(pixel[bytes_per_pixel - 1]);
        }
    }
    (color, alpha)
}

/// Reverses the PNG scanline filters in place (8-bit samples; `bpp` bytes per pixel).
fn unfilter_scanlines(raw: &mut [u8], row_bytes: usize, bpp: usize) -> Option<()> {
    let stride = row_bytes + 1;
    let mut previous_start: Option<usize> = None;
    for row_start in (0..raw.len()).step_by(stride) {
        let (done, rest) = raw.split_at_mut(row_start);
        let filter = rest[0];
        let current = rest.get_mut(1..stride)?;
        let previous = previous_start.and_then(|s| done.get(s + 1..s + stride));
        unfilter_row(filter, current, previous, bpp)?;
        previous_start = Some(row_start);
    }
    Some(())
}

fn unfilter_row(filter: u8, cur: &mut [u8], prev: Option<&[u8]>, bpp: usize) -> Option<()> {
    match filter {
        PNG_FILTER_NONE => {}
        PNG_FILTER_SUB => (bpp..cur.len()).for_each(|i| cur[i] = cur[i].wrapping_add(cur[i - bpp])),
        PNG_FILTER_UP => {
            if let Some(p) = prev {
                cur.iter_mut()
                    .zip(p)
                    .for_each(|(c, u)| *c = c.wrapping_add(*u));
            }
        }
        PNG_FILTER_AVERAGE => unfilter_average(cur, prev, bpp),
        PNG_FILTER_PAETH => unfilter_paeth(cur, prev, bpp),
        _ => return None,
    }
    Some(())
}

fn unfilter_average(cur: &mut [u8], prev: Option<&[u8]>, bpp: usize) {
    for i in 0..cur.len() {
        let left = if i >= bpp { u16::from(cur[i - bpp]) } else { 0 };
        let up = prev.map_or(0, |p| u16::from(p[i]));
        cur[i] = cur[i].wrapping_add(((left + up) / 2) as u8);
    }
}

fn paeth_predictor(a: u8, b: u8, c: u8) -> u8 {
    let (ia, ib, ic) = (i16::from(a), i16::from(b), i16::from(c));
    let p = ia + ib - ic;
    let (pa, pb, pc) = ((p - ia).abs(), (p - ib).abs(), (p - ic).abs());
    if pa <= pb && pa <= pc {
        a
    } else if pb <= pc {
        b
    } else {
        c
    }
}

fn unfilter_paeth(cur: &mut [u8], prev: Option<&[u8]>, bpp: usize) {
    for i in 0..cur.len() {
        let left = if i >= bpp { cur[i - bpp] } else { 0 };
        let up = prev.map_or(0, |p| p[i]);
        let up_left = if i >= bpp {
            prev.map_or(0, |p| p[i - bpp])
        } else {
            0
        };
        cur[i] = cur[i].wrapping_add(paeth_predictor(left, up, up_left));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BPP: usize = 4;

    fn forward_filter(filter: u8, cur: &[u8], prev: Option<&[u8]>) -> Vec<u8> {
        (0..cur.len())
            .map(|i| {
                let left = if i >= BPP { cur[i - BPP] } else { 0 };
                let up = prev.map_or(0, |p| p[i]);
                let up_left = if i >= BPP {
                    prev.map_or(0, |p| p[i - BPP])
                } else {
                    0
                };
                let predicted = match filter {
                    PNG_FILTER_SUB => left,
                    PNG_FILTER_UP => up,
                    PNG_FILTER_AVERAGE => ((u16::from(left) + u16::from(up)) / 2) as u8,
                    PNG_FILTER_PAETH => paeth_predictor(left, up, up_left),
                    _ => 0,
                };
                cur[i].wrapping_sub(predicted)
            })
            .collect()
    }

    #[test]
    fn every_scanline_filter_is_reversed_exactly() {
        let rows: Vec<Vec<u8>> = (0..5u32)
            .map(|y| {
                (0..12u32)
                    .map(|x| (x * 31 + y * 57 + x * y) as u8)
                    .collect()
            })
            .collect();
        let mut filtered = Vec::new();
        for (y, row) in rows.iter().enumerate() {
            let filter = (y % 5) as u8;
            filtered.push(filter);
            let prev = y.checked_sub(1).map(|p| rows[p].as_slice());
            filtered.extend(forward_filter(filter, row, prev));
        }
        unfilter_scanlines(&mut filtered, 12, BPP).expect("valid filters");
        let restored: Vec<u8> = filtered.chunks(13).flat_map(|r| r[1..].to_vec()).collect();
        assert_eq!(restored, rows.concat());
    }

    #[test]
    fn unknown_filter_type_is_rejected() {
        let mut raw = vec![9u8, 1, 2, 3, 4];
        assert!(unfilter_scanlines(&mut raw, 4, BPP).is_none());
    }

    fn build_png(
        width: u32,
        height: u32,
        bit_depth: u8,
        color_type: u8,
        scanlines: &[u8],
    ) -> Vec<u8> {
        fn chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
            let mut out = Vec::with_capacity(12 + data.len());
            out.extend_from_slice(&(data.len() as u32).to_be_bytes());
            out.extend_from_slice(kind);
            out.extend_from_slice(data);
            let crc = crate::IeeeCrc32::checksum(&out[4..]);
            out.extend_from_slice(&crc.to_be_bytes());
            out
        }
        let mut out = vec![137, 80, 78, 71, 13, 10, 26, 10];
        let mut ihdr = Vec::with_capacity(13);
        ihdr.extend_from_slice(&width.to_be_bytes());
        ihdr.extend_from_slice(&height.to_be_bytes());
        ihdr.extend_from_slice(&[bit_depth, color_type, 0, 0, 0]);
        out.extend_from_slice(&chunk(b"IHDR", &ihdr));
        out.extend_from_slice(&chunk(b"IDAT", &deflate_zlib(scanlines)));
        out.extend_from_slice(&chunk(b"IEND", &[]));
        out
    }

    #[test]
    fn monochrome_rgba_and_gray_alpha_png_preserve_smask_and_compute_exact_luma() {
        // 2x1 8-bit RGBA: pixel0=(255,0,0,128) luma=76, pixel1=(240,240,240,255) luma=240
        let rgba_png = build_png(2, 1, 8, 6, &[0, 255, 0, 0, 128, 240, 240, 240, 255]);
        let img = RichImage::new(rgba_png, "alpha.png").expect("valid rgba png");

        let gray = pdf_image_object_with_tone(&img, PdfImageTone::Grayscale).expect("gray obj");
        assert!(gray.gray);
        assert_eq!(
            inflate_zlib(&gray.data, 16).expect("gray pixels"),
            vec![76, 240]
        );
        let mask = gray.soft_mask.as_deref().expect("smask preserved");
        assert!(mask.gray);
        assert_eq!(
            inflate_zlib(&mask.data, 16).expect("alpha pixels"),
            vec![128, 255]
        );

        let bw = pdf_image_object_with_tone(&img, PdfImageTone::BlackAndWhite).expect("bw obj");
        assert!(bw.gray);
        assert_eq!(inflate_zlib(&bw.data, 16).expect("bw pixels"), vec![0, 255]);
        let bw_mask = bw.soft_mask.as_deref().expect("bw smask preserved");
        assert_eq!(
            inflate_zlib(&bw_mask.data, 16).expect("bw alpha"),
            vec![128, 255]
        );

        // 2x1 8-bit Gray+Alpha (color_type=4): pixel0=(100, 64), pixel1=(200, 220)
        let ga_png = build_png(2, 1, 8, 4, &[0, 100, 64, 200, 220]);
        let ga_img = RichImage::new(ga_png, "ga.png").expect("valid gray+alpha png");
        let ga_bw =
            pdf_image_object_with_tone(&ga_img, PdfImageTone::BlackAndWhite).expect("ga bw");
        assert_eq!(
            inflate_zlib(&ga_bw.data, 16).expect("ga bw pixels"),
            vec![0, 255]
        );
        assert_eq!(
            inflate_zlib(&ga_bw.soft_mask.as_deref().expect("ga smask").data, 16)
                .expect("ga alpha"),
            vec![64, 220]
        );
    }

    #[test]
    fn sub_8bit_png_and_jpeg_pass_through_cleanly_in_monochrome_modes() {
        // 2x1 1-bit grayscale PNG passes through without failing.
        let png1 = build_png(2, 1, 1, 0, &[0, 0x80]);
        let img1 = RichImage::new(png1, "mono1.png").expect("valid 1-bit png");
        let obj1 =
            pdf_image_object_with_tone(&img1, PdfImageTone::BlackAndWhite).expect("1-bit obj");
        assert!(obj1.gray);
        assert_eq!(obj1.bits, 1);

        // Minimal valid RGB JPEG header passes through as DCTDecode.
        let jpeg = vec![
            0xFF, 0xD8, // SOI
            0xFF, 0xC0, 0x00, 0x11, 0x08, 0x00, 0x01, 0x00, 0x01, 0x03, // SOF0 1x1 3-comp
            0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xFF, 0xDA, 0x00, 0x08, 0x01,
            0x01, 0x00, 0x00, 0x3F, 0x00, 0x00, // SOS
            0xFF, 0xD9, // EOI
        ];
        let jpg_img = RichImage::new(jpeg, "photo.jpg").expect("valid jpeg");
        let jpg_obj =
            pdf_image_object_with_tone(&jpg_img, PdfImageTone::Grayscale).expect("jpeg obj");
        assert!(!jpg_obj.gray);
        assert!(matches!(jpg_obj.codec, ImageCodec::Dct));
    }
}
