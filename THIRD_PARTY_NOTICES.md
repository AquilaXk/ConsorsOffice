# Third-Party Notices

ConsorsOffice's own code is licensed under the repository LICENSE. This file lists third-party
material that is pinned, vendored or bundled, with the notices their licenses require.

## rhwp HWP/HWPX engine & rhwp-studio UI shell (MIT)

Source: https://github.com/edwardkim/rhwp (MIT License, Copyright (c) 2025-2026 Edward Kim; crates.io `rhwp` version `0.9.3`, `Cargo.lock` checksum `cb449733b5ae0e1c722a46ab521f74ed2379f8c9dcdf9e1c782e413871a4cbb7`, built with `default-features = false` in `crates/consorsoffice-desktop` and `apps/quicklook/rust` with zero HTTP/TLS or copyleft dependencies; ejected UI shell files under `apps/hwp-studio/src/upstream/` and `apps/hwp-studio/static/`, PD-958).
The selection colour on paper, `rgba(51,144,255,0.35)` in `crates/consorsoffice-app/ui/content.css`, is the overlay colour of `rhwp-studio/src/engine/selection-renderer.ts:94` (PD-267).
This notice covers the `rhwp 0.9.3` crate used by `crates/consorsoffice-desktop` and `apps/quicklook/rust` for HWP 5.0 / HWPX parsing, layout, HWP 5.0 export, and SVG/PNG/PDF preview rendering, the ejected MIT UI shell files in `apps/hwp-studio/src/upstream/` and `apps/hwp-studio/static/`, as well as the HWPX/UI code adapted into ConsorsOffice: the HWPX OWPML `hh:numberings`, `hh:bullets` and `hh:paraHead` multi-level list schema adapted into `crates/consorsoffice-formats/src/rich_list_writers.rs` (PD-234), the HWPX OWPML `<hh:borderFill>` cell border and fill brush parser adapted into `crates/consorsoffice-formats/src/hwp_engine/hwpx_rich/table_style.rs`, the HWPX OWPML drawing shapes (`hp:rect`, `hp:ellipse`, `hp:polygon`, `hp:curve`, `hp:arc`, `hp:line`, `hp:connectLine`, `hp:container`, `hp:textart`, `hp:drawText`, `hp:caption`), `hp:equation` scripts, table-cell `hp:pic` attachments, and `hp:pagePr` / `hp:footNote` / `hp:endNote` / `hp:footNotePr` / `hp:endNotePr` controls adapted into `crates/consorsoffice-formats/src/hwp_engine/hwpx_rich/objects.rs` and `frame.rs` (PD-247), and the rhwp-studio code adapted into the ConsorsOffice WebUI (PD-098, PD-277, PD-379): `crates/consorsoffice-app/ui/tokens.css`, `crates/consorsoffice-app/ui/theme.js` (from `rhwp-studio/src/core/theme.ts` and `public/theme-init.js`, rewritten as plain JavaScript with the same `data-theme-mode` / `data-theme-effective` attributes), `crates/consorsoffice-app/ui/menu-bar.css`, `crates/consorsoffice-app/ui/toolbar.css`, `crates/consorsoffice-app/ui/shell.css`, `doc-page-setup.js`, `doc-paste-sanitize.js`, `doc-clipboard-images.js`, `doc-paste.js`, `doc-ime.js`, `command-history.js`, `doc-table-tab.js`, and `crates/consorsoffice-formats/src/hwp_engine/char_fx.rs`. The interactive HWP Studio WebAssembly module was replaced by native Rust IPC (PD-1095).

```
MIT License

Copyright (c) 2025-2026 Edward Kim

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Unicode Unihan data (Unicode License v3)

`apps/hwp-studio/src/command/hanja-data.ts` (PD-1117) is generated from the Unicode Character Database Unihan files (`Unihan_Readings.txt`, `Unihan_Variants.txt`, `Unihan_DictionaryLikeData.txt`, Unicode 18.0.0), using `kHangul`, `kSimplifiedVariant`, `kTraditionalVariant` and `kGradeLevel`. The data is used under the Unicode License v3 (Copyright © 1991-2026 Unicode, Inc., <https://www.unicode.org/license.txt>); the generated file keeps that notice in its header. The Unihan data is not sold on its own.

## Fonts

The editor bundle ships only fonts under the SIL Open Font License 1.1, pinned by size and SHA-256 in `assets/fonts/fonts.json` (see `assets/fonts/FONTS.md`). Families whose license reserves a font name (Nanum, D2Coding, Spoqa Han Sans, Pretendard) are the official distribution files, unchanged or with WOFF2 compression only, and their official source URL and SHA-256 are recorded in `fonts.json`; the other families are copied byte for byte from the rhwp checkout. The license text of every family is kept in `assets/fonts/licenses/` and is installed next to the fonts (`hwp-studio/fonts/licenses/`). The fonts are not sold on their own. Proprietary, operating-system and custom-terms fonts are never bundled. The desktop installer also ships `NotoSansKR-Regular.ttf` (Noto Sans KR Regular, the rhwp copy at `ttfs/opensource/`, a Hangul, Latin and symbol subset) with `NotoSansKR-OFL.txt` in `pdf-fonts/`, so that PDF export has a Korean face on a machine that has none (PD-114); it is the same family and license as the Noto Sans KR row below and is not sold on its own.

| Family | Styles | Copyright notice | License text |
|---|---|---|---|
| D2Coding | Bold, Regular | Copyright (c) 2015, NAVER Corporation (https://www.navercorp.com), | `assets/fonts/licenses/D2Coding-OFL.txt` |
| Gowun Batang | Bold, Regular | Copyright 2021 The Gowun Batang Project Authors (https://github.com/yangheeryu/Gowun-Batang) | `assets/fonts/licenses/GowunBatang-OFL.txt` |
| Gowun Dodum | Regular | Copyright 2021 The Gowun Dodum Project Authors (https://github.com/yangheeryu/Gowun-Dodum) | `assets/fonts/licenses/GowunDodum-OFL.txt` |
| Nanum Gothic | Bold, ExtraBold, Regular | Copyright (c) 2010, NHN Corporation (http://www.nhncorp.com), | `assets/fonts/licenses/NanumGothic-OFL.txt` |
| Nanum Gothic Coding | Bold, Regular | Copyright (c) 2010, NHN Corporation (http://www.nhncorp.com), | `assets/fonts/licenses/NanumGothicCoding-OFL.txt` |
| Nanum Myeongjo | Bold, ExtraBold, Regular | Copyright (c) 2010, NHN Corporation (http://www.nhncorp.com), | `assets/fonts/licenses/NanumMyeongjo-OFL.txt` |
| Noto Sans KR | Bold, ExtraLight, Regular | Copyright 2014-2021 Adobe (http://www.adobe.com/), with Reserved Font Name 'Source' | `assets/fonts/licenses/NotoSansKR-OFL.txt` |
| Noto Serif KR | Bold, Regular | Copyright 2012 Google Inc. All Rights Reserved. | `assets/fonts/licenses/NotoSerifKR-OFL.txt` |
| Pretendard | Variable (wght 100-900, v1.3.9) | Copyright (c) 2021, Kil Hyung-jin (https://github.com/orioncactus/pretendard), | `assets/fonts/licenses/Pretendard-OFL.txt` |
| Spoqa Han Sans | Regular | Copyright (c) 2015-10-09 Spoqa (spoqa.com), with Reserved Font Name Spoqa Han Sans. | `assets/fonts/licenses/SpoqaHanSans-OFL.txt` |

The SIL Open Font License, Version 1.1 applies to each family under the terms in the file named above; the full text is not repeated here.

## Desktop shell framework (Tauri)

The desktop shell (`crates/consorsoffice-desktop`) is built on `tauri` 2.x, `tauri-build` and the official plugin `tauri-plugin-dialog` (`Apache-2.0 OR MIT`, Copyright (c) The Tauri Programme within The Commons Conservancy, <https://github.com/tauri-apps/tauri>), used unmodified. Single-instance locking and second-launch IPC use ConsorsOffice's own OS-primitive implementation (`crates/consorsoffice-desktop/src/single_instance/`, PD-482) rather than `tauri-plugin-single-instance`. No code of these crates was copied. The license texts travel in their source packages.

## Desktop shell PDF export crates (searchable PDF, PD-101)

The desktop shell (`crates/consorsoffice-desktop`, not the engine crates) depends on `svg2pdf` (rhwp's vendored copy, MIT OR Apache-2.0, `vendor/svg2pdf`, copied from rhwp `981ce66` `vendor/svg2pdf` with its patch notes `RHWP_PATCHES.md`; rhwp 0.9 names the package `rhwp-svg2pdf`, the workspace keeps `svg2pdf` 0.13.0, PD-403) and its font-subsetting dependency `subsetter` (0.2.6, MIT OR Apache-2.0, `vendor/subsetter`, source unchanged with only the `default` feature list in `Cargo.toml` changed, patch notes `PATCHES.md`, PD-762), `usvg`, `fontdb`, `pdf-writer` and `ttf-parser` (already in the closure through usvg) to turn the Hangul editor's page SVGs into PDFs with embedded, searchable text. `crates/consorsoffice-desktop/src/pdf_export.rs` adapts the page assembly and the nested-SVG picture resolver (`pdf_image_href_resolver`) of rhwp's PDF renderer (`src/renderer/pdf.rs`, rhwp 0.8.7 at `1a76570`) and of the reference app `apps/desktop/src-tauri/src/pdf_export.rs`, and `crates/consorsoffice-desktop/src/pdf_fonts.rs` adapts rhwp's fallback-font index (`PdfFontFallbackIndex`, `src/renderer/pdf.rs` lines 569-753) and the reference app's bundled-font setup (all MIT, Copyright (c) 2025-2026 Edward Kim). PD-131 adds three more adaptations of the same rhwp PDF renderer (rhwp 0.8.7 at `1a76570`, MIT, Copyright (c) 2025-2026 Edward Kim): `crates/consorsoffice-desktop/src/pdf_tounicode.rs` (`remap_pua_in_tounicode` and its helpers, `src/renderer/pdf.rs` lines 953-1046, which rewrites private-use characters in the `ToUnicode` maps in place, now limited to `begincmap`..`endcmap` and with bounded loops), `crates/consorsoffice-desktop/src/pdf_pua.rs` (the text tables behind it: `text_surface_replacement` and `pua_to_display_text` in `src/renderer/composer.rs` lines 4416-4452, the verified-symbol table of `src/renderer/` lines 12-84 and `map_pua_bullet_char` in `src/renderer/layout/paragraph_layout.rs` lines 11018-11145, merged into one sorted table) and `crates/consorsoffice-desktop/src/pdf_synthetic.rs` (`src/renderer/pdf_synthetic_bold.rs` and `src/renderer/pdf_synthetic_italic.rs`, both whole files, merged into one pass with one analysis parse, an element limit and a reduced analysis copy of the page). The shell now also names `roxmltree` (already used by usvg) as a direct dependency, and its tests `miniz_oxide` (already used by svg2pdf); both are in the closure counted below. PD-368 adds `crates/consorsoffice-desktop/src/font_styles.rs`, which lists the style variants of a font family from the same `fontdb` database and the `name` table read through `ttf-parser` (`name_id` constants and `Face::names`); both crates were already direct dependencies, and no code was copied or ported. Licenses of the 77 crates in the dependency closure of the four (checked with `cargo metadata`):

| License expression | Crates |
| --- | --- |
| `MIT OR Apache-2.0` | 37: arrayvec, base64, bitflags, cfg-if, crc32fast, data-url, euclid, fdeflate, flate2, font-types, hashbrown, itoa, libc, log, memmap2, num-traits, once_cell, pdf-writer, png, polycool, proc-macro2, quote, read-fonts, roxmltree, serde, serde_core, serde_derive, siphasher, skrifa, smallvec, subsetter, svg2pdf, syn, ttf-parser, unicode-bidi, unicode-script, write-fonts |
| `MIT` | 12: core_maths, float-cmp, fontconfig-parser, fontdb, imagesize, libm, pico-args, rgb, rustybuzz, simd-adler32, strict-num, xmlwriter |
| `Apache-2.0 OR MIT` | 9: equivalent, indexmap, kurbo, kurbo, resvg, rustc-hash, simplecss, svgtypes, usvg |
| `MIT/Apache-2.0` | 4: bitflags, unicode-bidi-mirroring, unicode-ccc, unicode-vo |
| `Zlib OR Apache-2.0 OR MIT` | 3: bytemuck, bytemuck_derive, tinyvec |
| `MIT OR Zlib OR Apache-2.0` | 2: miniz_oxide, miniz_oxide |
| `Zlib` | 2: slotmap, zlib-rs |
| `BSD-3-Clause` | 2: tiny-skia, tiny-skia-path |
| `(MIT OR Apache-2.0) AND Unicode-3.0` | 2: unicode-ident, unicode-properties |
| `0BSD OR MIT OR Apache-2.0` | 1: adler2 |
| `BSD-2-Clause` | 1: arrayref |
| `Unlicense OR MIT` | 1: memchr |
| `Apache-2.0 OR BSL-1.0` | 1: ryu |

No GPL or unlicensed crate is in the closure. The five MPL-2.0 crates that the desktop shell links through `tauri-utils` and `dirs-sys` are listed under "Desktop shell MPL-2.0 crates (linked unmodified)" below.

## Desktop shell font subsetting crate (PD-762)

`subsetter` 0.2.6 (`MIT OR Apache-2.0`) is vendored as a local copy in `vendor/subsetter` with its optional `variable-fonts` default feature off (PD-762). Its `LICENSE-MIT`, `LICENSE-APACHE` and `NOTICE` sit next to the source; the `NOTICE` covers the adapted-code notices of the copy. Both PDF writers, `svg2pdf` and the pinned engine's PDF writer, use this patched copy instead of the registry package.

## Desktop shell update check and HTTPS TLS crates (update notice & copilot, PD-103)

The desktop shell (`crates/consorsoffice-desktop`, not the engine crates) depends on `native-tls` (OS TLS stack — SecureTransport on macOS, SChannel on Windows, system OpenSSL on Linux) on top of ConsorsOffice's own clean-room HTTP/1.1 socket client (`update_check.rs`, `copilot_http.rs`, `copilot/wire.rs`) and direct OS launcher (`system_open.rs`, `/usr/bin/open` · Win32 `ShellExecuteW` · `xdg-open`/`gio`). Neither `ureq` nor `open` is linked. Licenses of the OS TLS wrapper crates (`native-tls`, `openssl-probe`, `security-framework`, `security-framework-sys`, `foreign-types`, `foreign-types-shared`, `openssl-macros`, `schannel`) are MIT OR Apache-2.0 (or MIT/Apache-2.0); `openssl` is Apache-2.0 and `openssl-sys` is MIT (Linux builds only; the OpenSSL library itself is the system's own and is not bundled). No bundled TLS library, no MPL, GPL or unlicensed crate.

## Desktop shell OS keychain crates (copilot API key opt-in, PD-498)

The desktop shell (`crates/consorsoffice-desktop`, not the engine crates) depends on `keyring-core` 1.1.1 (`MIT OR Apache-2.0`, Copyright (c) 2016 keyring Developers, <https://github.com/open-source-cooperative/keyring-core>) together with the matching platform credential-store crates (`MIT OR Apache-2.0`, <https://github.com/open-source-cooperative/keyring-rs>) for the copilot's opt-in API key storage, used unmodified. On macOS it uses `apple-native-keyring-store` 1.0.3 (`keychain` feature) over the system Keychain (`security-framework`); on Windows it uses `windows-native-keyring-store` 1.1.0 over the Credential Manager; on Linux it uses `zbus-secret-service-keyring-store` 2.0.0 (`crypto-rust` feature) over pure-Rust `secret-service` 6.0.0 and `zbus` 6.9.0 (`zbus_macros` 6.9.0, `zbus_utils` 6.2.0, `zcheapstr` 1.4.0, `zocket` 0.2.2, `zruntime` 0.2.5) without linking the system `libdbus` or OpenSSL from keyring (upgraded from `keyring` 3.6.3 / `zbus` 4.4.0 to resolve `RUSTSEC-2026-0724`). No GPL, AGPL or LGPL crate is in the closure. No code was copied or adapted; the crates' license texts travel in their source packages.

## Desktop shell signed update crates (signed install, PD-103)

The desktop shell (`crates/consorsoffice-desktop`, not the engine crates) depends on `tauri-plugin-updater` 2.x (Apache-2.0 OR MIT; built with `native-tls` and `system-proxy`, without the default `rustls-tls`, so the download uses the operating system's TLS stack like the release check above) and `futures-util` (already in the dependency closure) to download, verify with a minisign public key and install the new version. The plugin's JavaScript commands are registered but never granted to a window. Licenses of the crates the plugin adds to the lock file (checked with `cargo metadata`): `minisign-verify` and `tokio-native-tls` are MIT; `tauri-plugin-updater`, `zeroize`, `rustls-pki-types`, `tar`, `core-foundation` 0.9.4, `system-configuration`, `system-configuration-sys`, `windows-registry`, `xattr`, `osakit`, `filetime` and `hyper-tls` are MIT OR Apache-2.0 (or MIT/Apache-2.0); `objc2-osa-kit` is Zlib OR Apache-2.0 OR MIT. No MPL, GPL or unlicensed crate, no bundled TLS library.

## Desktop shell first-page preview crates (start-window cards, PD-142, PD-957, PD-963, PD-1218)

The desktop shell (`crates/consorsoffice-desktop`) lays out the first page of a Hangul document that has no embedded preview picture via `rhwp` `0.9.3` (MIT, `default-features = false`, migrated back from `hwp2x` in PD-1218) and draws SVG previews via `usvg`, `resvg`, and `tiny-skia` (already in the shell, PD-132). The legacy `third_party/rhwp` git submodule stays removed (PD-963).

## Desktop shell PDF editing crates (PD-170)

The desktop shell (`crates/consorsoffice-desktop`, not the engine crates) depends on `hayro-syntax` 0.10.0 (reads a PDF file; requested without its image decoders, `default-features = false, features = ["std"]`, but PD-179 enables them through `hayro`), `Apache-2.0 OR MIT`, Copyright (c) The Hayro Authors, <https://github.com/LaurenzV/hayro>, used unmodified, together with `pdf-writer` 0.12 (`MIT OR Apache-2.0`, already in the workspace for `pdf_export.rs` and `consorsoffice-formats`) and `flate2` (already in the closure), to copy and edit PDFs in cleanroom `pdf_extract.rs` without losing pictures, fonts, `/OC` layers, or layout. That adds one crate (`hayro-syntax`) to the compiled closure (`rustc-hash`, `smallvec`, `memchr`, `itoa`, `ryu`, `bitflags`, `pdf-writer` 0.12, and `flate2` were already in it, checked with `cargo tree -p consorsoffice-desktop -e normal`). The lock file also lists the optional `hayro-ccitt`, `hayro-jbig2` and `hayro-jpeg2000` (`Apache-2.0 OR MIT`, Copyright (c) The Hayro Authors), which are not compiled. The worker process limits (PD-170) call `libc` (Unix) and `windows-sys` 0.61 (Windows), both already in the closure through the Tauri stack. No code of `hayro-syntax`, `pdf-writer` and `flate2` was copied; their license texts travel in their source packages. Every expression offers a permissive license; none is GPL, AGPL or LGPL.

## Desktop shell PDF first-page crates (start-window cards, PD-179)

The desktop shell (`crates/consorsoffice-desktop`, not the engine crates) depends on `hayro` 0.10.0 (rasterizes the first page of a PDF for the start-window card, in the PDF worker process of PD-170), `Apache-2.0 OR MIT`, Copyright (c) The Hayro Authors, <https://github.com/LaurenzV/hayro>, used unmodified, with its default features `embed-fonts` and `embed-cmaps`. `hayro` enables the image decoders and the `unsafe` feature of `hayro-syntax` (`hayro-jbig2`, `hayro-jpeg2000`, `hayro-ccitt`, `zune-jpeg`, `zlib-rs` through `flate2`), which the PD-170 section above lists as not compiled; the edit path still never draws a page. The desktop shell also names `consorsoffice-sheet` (this repository) as a direct dependency. 22 crate versions are new in the compiled closure (checked with `cargo tree -p consorsoffice-desktop -e normal` against the previous lock file): `hayro`, `hayro-interpret`, `hayro-font`, `hayro-cmap`, `hayro-postscript`, `vello_cpu`, `vello_common`, `peniko`, `color`, `linebender_resource_handle`, `guillotiere`, `fearless_simd` (0.7.0 and 1.2.0, plus `fearless_simd_macros` 0.1.0), `pic-scale`, `ab_glyph_rasterizer`, `font-types`, `read-fonts` 0.46.0, `skrifa` 0.49.0, `brotli`, `brotli-decompressor`, `alloc-stdlib` and `alloc-no-stdlib`. Licenses by SPDX expression: `Apache-2.0 OR MIT` (the `hayro-*` crates, `vello_*`, `peniko`, `color`, `linebender_resource_handle`, `fearless_simd`, `fearless_simd_macros`), `MIT OR Apache-2.0` (`font-types`, `read-fonts`, `skrifa`, `guillotiere`), `BSD-3-Clause OR Apache-2.0` (`pic-scale`), `Apache-2.0` (`ab_glyph_rasterizer`), `BSD-3-Clause AND MIT` (`brotli`), `BSD-3-Clause/MIT` (`brotli-decompressor`) and `BSD-3-Clause` (`alloc-stdlib`, `alloc-no-stdlib`). Every expression offers a permissive license; none is GPL, AGPL or LGPL. No code of these crates was copied; the license texts travel in their source packages.

`hayro-font` embeds the 14 standard-font substitutes (Foxit PFB fonts extracted from PDFium) and `hayro-cmap` the predefined CMaps of the PDF specification (Adobe). Both are redistributed in the shell binary under BSD-3-Clause, and their notices are reproduced here.

```
Copyright 2014 PDFium Authors. All rights reserved.
Original code copyright 2014 Foxit Software Inc. http://www.foxitsoftware.com

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

   * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
   * Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.
   * Neither the name of Google Inc. nor the names of its
