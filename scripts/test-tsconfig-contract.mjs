import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { listTrackedTsconfigs, validateTsconfigProject } from "./tsconfig-contract.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function writeTree(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

function withFixture(files, callback, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-tsconfig-"));
  try {
    writeTree(dir, files);
    const tracked = Object.keys(files).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const paths = tracked.filter((rel) => /^tsconfig.*\.json$/.test(path.basename(rel)));
    const result = validateTsconfigProject(dir, {
      paths: options.paths ?? paths,
      trackedFiles: tracked,
      isIgnored: options.isIgnored ?? (() => false),
    });
    return callback(result, dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

const basePackage = {
  "app/package.json": json({ private: true }),
};

test("the repository tsconfig inventory passes schema, extends, path and ownership checks", () => {
  const tracked = listTrackedTsconfigs(REPO);
  assert.ok(tracked.includes("docs-site/tsconfig.json"), "docs-site/tsconfig.json is tracked");
  const result = validateTsconfigProject(REPO);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.files, tracked);
  assert.ok(
    result.extendsChain.some(
      (entry) => entry.from === "docs-site/tsconfig.json" && entry.kind === "package" && typeof entry.version === "string"
    ),
    "documentation site config extends a locked package config"
  );
});

test("a valid project with local and locked package extends, options and ignored outputs passes", () => {
  withFixture(
    {
      ...basePackage,
      "app/package-lock.json": json({
        packages: {
          "": { devDependencies: { cfg: "^1.0.0" } },
          "node_modules/cfg": { version: "1.2.3" },
        },
      }),
      "app/package.json": json({ devDependencies: { cfg: "^1.0.0" } }),
      "app/base.json": json({ compilerOptions: { target: "ES2022" } }),
      "app/tsconfig.json": json({
        extends: ["./base.json", "cfg/tsconfigs/strict"],
        include: ["src/**/*", "generated/types.d.ts"],
        exclude: ["dist"],
        compilerOptions: { strict: true, lib: ["ES2022", "DOM"], paths: { "@/*": ["src/*"] } },
      }),
      "app/src/index.ts": "export const value = 1;\n",
    },
    (result) => {
      assert.deepEqual(result.errors, []);
      assert.equal(result.extendsChain.filter((entry) => entry.kind === "relative").length, 1);
      assert.equal(result.extendsChain.filter((entry) => entry.kind === "package").length, 1);
    },
    { isIgnored: (rel) => rel === "app/generated/types.d.ts" || rel === "app/dist" }
  );
});

test("empty, malformed and non-object tsconfig files fail closed", () => {
  for (const [content, expected] of [
    ["", /is empty/],
    ["  \n\t\n", /is empty/],
    ['{"extends": "', /invalid JSON/],
    ['{"include": [}', /invalid JSON/],
    ["[]\n", /root must be a JSON object/],
    ["null\n", /root must be a JSON object/],
    ['"text"\n', /root must be a JSON object/],
  ]) {
    withFixture({ ...basePackage, "app/tsconfig.json": content }, (result) => {
      assert.ok(result.errors.some((error) => expected.test(error)), `${expected}: ${result.errors.join(" | ")}`);
    });
  }
});

test("top-level keys, field types and compilerOptions schema reject typos and wrong values", () => {
  withFixture(
    {
      ...basePackage,
      "app/tsconfig.json": json({
        extends: 7,
        include: "src",
        exclude: ["src", "src"],
        compilerOption: {},
        compilerOptions: {
          strict: "yes",
          lib: "ES2022",
          paths: { "@/*": [] },
          unknownFlag: true,
          baseUrl: "../outside",
        },
      }),
    },
    (result) => {
      const text = result.errors.join("\n");
      assert.match(text, /unknown top-level key compilerOption/);
      assert.match(text, /extends must be a string or array of strings/);
      assert.match(text, /include must be an array of strings/);
      assert.match(text, /exclude has duplicate entries/);
      assert.match(text, /compilerOptions\.strict must be a boolean/);
      assert.match(text, /compilerOptions\.lib must be an array of non-empty strings/);
      assert.match(text, /compilerOptions\.paths\["@\/\*"\] must be a non-empty array/);
      assert.match(text, /unknown compilerOptions\.unknownFlag/);
      assert.match(text, /compilerOptions\.baseUrl must not escape with \.\./);
    }
  );
});

test("include, exclude and files reject missing or escaping paths while allowing ignored build outputs", () => {
  withFixture(
    {
      ...basePackage,
      "app/tsconfig.json": json({
        include: ["/abs.ts", "../outside.ts", "missing.ts", "src"],
        exclude: ["dist", "build"],
        files: ["src/index.ts", "src/missing.ts"],
      }),
      "app/src/index.ts": "export const value = 1;\n",
    },
    (result) => {
      const text = result.errors.join("\n");
      assert.match(text, /include entry "\/abs\.ts" must be relative/);
      assert.match(text, /include entry "\.\.\/outside\.ts" must not escape with \.\./);
      assert.match(text, /include entry does not exist and is not ignored build output: missing\.ts/);
      assert.match(text, /exclude entry does not exist and is not ignored build output: build/);
      assert.match(text, /files entry does not exist and is not ignored build output: src\/missing\.ts/);
      assert.doesNotMatch(text, /dist/);
      assert.doesNotMatch(text, /src\/index\.ts/);
    },
    { isIgnored: (rel) => rel === "app/dist" }
  );
});

test("extends chains reject missing targets, cycles and undeclared or unlocked packages", () => {
  withFixture(
    {
      ...basePackage,
      "app/tsconfig.json": json({ extends: "./missing.json", include: ["src/**/*"] }),
      "app/src/index.ts": "export const value = 1;\n",
    },
    (result) => {
      assert.ok(result.errors.some((error) => /extends target does not exist: \.\/missing\.json/.test(error)));
    }
  );

  withFixture(
    {
      ...basePackage,
      "app/tsconfig.json": json({ extends: "./other.json", include: ["src/**/*"] }),
      "app/other.json": json({ extends: "./tsconfig.json" }),
      "app/src/index.ts": "export const value = 1;\n",
    },
    (result) => {
      assert.ok(result.errors.some((error) => /extends cycle detected/.test(error)), result.errors.join(" | "));
    }
  );

  withFixture(
    {
      ...basePackage,
      "app/tsconfig.json": json({ extends: "cfg/tsconfigs/strict", include: ["src/**/*"] }),
      "app/src/index.ts": "export const value = 1;\n",
    },
    (result) => {
      assert.ok(result.errors.some((error) => /extends package cfg is not declared/.test(error)), result.errors.join(" | "));
    }
  );

  withFixture(
    {
      ...basePackage,
      "app/package.json": json({ devDependencies: { cfg: "^1.0.0" } }),
      "app/tsconfig.json": json({ extends: "cfg/tsconfigs/strict", include: ["src/**/*"] }),
      "app/src/index.ts": "export const value = 1;\n",
    },
    (result) => {
      assert.ok(result.errors.some((error) => /has no package-lock\.json/.test(error)), result.errors.join(" | "));
    }
  );

  withFixture(
    {
      ...basePackage,
      "app/package.json": json({ devDependencies: { cfg: "^1.0.0" } }),
      "app/package-lock.json": json({ packages: { "": { devDependencies: { cfg: "^1.0.0" } } } }),
      "app/tsconfig.json": json({ extends: "cfg/tsconfigs/strict", include: ["src/**/*"] }),
      "app/src/index.ts": "export const value = 1;\n",
    },
    (result) => {
      assert.ok(result.errors.some((error) => /missing from package-lock\.json packages/.test(error)), result.errors.join(" | "));
    }
  );
});

test("installed package extends targets are resolved physically and malformed targets fail", () => {
  const locked = {
    ...basePackage,
    "app/package.json": json({ devDependencies: { cfg: "^1.0.0" } }),
    "app/package-lock.json": json({
      packages: {
        "": { devDependencies: { cfg: "^1.0.0" } },
        "node_modules/cfg": { version: "1.2.3" },
      },
    }),
    "app/tsconfig.json": json({ extends: "cfg/tsconfigs/strict", include: ["src/**/*"] }),
    "app/src/index.ts": "export const value = 1;\n",
  };
  withFixture(
    {
      ...locked,
      "app/node_modules/cfg/tsconfigs/strict.json": json({ compilerOptions: { strict: true } }),
    },
    (result) => {
      assert.deepEqual(result.errors, []);
      assert.equal(result.extendsChain.find((entry) => entry.kind === "package").physical, true);
    }
  );
  withFixture(
    {
      ...locked,
      "app/node_modules/cfg/package.json": json({ name: "cfg", version: "1.2.3" }),
    },
    (result) => {
      assert.ok(result.errors.some((error) => /extends package target does not exist in node_modules/.test(error)), result.errors.join(" | "));
    }
  );
});

test("project references must exist and cover referenced tsconfig files", () => {
  withFixture(
    {
      ...basePackage,
      "app/tsconfig.json": json({ references: [{ path: "./missing" }], include: ["src/**/*"] }),
      "app/src/index.ts": "export const value = 1;\n",
    },
    (result) => {
      assert.ok(result.errors.some((error) => /references target does not exist: \.\/missing/.test(error)));
    }
  );

  withFixture(
    {
      ...basePackage,
      "app/tsconfig.json": json({ references: [{ path: "./lib" }], include: ["src/**/*"] }),
      "app/lib/tsconfig.json": json({ include: ["src/**/*"] }),
      "app/lib/src/index.ts": "export const value = 1;\n",
      "app/src/index.ts": "export const value = 2;\n",
    },
    (result) => {
      assert.deepEqual(result.errors, []);
      assert.equal(result.files.length, 2);
    }
  );
});

test("orphan tsconfig files and orphan source files are rejected unless explicitly excluded", () => {
  withFixture(
    {
      "loose/tsconfig.json": json({ include: ["src/**/*"] }),
      "loose/src/index.ts": "export const value = 1;\n",
    },
    (result) => {
      assert.ok(result.errors.some((error) => /orphan tsconfig has no package\.json/.test(error)), result.errors.join(" | "));
    }
  );

  withFixture(
    {
      ...basePackage,
      "app/tsconfig.json": json({ include: ["src/**/*.ts"] }),
      "app/src/index.ts": "export const value = 1;\n",
      "app/src/stray.tsx": "export const stray = true;\n",
    },
    (result) => {
      assert.ok(result.errors.some((error) => /orphan source file is neither included nor excluded/.test(error)), result.errors.join(" | "));
    }
  );

  withFixture(
    {
      ...basePackage,
      "app/tsconfig.json": json({ include: ["src/**/*.ts"], exclude: ["src/stray.tsx"] }),
      "app/src/index.ts": "export const value = 1;\n",
      "app/src/stray.tsx": "export const stray = true;\n",
    },
    (result) => {
      assert.deepEqual(result.errors, []);
    }
  );
});
