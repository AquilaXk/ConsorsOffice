# Security Policy

## Supported Versions

Security updates are applied to the latest release on the `main` branch and published via official GitHub Releases.

| Version | Supported |
| :--- | :--- |
| `0.3.x` (latest `main`) | Yes |

## Security Architecture & Invariants

ConsorsOffice enforces strict **Fail-Closed** security invariants across all document parsers, formula evaluators, and format converters:

1. **Container & Decompression Bomb Defense**:
   - ZIP-based containers (`DOCX`, `XLSX`, `PPTX`, `PPSX`, `HWPX`, `HWTX`, `ODT`, `ODS`, `ODP`, `Pages`) enforce strict entry count, single-entry and total uncompressed byte size, and compression ratio ceilings before allocation.
   - OLE2 Compound File Binary containers (`HWP 5.0`, `HWT`, `DOC`, `XLS`, `PPT`) enforce directory entry count, entry name, stream size, and sector chain limits before allocation.
2. **Path Traversal & External Entity Blocking**:
   - Archive entry paths containing `..`, leading `/`, backslashes, drive letters, or NUL bytes are rejected immediately.
   - XML parsers reject `DOCTYPE` declarations and external general/parameter entities (XXE defense).
3. **Magic-Byte Signature Verification**:
   - File ingestion verifies binary magic signatures (`PK\x03\x04`, `\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1`, `%PDF-`, UTF-8 text validation) rather than trusting file extensions alone.
4. **Zero Silent Fallbacks**:
   - Corrupted headers, unsupported encryption schemes, or malformed streams return explicit typed errors (`ConsorsOfficeError`) without partial or fabricated output.

## Reporting a Vulnerability

Please report suspected vulnerabilities privately via [GitHub Security Advisories](https://github.com/AquilaXk/ConsorsOffice/security/advisories/new) rather than opening a public issue containing exploit payloads.