contributors may be used to endorse or promote products derived from
this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

```
Copyright 1990-2023 Adobe. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

Redistributions of source code must retain the above copyright notice,
this list of conditions and the following disclaimer.

Redistributions in binary form must reproduce the above copyright
notice, this list of conditions and the following disclaimer in the
documentation and/or other materials provided with the distribution.

Neither the name of Adobe nor the names of its contributors may be
used to endorse or promote products derived from this software without
specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

## Desktop shell woff2 decoder (PD-397)

The desktop shell (`crates/consorsoffice-desktop`, not the engine crates) depends on `wuff` 0.2.10 (`MIT`, Copyright (c) Nico Burns, <https://github.com/nicoburns/wuff>), a pure Rust WOFF and WOFF2 decoder, used unmodified from crates.io with its `brotli` feature only. It decodes the Noto Sans KR woff2 of the editor bundle into the face the PDF export falls back to (`crates/consorsoffice-desktop/src/pdf_font_face.rs`), so the installer no longer carries a second copy of that font as a TTF. `wuff` is a port of the woff2 reference decoder of Google (`MIT`, Copyright 2014 and 2015 Google Inc., as in the headers of `table_tags.rs` and `variable_length.rs` of the crate). Its two dependencies, `brotli-decompressor` (`BSD-3-Clause/MIT`, already in the closure through `hayro`) and `bytes` (`MIT`, already in the closure through `tauri`), are used at the versions the lock file already held. No code of `wuff` was copied into this repository. The published 0.2.10 package carries no license file (only the `license = "MIT"` field and a link to the repository), so the MIT permission text is given here, with the copyright line of the author, because the desktop binary contains the compiled crate:

```
MIT License

Copyright (c) Nico Burns

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Reference app (code adapted)

The reference app (MIT, reference commit `80888af`, v0.4.5) is the model for the ConsorsOffice window UI (PD-098) and for the build and verification patterns of the `apps/hwp-studio` UI shell (Vite bundle isolation, font policy). Where the reference app code is ported, the TypeScript is rewritten as plain JavaScript or the CSS is copied with its tokens renamed, each ported file starts with a header naming its reference app source, and the file is listed here first:

| ConsorsOffice file | Reference app source | Change |
| --- | --- | --- |
| `crates/consorsoffice-desktop/src/pdf_font_fallbacks.rs` | `apps/desktop/src-tauri/src/pdf_font_fallbacks.rs` | Rewritten around one sorted static table of document font names with an allocation-free binary search; fallback chains name the platform's installed Korean fonts |
| `crates/consorsoffice-desktop/src/pdf_export.rs` | `apps/desktop/src-tauri/src/pdf_export.rs` | Page SVGs come from the editor as strings and are converted with svg2pdf directly (no native rhwp core); limits and fail-closed pages added; pages are converted 16 at a time on up to 4 threads and renumbered straight into the output; a page whose fonts cannot be subset is retried with outlined text and fails the export when it still fails (the reference app skips the page) |
| `crates/consorsoffice-desktop/src/pdf_job.rs`, `crates/consorsoffice-app/ui/hwp-session.js` (`exportPdf`), `crates/consorsoffice-desktop/src/native_menu.rs` (`file:export-pdf`, `file:print`) | `apps/studio-host/src/core/tauri-bridge.ts` (lines 226-245), `apps/desktop/src-tauri/src/commands.rs` (lines 440-482), `apps/desktop/src-tauri/src/menu.rs` (lines 27-32, 88-89) | The save location is chosen first and the finished file is opened with ConsorsOffice's direct OS launcher (`system_open::open_target`, `openAfter`); the export is three commands instead of one call, pages travel ten at a time and the file is written once at the end, no staged copy of the document passes through a file; the file is opened only when it is named `.pdf`; the file menu ends in `PDF로 내보내기…` (CmdOrCtrl+E) and `인쇄…` (CmdOrCtrl+P) as in the reference app |
| `crates/consorsoffice-desktop/src/pdf_fonts.rs` | `apps/desktop/src-tauri/src/font_catalog.rs` (`pdf_font_dirs`) and rhwp `src/renderer/pdf.rs` (`PdfFontFallbackIndex`) | Bundled Noto Sans KR folder read before the system fonts and mapped generic families as in the reference app; the fallback index keeps two bits per (character, face) instead of an `Option<bool>` slot, drops the database-identity checks (one index per export over one database) and the face lookup uses `ttf-parser` directly; font files are mapped for the length of one export |
| `crates/consorsoffice-desktop/src/font_catalog.rs` (with `font_catalog_tests.rs`) | `apps/desktop/src-tauri/src/font_catalog.rs` (`LocalFontEntry`, `collect_local_font_entries`, `read_desktop_local_font`) and `apps/desktop/src-tauri/src/commands.rs` (lines 339-349, `list_local_fonts` / `read_local_font`) | Same list (family, style, weight, localized family names as aliases) and the same supported font extensions; the list comes from the PDF export's font database instead of a second scan; a face is an opaque number valid only with the window's list revision (no path crosses to the page); a read is bounded (64 MiB per file, font signature, 512 MiB per window, 25,000 faces) and returns binary instead of a number array |
| `apps/hwp-studio/src/embed/host-fonts.ts`, `crates/consorsoffice-app/ui/hwp-host.js` (font channel), `crates/consorsoffice-app/ui/desktop-bridge.js` (`systemFonts`) | `apps/studio-host/src/core/desktop-local-fonts.ts` (`detectDesktopFontEntries`, `readDesktopFontBytes`, `fontBinaryCache`) | TypeScript rewritten as JavaScript and as a host-font provider of the editor; the list is asked once, a read is cached by file so the faces of a collection read it once, and the sandboxed editor frame asks over the embed port while only the shell page calls the commands |
| `crates/consorsoffice-desktop/src/native_menu.rs` | `apps/desktop/src-tauri/src/menu.rs` | Menu layout and "menu id to the focused window" delivery kept, installed on macOS only (as in the reference app; Windows and Linux draw only the page's menu row); one static item table that holds every item of the page's menu bar, system items for editing, a custom quit item with `CmdOrCtrl+Q` at the end of the application menu, check items for the theme and the update switch, Korean labels, delivery by evaluating a fixed script (no event permission) |
| `crates/consorsoffice-desktop/src/app_quit.rs` | `apps/desktop/src-tauri/src/app_quit.rs` | The same queue of window labels (focused window first) advanced as windows are destroyed and ended by cancel; each window is asked with `close()` so the existing close confirmation runs, the page ends the quit through a narrow command, used on every OS (macOS: the application menu's quit item and the Dock; Windows and Linux: `Ctrl+Q`) |
| `crates/consorsoffice-app/ui/workspace-session-edit.js` (right-click guard, shortcut labels) | `apps/studio-host/src/core/desktop-chrome.ts` | TypeScript rewritten as JavaScript; the same chrome parts block the web view's context menu (text fields keep theirs), menu shortcut labels are written at start-up through the catalog's one formatter |
| `crates/consorsoffice-app/ui/ribbon-catalog.js` (`formatPlatformShortcut`, macOS side) | `apps/studio-host/src/core/platform.ts` (`normalizeShortcutLabel`) | Same macOS glyph notation, with the modifiers in the macOS order; the Windows side was already there |
| `crates/consorsoffice-desktop/src/linux_runtime.rs` (with its `linux_runtime_tests`) | `apps/desktop/src-tauri/src/linux_runtime.rs` (and its tests) | Ported whole: WebKitGTK fallback variables on some distributions (set only when the user has not set them) and the AppImage GTK input-method cache correction; the tests drop the `unsafe` blocks (edition 2021) and the module is built on other OSes only for those tests |
| `apps/hwp-studio/src/embed/desktop-chrome.ts` | `apps/studio-host/src/core/desktop-chrome.ts` and `platform.ts` (`normalizeShortcutLabel`) | Mac modifier symbols for the editor frame's static chrome (split-menu text and tooltips) and the same context-menu guard on the menu bar, toolbars and status bar; written as a self-contained module of the editor overlay |
| `crates/consorsoffice-app/ui/file-open.js` (drop handling) | `apps/studio-host/src/main.ts` (drag and drop) | Browser drop behaviour is off for the whole document; the editing area is the only drop target and shows the outline |
| `crates/consorsoffice-app/ui/update-notice.js` | `apps/studio-host/src/ui/update-notice.ts` | TypeScript rewritten as JavaScript; the available, downloading and error states with the reference app's progress text, one "install and restart" action (the reference app's install and restart actions in one), a release page button and an "installed, restart held for unsaved changes" state added, the page polls the shell instead of receiving an event, card in the bottom left corner; title bar update button (PD-509, left of Copilot with "업데이트 설치"/"설치하고 다시 시작" hover and focus labels, PD-510) added on the same state and install action |
| `crates/consorsoffice-app/ui/home.css` (update notice rules) | `apps/studio-host/src/styles/update-notice.css` | Same rules and class names, rhwp tokens, bottom left position; title bar update button rules (PD-509, hover label and fixed width PD-510) use the primary button tokens |
| `crates/consorsoffice-desktop/src/update_install.rs` | `apps/desktop/src-tauri/src/updates.rs` | Check, download with progress, refusal while a document is unsaved (`has_dirty_documents`), install and restart on `tauri-plugin-updater`, an error keeps the update for a retry. State kept in the update service and polled by the page instead of an event; the announced version and the download address are checked against the notice before anything is installed, the package size and the time are limited, the unsaved check is repeated after the download and before the restart, the install runs on a blocking worker, and the pipeline is generic over the package so the fail-closed rules are unit tested |
| `crates/consorsoffice-app/ui/home-screen.js` | `apps/studio-host/src/ui/home-screen.ts` | TypeScript rewritten as JavaScript; six new-document buttons with icons, cards without paths, opening through the window bridge; `loadRecentPreview` is rewritten so the picture arrives as Base64 from the shell (the picture stored in the file, not a rendered page) and is drawn into a canvas, one card after the other |
| `crates/consorsoffice-app/ui/recent-documents-dialog.js` | `apps/studio-host/src/ui/recent-documents-dialog.ts` | TypeScript rewritten as JavaScript; entries are `{ id, name, kind }`, no clear button |
| `crates/consorsoffice-app/ui/custom-select.js` | `apps/studio-host/src/ui/custom-select.ts` | TypeScript rewritten as JavaScript; the same selector list (`sb-combo`, `sb-ls-select`, `dialog-select`, `formula-select`), programmatic `value` assignments refresh the label |
| `crates/consorsoffice-app/ui/color-picker.js` | `apps/studio-host/src/ui/color-picker.ts`, `apps/studio-host/src/ui/toolbar-popup.ts` | TypeScript rewritten as JavaScript; palette, recent colours and popup behaviour as in the reference, own storage key, no stale-document guard |
| `crates/consorsoffice-app/ui/toolbar.css` (combo box rules) | `apps/studio-host/src/styles/custom-select.css` | Generic `.custom-select*` rules with ConsorsOffice widths for the slide toolbar |
| `crates/consorsoffice-app/ui/toolbar.css` (colour picker rules) | `apps/studio-host/src/styles/color-picker.css` and `rhwp-studio/src/styles/style-bar.css` (`.sb-hl-*` palette rules) | Palette, swatch and recent-colour rules; the toggle arrow and host are ConsorsOffice's |
| `crates/consorsoffice-app/ui/home.css` | `apps/studio-host/src/styles/home-screen.css`, `recent-documents-dialog.css` | Same rules and class names; flex child instead of an absolute layer, action icons, modal base rules from rhwp-studio `dialogs.css` |
| `crates/consorsoffice-app/ui/hwp-print.js` | `apps/studio-host/src/ui/print-dialog.ts` | TypeScript rewritten as JavaScript; same hidden print root, one `@page` size per paper size and progress text, SVG sanitizing kept; pages come from the editor in batches of ten over the embed port, a cancel button and a text budget are added, page ids are namespaced per page |
| `crates/consorsoffice-app/ui/office-print.js` | `apps/studio-host/src/ui/print-dialog.ts` | TypeScript rewritten as JavaScript; same hidden print root, `@page` rules, shell print command and `afterprint` cleanup, with the pages built from the document editor, the sheet range or the slide deck instead of editor SVG |
| `crates/consorsoffice-app/ui/shell.css` (find dialog layout) | `rhwp-studio/src/styles/find-dialog.css` | Same placement, 70px label column, right-aligned status line and button rows (find, then replace); ConsorsOffice tool-dialog classes and tokens instead of the editor's |
| `crates/consorsoffice-app/ui/shell-chrome.js` (`enableDialogKeys`, `enableDialogDrag`), `shell.css`, `home.css` (dialog rows, fields, buttons) | `rhwp-studio/src/ui/dialog.ts`, `dialog-drag.ts`, `src/styles/dialogs.css` | Same key handling while a modal dialog is open (Esc, Enter outside a text field, other keys kept inside), first focus on the primary button, no close on backdrop click, same dialog row, label, field, checkbox and button values; applied to native `<dialog>` elements |
| `crates/consorsoffice-desktop/src/print_webview.rs` | `apps/desktop/src-tauri/src/commands.rs` (`print_webview`, lines 308-312) | The same command: print the calling window's webview with `WebviewWindow::print`; the error text sent to the page is fixed and the system error goes to the log |
| `crates/consorsoffice-app/ui/shell.css` (print rules) | `apps/studio-host/src/ui/print-dialog.ts` (inline print style) | Same print rules moved into a static stylesheet; the per-size rules are added through a constructed stylesheet |
| `apps/hwp-studio/src/ui/toolbar-labels.ts` | `apps/studio-host/src/host/toolbar-labels.ts` | Same storage rule and menu check state; the key is `toolbar-labels`, and the module can run against a fake page for tests |
| `apps/hwp-studio/src/command/cell-selection.ts`, `crates/consorsoffice-app/ui/shell-chrome.js` (`EMBED_EDITOR_COMMANDS`), `crates/consorsoffice-desktop/src/native_menu.rs` (표·보기 items) | `apps/desktop/src-tauri/src/menu.rs`, `apps/studio-host/src/core/desktop-events.ts` | Same menu entries (Select Cells with `CmdOrCtrl+Alt+T`, Merge Cells, Split Cells, Zoom In/Out, Actual Size, Fit Page, Fit Width) and the same command ids; the event goes over the embed port instead of a window event |
| `apps/hwp-studio/src/eo-overrides.css` (toolbar label rules) | `apps/studio-host/src/styles/toolbar-labels.css` | Same rules |
| `crates/consorsoffice-desktop/src/os_recent.rs` | `apps/desktop/src-tauri/src/macos_recent_documents.rs` | Same calls; errors ignored, no-op off macOS |
| `crates/consorsoffice-desktop/src/tracked_files.rs` (fingerprint) | `apps/desktop/src-tauri/src/state.rs` (lines 643-690) | Length, modification time and a streamed content hash; 64-bit SipHash-1-3 from the standard library instead of 32-bit FNV-1a, a read cap, fingerprint from bytes the caller already holds |
| `crates/consorsoffice-desktop/src/save_file.rs` (write) | `apps/desktop/src-tauri/src/state.rs` (lines 621-640) | Temporary file next to the target, `sync_all`, rename; the temporary file is created by hand (`create_new`, process id, counter, clock) so the target's permission bits are kept |
| `crates/consorsoffice-desktop/src/save_verify.rs` | `apps/desktop/src-tauri/src/state.rs` (lines 189-215) | Bytes are checked before they replace a file; the engine's ZIP and OLE2 structure parsers stand in for the native Hangul core, which this shell does not have |
| `scripts/update-rhwp.mjs` | `scripts/update-rhwp-upstream.mjs` | Explicit tag only (`vX.Y.Z`), resolved to a commit on the remote; new upstream files are read from that commit without a checkout; a changed override baseline fails until `--accept-overrides`; plan first, writes last, pin files and gitlink restored on failure; `--dry-run` |
| `.github/workflows/release.yml` | the reference app's desktop release workflow (`.github/workflows/*-desktop.yml`) | Linux build matrix (x64 on `ubuntu-22.04` for AppImage, deb and rpm; arm64 on `ubuntu-22.04-arm` for deb), fixed release asset names, one combined checksum file and the draft release; the version, tag and draft state are resolved once in a `prepare` job; signed updater artifacts (`createUpdaterArtifacts` in the build config, the signing key from the repository secrets and required by every run, `latest.json` written in the publish job); no notarization, staging and checks are scripts below |
| `.github/actions/install-linux-deps/action.yml` | the reference app's desktop release workflow (`.github/workflows/*-desktop.yml`), step "Install Linux dependencies" | Same package list (WebKitGTK 4.1, GTK 3, libxdo, FUSE 2, patchelf, rpm); a composite action shared by the CI job and the release job, Ubuntu 22.04 only so no FUSE package name fallback |
| `scripts/release-assets.mjs` | the reference app's desktop release workflow (`.github/workflows/*-desktop.yml`), functions `copy_release_asset` and `copy_updater_asset`, the `latest.json` assembly and the checksum step | One bundle per extension copied to a fixed asset name, its `.sig` copied next to it and one `latest.json` entry per updater platform key (`url`, `signature`), as a script with a unit test; a missing or ambiguous bundle or signature fails, the signatures must carry the release version, the URLs name the release tag, the checksum file is written only for exactly the release files, and the README download names are tested against it |
| `scripts/verify-linux-bundles.mjs` | the reference app's desktop release workflow (`.github/workflows/*-desktop.yml`), step "Verify Linux ABI baseline" | The AppImage is extracted with `--appimage-extract` and never run; deb and rpm metadata, the desktop entry and the license notices are checked as well; the glibc scan is not taken over (the runner image fixes the baseline); with `--signed` every package must have a signature file |
| `apps/quicklook/Sources/Preview/HwpPreviewProvider.swift`, `apps/quicklook/Sources/Thumbnail/HwpThumbnailProvider.swift`, `apps/quicklook/Sources/Shared/ConsorsOfficeQuickLookFFI.swift` and `.h`, `apps/quicklook/Resources/` | `apps/desktop/quicklook/Sources/` and `Resources/` | Same structure (a data-based preview that answers with a PDF, a thumbnail provider that prefers the picture stored in the file and otherwise draws the first page, the shared file reader with its 50 MiB limit, the entitlements of an app sandbox with read access to the opened file); names and bundle identifiers are ConsorsOffice's, supported types are the app's own exported UTIs, a failure is thrown or answered with no thumbnail so the system shows its default icon (the reference app draws a stand-in or a text message), file names are not logged |
| `apps/quicklook/rust/src/` | `apps/desktop/quicklook/rust/src/lib.rs`, `pdf.rs`, `tests.rs` | The C ABI and the multi-page PDF assembly (chunks renumbered into one object space) are taken over; the pages go from rhwp's page SVG to `usvg` and `svg2pdf` directly and to PNG with `resvg` (the reference app uses Skia and rasterizes before the PDF), and every call runs on a worker thread under a deadline with input, SVG, pixel, page and PDF limits and a cap on abandoned workers |
| `scripts/build-quicklook-macos.mjs`, `scripts/run-quicklook-tests.mjs` | `scripts/build-quicklook-macos.mjs`, `scripts/test-quicklook-macos.mjs` | Rust static library, then `swiftc` per extension, then `codesign` with the entitlements; universal (both architectures joined with `lipo`), `-dead_strip`, the version written into the extension's Info.plist, a table shared with the verifier and the tests |
| `apps/hwp-studio/src/command/clipboard-cut.ts`, `apps/hwp-studio/src/command/safe-cut.ts` | `apps/studio-host/src/command/commands/edit.ts` (lines 20-150) | The cut (`edit:cut`) and copy (`edit:copy`, `safeCopyCommand`) commands copy the text selection into the editor's clipboard, write it to the system clipboard through `writeTextHtmlWithPlainFallback` (falling back to plain text when `ClipboardItem` is unavailable or rejected) and the cut command deletes the selection only after the write was accepted and the selection is unchanged; a selection in a nested table is copied by its cell path as the editor's copy event does; the clipboard write is injected so the order can be tested without a browser; object, header and footer, footnote, cell-block and form-mode cuts and copies keep the editor's own command |
| `apps/hwp-studio/src/ui/toolbar.ts`, `apps/hwp-studio/src/ui/custom-select.ts`, `apps/hwp-studio/src/ui/color-picker.ts`, `apps/hwp-studio/src/ui/toolbar-popup.ts`, `apps/hwp-studio/src/core/font-authoring-policy.ts`, `apps/hwp-studio/src/styles/custom-select.css`, `apps/hwp-studio/src/styles/color-picker.css`, `apps/hwp-studio/src/styles/font-set-dialog.css` | `apps/studio-host/src/ui/toolbar.ts`, `custom-select.ts`, `color-picker.ts`, `toolbar-popup.ts`, `apps/studio-host/src/core/font-authoring-policy.ts` and `apps/studio-host/src/styles/custom-select.css`, `color-picker.css`, `font-set-dialog.css` | Cross-platform custom combo boxes, shared colour-picker palette with recent text colours, authoring font fallback policy (rewritten with bit-packed ASCII/UTF-16 word scanning) and font-set dialog rules; class and storage prefixes use `eo` |
| `crates/consorsoffice-app/ui/toolbar-scroll.js` | `rhwp-studio/src/ui/icon-toolbar-scroller.ts` | Single-row horizontal toolbar scroller with `«` / `»` navigation buttons, wheel scrolling, and boundary stepping rewritten cleanly as plain DOM JS without external selectors |

Colour and theme code taken from rhwp-studio is listed in the rhwp section.

Used under the MIT license:

```
MIT License

Copyright (c) 2025-2026 Edward Kim

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Quick Look extension crates (macOS preview and thumbnail, PD-140)

`apps/quicklook/rust` (its own Cargo workspace, linked into the two `.appex` bundles as a static library) depends on `rhwp` `0.9.3` (MIT, `default-features = false`, see the rhwp section), `consorsoffice-formats`, `usvg`, `resvg`, `tiny-skia`, `svg2pdf` (`vendor/svg2pdf`), `subsetter` (`vendor/subsetter`, PD-762), and `pdf-writer`, plus `crates/consorsoffice-desktop/src/pdf_font_fallbacks.rs`. All direct and transitive runtime dependencies use permissive open-source licenses with zero copyleft dependencies.

## Desktop shell MPL-2.0 crates (linked unmodified)

The desktop shell (`crates/consorsoffice-desktop`, not the engine crates, the Quick Look extension or the rhwp checkout) links five crates under the Mozilla Public License 2.0 (`MPL-2.0`). They come in as dependencies of `tauri` 2.x on every target (`cargo tree --locked --workspace -i <crate> --target all`; the same crates resolve for `aarch64-apple-darwin`, `x86_64-pc-windows-msvc` and `x86_64-unknown-linux-gnu`). ConsorsOffice does not modify them and copies none of their code. They are built from the unchanged crates.io source packages and linked as libraries. The Covered Software stays under MPL-2.0 and its source is available at the addresses below; the rest of the program keeps its own license (MPL-2.0 section 3.3, Larger Work).

| Crate | Version | Copyright holder (from the crate's `Cargo.toml` authors) | Pulled in by | Source |
| --- | --- | --- | --- | --- |
| `cssparser` | 0.37.0 | Simon Sapin | `dom_query` 0.28.0, from `tauri-utils` 2.10.2 (`tauri`, `tauri-build`) | https://crates.io/crates/cssparser/0.37.0, https://github.com/servo/rust-cssparser |
| `cssparser-macros` | 0.7.1 | Simon Sapin | `cssparser` | https://crates.io/crates/cssparser-macros/0.7.1, https://github.com/servo/rust-cssparser |
| `selectors` | 0.38.0 | The Servo Project Developers | `dom_query` 0.28.0, from `tauri-utils` 2.10.2 | https://crates.io/crates/selectors/0.38.0, https://github.com/servo/stylo |
| `dtoa-short` | 0.3.5 | Xidorn Quan | `cssparser` | https://crates.io/crates/dtoa-short/0.3.5, https://github.com/upsuper/dtoa-short |
| `option-ext` | 0.2.0 | Simon Ochsenreither | `dirs-sys` 0.5.0, from `dirs` 7.0.0 (`tauri`, `tauri-build`, `tauri-plugin-updater`) | https://crates.io/crates/option-ext/0.2.0, https://github.com/soc/option-ext |

The source of each version is the `.crate` archive on its crates.io page; `Cargo.lock` pins the checksums. The license text of each crate ships in its source package (`LICENSE`, and `LICENSE.txt` for `option-ext`; `selectors` declares `MPL-2.0` in its `Cargo.toml` without a license file) and is the text below, the Mozilla Public License 2.0 as shipped by `option-ext` 0.2.0.

`r-efi` 5.3.0 and 6.0.0 (`getrandom` 0.3 and 0.4, through `tauri` and `uuid`) are licensed `MIT OR Apache-2.0 OR LGPL-2.1-or-later`. ConsorsOffice uses them under the MIT license.

```text
Mozilla Public License Version 2.0
==================================

1. Definitions
--------------

1.1. "Contributor"
    means each individual or legal entity that creates, contributes to
    the creation of, or owns Covered Software.

1.2. "Contributor Version"
    means the combination of the Contributions of others (if any) used
    by a Contributor and that particular Contributor's Contribution.

1.3. "Contribution"
    means Covered Software of a particular Contributor.

1.4. "Covered Software"
    means Source Code Form to which the initial Contributor has attached
    the notice in Exhibit A, the Executable Form of such Source Code
    Form, and Modifications of such Source Code Form, in each case
    including portions thereof.

1.5. "Incompatible With Secondary Licenses"
    means

    (a) that the initial Contributor has attached the notice described
        in Exhibit B to the Covered Software; or

    (b) that the Covered Software was made available under the terms of
        version 1.1 or earlier of the License, but not also under the
        terms of a Secondary License.

1.6. "Executable Form"
    means any form of the work other than Source Code Form.

1.7. "Larger Work"
    means a work that combines Covered Software with other material, in
    a separate file or files, that is not Covered Software.

1.8. "License"
    means this document.

1.9. "Licensable"
    means having the right to grant, to the maximum extent possible,
    whether at the time of the initial grant or subsequently, any and
    all of the rights conveyed by this License.

1.10. "Modifications"
    means any of the following:

    (a) any file in Source Code Form that results from an addition to,
        deletion from, or modification of the contents of Covered
        Software; or

    (b) any new file in Source Code Form that contains any Covered
        Software.

1.11. "Patent Claims" of a Contributor
    means any patent claim(s), including without limitation, method,
    process, and apparatus claims, in any patent Licensable by such
    Contributor that would be infringed, but for the grant of the
    License, by the making, using, selling, offering for sale, having
    made, import, or transfer of either its Contributions or its
    Contributor Version.

1.12. "Secondary License"
    means either the GNU General Public License, Version 2.0, the GNU
    Lesser General Public License, Version 2.1, the GNU Affero General
    Public License, Version 3.0, or any later versions of those
    licenses.

1.13. "Source Code Form"
    means the form of the work preferred for making modifications.

1.14. "You" (or "Your")
    means an individual or a legal entity exercising rights under this
    License. For legal entities, "You" includes any entity that
    controls, is controlled by, or is under common control with You. For
    purposes of this definition, "control" means (a) the power, direct
    or indirect, to cause the direction or management of such entity,
    whether by contract or otherwise, or (b) ownership of more than
    fifty percent (50%) of the outstanding shares or beneficial
    ownership of such entity.

2. License Grants and Conditions
--------------------------------

2.1. Grants

Each Contributor hereby grants You a world-wide, royalty-free,
non-exclusive license:

(a) under intellectual property rights (other than patent or trademark)
    Licensable by such Contributor to use, reproduce, make available,
    modify, display, perform, distribute, and otherwise exploit its
    Contributions, either on an unmodified basis, with Modifications, or
    as part of a Larger Work; and

(b) under Patent Claims of such Contributor to make, use, sell, offer
    for sale, have made, import, and otherwise transfer either its
    Contributions or its Contributor Version.

2.2. Effective Date

The licenses granted in Section 2.1 with respect to any Contribution
become effective for each Contribution on the date the Contributor first
distributes such Contribution.

2.3. Limitations on Grant Scope

The licenses granted in this Section 2 are the only rights granted under
this License. No additional rights or licenses will be implied from the
distribution or licensing of Covered Software under this License.
Notwithstanding Section 2.1(b) above, no patent license is granted by a
Contributor:

(a) for any code that a Contributor has removed from Covered Software;
    or

(b) for infringements caused by: (i) Your and any other third party's
    modifications of Covered Software, or (ii) the combination of its
    Contributions with other software (except as part of its Contributor
    Version); or

(c) under Patent Claims infringed by Covered Software in the absence of
    its Contributions.

This License does not grant any rights in the trademarks, service marks,
or logos of any Contributor (except as may be necessary to comply with
the notice requirements in Section 3.4).

2.4. Subsequent Licenses

No Contributor makes additional grants as a result of Your choice to
distribute the Covered Software under a subsequent version of this
License (see Section 10.2) or under the terms of a Secondary License (if
permitted under the terms of Section 3.3).

2.5. Representation

Each Contributor represents that the Contributor believes its
Contributions are its original creation(s) or it has sufficient rights
to grant the rights to its Contributions conveyed by this License.

2.6. Fair Use

This License is not intended to limit any rights You have under
applicable copyright doctrines of fair use, fair dealing, or other
equivalents.

2.7. Conditions

Sections 3.1, 3.2, 3.3, and 3.4 are conditions of the licenses granted
in Section 2.1.

3. Responsibilities
-------------------

3.1. Distribution of Source Form

All distribution of Covered Software in Source Code Form, including any
Modifications that You create or to which You contribute, must be under
the terms of this License. You must inform recipients that the Source
Code Form of the Covered Software is governed by the terms of this
License, and how they can obtain a copy of this License. You may not
attempt to alter or restrict the recipients' rights in the Source Code
Form.

3.2. Distribution of Executable Form

If You distribute Covered Software in Executable Form then:

(a) such Covered Software must also be made available in Source Code
    Form, as described in Section 3.1, and You must inform recipients of
    the Executable Form how they can obtain a copy of such Source Code
    Form by reasonable means in a timely manner, at a charge no more
    than the cost of distribution to the recipient; and

(b) You may distribute such Executable Form under the terms of this
    License, or sublicense it under different terms, provided that the
    license for the Executable Form does not attempt to limit or alter
    the recipients' rights in the Source Code Form under this License.

3.3. Distribution of a Larger Work

You may create and distribute a Larger Work under terms of Your choice,
provided that You also comply with the requirements of this License for
the Covered Software. If the Larger Work is a combination of Covered
Software with a work governed by one or more Secondary Licenses, and the
Covered Software is not Incompatible With Secondary Licenses, this
License permits You to additionally distribute such Covered Software
under the terms of such Secondary License(s), so that the recipient of
the Larger Work may, at their option, further distribute the Covered
Software under the terms of either this License or such Secondary
License(s).

3.4. Notices

You may not remove or alter the substance of any license notices
(including copyright notices, patent notices, disclaimers of warranty,
or limitations of liability) contained within the Source Code Form of
the Covered Software, except that You may alter any license notices to
the extent required to remedy known factual inaccuracies.

3.5. Application of Additional Terms

You may choose to offer, and to charge a fee for, warranty, support,
indemnity or liability obligations to one or more recipients of Covered
Software. However, You may do so only on Your own behalf, and not on
behalf of any Contributor. You must make it absolutely clear that any
such warranty, support, indemnity, or liability obligation is offered by
You alone, and You hereby agree to indemnify every Contributor for any
liability incurred by such Contributor as a result of warranty, support,
indemnity or liability terms You offer. You may include additional
disclaimers of warranty and limitations of liability specific to any
jurisdiction.

4. Inability to Comply Due to Statute or Regulation
---------------------------------------------------

If it is impossible for You to comply with any of the terms of this
License with respect to some or all of the Covered Software due to
statute, judicial order, or regulation then You must: (a) comply with
the terms of this License to the maximum extent possible; and (b)
describe the limitations and the code they affect. Such description must
be placed in a text file included with all distributions of the Covered
Software under this License. Except to the extent prohibited by statute
or regulation, such description must be sufficiently detailed for a
recipient of ordinary skill to be able to understand it.

5. Termination
--------------

5.1. The rights granted under this License will terminate automatically
if You fail to comply with any of its terms. However, if You become
compliant, then the rights granted under this License from a particular
Contributor are reinstated (a) provisionally, unless and until such
Contributor explicitly and finally terminates Your grants, and (b) on an
ongoing basis, if such Contributor fails to notify You of the
non-compliance by some reasonable means prior to 60 days after You have
come back into compliance. Moreover, Your grants from a particular
Contributor are reinstated on an ongoing basis if such Contributor
notifies You of the non-compliance by some reasonable means, this is the
first time You have received notice of non-compliance with this License
from such Contributor, and You become compliant prior to 30 days after
Your receipt of the notice.

5.2. If You initiate litigation against any entity by asserting a patent
infringement claim (excluding declaratory judgment actions,
counter-claims, and cross-claims) alleging that a Contributor Version
directly or indirectly infringes any patent, then the rights granted to
You by any and all Contributors for the Covered Software under Section
2.1 of this License shall terminate.

5.3. In the event of termination under Sections 5.1 or 5.2 above, all
end user license agreements (excluding distributors and resellers) which
have been validly granted by You or Your distributors under this License
prior to termination shall survive termination.

************************************************************************
*                                                                      *
*  6. Disclaimer of Warranty                                           *
*  -------------------------                                           *
*                                                                      *
*  Covered Software is provided under this License on an "as is"       *
*  basis, without warranty of any kind, either expressed, implied, or  *
*  statutory, including, without limitation, warranties that the       *
*  Covered Software is free of defects, merchantable, fit for a        *
*  particular purpose or non-infringing. The entire risk as to the     *
*  quality and performance of the Covered Software is with You.        *
*  Should any Covered Software prove defective in any respect, You     *
*  (not any Contributor) assume the cost of any necessary servicing,   *
*  repair, or correction. This disclaimer of warranty constitutes an   *
*  essential part of this License. No use of any Covered Software is   *
*  authorized under this License except under this disclaimer.         *
*                                                                      *
************************************************************************

************************************************************************
*                                                                      *
*  7. Limitation of Liability                                          *
*  --------------------------                                          *
*                                                                      *
*  Under no circumstances and under no legal theory, whether tort      *
*  (including negligence), contract, or otherwise, shall any           *
*  Contributor, or anyone who distributes Covered Software as          *
*  permitted above, be liable to You for any direct, indirect,         *
*  special, incidental, or consequential damages of any character      *
*  including, without limitation, damages for lost profits, loss of    *
*  goodwill, work stoppage, computer failure or malfunction, or any    *
*  and all other commercial damages or losses, even if such party      *
*  shall have been informed of the possibility of such damages. This   *
*  limitation of liability shall not apply to liability for death or   *
*  personal injury resulting from such party's negligence to the       *
*  extent applicable law prohibits such limitation. Some               *
*  jurisdictions do not allow the exclusion or limitation of           *
*  incidental or consequential damages, so this exclusion and          *
*  limitation may not apply to You.                                    *
*                                                                      *
************************************************************************

8. Litigation
-------------

Any litigation relating to this License may be brought only in the
courts of a jurisdiction where the defendant maintains its principal
place of business and such litigation shall be governed by laws of that
jurisdiction, without reference to its conflict-of-law provisions.
Nothing in this Section shall prevent a party's ability to bring
cross-claims or counter-claims.

9. Miscellaneous
----------------

This License represents the complete agreement concerning the subject
matter hereof. If any provision of this License is held to be
enforceable, such provision shall be reformed only to the extent
necessary to make it enforceable. Any law or regulation which provides
that the language of a contract shall be construed against the drafter
shall not be used to construe this License against a Contributor.

10. Versions of the License
---------------------------

10.1. New Versions

Mozilla Foundation is the license steward. Except as provided in Section
10.3, no one other than the license steward has the right to modify or
publish new versions of this License. Each version will be given a
distinguishing version number.

10.2. Effect of New Versions

You may distribute the Covered Software under the terms of the version
of the License under which You originally received the Covered Software,
or under the terms of any subsequent version published by the license
steward.

10.3. Modified Versions

If you create software not governed by this License, and you want to
create a new license for such software, you may create and use a
modified version of this License if you rename the license and remove
any references to the name of the license steward (except to note that
such modified license differs from this License).

10.4. Distributing Source Code Form that is Incompatible With Secondary
Licenses

If You choose to distribute Source Code Form that is Incompatible With
Secondary Licenses under the terms of this version of the License, the
notice described in Exhibit B of this License must be attached.

Exhibit A - Source Code Form License Notice
-------------------------------------------

  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.

If it is not possible or desirable to put the notice in a particular
file, then You may include the notice in a location (such as a LICENSE
file in a relevant directory) where a recipient would be likely to look
for such a notice.

You may add additional accurate notices of copyright ownership.

Exhibit B - "Incompatible With Secondary Licenses" Notice
---------------------------------------------------------

  This Source Code Form is "Incompatible With Secondary Licenses", as
  defined by the Mozilla Public License, v. 2.0.
```

## Engine open-source Rust crates and font metrics

Since PD-269 the engine crates link maintained crates under permissive licences instead of re-implementing them. `crates/consorsoffice-formats` depends on `adler2` (`0BSD OR MIT OR Apache-2.0`), `base64` 0.23.1 (`MIT OR Apache-2.0`), `cfb` (`MIT`), `crc32fast` 1.5.4 (`MIT OR Apache-2.0`), `encoding_rs` 0.8.44 (`(Apache-2.0 OR MIT) AND BSD-3-Clause`), `flate2` 1.1.10 (`MIT OR Apache-2.0`), `image` 0.25.10 (`MIT OR Apache-2.0`), `miniz_oxide` 0.9.1 (`MIT OR Zlib OR Apache-2.0`), `pdf-writer` 0.12.1 (`MIT OR Apache-2.0`, PD-269 step 4: the PDF dictionaries and cross-reference table of `pdf_writer.rs`, `pdf_image.rs` and `pdf_highlight.rs`; the version the desktop shell links, so the lock file holds one copy), `quick-xml` 0.42.0 (`MIT`), `serde` 1.0.229 (`MIT OR Apache-2.0`), `serde_json` 1.0.157 (`MIT OR Apache-2.0`), `sha1` and `sha2` (`MIT OR Apache-2.0`) and `zip` 9.9.0 / 9.10.1 (`MIT`, no compression feature on); their transitive crates are the ones counted in the sections above and below (`cargo metadata --locked`). No code of these crates is copied; the licence texts travel in their source packages, and the texts of the three notices that name a copyright holder are kept below. Code that is still ported or re-implemented from another project is listed after them.

### Direct permissive engine and format crates index (PD-1220)

Verified automatically by `scripts/check-third-party-notices.mjs` against `deny.toml` and `cargo metadata --format-version 1 --locked` across both workspace root `Cargo.toml` and `apps/quicklook/rust/Cargo.toml`:

| Crate | Resolved version(s) | License |
| --- | --- | --- |
| `rhwp` | 0.9.3 | `MIT` |
| `hayro` | 0.10.0 | `Apache-2.0 OR MIT` |
| `hayro-syntax` | 0.10.0 | `Apache-2.0 OR MIT` |
| `calamine` | 0.41.0 | `MIT` |
| `ironcalc_base` | 0.10.0 | `MIT OR Apache-2.0` |
| `rust_xlsxwriter` | 0.109.0 | `MIT OR Apache-2.0` |
| `parley` | 0.13.0 | `Apache-2.0 OR MIT` |
| `parlance` | 0.1.1 | `Apache-2.0 OR MIT` |
| `taffy` | 0.17.0 | `MIT` |
| `pdf-writer` | 0.12.1 | `MIT OR Apache-2.0` |
| `quick-xml` | 0.42.0 | `MIT` |
| `zip` | 9.9.0, 9.10.1 | `MIT` |
| `image` | 0.25.10 | `MIT OR Apache-2.0` |
| `encoding_rs` | 0.8.44 | `(Apache-2.0 OR MIT) AND BSD-3-Clause` |
| `flate2` | 1.1.10, 1.1.11 | `MIT OR Apache-2.0` |
| `miniz_oxide` | 0.9.1 | `MIT OR Zlib OR Apache-2.0` |
| `crc32fast` | 1.5.4, 1.5.6 | `MIT OR Apache-2.0` |
| `base64` | 0.23.1 | `MIT OR Apache-2.0` |
| `serde` | 1.0.229, 1.0.230 | `MIT OR Apache-2.0` |
| `serde_json` | 1.0.157 | `MIT OR Apache-2.0` |
| `svg2pdf` | 0.13.0 | `MIT OR Apache-2.0` |
| `subsetter` | 0.2.6 | `MIT OR Apache-2.0` |

### base64 (MIT OR Apache-2.0)

Source: https://github.com/marshallpierce/rust-base64 (v0.23). Linked by `crates/consorsoffice-formats/src/base64_codec.rs`, which only fixes the padding, whitespace and empty-input contract. Used under the MIT license:

```
The MIT License (MIT)

Copyright (c) 2015 Alice Maz

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

### miniz_oxide (MIT OR Zlib OR Apache-2.0, used under MIT)

Source: https://github.com/Frommi/miniz_oxide (version 0.9.1; licensed `MIT OR Zlib OR Apache-2.0`, used here under MIT). Linked by `crates/consorsoffice-formats/src/deflate.rs` for raw DEFLATE and zlib compression and decompression; the output budget and the zlib trailer rules around it are the engine's own.

```
MIT License

Copyright 2013-2014 RAD Game Tools and Valve Software
Copyright 2010-2014 Rich Geldreich and Tenacious Software LLC
Copyright (c) 2017 Frommi
Copyright (c) 2017-2024 oyvindln

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

### encoding_rs (Windows code page decoders and WHATWG table data, (Apache-2.0 OR MIT) AND BSD-3-Clause)

Source: https://github.com/hsivonen/encoding_rs (v0.8.44; code `Apache-2.0 OR MIT`, Copyright Mozilla Foundation, table data BSD-3-Clause from the WHATWG Encoding Standard).
`crates/consorsoffice-formats/src/cp949.rs` links the crate's `EUC_KR` decoder (code page 949) and `crates/consorsoffice-formats/src/code_pages.rs` links its `WINDOWS_874`, `WINDOWS_1250`..=`WINDOWS_1258`, `SHIFT_JIS`, `GBK`, and `BIG5` decoders directly (no bundled binary code page tables). The compiled crate includes the WHATWG Encoding Standard table data notice:

```
Copyright © WHATWG (Apple, Google, Mozilla, Microsoft).

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING BUT NOT LIMITED TO THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### PDF standard font metrics (Helvetica widths)

`crates/consorsoffice-formats/src/pdf_text_wrap.rs` holds the glyph advance widths of the PDF base-14 Helvetica font for ASCII codes 32 to 126 (thousandths of the font size), as published in the Core 14 AFM font metrics files (Copyright (c) 1985, 1987, 1989, 1990, 1997 Adobe Systems Incorporated). The metrics notice allows use, copying and distribution for any purpose without charge as long as the copyright notices are kept; only the numbers are used, no font program or AFM file is included.

### quick-xml (MIT)

Source: https://github.com/tafia/quick-xml (version 0.42.0, no optional feature). Linked by `crates/consorsoffice-formats/src/xml_stream.rs`, which turns the crate's events into the start, end and text events the document readers consume. No code of the crate is copied (before PD-269 step 3 the file was a port of its pull reader). The refusal of `DOCTYPE`, the event and nesting budgets, the lenient entity rules and the attribute checks around it are the engine's own. Used under the MIT license (Copyright (c) 2016 Johann Tuffe; full MIT text appears below under `tafia/calamine`).

## FORECAST.ETS clean-room implementation (Apache-2.0)

`crates/consorsoffice-sheet/src/functions_forecast_ets_cr.rs`, `functions_forecast_ets_opt.rs` and `functions_forecast_ets_args.rs` (Apache-2.0, PD-273) implement `FORECAST.ETS`, `FORECAST.ETS.CONFINT`, `FORECAST.ETS.SEASONALITY` and `FORECAST.ETS.STAT` cleanly without any third-party optimization library or copyleft code. Every model rule and choice is recorded in `docs/forecast-ets-cleanroom.md`.

### Reference documents, textbooks, papers and empirical datasets (no code)

- Microsoft Excel function documents, read on 2026-11-21: FORECAST.ETS, FORECAST.ETS.CONFINT, FORECAST.ETS.SEASONALITY, FORECAST.ETS.STAT and "Forecasting functions (reference)", at `https://support.microsoft.com/en-us/excel/functions/forecast-ets-function`, `.../forecast-ets-confint-function`, `.../forecast-ets-seasonality-function`, `.../forecast-ets-stat-function`, `.../forecasting-functions-reference`. Used for the argument rules and error conditions only.
- Hyndman and Athanasopoulos, *Forecasting: Principles and Practice*, 3rd ed. (https://otexts.com/fpp3/, CC BY-NC-SA 4.0; published formulas of sections 2.8, 2.9, 5.8, 8.1, 8.3, 8.5 to 8.7 and 9.1 only, no text copied); Hyndman, Koehler, Snyder and Grose, "A state space framework for automatic forecasting using exponential smoothing methods", *International Journal of Forecasting* 18(3), 439-454, 2002; Hyndman, Koehler, Ord and Snyder, *Forecasting with Exponential Smoothing: The State Space Approach*, Springer, 2008; Cooley and Tukey, "An algorithm for the machine calculation of complex Fourier series", *Mathematics of Computation* 19(90), 297-301, 1965 (radix-2 FFT autocorrelation).
- statsmodels (BSD-3-Clause, https://www.statsmodels.org). Run outside the repository with fixed initial states and fixed coefficients to produce independent reference numbers for the unit tests (`functions_forecast_ets_cr_tests.rs`). Nothing of it is vendored or linked.
- Evaluated and not used: `augurs-ets` (MIT OR Apache-2.0, https://github.com/grafana/augurs) does not yet implement seasonal ETS models (`ETS(A,A,A)`) and adds `nalgebra`, `lstsq` and `rand_distr`; `augurs-seasons` restricts periodogram search to `min(N/3, 512)` rather than `2..=8,760`.
- Reference values (numbers only, no code): the results Microsoft Excel stored in the example workbook `Forecast_ets_example.xlsx`, which the vendor publishes with the FORECAST.ETS function document above (workbook saved 2016-11, read on 2026-11-21). The monthly airport passenger series (57 points), the 24 forecasts and interval bounds, the detected seasonality 12 and the STAT alpha 0.251 are in `crates/consorsoffice-sheet/tests/data/forecast_ets_excel_reference.json`. Nothing else of the workbook is kept. The values are facts computed by the vendor's functions; the tests only compare against them.
- A second set of reference values (numbers only): the results Microsoft Excel (version 16) stored in the example workbook `forecast.xlsx` published with an article in the Journal of Accountancy, 2026-01. The 24 monthly values (2024-01 to 2025-12) and the 12 forecasts of `FORECAST.ETS(target, values, timeline, 12)` are in `crates/consorsoffice-sheet/tests/data/forecast_ets_excel_reference_2.json`. Nothing else of the workbook is kept.
- A third set of reference values (numbers only): the results Microsoft Excel stored in the public workbook `Forecast_ETS.xlsx` from an individual's GitHub repository (no licence stated; only the numbers, which are facts computed by the vendor's functions, are kept). The 13 annual values, 4 forecasts with their 95% interval bounds and the FORECAST.ETS.STAT values 1 to 7 are in `crates/consorsoffice-sheet/tests/data/forecast_ets_excel_reference_3.json`. Nothing else of the workbook, including its author's notes, is kept.


### Sheet `FILTERXML` XML parser dependency (`roxmltree`, MIT OR Apache-2.0, PD-320)

`crates/consorsoffice-sheet/src/functions_filterxml.rs` uses `roxmltree` 0.21 (`MIT OR Apache-2.0`, already resolved in the workspace lock file and documented above) unmodified with `allow_dtd: false` and `nodes_limit: 16_384` after running `XmlSanitizer::validate_safe_xml`. The XPath 1.0 lexer/parser (`crates/consorsoffice-sheet/src/xpath_ast.rs`) and bounded XPath 1.0 evaluator (`crates/consorsoffice-sheet/src/functions_filterxml.rs`, `functions_filterxml_core.rs`) are original cleanroom code implementing the W3C XPath 1.0 specification.

## Spreadsheet window: goal seek and advanced filter (`PD-400`)

### Advanced filter

`crates/consorsoffice-app/ui/sheet-adv-filter.js` is cleanroom code. The meaning of the criteria range (the first row names list columns, the rows below are alternatives, the cells of a row all hold) follows the standard spreadsheet criteria-range semantics; each criteria row is judged by the engine's own auto filter conditions (`crates/consorsoffice-sheet/src/filter`).

## Spreadsheet window: fill series and gridlines (`PD-444`)

### Fill series dialog

`crates/consorsoffice-app/ui/sheet-fill-series.js` and `sheet-fill-menu.js` take no code from a spreadsheet library. The maintained open source spreadsheets looked at (Univer `packages/sheets/src/services/auto-fill`, Fortune-sheet, x-spreadsheet) have the drag-handle fill but no series dialog, and the one engine that has the dialog is under a file-level copyleft licence. The linear and growth steps, the least squares trend and the stop value are the textbook formulas; the options and their meaning (direction, type, date unit, step value, stop value, trend) are those of the spreadsheet program's help page for the 계열 dialog. The auto fill type calls the drag-handle planner of `sheet-fill-core.js`.

### Civil date algorithms (public domain)

The calendar functions `daysFromCivil` and `civilFromDays` of `sheet-fill-series.js` follow the algorithms of Howard Hinnant, "chrono-Compatible Low-Level Date Algorithms" (https://howardhinnant.github.io/date_algorithms.html), which the author places in the public domain. They are written out again here in JavaScript with the serial numbers of the 1900 and 1904 date systems on top.

### Gridlines

`sheetView@showGridLines` (ECMA-376 Part 1 18.3.1.88) and the `ShowGrid` view setting of a table in `settings.xml` (OASIS ODF 1.2 `config:config-item`) are written from the specifications; no code is taken.

## Spreadsheet window: data consolidation and sparklines (`PD-406`)

### Data consolidation

`crates/consorsoffice-app/ui/sheet-consolidate.js` and `sheet-consolidate-ui.js` take no code. No library under an allowed licence was found for this command (`PD-400`), so it is written from the behaviour that the spreadsheet program's help page "여러 워크시트의 데이터 통합" describes (by position, or by category with the labels of the first row, the left column or both; a label found in one range only adds a row or a column; the function and the references are chosen in a dialog), and the numbers come from the engine's own `SUBTOTAL` (the same functions as 부분합). No source of the program or of a library was read for it.

### Sparkline XML (`x14:sparklineGroups`)

`crates/consorsoffice-formats/src/sheet_sparkline.rs` and `xlsx_sparklines.rs` take no code. The element and attribute names, their defaults and the limits (`lineWeight` 0 to 1584 points, the date axis reference over one row or column) are those of the open specification of the extension, MS-XLSX 2.4.8 `sparklineGroups`, 2.6.6 `CT_SparklineGroups`, 2.6.7 `CT_SparklineGroup` and 2.6.8 `CT_Sparklines`. Unknown worksheet extensions are kept as written and written back.

## Copilot panel chat screen (assistant-ui, MIT; `PD-388`)

Source: https://github.com/assistant-ui/assistant-ui at commit `98c2aa0873e5c03a2ea6936f71a882785f0f9b07` (Copyright (c) 2026 AgentbaseAI Inc.). Nothing is vendored or linked at runtime. The files were read into a scratch directory outside the repository; no script or build of them was run.
The default thread screen of the `templates/minimal` template is ported as plain DOM, JavaScript and CSS: the Tailwind classes of each part became the same values in CSS custom properties (`--copilot-*` in `crates/consorsoffice-app/ui/tokens.css`, used by `crates/consorsoffice-app/ui/copilot.css`; Tailwind v4 steps, text sizes, the `--radius: 0.625rem` corner scale). The panel is an exception to the app's 12px / 24px / 2px sizes (PD-388, QA 2026-11-28).
- `templates/minimal/components/assistant-ui/elements/thread.aui.tsx` lines 76-134 (Thread root, viewport `px-4 pt-4`, message group `gap-y-6`, footer `gap-4 pb-4`), 145-157 (scroll-to-bottom button), 169-201 (suggestion rows with the `>` marker), 203-313 (Composer card, input, send and cancel buttons), 315-323 (message error box), 325-372 (AssistantMessage, `-mb-7.5 pb-7.5` footer overlap), 374-421 (ActionBar, `autohide="not-last"`, ActionBarMore menu box and item), 423-463 (UserMessage grid, bubble, action bar left of the bubble). Ported by `copilot-thread-view.js`, `copilot-ui.js`, `index.html` and `copilot.css`.
- `tool-fallback.aui.tsx` lines 29-72, 141-249 (the tool line: status icon, label, chevron, 200ms open, args block `bg-muted/50 rounded-md p-2.5 text-xs`), 288-311 (the "Result:" block). Ported to the folded work line and to the preview list of pending changes.
- `markdown-text.tsx` lines 65-237 (heading, paragraph, list, quote, table, inline code and code block classes); `tooltip-icon-button.tsx` lines 1-49 and `components/ui/button.tsx` lines 6-48 (icon button `size-6 p-1 active:scale-90`, variants default, outline, ghost, sizes sm and icon); `app/globals.css` lines 1-139 (the light/dark OKLCH palette and the radius scale) in `tokens.css`.
- `packages/tw-shimmer/src/index.css` lines 1-30, the `shimmer` utility and its `tw-shimmer` keyframes. It is ported to the plain rule `.eo-copilot-shimmer`: no Tailwind utility, no `@property` angle or track math, one duration token (`--copilot-shimmer-duration`), and the animation is off under `prefers-reduced-motion`.
- `packages/react/src/utils/smooth/useSmooth.ts` lines 47-124 and 240-283 at commit `f9cdd1ba65fa3fbe18ac9a3039b60265cf5d23f4` (`TextStreamAnimator`: `DEFAULT_DRAIN_MS = 250`, `DEFAULT_MAX_CHAR_INTERVAL_MS = 5`, `timeToConsume` sub-frame carryover, `maxCharsPerFrame` surplus reset, `minCommitMs` commit throttle, immediate settle when nothing streamed, `prefers-reduced-motion: reduce` auto-bypass). Ported to plain JavaScript as `createSmoothStreamer` in `crates/consorsoffice-app/ui/copilot-stream.js` with UTF-16 surrogate-pair boundary protection and `visibilitychange` hidden-tab bypass.
Also from this repository: the welcome heading (`thread.aui.tsx` lines 159-167; the repository has no subtitle), the panel header (`packages/ui/src/components/react/assistant-ui/elements/assistant-modal.aui.tsx` lines 103-153, `AssistantModalHeader`: `h-11`, `ps-3.5 pe-2`, `border-b border-foreground/10`, title `text-[13px] font-medium` with "New Chat" as the fallback, icon buttons `size-7 rounded-md` with `size-3.5` icons) and the model and mode lists (next section). The header keeps this app's two buttons (more, close) instead of the repository's threads and new-thread buttons. Not ported: branch picker, edit composer, attachments, dictation, approval and error parts of the tool line. The dislike reasons and the menus are from another repository (next section).

```
MIT License

Copyright (c) 2026 AgentbaseAI Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Copilot review-commit flow (udecode/plate, MIT; `PD-484`)

Source: https://github.com/udecode/plate at commit `875b32eff71d5c3b2ab7d258705d2e2c0e86b834` (Copyright (c) Ziad Beyens, Dylan Schiemann, Joe Anderson, Felix Feng). Nothing is vendored or linked at runtime.
- `packages/ai/src/react/ai-chat/transforms/acceptAIChat.ts` lines 25-60 and `packages/ai/src/react/ai-chat/utils/acceptAISuggestions.ts` lines 10-37: review-mode inline diff suggestions commit atomically in-place in a single undo batch upon Accept (`바꾸기`), without clearing and re-typing through a simulated cursor, while pure additive drafts (`insert` mode) insert directly into the document with Keep/Discard. Adapted to ConsorsOffice's `acceptChange` / `applyDraft` flow in `crates/consorsoffice-app/ui/copilot-ui.js`.

```
The MIT License (MIT)

Copyright (c) Ziad Beyens, Dylan Schiemann, Joe Anderson, Felix Feng

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Copilot panel input, mode menu and feedback (`PD-388`)

Nothing here is vendored or linked at runtime. Each part is ported to plain JavaScript/CSS, with the source named in the header of the file (the feedback state helper `crates/consorsoffice-app/ui/copilot-feedback.js` and the 24x24 SVG icon paths in `crates/consorsoffice-app/ui/icons.js` are ConsorsOffice's own clean-room implementations since PD-475).

- Model and mode list look (assistant-ui, commit `98c2aa0873e5c03a2ea6936f71a882785f0f9b07`, Copyright (c) 2026 AgentbaseAI Inc.; the license text is in the entry above): `packages/ui/src/components/react/assistant-ui/elements/model-selector.tsx` lines 52-135 (trigger `h-8 px-2.5 py-1.5 gap-2 rounded-md text-xs`, chevron `size-4 opacity-50`), 236-330 (content `w-72 rounded-xl p-0`, list), 370-420 (item `rounded-lg py-2 ps-3 pe-9`, name `font-medium`, description `text-xs`, check `end-3 top-2.5 size-4`), 440-510 (effort row `border-t px-3 py-2`, choices `rounded-md px-2 py-1 text-xs`), `ui/base/popover.tsx` lines 20-52 (`ring-1 ring-foreground/10 text-sm duration-100`, enter and exit by side), `ui/base/command.tsx` lines 100-157 (list `max-h-[300px]`, group `p-1` and heading `px-2 py-1.5 text-xs font-medium`, separator `h-px`, item). Written as the `--copilot-*` tokens of `tokens.css`, the rules `.eo-copilot-pill-btn`, `.eo-copilot-listbox` and `.eo-copilot-model-menu` of `copilot.css`, the model-selector popup list DOM builder in `crates/consorsoffice-app/ui/copilot-model-ui.js`, and the popup menu controller (`createPopupMenu`, `sideOffset` gap) in `crates/consorsoffice-app/ui/copilot-popup-menu.js`. The same look is used for the mode list because the repository has no separate mode selector. Not ported: the search box, the model icons, keyboard handling of the combobox.
- More and + menus (LibreChat, MIT, Copyright (c) 2026 LibreChat, commit `4700c44eb77c142b4f9f8b87476924f22890eb39`): `packages/client/src/components/DropdownPopup.tsx` lines 120-215 (menu items `flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-sm hover:bg-surface-hover`, icon `size-theme-icon me-2`, separator `my-1 h-px`) and `packages/client/src/components/Dropdown.css` lines 1-63 (`.popover-ui`: padding 0.5rem, 1px border, radius 0.7rem, shadow, 150ms scale 0.95 with a 0.5rem rise, 4px offset) and `theme/defaults.css` lines 259-288 (`--theme-menu-radius: 0.7rem`, `--theme-icon-size: 1rem`). The menus of this app (new chat, text prediction, model settings; example questions) take these values and carry ConsorsOffice's own 24x24 SVG icons (`icons.js`). The `+` button itself is assistant-ui's `ComposerAddAttachment` (`templates/minimal/.../attachment.aui.tsx` lines 233-250).
- Dislike reasons popover (LibreChat, commit `4700c44eb77c142b4f9f8b87476924f22890eb39`): `packages/chat/src/components/messages/Feedback.tsx` lines 24-66 and 68-224 (two rating buttons, a popover of reasons under the 싫어요 button with `gutter` 8, each reason an icon plus a label, after a rating only the chosen button stays), `packages/client/src/components/Button.tsx` lines 100-122, 160-164, 423 (`popover-option`: `h-auto p-2 gap-3 w-full justify-start rounded-theme-control`, chosen entry semibold), `packages/client/src/theme/defaults.css` lines 259-282 (`--theme-control-radius: 0.75rem`, `--theme-popover-radius: 1rem`), `packages/client/src/theme/parts.css` lines 297-327 (`animate-composer-popover`: opacity 190ms and scale 0.94 to 1 in 260ms on `cubic-bezier(0.32, 0.72, 0, 1)`). Ported to `copilot-thread-view.js` (list), `copilot-popup-menu.js` (`createAnchoredMenu`) and the `.eo-copilot-feedback-popover` and `.eo-copilot-reason-option` rules of `copilot.css`. Not ported: the thumbs-up reasons, the free-text dialog.

```
MIT License (LibreChat: Copyright (c) 2026 LibreChat)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Copilot runtime reliability, compaction, markdown table splitting and turn navigation (`PD-483`)

Nothing here is vendored or linked at runtime. Each adapted part was ported into Rust or plain JavaScript/CSS with fail-closed resource budgets and `PiiVault` redaction, with its source named in the leading header comment of each file.

- **microsoft/FreeHand (MIT, Copyright (c) Microsoft Corporation)** — Source: https://github.com/microsoft/FreeHand at commit `67a968330f376e5b3791e2778caf27cd908c5781`:
  - `src/freehand/runtime/providers.py` lines 131-143, 154-167, 567-632, 765-830, 1057-1058, 1075-1181, 1189-1222, 1309-1336, 1440-1443, 1502-1531, 1585-1600 (`check_json_reply`, `_retry_after` parsing, keep-alive ignoring `_StallWatch` concept, `_chat_effort` OpenRouter reasoning separation, OpenRouter `x-session-id` & `cost_usd` parsing, `Chat.from_json`/`Chat.read_stream` termination/refusal/truncation validation, Claude 5 / `NO_ADAPTIVE_THINKING`, `CACHE_BREAKPOINTS`/`cache_points`, `eager_input_streaming`, adaptive thinking & `output_config.effort`, Anthropic `stop_reason` validation): adapted into `crates/consorsoffice-app/src/copilot/{cache.rs,wire_error.rs,wire.rs,stream.rs,providers.rs,provider_models.rs,schema.rs,usage.rs}` and `crates/consorsoffice-desktop/src/copilot_http.rs`.
  - `src/freehand/runtime/agent.py` lines 80-88, 540-547, 605-664, 1163-1195, 1404-1460, 1602-1608, 1746-1752, 1817-1833 (`NON_RETRYABLE_CODES`, `truncate_middle`, `LOCAL_REFUSED_TRIES`/`refused_here`/`error_detail`/`_innermost`/`retry_delay`, `_send_request` single retry state machine, `compact_context` overflow 1-shot compaction, `status_line` 1-line budget meter, unpolluted empty-reply retry): adapted into `crates/consorsoffice-app/src/copilot/{wire_error.rs,llm_client.rs}`, `crates/consorsoffice-app/ui/copilot-context-compact.js`, and `crates/consorsoffice-app/ui/copilot-agent-loop.js`.
  - `src/freehand/runtime/compaction.py` lines 13-34, 175-207, 210-248, 251-261 (`PREFIX`/`SUFFIX`/`SYSTEM`/`FORMAT` 16-31, `prepare` turn-boundary cut 175-207, `serialize`/`prompt` 210-248, `overflow` error matching 251-261): adapted into `crates/consorsoffice-app/src/copilot/compact_summary.rs` and `crates/consorsoffice-app/ui/copilot-context-compact.js`.
  - `src/freehand/web/md.js` lines 849-862 (backtick and escaped-pipe aware table cell splitter): adapted into `crates/consorsoffice-app/ui/copilot-markdown.js`.
  - `src/freehand/web/timeline.js` lines 1-211 (conversation turn navigation rail with folded group marks, preview popover, and WAI-ARIA keyboard traversal): adapted into `crates/consorsoffice-app/ui/copilot-turn-rail.js` and `crates/consorsoffice-app/ui/copilot.css`.
  - `src/freehand/web/suggestions.js` lines 1-91 (opt-in next-question prediction chip, off by default, never auto-sends): adapted into `crates/consorsoffice-app/ui/copilot-suggestions.js`.

```
MIT License

Copyright (c) Microsoft Corporation.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

- **badlogic/pi-mono (MIT, Copyright (c) 2026 Earendil Inc.)** — Source: https://github.com/badlogic/pi-mono (`packages/coding-agent/src/core/compaction/compaction.ts`, `packages/coding-agent/src/core/compaction/utils.ts`, `packages/ai/src/utils/overflow.ts`), dual-sourced via `microsoft/FreeHand`'s `compaction.py`:
  - 6-section compaction checkpoint prompt structure, summary wrapper delimiters, and context-overflow error matching patterns: adapted into `crates/consorsoffice-app/src/copilot/compact_summary.rs` and `crates/consorsoffice-app/ui/copilot-context-compact.js`.

```
MIT License

Copyright (c) 2026 Earendil Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Word processor window: equation field, text box format, columns, drop cap, cross references (`PD-405`)

### MathLive 0.111.4 (MIT)

Source: https://github.com/arnog/mathlive (npm package `mathlive` 0.111.4, integrity `sha512-1E5EOQnUHWn+KfEXaDTmuyxRWZrZw4WlQFyZLzJmjKEPdaX4WAnFqVfZb36mhulykcIl7/W7gKkTmutP2/9wjQ==`; Copyright (c) 2017 - present Arno Gourdol). Vendored unmodified as `crates/consorsoffice-app/ui/vendor/mathlive/mathlive.min.js` (847,547 bytes, SHA-256 `9967efce1bf98421748a8f3541739d700bf1c0beb6eb7f4c0765bd512ba65388`) and its 20 KaTeX WOFF2 math fonts under `crates/consorsoffice-app/ui/vendor/mathlive/fonts/` (259,792 bytes total, derived from the KaTeX font set under SIL Open Font License 1.1 / MIT as distributed in `mathlive` 0.111.4; every file size and SHA-256 is pinned in `PROVENANCE.json` and checked by `scripts/verify-ui-vendor.mjs`) with its license text next to it. The equation page `ui/math-editor.html` (a sandboxed frame of the word processor window, the only page with an inline style allowance) loads it when the equation dialog first opens (`ui/doc-math-edit.js`) and uses the `MathfieldElement` input field (`fontsDirectory` set to `${parentOrigin}/vendor/mathlive/fonts`, `soundsDirectory` is `null`) and `convertLatexToMathMl`; the virtual keyboard and the field's own menu are off. The conversion from its MathML to OMML and from OMML to LaTeX (`ui/doc-math-convert.js`) is written for this project and runs the element map of `ui/doc-word-math.js` backwards; no MathLive code is copied into it.

```
Copyright (c) 2017 - present Arno Gourdol. All rights reserved.

Permission is hereby granted, free of charge, to any person obtaining a
copy of this software and associated documentation files (the "Software"),
to deal in the Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, sublicense,
and/or sell copies of the Software, and to permit persons to whom the
Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
DEALINGS IN THE SOFTWARE.
```

#### KaTeX Math Fonts (`crates/consorsoffice-app/ui/vendor/mathlive/fonts/KaTeX_*.woff2`, SIL OFL 1.1)

Copyright (c) 2009-2010, Design Science, Inc. (<www.mathjax.org>)
Copyright (c) 2014-2018 Khan Academy (<www.khanacademy.org>),
with Reserved Font Names KaTeX_AMS, KaTeX_Caligraphic, KaTeX_Fraktur, KaTeX_Main, KaTeX_Math, KaTeX_SansSerif, KaTeX_Script, KaTeX_Size1, KaTeX_Size2, KaTeX_Size3, KaTeX_Size4 and KaTeX_Typewriter.

The 20 fonts are distributed unmodified from `mathlive` 0.111.4 (`package/fonts/KaTeX_*.woff2`) and are byte-identical to `katex` 0.16.11 `dist/fonts/*.woff2`. The copyright lines and Reserved Font Names are the ones in the name table of the KaTeX font files (the `mathlive` and `katex` packages carry no separate font license file). The fonts are not sold on their own. Each copy of the fonts carries the same notice and license text in `crates/consorsoffice-app/ui/vendor/mathlive/fonts/OFL.txt` (OFL 1.1 condition 2; `scripts/verify-ui-vendor.mjs` requires it).

```
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
DEALINGS IN THE SOFTWARE.
```

## Slide window: equation, WordArt, motion path and trigger, outline view, rehearsal, handouts (`PD-408`)

### ECMA-376 preset text warp definitions (Ecma International)

Source: ECMA-376, 5th edition (December 2016), Part 1, `OfficeOpenXML-DrawingMLGeometries.zip`, `presetTextWarpDefinitions.xml` (51,599 bytes, the 40 `ST_TextShapeType` presets from `textPlain` to `textCascadeDown`; Copyright (c) Ecma International). The standard is published at https://ecma-international.org/publications-and-standards/standards/ecma-376/ and its text may be copied and used to implement it under the Ecma copyright license that goes with it. `crates/consorsoffice-app/ui/slide-textwarp-data.js` holds the adjust values (`avLst`), guides (`gdLst`) and path lists (`pathLst`) of those 40 presets as one table, converted from XML to JSON without changing a formula, a name or an order (the converter is not kept; the table is checked against the preset names by `scripts/test-webui-slide-parity-pd408.mjs`). `crates/consorsoffice-app/ui/slide-textwarp.js` evaluates the guides with the operators of ECMA-376 20.1.9.11 (`*/`, `+-`, `+/`, `?:`, `abs`, `at2`, `cat2`, `cos`, `max`, `min`, `mod`, `pin`, `sat2`, `sin`, `sqrt`, `tan`, `val`) and the built-in guides (`wd2`, `hd2`, `cd2`, ...), turns the path commands (`moveTo`, `lnTo`, `cubicBezTo`, `quadBezTo`, `arcTo`, `close`) into SVG paths (an `arcTo` is the visual-angle arc of 20.1.9.2 written as an SVG arc), and sets the text of each line along the curve between the first and the last path (the preset boundaries). How several lines are set between the boundaries is this editor's own rule, not the specification's.

### Equation: MS-ODRAWXML `a14:m`, ECMA-376 22.1 OMML (no code)

`crates/consorsoffice-formats/src/pptx_rich_read/math.rs` and `pptx_ext_write/text_fx.rs` read and write the `mc:AlternateContent` whose `mc:Choice Requires="a14"` holds a `p:sp` with `a14:m` (Open Specifications MS-ODRAWXML 2.3) and whose `mc:Fallback` holds the picture a reader without equations shows. The OMML itself passes the word processor's reader (`checked_omml`, PD-401, PD-405), and the equation field is the MathLive library of PD-405 above. Nothing is copied.

## vercel/streamdown (`packages/remend`, Apache-2.0, PD-491)

Source: https://github.com/vercel/streamdown (commit `6058d2a20d5d2297a388a01a176c07e7f5bc43e2`, `packages/remend/src/{index,inline-code-handler,emphasis-handlers,link-image-handler}.ts`, version `1.5.2`).
The streaming incomplete-Markdown termination algorithm (`remendMarkdown`) in `crates/consorsoffice-app/ui/copilot-markdown.js` is adapted from `remend` into vanilla JavaScript with explicit Fail-Closed input (`MAX_MD_CHARS`), link destination scan (`MAX_LINK_DEST_SCAN`), and pass (`MAX_HEAL_PASSES`) bounds.

```text
Copyright (c) Vercel Inc.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

## Univer status bar zoom slider drag throttle (Apache-2.0)

Source: https://github.com/dream-num/univer (commit `0c5f50a13627651ad51cf71a2f7a31c9ab7074eb`, `packages/ui/src/views/slider/Slider.tsx` lines 173-216 and 225-263, and `packages/ui/src/views/slider/ZoomInput.tsx` line 134; Copyright (c) 2023-present DreamNum Co., Ltd.).
The status bar zoom slider in `crates/consorsoffice-app/ui/workspace-tools-chrome.js` adapts the reference slider's 50 ms drag commit throttle (`DRAG_COMMIT_INTERVAL_MS`, `scheduleDragCommit`, `flushDragCommit`, the pending-value flush, and the dragging state of lines 173-216 and 225-263) into vanilla JavaScript for the native range input and the status bar percent label. The fixed-width percent label rule in `crates/consorsoffice-app/ui/shell.css` follows the fixed-width zoom input of the same product (`ZoomInput.tsx` line 134, `univer-w-[68px] univer-flex-shrink-0`), with no code copied from that component.

```text
Copyright (c) 2023-present DreamNum Co., Ltd.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

## jupyterlab/lumino ribbon tab keyboard navigation (BSD 3-Clause, PD-500)

Source: https://github.com/jupyterlab/lumino (commit `6586ee6a167e39a2fb8e1e0a0056919fd0e65044`, `packages/widgets/src/tabbar.ts` lines 38-45 and 843-926; Copyright (c) 2019-2023 Project Jupyter Contributors, Copyright (c) 2014-2017, PhosphorJS Contributors).
The ribbon tab strip keyboard handler (`handleTabKeydown` in `crates/consorsoffice-app/ui/ribbon-chrome.js`) adapts the tab list's `_evtKeyDown` into vanilla JavaScript: Tab passes through, a one-tab list returns early, the focused tab falls back to the selected tab, ArrowLeft/ArrowRight wrap and Home/End jump to the ends, and the roving `tabindex` moves between `0` and `-1` with focus. The original's vertical orientation cases and manual Enter/Space activation branch are omitted because this strip is horizontal and uses native `<button>` elements that dispatch their own click; moving focus with an arrow keeps this app's existing tab selection behaviour. The adaptation is limited to the key handler; the rest of the widget, rendering and drag code is not used.

```text
Copyright (c) 2019-2023 Project Jupyter Contributors
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.


Copyright (c) 2014-2017, PhosphorJS Contributors
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

* Redistributions of source code must retain the above copyright notice, this
  list of conditions and the following disclaimer.

* Redistributions in binary form must reproduce the above copyright notice,
  this list of conditions and the following disclaimer in the documentation
  and/or other materials provided with the distribution.

* Neither the name of the copyright holder nor the names of its
  contributors may be used to endorse or promote products derived from
  this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## solid-js 1.9.21 (MIT, reactive shell UI runtime, PD-538)

Source: https://github.com/solidjs/solid (npm package `solid-js` 1.9.21, tarball `https://registry.npmjs.org/solid-js/-/solid-js-1.9.21.tgz`, integrity `sha512-KN9H1aPHJHJG3si1y1PUJVohSellzJ2U2ls7HyfaRgYhBuVcXt7djyrLrEShDERfF1V0KfRvNa/QoMowawQbVQ==`; Copyright (c) 2016-2025 Ryan Carniato).
Vendored unmodified as `crates/consorsoffice-app/ui/vendor/solid-js/solid.js` (53,706 bytes, SHA-256 `38c592a22513ba65ab8349bf9e7e485902204a4e03119e986ccfb1519aabb059`) alongside `LICENSE.txt` and `PROVENANCE.json` (checked by `scripts/verify-ui-vendor.mjs`). Loaded by `crates/consorsoffice-app/ui/solid-boot.js` to back incremental partial-mount shell UI islands (`crates/consorsoffice-app/ui/solid-island.js`), starting with the command palette pilot (`crates/consorsoffice-app/ui/app-palette.js`). Editing cores remain direct-control imperative code.

```text
MIT License

Copyright (c) 2016-2025 Ryan Carniato

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Fluent UI System Icons (`PD-542`, `PD-1098`)

`crates/consorsoffice-app/ui/icons.js` (`"image-prohibited"`, `"layout-orientation"`, and `"pen-lasso"`) uses the 24x24 SVG path geometry of `assets/Image Prohibited/SVG/ic_fluent_image_prohibited_24_regular.svg`, `assets/Orientation/SVG/ic_fluent_orientation_24_regular.svg`, and `assets/Lasso/SVG/ic_fluent_lasso_24_regular.svg` (via the local SVG-optimized `lasso_24_regular.svg` asset) from `microsoft/fluentui-system-icons` (MIT License).

```
MIT License

Copyright (c) 2020 Microsoft Corporation

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Real-document test corpus (Apache-2.0 and MIT)

`fixtures/real-corpus/` holds 420 real-world test documents indexed by SHA-256 in
`fixtures/real-corpus/manifest.json` for decoder, Fail-Closed security, round-trip, and fuzz-seed
verification. Every file is taken unmodified from the pinned commits of the permissive open-source
repositories below (test fixtures only; none is shipped in application binaries):

| Manifest source ID | Upstream repository | Pinned commit | License | Files | Formats |
| :--- | :--- | :--- | :--- | ---: | :--- |
| `ooxml-reference-suite` | https://github.com/apache/poi (`test-data/`) | `3f76a68f134886bee216bdbefddcde3c72891ec2` | Apache-2.0 | 207 | `.docx` (42), `.doc` (35), `.xlsx` (40), `.xls` (30), `.pptx` (35), `.ppt` (25) |
| `docx-renderer-suite` | https://github.com/VolodymyrBaydalka/docxjs (`tests/`) | `28682e309a2b0e2a0162f72523ee42015cd2d1ee` | Apache-2.0 | 15 | `.docx` (15) |
| `spreadsheet-reader-suite` | https://github.com/tafia/calamine (`tests/`) | `89850f232f0128fb886dc82201f9bb2c7c53dfbf` | MIT | 62 | `.xlsx` (25), `.xls` (15), `.ods` (22) |
| `odf-suite` | https://github.com/apache/openoffice (`test/`) | `10fd6ff9f7d5bbbe1f524f12374f22d2a6885948` | Apache-2.0 | 33 | `.odt` (18), `.ods` (8), `.odp` (7) |
| `content-parser-suite` | https://github.com/apache/tika (`tika-parsers/...`) | `2df1970715f248eec6522d87a3a08f90a846beb6` | Apache-2.0 | 33 | `.pdf` (15), `.rtf` (15), `.odp` (3) |
| `pdf-library-suite` | https://github.com/apache/pdfbox (`pdfbox/src/test/resources/`) | `3b78ea9d66cd89b4da175f4fdbfc9cb52bbc3430` | Apache-2.0 | 30 | `.pdf` (30) |
| `hangul-engine-suite` | https://github.com/edwardkim/rhwp (`tests/fixtures/`) | `d29161a12171a8dab4982089752b25414fd2bd4f` | MIT | 40 | `.hwp` (20), `.hwpx` (20) |

The Apache License 2.0 text is in the repository `LICENSE` file (Apache POI, Apache OpenOffice,
Apache Tika, Apache PDFBox: Copyright The Apache Software Foundation; docxjs: Copyright
Volodymyr Baydalka). The MIT License text for `edwardkim/rhwp` appears at the top of this file,
and the MIT License for `tafia/calamine` reads:

```text
The MIT License (MIT)

Copyright (c) 2016 Johann Tuffe

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## pgx2 (MIT, PD-954)

Source: https://github.com/AquilaXk/pgx2 (crates.io version `2.0.0`, `Cargo.lock` checksum `c579c183e542095e8097c481aab025dfdfa6a517806aadf56c22afb25d832fa4`).
Used by `crates/consorsoffice-formats/src/pages_engine/` as the pure-Rust Pages core engine (container, wire, snappy, crypto, legacy '09, model, table, chart, equation, calc, layout, raster, PDF).

```text
MIT License

Copyright (c) 2026 pgx2 Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## pptx5 (MIT OR Apache-2.0, PD-955)

Source: https://github.com/AquilaXk/pptx5 (crates.io version `0.9.6`, `Cargo.lock` checksum `1a146e59a819cf78ba1a0bf3747664c2adc48471a098b998aa32d912ada048e5`).
Used by `crates/consorsoffice-formats/src/slide_engine/` as the pure-Rust SLIDE core engine (OPC ZIP container, XML parser, geometry, model, layout, query, raster, vector PDF 1.7 export, legacy `.ppt` CFB, `.odp`, and `.thmx` theme package). `vendor/pptx5-query` is a local patched copy of the `pptx5-query` 0.9.6 crate (same MIT OR Apache-2.0 license; see `vendor/pptx5-query/PATCHES.md` for the tiny-chart clamp fix).

```text
Dual-Licensed under MIT OR Apache-2.0

Copyright (c) 2026 pptx5 Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## docx4 (MIT OR Apache-2.0, PD-956)

Source: https://github.com/AquilaXk/docx4 (crates.io version `0.9.3`, `Cargo.lock` checksum `febaef528464201795a0af81cfd60660cb885b16beabd414352b0049bc426a3d`).
Used by `crates/consorsoffice-formats/src/doc_engine/` as the pure-Rust DOC core engine (`docx4` linked with `default-features = false, features = ["formats"]`, without `docx4-mcp` or `docx4-zotero`: OPC, XML, model, styles, numbering, fields, bibliography, mail-merge, drawing, OMML, chart, layout, PDF 1.7, ODF rich, RTF enhanced, and `[MS-DOC]` binary CFB reader/writer). `docx4-crypto` enters only as a transitive pure-Rust base64 helper dependency of `docx4-formats` (with zero TLS/OpenSSL dependencies), and ConsorsOffice's `ooxml_crypto` remains the sole OOXML encryption wrapper.

```text
Dual-Licensed under MIT OR Apache-2.0

Copyright (c) 2026 docx4 contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## hwp2x (Apache-2.0, PD-957, PD-958, PD-1095)

Source: https://github.com/AquilaXk/hwp2x (crates.io version `0.5.8`, `Cargo.lock` checksum `a3968f9029e673a690b44c0cb5b16404606255143f5467eb0f84470954f96c88`).
Used natively by `crates/consorsoffice-formats/src/hwp_engine/`, `crates/consorsoffice-app/src/hwp_session.rs`, `crates/consorsoffice-desktop`, and `apps/quicklook/rust` as the pure-Rust HWP 5.0 / HWPX core engine (OLE2/CFB and KS X 6101 parser, serializer, encryption detection/decryption, stateful editor session, page layout, Paint IR v2, and native SVG/PNG/PDF 1.7 renderer). Its transitive dependencies are covered by the workspace `Cargo.lock` and verified by `scripts/verify-licenses.mjs`; the legacy vendored WebAssembly module was completely removed in PD-1095.

```text
Apache License, Version 2.0

Copyright (c) 2026 hwp2x Contributors

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

## xlsx6 (MIT OR Apache-2.0, PD-958)

Source: https://github.com/AquilaXk/xlsx6 (crates.io version `0.3.4`, `Cargo.lock` checksum `ffc94421b3efb80b674923e3af246631ca0c22d82586856c03cedb1ef39eb289`).
Pure-Rust, zero external dependencies (`#![forbid(unsafe_code)]`), dual-licensed under MIT OR Apache-2.0.
Used by `crates/consorsoffice-formats/src/sheet_engine/` as the unified spreadsheet core engine (sparse bitboard grid, 528-function formula evaluator, incremental DAG, OOXML `.xlsx`/`.xlsm`/`.xltx` & Agile encryption, OpenDocument `.ods` parity codec, legacy BIFF8 `.xls`, RFC 4180 CSV/TSV, Analysis ToolPak, Simplex LP / GRG Nonlinear / Evolutionary Solver, Goal Seek, Data Tables, Scenarios, Pivot Tables, AutoFilter, Number Formatter, and PDF 1.7 / PNG renderer).

```text
MIT License

Copyright (c) 2026 xlsx6 Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Copilot agent harness loop guards, compaction, inspection, skills and offline eval patterns (`PD-1126`)

Nothing here is vendored or linked at runtime. Each permissive MIT or Apache-2.0 reference pattern below was adapted into Rust or plain JavaScript with fail-closed resource bounds, XML/Unicode-Tag sanitization, and `PiiVault` redaction, with its source named in the leading header comment of each file. Non-permissive repositories (such as GPL-3.0 or CC-BY-SA-4.0 projects) were strictly excluded and zero code or fixture data was copied from them.

- **All-Hands-AI/OpenHands (MIT, Copyright (c) All Hands AI)** — Source: https://github.com/All-Hands-AI/OpenHands:
  - `openhands/sdk/conversation/stuck_detector.py` (5-pattern stuck detection thresholds: repeated action-observation 4, repeated action-error 3, consecutive monologue 3, ABAB oscillation 6, ineffective compaction loop): adapted into `crates/consorsoffice-app/ui/copilot-stuck-detector.js`.
  - `KnowledgeMicroagent` keyword-triggered dynamic style skill injection pattern: adapted into `crates/consorsoffice-app/ui/copilot-skills.js`.
- **anomalyco/opencode (MIT, Copyright (c) Anomaly)** — Source: https://github.com/anomalyco/opencode:
  - `packages/core/src/session/processor.ts` (`DOOM_LOOP_THRESHOLD = 3` cross-turn identical tool+args guard): adapted into `crates/consorsoffice-app/ui/copilot-stuck-detector.js`.
  - `packages/core/src/session/compaction.ts` (`PRUNE_PROTECT` / `PRUNE_MINIMUM` two-stage proactive loop pruning) and `truncation.ts` (pagination re-read hints on truncation): adapted into `crates/consorsoffice-app/ui/copilot-context-compact.js`.
- **cline/cline (Apache-2.0, Copyright (c) Cline Bot Inc.)** — Source: https://github.com/cline/cline:
  - `src/core/task/index.ts` (`consecutiveMistakeCount = 3` circuit breaker with user-turn reset): adapted into `crates/consorsoffice-app/ui/copilot-stuck-detector.js`.
  - `src/core/assistant-message/diff.ts` (4-stage fuzzy span matching fallback: exact, line-trimmed, collapsed whitespace, block anchor): adapted into `crates/consorsoffice-app/ui/copilot-agent-loop.js`.
  - `src/services/mcp/McpHub.ts` (persistent stdio MCP session pooling and cached tool discovery): adapted into `crates/consorsoffice-app/src/mcp/client.rs`, `crates/consorsoffice-desktop/src/mcp_client.rs`, and `crates/consorsoffice-app/ui/copilot-mcp-ui.js`.
- **aaif-goose/goose (Apache-2.0, Copyright (c) Block, Inc. / AAIF Goose Contributors)** — Source: https://github.com/aaif-goose/goose:
  - `crates/goose/src/agents/tool_inspection.rs` (two-stage `security_inspector` -> `permission_inspector` pipeline): adapted into `crates/consorsoffice-app/src/mcp/inspection.rs` and `crates/consorsoffice-app/ui/copilot-edit-mode.js`.
- **pydantic/pydantic-ai (MIT, Copyright (c) Pydantic Services Inc.)** — Source: https://github.com/pydantic/pydantic-ai:
  - Three-tier structured output fallback (`Native` -> `json_object` -> bounded JSON repair + `ModelRetry` field-level validation diagnostics): adapted into `crates/consorsoffice-app/src/copilot/{llm_client.rs,op_reasons.rs}` and `crates/consorsoffice-app/ui/copilot-agent-loop.js`.
- **langchain-ai/langgraph (MIT, Copyright (c) LangChain, Inc.)** — Source: https://github.com/langchain-ai/langgraph:
  - Destructive operation `interrupt` / `resume` confirmation checkpointing and resumable thread review state: adapted into `crates/consorsoffice-app/ui/copilot-edit-mode.js` and `crates/consorsoffice-app/ui/copilot-threads.js`.
- **openai/openai-agents-python (MIT, Copyright (c) OpenAI)** — Source: https://github.com/openai/openai-agents-python:
  - Fail-closed input guardrail / tripwire enforcement for prompt boundaries and vision egress policy: adapted into `crates/consorsoffice-app/src/copilot/{prompt.rs,llm_client.rs}` and `crates/consorsoffice-app/ui/copilot-actions.js`.

## Copilot agent harness Round-2 architecture, taint, pinning, indexing and critic patterns (`PD-1133`)

Nothing here is vendored or linked at runtime. Each permissive MIT or Apache-2.0 reference architecture below was reimplemented cleanly in pure Rust or zero-npm plain JavaScript with fail-closed resource bounds and malicious-input tests; zero GPL-3.0, AGPL-3.0, or CC-BY-SA-4.0 code or datasets were imported.

- **VectifyAI/PageIndex (MIT, Copyright (c) Vectify AI)** — Source: https://github.com/VectifyAI/PageIndex:
  - Vectorless hierarchical heading/outline tree indexing and node-level drill-down (`pageindex/page_index_md.py`): adapted into `crates/consorsoffice-app/src/copilot/workspace_index.rs` and `crates/consorsoffice-app/ui/copilot-mentions.js`.
- **Aider-AI/aider (Apache-2.0, Copyright (c) Paul Gauthier / Aider Contributors)** — Source: https://github.com/Aider-AI/aider:
  - Cross-reference graph ranking with personalized PageRank within token budgets (`aider/repomap.py`): adapted into `crates/consorsoffice-app/src/copilot/workspace_index.rs`.
- **pydantic/pydantic-ai (MIT, Copyright (c) Pydantic Services Inc.)** — Source: https://github.com/pydantic/pydantic-ai:
  - Pre-request and pre-tool-call hard `UsageLimits` circuit breakers (`pydantic_ai_slim/pydantic_ai/usage.py`): adapted into `crates/consorsoffice-app/src/copilot/usage.rs` and `crates/consorsoffice-app/ui/copilot-agent-loop.js`.
- **cline/cline (Apache-2.0, Copyright (c) Cline Bot Inc.)** — Source: https://github.com/cline/cline:
  - Plan-vs-Act toolset separation and per-step checkpoint rollback (`plan_mode_respond.ts`, `CheckpointTracker.ts`): adapted into `crates/consorsoffice-app/ui/copilot-plan-mode.js` and `crates/consorsoffice-app/ui/copilot-threads.js`.
- **anomalyco/opencode (MIT, Copyright (c) Anomaly)** — Source: https://github.com/anomalyco/opencode:
  - Read-only `plan` mode isolation, tool-output byte accounting in compaction, and branch revert semantics (`agent.ts`, `session/revert.ts`): adapted into `crates/consorsoffice-app/ui/{copilot-plan-mode.js,copilot-context-compact.js,copilot-threads.js}` and `crates/consorsoffice-app/src/copilot/types.rs`.
- **aaif-goose/goose (Apache-2.0, Copyright (c) Block, Inc. / AAIF Goose Contributors)** — Source: https://github.com/aaif-goose/goose:
  - Schema-validated reusable workflow `Recipe` definitions with bounded `maxTurns` and explicit tool allowlists (`crates/goose/src/recipe/mod.rs`): adapted into `crates/consorsoffice-app/src/copilot/recipes.rs` and `crates/consorsoffice-app/ui/copilot-plan-mode.js`.
- **presenton/presenton (Apache-2.0, Copyright (c) Presenton Contributors)** — Source: https://github.com/presenton/presenton:
  - Deterministic post-edit slide bounding-box, margin, overflow, minimum font size, and contrast critique checks: adapted into `crates/consorsoffice-app/ui/copilot-slide-critic.js`.
- **snyk/agent-scan (Apache-2.0, Copyright (c) Snyk Ltd. / Invariant Labs)** — Source: https://github.com/snyk/agent-scan:
  - Canonical JSON SHA-256 MCP tool schema pinning (Rug-Pull definition-drift detection) and cross-server tool shadowing quarantine: adapted into `crates/consorsoffice-app/src/mcp/{inspection.rs,client.rs}`, `crates/consorsoffice-desktop/src/mcp_client.rs`, and `crates/consorsoffice-app/ui/copilot-mcp-ui.js`.
- **vercel/ai (Apache-2.0, Copyright (c) Vercel, Inc.)** — Source: https://github.com/vercel/ai:
  - Per-step `prepareStep` dynamic model/schema/tool routing while keeping Tier-1 system prompt prefixes invariant: adapted into `crates/consorsoffice-app/ui/copilot-agent-loop.js` and `crates/consorsoffice-app/src/copilot/schema.rs`.
- **ggml-org/llama.cpp (MIT, Copyright (c) The ggml authors)** — Source: https://github.com/ggml-org/llama.cpp:
  - Local `response_format: { type: "json_schema", json_schema: { strict: true } }` constrained decoding request protocol with automatic 400 fallback: adapted into `crates/consorsoffice-app/src/copilot/{providers.rs,llm_client.rs}`.
- **FIDES / CaMeL dual-axis information-flow security model (research concepts, clean-room implementation)** — References: arXiv:2505.23643 (FIDES), arXiv:2503.18813 (CaMeL):
  - Monotone Most-Restrictive-Wins `Integrity x Confidentiality` taint lattice and deterministic taint-to-sink enforcement (formula/hyperlink exfiltration, outbound MCP, and cloud egress blocking): implemented clean-room in `crates/consorsoffice-app/src/copilot/taint.rs` and `crates/consorsoffice-app/ui/copilot-taint-guard.js`.

## Open-source spreadsheet engine crates (`calamine`, `ironcalc_base`, `rust_xlsxwriter`)

`crates/consorsoffice-formats/src/sheet_engine/oss_backend/` depends on three permissive pure-Rust spreadsheet crates (all optional default features disabled, zero GPL/AGPL/LGPL/MPL dependencies in the resolved closure checked with `cargo metadata`):

- **`calamine` 0.41.0 (`MIT`)** — Copyright (c) Johann Tuffe, <https://github.com/tafia/calamine>. Used unmodified for resilient `.xlsx`, `.xlsm`, `.xls`, and `.ods` ingestion behind ConsorsOffice's Fail-Closed PD-262 preflight.
- **`ironcalc_base` 0.10.0 (`MIT OR Apache-2.0`)** — Copyright (c) Nicolás Hatcher and IronCalc Contributors, <https://github.com/ironcalc/ironcalc>. Used unmodified for real-time Excel formula evaluation and workbook state modeling.
- **`rust_xlsxwriter` 0.109.0 (`MIT OR Apache-2.0`)** — Copyright (c) John McNamara, <https://github.com/jmcnamara/rust_xlsxwriter>. Used unmodified for standards-compliant `.xlsx` export with Fail-Closed cell/size bounds.

Additional transitive permissive crates added to `Cargo.lock` by these three dependencies: `atoi_simd` 0.18.1 (`MIT OR Apache-2.0`), `bitcode` 0.6.9 and `bitcode_derive` 0.6.9 (`MIT OR Apache-2.0`), `cfb` 0.17.0 (`MIT`), `chrono-tz` 0.10.4 (`MIT OR Apache-2.0`), `codepage` 0.1.3 (`Apache-2.0 OR MIT`), `csv` 1.4.0 and `csv-core` 0.1.13 (`Unlicense/MIT`), `debug_unsafe` 0.1.4 (`MIT OR Apache-2.0`), `fast-float2` 0.2.4 (`MIT OR Apache-2.0`), `glam` 0.34.4 (`MIT OR Apache-2.0`), `phf` 0.12.1 and `phf_shared` 0.12.1 (`MIT`), `regex-lite` 0.1.9 (`MIT OR Apache-2.0`), and `zopfli` 0.8.4 (`Apache-2.0`). No source code from these crates was copied into the repository; their license texts travel in their crates.io packages.

```text
MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

```text
Apache License, Version 2.0

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

## Open-source text shaping and box layout crates (`parley`, `parlance`, `taffy`)

`crates/consorsoffice-formats/src/doc_engine/oss_backend/` depends on three permissive pure-Rust text shaping and box layout crates (zero GPL/AGPL/LGPL/MPL dependencies in the resolved closure checked with `cargo metadata`, all MSRV <= 1.88):

- **`parley` 0.13.0 (`Apache-2.0 OR MIT`)** — Copyright (c) The Parley Authors (Linebender), <https://github.com/linebender/parley>. Used unmodified for Unicode UAX #14 CJK/Latin line breaking, text shaping, and run/line metrics.
- **`parlance` 0.1.1 (`Apache-2.0 OR MIT`)** — Copyright (c) The Linebender Authors, <https://github.com/linebender/parley>. Pinned at `=0.1.1` for Rust 1.93.1 MSRV compatibility (PD-1215).
- **`taffy` 0.17.0 (`MIT`)** — Copyright (c) Dioxus Labs and Taffy Contributors, <https://github.com/DioxusLabs/taffy>. Used unmodified (`default-features = false`, features `["std", "block_layout", "flexbox", "grid", "taffy_tree"]`) for document block flow and table cell layout.

Additional transitive permissive crates added to `Cargo.lock` by these three dependencies: `dlib` 0.5.3 (`MIT`), `fontique` 0.13.0 (`Apache-2.0 OR MIT`), `harfrust` 0.15.0 (`MIT`), `icu_locale_fallback` 2.3.0 and `icu_locale_fallback_data` 2.3.0 (`Unicode-3.0`), `icu_segmenter` 2.3.0 and `icu_segmenter_data` 2.3.0 (`Unicode-3.0`), `parley_data` 0.13.0 and `parley_engine` 0.13.0 (`Apache-2.0 OR MIT`), `parley_emoji` 0.13.0 (`MIT`), `roxmltree` 0.21.3 (`MIT OR Apache-2.0`), and `yeslogic-fontconfig-sys` 6.0.2 (`MIT`). No source code from these crates was copied into the repository; their license texts travel in their crates.io packages (MIT and Apache-2.0 texts are reproduced above; Unicode License v3 is cited under "Unicode Unihan data" above).
