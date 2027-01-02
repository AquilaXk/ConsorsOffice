import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  REQUIRED_DIRECT_CRATES,
  collectDirectAndPatchedCrates,
  licenseTokens,
  majorMinor,
  noticeLineMatchesCrate,
  parseDenyToml,
  verifyThirdPartyNotices,
} from "./check-third-party-notices.mjs";
import { parseLockPackages } from "./test-cargo-lock-dedup-pd762.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CRATES_IO = "registry+https://github.com/rust-lang/crates.io-index";

function sampleDenyToml() {
  return fs.readFileSync(path.join(REPO, "deny.toml"), "utf8");
}

function sampleMplBlock() {
  return [
    "## Desktop shell MPL-2.0 crates (linked unmodified)",
    "",
    "| Crate | Version | Copyright holder | Pulled in by | Source |",
    "| --- | --- | --- | --- | --- |",
    "| `cssparser` | 0.37.0 | Author | shell | https://crates.io/crates/cssparser/0.37.0 |",
    "",
    "```text",
    "Public License Version 2.0",
    "1. Definitions",
    "Covered Software",
    "Secondary License",
    "Exhibit A - Source Code Form License Notice",
    "```",
  ].join("\n");
}

function buildSyntheticMetadata({
  directCrates = [
    { name: "rhwp", version: "0.9.3", license: "MIT", source: CRATES_IO },
    { name: "hayro", version: "0.10.0", license: "Apache-2.0 OR MIT", source: CRATES_IO },
    { name: "subsetter", version: "0.2.6", license: "MIT OR Apache-2.0", source: null },
  ],
  extraPackages = [],
  includeDesktopMpl = true,
} = {}) {
  const packages = [
    {
      id: "consorsoffice-formats 0.4.5",
      name: "consorsoffice-formats",
      version: "0.4.5",
      license: "Apache-2.0",
      source: null,
      manifest_path: "/ws/crates/consorsoffice-formats/Cargo.toml",
    },
    {
      id: "consorsoffice-desktop 0.4.5",
      name: "consorsoffice-desktop",
      version: "0.4.5",
      license: "Apache-2.0",
      source: null,
      manifest_path: "/ws/crates/consorsoffice-desktop/Cargo.toml",
    },
    ...directCrates.map((crate) => ({
      id: `${crate.name} ${crate.version}`,
      name: crate.name,
      version: crate.version,
      license: crate.license,
      source: crate.source,
      manifest_path: crate.source ? `/ext/${crate.name}/Cargo.toml` : `/ws/vendor/${crate.name}/Cargo.toml`,
    })),
    ...(includeDesktopMpl
      ? [
          {
            id: "cssparser 0.37.0",
            name: "cssparser",
            version: "0.37.0",
            license: "MPL-2.0",
            source: CRATES_IO,
            manifest_path: "/ext/cssparser/Cargo.toml",
          },
        ]
      : []),
    ...extraPackages,
  ];

  const formatsDeps = directCrates
    .filter((crate) => crate.source !== null)
    .map((crate) => ({ pkg: `${crate.name} ${crate.version}`, dep_kinds: [{ kind: null }] }));
  const desktopDeps = includeDesktopMpl
    ? [{ pkg: "cssparser 0.37.0", dep_kinds: [{ kind: null }] }]
    : [];
  for (const extra of extraPackages) {
    if (extra.attachTo === "formats") {
      formatsDeps.push({ pkg: extra.id, dep_kinds: [{ kind: null }] });
    } else if (extra.attachTo === "desktop") {
      desktopDeps.push({ pkg: extra.id, dep_kinds: [{ kind: null }] });
    }
  }

  return {
    packages,
    workspace_members: ["consorsoffice-formats 0.4.5", "consorsoffice-desktop 0.4.5"],
    resolve: {
      nodes: [
        { id: "consorsoffice-formats 0.4.5", deps: formatsDeps },
        { id: "consorsoffice-desktop 0.4.5", deps: desktopDeps },
      ],
    },
  };
}

