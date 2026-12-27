//! Full-parity BIFF8 `.xls` codec submodules wrapped with `sheet_engine::decode_preflight`
//! Fail-Closed OLE2/MS-OFFCRYPTO/`FILEPASS`/256 MiB budget guards.

pub(crate) mod boundsheet;
pub(crate) mod builtin_styles;
pub(crate) mod codec;
pub(crate) mod formula;
pub(crate) mod layout;
pub(crate) mod links;
pub(crate) mod reader;
pub(crate) mod sst_cursor;
pub(crate) mod styles;

pub(crate) use codec::{pack_xls_multi_inner, xls_color_losses};
pub(crate) use reader::unpack_xls_with_styling;