test("majorMinor and licenseTokens parse SemVer and SPDX expressions deterministically", () => {
  assert.equal(majorMinor("0.10.0"), "0.10");
  assert.equal(majorMinor("9.10.1"), "9.10");
  assert.equal(majorMinor("1.2.3-rc.1"), "1.2");
  assert.equal(majorMinor("not-a-version"), null);
  assert.deepEqual(licenseTokens("(Apache-2.0 OR MIT) AND BSD-3-Clause"), [
    "Apache-2.0",
    "BSD-3-Clause",
    "MIT",
  ]);
  assert.deepEqual(licenseTokens("MIT/Apache-2.0"), ["Apache-2.0", "MIT"]);

  assert.equal(noticeLineMatchesCrate(["| `zip` | 9.9.0 | `MIT` |"], { name: "zip", majorMinor: "9.9", license: "MIT" }), true);
  assert.equal(noticeLineMatchesCrate(["| `zip-extra` | 9.9.0 | `MIT` |"], { name: "zip", majorMinor: "9.9", license: "MIT" }), false);
  assert.equal(noticeLineMatchesCrate(["| `zip` | 9.91.0 | `MIT` |"], { name: "zip", majorMinor: "9.9", license: "MIT" }), false);
  assert.equal(noticeLineMatchesCrate(["| `zip` | 19.9.0 | `MIT` |"], { name: "zip", majorMinor: "9.9", license: "MIT" }), false);
});

test("parseDenyToml accepts repository deny.toml and rejects copyleft or incomplete allow lists", () => {
  const live = parseDenyToml(sampleDenyToml());
  assert.deepEqual(live.errors, []);
  assert.ok(live.allow.includes("MIT"));
  assert.ok(live.allow.includes("Apache-2.0 WITH LLVM-exception"));

  assert.ok(parseDenyToml("").errors.some((e) => e.includes("missing or empty")));
  assert.ok(parseDenyToml("[sources]\n").errors.some((e) => e.includes("missing a [licenses] section")));
  assert.ok(parseDenyToml("[licenses]\n").errors.some((e) => e.includes("missing an allow")));
  const badCopyleft = parseDenyToml('[licenses]\nallow = ["MIT", "GPL-3.0-only", "MPL-2.0"]\n');
  assert.ok(badCopyleft.errors.some((e) => e.includes("GPL-3.0-only")));
  assert.ok(badCopyleft.errors.some((e) => e.includes("MPL-2.0")));
  assert.ok(badCopyleft.errors.some((e) => e.includes("missing permissive license")));
});

test("verifyThirdPartyNotices passes on matching notices, dual/triple licenses, and documented desktop MPL", () => {
  const meta = buildSyntheticMetadata({
    extraPackages: [
      {
        id: "r-efi 6.0.0",
        name: "r-efi",
        version: "6.0.0",
        license: "MIT OR Apache-2.0 OR LGPL-2.1-or-later",
        source: CRATES_IO,
        manifest_path: "/ext/r-efi/Cargo.toml",
        attachTo: "desktop",
      },
    ],
  });
  const notices = [
    "# Third-Party Notices",
    "| `rhwp` | 0.9.3 | `MIT` |",
    "| `hayro` | 0.10.0 | `Apache-2.0 OR MIT` |",
    "| `subsetter` | 0.2.6 | `MIT OR Apache-2.0` |",
    sampleMplBlock(),
  ].join("\n");

  const result = verifyThirdPartyNotices({
    metadataList: [{ label: "Cargo.toml", metadata: meta, allowDesktopMpl: true }],
    noticesText: notices,
    denyTomlText: sampleDenyToml(),
    repoRoot: "/ws",
    requiredCrates: ["rhwp", "hayro", "subsetter"],
  });
  assert.deepEqual(result.errors, []);
  assert.equal(result.stats.disallowedCopyleft, 0);
  assert.equal(result.stats.directCratesChecked, 3);
  assert.equal(result.stats.desktopMplCrates, 1);
});

test("verifyThirdPartyNotices fails closed on copyleft-only crates, engine MPL-2.0, and version/license drift", () => {
  const baseNotices = [
    "# Third-Party Notices",
    "| `rhwp` | 0.9.3 | `MIT` |",
    "| `hayro` | 0.9.0 | `Apache-2.0 OR MIT` |",
    "| `subsetter` | 0.2.6 | `MIT` |",
    sampleMplBlock(),
  ].join("\n");

  const gplMeta = buildSyntheticMetadata({
    extraPackages: [
      {
        id: "bad-gpl 1.0.0",
        name: "bad-gpl",
        version: "1.0.0",
        license: "GPL-3.0-only",
        source: CRATES_IO,
        manifest_path: "/ext/bad-gpl/Cargo.toml",
        attachTo: "formats",
      },
      {
        id: "bad-lgpl 1.0.0",
        name: "bad-lgpl",
        version: "1.0.0",
        license: "LGPL-2.1-only",
        source: CRATES_IO,
        manifest_path: "/ext/bad-lgpl/Cargo.toml",
        attachTo: "formats",
      },
      {
        id: "bad-mpl-engine 1.0.0",
        name: "bad-mpl-engine",
        version: "1.0.0",
        license: "MPL-2.0",
        source: CRATES_IO,
        manifest_path: "/ext/bad-mpl-engine/Cargo.toml",
        attachTo: "formats",
      },
    ],
  });

  const res = verifyThirdPartyNotices({
    metadataList: [{ label: "Cargo.toml", metadata: gplMeta, allowDesktopMpl: true }],
    noticesText: baseNotices,
    denyTomlText: sampleDenyToml(),
    repoRoot: "/ws",
    requiredCrates: ["rhwp", "hayro", "subsetter"],
  });
  const combined = res.errors.join("\n");
  assert.match(combined, /bad-gpl@1\.0\.0 has rejected license 'GPL-3\.0-only'/);
  assert.match(combined, /bad-lgpl@1\.0\.0 has rejected license 'LGPL-2\.1-only'/);
  assert.match(combined, /bad-mpl-engine@1\.0\.0 is reachable via normal dependencies of non-desktop workspace crates/);
  assert.match(combined, /missing an entry naming 'hayro' with major\.minor '0\.10'/);
  assert.match(combined, /missing an entry naming 'subsetter' with major\.minor '0\.2' and license 'MIT OR Apache-2\.0'/);
  assert.ok(res.stats.disallowedCopyleft >= 2);
});

test("repository THIRD_PARTY_NOTICES.md, deny.toml, and lockfiles document all 22 direct crates", () => {
  const noticesText = fs.readFileSync(path.join(REPO, "THIRD_PARTY_NOTICES.md"), "utf8");
  const noticesLines = noticesText.split(/\r?\n/);
  const denyCheck = parseDenyToml(sampleDenyToml());
  assert.deepEqual(denyCheck.errors, []);

  const rootLock = parseLockPackages(fs.readFileSync(path.join(REPO, "Cargo.lock"), "utf8"));
  const qlLock = parseLockPackages(fs.readFileSync(path.join(REPO, "apps/quicklook/rust/Cargo.lock"), "utf8"));
  const byName = new Map();
  for (const pkg of [...rootLock, ...qlLock]) {
    if (!byName.has(pkg.name)) byName.set(pkg.name, new Set());
    byName.get(pkg.name).add(majorMinor(pkg.version));
  }

  for (const name of REQUIRED_DIRECT_CRATES) {
    const versions = byName.get(name);
    assert.ok(versions && versions.size > 0, `lockfiles resolve ${name}`);
    const latestMajorMinor = [...versions].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1);
    assert.equal(
      noticeLineMatchesCrate(noticesLines, { name, majorMinor: latestMajorMinor, license: "MIT" }) ||
        noticeLineMatchesCrate(noticesLines, { name, majorMinor: latestMajorMinor, license: "Apache-2.0" }),
      true,
      `THIRD_PARTY_NOTICES.md documents ${name} ${latestMajorMinor} with permissive license`,
    );
  }

  const collected = collectDirectAndPatchedCrates([{ label: "Cargo.toml", metadata: buildSyntheticMetadata() }], ["rhwp", "subsetter"]);
  assert.equal(collected.get("rhwp").size, 1);
  assert.equal(collected.get("subsetter").size, 1);

  const workflow = fs.readFileSync(path.join(REPO, ".github/workflows/dependency-audit.yml"), "utf8");
  assert.match(workflow, /node scripts\/check-third-party-notices\.mjs/);
  assert.match(workflow, /cargo-deny/);
  assert.match(workflow, /--config deny\.toml check\b/);
  assert.match(workflow, /--manifest-path apps\/quicklook\/rust\/Cargo\.toml check\b/);
  assert.match(workflow, /^\s+- deny\.toml\s*$/m);
  assert.match(workflow, /^\s+- THIRD_PARTY_NOTICES\.md\s*$/m);
  assert.match(workflow, /^\s+- scripts\/check-third-party-notices\.mjs\s*$/m);
  assert.match(sampleDenyToml(), /^\[advisories\]/m, "deny.toml configures [advisories] for cargo deny");
  assert.match(sampleDenyToml(), /RUSTSEC-2026-0192/, "deny.toml explicitly tracks RUSTSEC-2026-0192");
});
