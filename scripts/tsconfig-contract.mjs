// Contract checks for tracked tsconfig*.json files (PD-846): syntax, schema, extends chains,
// project references, include/exclude/files paths, package ownership and orphan source files.
// JSON syntax itself is already guarded for every tracked JSON file by check-repo-hygiene.mjs;
// this module adds the tsconfig-specific structure and path coherence on top of parsing.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { resolveGitExecutable } from "./verify-rhwp-upstream.mjs";

const TOP_LEVEL_KEYS = new Set([
  "$schema",
  "compileOnSave",
  "compilerOptions",
  "display",
  "exclude",
  "extends",
  "files",
  "include",
  "references",
  "ts-node",
  "typeAcquisition",
  "watchOptions",
]);

const STRING_OPTIONS = new Set([
  "baseUrl",
  "declarationDir",
  "explainFiles",
  "fallbackPolling",
  "generateCpuProfile",
  "generateTrace",
  "ignoreDeprecations",
  "importsNotUsedAsValues",
  "jsx",
  "jsxFactory",
  "jsxFragmentFactory",
  "jsxImportSource",
  "locale",
  "mapRoot",
  "module",
  "moduleDetection",
  "moduleResolution",
  "newLine",
  "outDir",
  "outFile",
  "reactNamespace",
  "rootDir",
  "sourceRoot",
  "target",
  "tsBuildInfoFile",
  "watchDirectory",
  "watchFile",
]);

const BOOLEAN_OPTIONS = new Set([
  "allowArbitraryExtensions",
  "allowImportingTsExtensions",
  "allowJs",
  "allowSyntheticDefaultImports",
  "allowUmdGlobalAccess",
  "allowUnreachableCode",
  "allowUnusedLabels",
  "alwaysStrict",
  "assumeChangesOnlyAffectDirectDependencies",
  "checkJs",
  "composite",
  "declaration",
  "declarationMap",
  "diagnostics",
  "disableFilenameBasedTypeAcquisition",
  "disableReferencedProjectLoad",
  "disableSizeLimit",
  "disableSolutionSearching",
  "disableSourceOfProjectReferenceRedirect",
  "downlevelIteration",
  "emitBOM",
  "emitDeclarationOnly",
  "emitDecoratorMetadata",
  "erasableSyntaxOnly",
  "esModuleInterop",
  "exactOptionalPropertyTypes",
  "experimentalDecorators",
  "extendedDiagnostics",
  "forceConsistentCasingInFileNames",
  "importHelpers",
  "incremental",
  "inlineSourceMap",
  "inlineSources",
  "isolatedDeclarations",
  "isolatedModules",
  "keyofStringsOnly",
  "libReplacement",
  "listEmittedFiles",
  "listFiles",
  "listFilesOnly",
  "noCheck",
  "noEmit",
  "noEmitHelpers",
  "noEmitOnError",
  "noErrorTruncation",
  "noFallthroughCasesInSwitch",
  "noImplicitAny",
  "noImplicitOverride",
  "noImplicitReturns",
  "noImplicitThis",
  "noImplicitUseStrict",
  "noLib",
  "noPropertyAccessFromIndexSignature",
  "noResolve",
  "noStrictGenericChecks",
  "noUncheckedIndexedAccess",
  "noUncheckedSideEffectImports",
  "noUnusedLocals",
  "noUnusedParameters",
  "preserveConstEnums",
  "preserveSymlinks",
  "preserveValueImports",
  "preserveWatchOutput",
  "pretty",
  "removeComments",
  "resolveJsonModule",
  "resolvePackageJsonExports",
  "resolvePackageJsonImports",
  "rewriteRelativeImportExtensions",
  "skipDefaultLibCheck",
  "skipLibCheck",
  "sourceMap",
  "strict",
  "strictBindCallApply",
  "strictBuiltinIteratorReturn",
  "strictFunctionTypes",
  "strictNullChecks",
  "strictPropertyInitialization",
  "stripInternal",
  "suppressExcessPropertyErrors",
  "suppressImplicitAnyIndexErrors",
  "traceResolution",
  "useDefineForClassFields",
  "useUnknownInCatchVariables",
  "verbatimModuleSyntax",
]);

const STRING_ARRAY_OPTIONS = new Set([
  "customConditions",
  "lib",
  "moduleSuffixes",
  "rootDirs",
  "typeRoots",
  "types",
]);

const COMPILER_OPTIONS = new Set([...STRING_OPTIONS, ...BOOLEAN_OPTIONS, ...STRING_ARRAY_OPTIONS, "paths", "plugins"]);

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".astro"]);

function compareCodeUnits(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function toPosix(value) {
  return value.replaceAll("\\", "/");
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasGlob(pattern) {
  return pattern.includes("*") || pattern.includes("?");
}

/** Rejects absolute paths, backslashes and any segment that leaves the project/repository boundary. */
function unsafePathReason(value) {
  if (typeof value !== "string" || value.trim() === "") return "must be a non-empty path";
  if (value.startsWith("/") || value.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(value)) return "must be relative";
  if (value.includes("\\")) return "must use forward slashes";
  if (value.split("/").includes("..")) return "must not escape with ..";
  return null;
}

function globToRegExp(pattern) {
  let source = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === "*") {
      if (pattern[index + 1] === "*") {
        index += 1;
        if (pattern[index + 1] === "/") {
          index += 1;
          source += "(?:[^/]+/)*";
        } else {
          source += ".*";
        }
      } else {
        source += "[^/]*";
      }
      continue;
    }
    if (char === "?") {
      source += "[^/]";
      continue;
    }
    source += /[\\^$+.[\]{}()|]/.test(char) ? `\\${char}` : char;
  }
  source += "$";
  // nosemgrep: detect-non-literal-regexp pattern은 이 리포 tsconfig의 include/exclude 문자열을 이스케이프해 만든다
  return new RegExp(source);
}

function matchesPattern(relativePosix, pattern) {
  const normalized = pattern.replace(/\/+$/, "");
  if (!hasGlob(normalized)) {
    return relativePosix === normalized || relativePosix.startsWith(`${normalized}/`);
  }
  return globToRegExp(normalized).test(relativePosix);
}

function resolveFileTarget(basePath) {
  const candidates = [basePath, `${basePath}.json`, path.join(basePath, "tsconfig.json")];
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // Try the next candidates.
    }
  }
  return null;
}

function packageSpecifierParts(specifier) {
  if (specifier.startsWith("@")) {
    const parts = specifier.split("/");
    if (parts.length < 2 || parts[0].length < 2 || parts[1] === "") return null;
    return { name: `${parts[0]}/${parts[1]}`, subpath: parts.slice(2).join("/") };
  }
  const parts = specifier.split("/");
  if (parts[0] === "") return null;
  return { name: parts[0], subpath: parts.slice(1).join("/") };
}

function findNearestUp(startDir, rootDir, fileName) {
  let current = path.resolve(startDir);
  const root = path.resolve(rootDir);
  while (current === root || current.startsWith(`${root}${path.sep}`)) {
    const candidate = path.join(current, fileName);
    if (fs.existsSync(candidate)) return candidate;
    if (current === root) break;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

function readJsonDocument(filePath) {
  let text;
  try {
    text = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    return { error: `cannot read file: ${error.message}` };
  }
  if (text.trim() === "") return { error: "is empty" };
  try {
    return { document: JSON.parse(text) };
  } catch (error) {
    return { error: `invalid JSON: ${error.message}` };
  }
}

export function listTrackedFiles(root) {
  const raw = execFileSync(resolveGitExecutable(), ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });
  return raw.split("\0").filter(Boolean);
}

export function listTrackedTsconfigs(root) {
  const raw = execFileSync(resolveGitExecutable(), ["ls-files", "-z", "--", "*tsconfig*.json"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });
  return raw
    .split("\0")
    .filter(Boolean)
    .sort(compareCodeUnits);
}

export function isGitIgnored(root, rel) {
  for (const candidate of [rel, `${rel}/`]) {
    const result = spawnSync(resolveGitExecutable(), ["check-ignore", "-q", "--", candidate], {
      cwd: root,
      stdio: "ignore",
    });
    if (result.status === 0) return true;
  }
  return false;
}

function checkCompilerOptions(rel, options, configDir, root, errors) {
  if (!isPlainObject(options)) {
    errors.push(`${rel}: compilerOptions must be an object`);
    return;
  }
  for (const [key, value] of Object.entries(options)) {
    if (!COMPILER_OPTIONS.has(key)) {
      errors.push(`${rel}: unknown compilerOptions.${key}`);
      continue;
    }
    if (BOOLEAN_OPTIONS.has(key)) {
      if (typeof value !== "boolean") errors.push(`${rel}: compilerOptions.${key} must be a boolean`);
      continue;
    }
    if (STRING_OPTIONS.has(key)) {
      if (typeof value !== "string" || value.trim() === "") errors.push(`${rel}: compilerOptions.${key} must be a non-empty string`);
      if (key === "baseUrl" && typeof value === "string") {
        const reason = unsafePathReason(value);
        if (reason) {
          errors.push(`${rel}: compilerOptions.baseUrl ${reason}`);
        } else if (!fs.existsSync(path.resolve(configDir, value))) {
          errors.push(`${rel}: compilerOptions.baseUrl path does not exist: ${value}`);
        }
      }
      continue;
    }
    if (STRING_ARRAY_OPTIONS.has(key)) {
      if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item.trim() === "")) {
        errors.push(`${rel}: compilerOptions.${key} must be an array of non-empty strings`);
      } else if (new Set(value).size !== value.length) {
        errors.push(`${rel}: compilerOptions.${key} has duplicate entries`);
      }
      continue;
    }
    if (key === "paths") {
      if (!isPlainObject(value)) {
        errors.push(`${rel}: compilerOptions.paths must be an object`);
        continue;
      }
      for (const [alias, targets] of Object.entries(value)) {
        if (alias.trim() === "") errors.push(`${rel}: compilerOptions.paths has an empty alias`);
        if (!Array.isArray(targets) || targets.length === 0 || targets.some((item) => typeof item !== "string" || item.trim() === "")) {
          errors.push(`${rel}: compilerOptions.paths[${JSON.stringify(alias)}] must be a non-empty array of non-empty strings`);
        }
      }
      continue;
    }
    if (key === "plugins" && !Array.isArray(value)) {
      errors.push(`${rel}: compilerOptions.plugins must be an array`);
    }
  }
}

function checkPathList(rel, field, entries, { configDir, root, isIgnored, errors, mustExist }) {
  if (entries === undefined) return;
  if (!Array.isArray(entries) || entries.some((entry) => typeof entry !== "string")) {
    errors.push(`${rel}: ${field} must be an array of strings`);
    return;
  }
  if (new Set(entries).size !== entries.length) errors.push(`${rel}: ${field} has duplicate entries`);
  for (const entry of entries) {
    const reason = unsafePathReason(entry);
    if (reason) {
      errors.push(`${rel}: ${field} entry ${JSON.stringify(entry)} ${reason}`);
      continue;
    }
    if (hasGlob(entry)) continue;
    const target = path.resolve(configDir, entry);
    const exists = fs.existsSync(target);
    if (exists && mustExist === "file" && !fs.statSync(target).isFile()) {
      errors.push(`${rel}: ${field} entry is not a file: ${entry}`);
      continue;
    }
    if (exists) continue;
    const repoRel = toPosix(path.relative(root, target));
    const ignored = repoRel !== "" && !repoRel.startsWith("..") && isIgnored(repoRel);
    if (!ignored) {
      errors.push(`${rel}: ${field} entry does not exist and is not ignored build output: ${entry}`);
    } else if (field === "files") {
      errors.push(`${rel}: files entry must exist on disk: ${entry}`);
    }
  }
}

export function validateTsconfigProject(root, options = {}) {
  const resolvedRoot = path.resolve(root);
  const isIgnored = options.isIgnored ?? ((rel) => isGitIgnored(resolvedRoot, rel));
  const trackedFiles = options.trackedFiles ?? listTrackedFiles(resolvedRoot);
  const trackedSet = new Set(trackedFiles);
  const tsconfigPaths =
    options.paths ??
    listTrackedTsconfigs(resolvedRoot).filter((rel) => fs.existsSync(path.resolve(resolvedRoot, rel)));
  const sortedPaths = [...tsconfigPaths].sort(compareCodeUnits);
  const errors = [];
  const referencedTargets = new Set();
  const extChain = [];
  const parsed = new Map();
  const activeStack = new Set();

  if (sortedPaths.length === 0) errors.push("no tracked tsconfig*.json files found");

  function resolveExtendsTarget(rel, configDir, specifier, stack) {
    if (typeof specifier !== "string" || specifier.trim() === "") {
      errors.push(`${rel}: extends entries must be non-empty strings`);
      return;
    }
    if (path.isAbsolute(specifier)) {
      errors.push(`${rel}: extends target must be relative or a package specifier: ${specifier}`);
      return;
    }
    if (specifier.startsWith("./") || specifier.startsWith("../")) {
      const candidate = resolveFileTarget(path.resolve(configDir, specifier));
      if (!candidate) {
        errors.push(`${rel}: extends target does not exist: ${specifier}`);
        return;
      }
      const repoRel = toPosix(path.relative(resolvedRoot, candidate));
      if (repoRel.startsWith("..") || path.isAbsolute(repoRel)) {
        errors.push(`${rel}: extends target escapes the repository: ${specifier}`);
        return;
      }
      referencedTargets.add(path.resolve(candidate));
      const real = fs.realpathSync(candidate);
      if (stack.has(real)) {
        errors.push(`${rel}: extends cycle detected at ${repoRel}`);
        return;
      }
      extChain.push({ from: rel, specifier, target: repoRel, kind: "relative" });
      validateOne(repoRel, candidate, stack, extChain);
      return;
    }

    const parts = packageSpecifierParts(specifier);
    if (!parts || parts.subpath.split("/").includes("..")) {
      errors.push(`${rel}: invalid extends package specifier: ${specifier}`);
      return;
    }
    const packageJsonPath = findNearestUp(configDir, resolvedRoot, "package.json");
    if (!packageJsonPath) {
      errors.push(`${rel}: extends package ${parts.name} has no owning package.json`);
      return;
    }
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
    } catch (error) {
      errors.push(`${rel}: owning package.json is invalid JSON: ${error.message}`);
      return;
    }
    const dependencyMaps = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
    const declared = dependencyMaps.map((field) => manifest?.[field]?.[parts.name]).find((value) => value !== undefined);
    if (typeof declared !== "string") {
      errors.push(`${rel}: extends package ${parts.name} is not declared in ${toPosix(path.relative(resolvedRoot, packageJsonPath))}`);
      return;
    }
    const lockPath = path.join(path.dirname(packageJsonPath), "package-lock.json");
    if (!fs.existsSync(lockPath)) {
      errors.push(`${rel}: extends package ${parts.name} has no package-lock.json beside package.json`);
      return;
    }
    let lock;
    try {
      lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    } catch (error) {
      errors.push(`${rel}: package-lock.json is invalid JSON: ${error.message}`);
      return;
    }
    const lockEntry = lock?.packages?.[`node_modules/${parts.name}`];
    if (!lockEntry) {
      errors.push(`${rel}: extends package ${parts.name} is missing from package-lock.json packages`);
      return;
    }
    const lockedDeclared = dependencyMaps.map((field) => lock?.packages?.[""]?.[field]?.[parts.name]).find((value) => value !== undefined);
    if (lockedDeclared !== undefined && lockedDeclared !== declared) {
      errors.push(
        `${rel}: extends package ${parts.name} range ${declared} differs from package-lock.json root range ${lockedDeclared}`
      );
    }
    extChain.push({ from: rel, specifier, package: parts.name, version: lockEntry.version, kind: "package", physical: false });

    const nodeModulesPackage = path.join(path.dirname(packageJsonPath), "node_modules", parts.name);
    if (fs.existsSync(nodeModulesPackage)) {
      let physicalTarget = null;
      if (parts.subpath === "") {
        const moduleManifestPath = path.join(nodeModulesPackage, "package.json");
        if (fs.existsSync(moduleManifestPath)) {
          try {
            const moduleManifest = JSON.parse(fs.readFileSync(moduleManifestPath, "utf8"));
            if (typeof moduleManifest.tsconfig === "string") {
              physicalTarget = resolveFileTarget(path.join(nodeModulesPackage, moduleManifest.tsconfig));
            }
          } catch {
            physicalTarget = null;
          }
        }
        physicalTarget ??= resolveFileTarget(path.join(nodeModulesPackage, "tsconfig.json"));
      } else {
        physicalTarget = resolveFileTarget(path.join(nodeModulesPackage, parts.subpath));
      }
      if (!physicalTarget) {
        errors.push(`${rel}: extends package target does not exist in node_modules: ${specifier}`);
        return;
      }
      const chainEntry = extChain.at(-1);
      chainEntry.physical = true;
      const real = fs.realpathSync(physicalTarget);
      if (stack.has(real)) {
        errors.push(`${rel}: extends cycle detected at ${specifier}`);
        return;
      }
      const physicalRel = toPosix(path.relative(resolvedRoot, physicalTarget));
      if (!physicalRel.startsWith("..") && !path.isAbsolute(physicalRel)) {
        validateOne(physicalRel, physicalTarget, stack, extChain);
      } else {
        validatePhysicalFile(physicalRel, physicalTarget, stack, extChain);
      }
    }
  }

  function validatePhysicalFile(label, filePath, stack, chain) {
    const read = readJsonDocument(filePath);
    if (read.error) {
      errors.push(`${label}: ${read.error}`);
      return;
    }
    if (!isPlainObject(read.document)) {
      errors.push(`${label}: root must be a JSON object`);
      return;
    }
    const real = fs.realpathSync(filePath);
    stack.add(real);
    try {
      if (read.document.compilerOptions !== undefined) {
        checkCompilerOptions(label, read.document.compilerOptions, path.dirname(filePath), resolvedRoot, errors);
      }
      const extendsValue = read.document.extends;
      const list = extendsValue === undefined ? [] : Array.isArray(extendsValue) ? extendsValue : [extendsValue];
      if (typeof extendsValue !== "string" && !Array.isArray(extendsValue)) {
        errors.push(`${label}: extends must be a string or array of strings`);
      }
      for (const specifier of list) resolveExtendsTarget(label, path.dirname(filePath), specifier, stack);
    } finally {
      stack.delete(real);
    }
  }

  function validateOne(rel, absolutePath, stack = new Set(), chain = []) {
    if (parsed.has(rel)) return;
    parsed.set(rel, true);
    const read = readJsonDocument(absolutePath);
    if (read.error) {
      errors.push(`${rel}: ${read.error}`);
      return;
    }
    const doc = read.document;
    if (!isPlainObject(doc)) {
      errors.push(`${rel}: root must be a JSON object`);
      return;
    }
    const configDir = path.dirname(absolutePath);
    const real = fs.realpathSync(absolutePath);
    if (stack.has(real)) {
      errors.push(`${rel}: extends cycle detected`);
      return;
    }
    stack.add(real);
    try {
      for (const key of Object.keys(doc)) {
        if (!TOP_LEVEL_KEYS.has(key)) errors.push(`${rel}: unknown top-level key ${key}`);
      }
      if (doc.$schema !== undefined && typeof doc.$schema !== "string") errors.push(`${rel}: $schema must be a string`);
      if (doc.display !== undefined && typeof doc.display !== "string") errors.push(`${rel}: display must be a string`);
      if (doc.compileOnSave !== undefined && typeof doc.compileOnSave !== "boolean") errors.push(`${rel}: compileOnSave must be a boolean`);
      if (doc["ts-node"] !== undefined && !isPlainObject(doc["ts-node"])) errors.push(`${rel}: ts-node must be an object`);
      if (doc.watchOptions !== undefined && !isPlainObject(doc.watchOptions)) errors.push(`${rel}: watchOptions must be an object`);
      if (doc.typeAcquisition !== undefined && !isPlainObject(doc.typeAcquisition)) errors.push(`${rel}: typeAcquisition must be an object`);

      if (doc.compilerOptions !== undefined) {
        checkCompilerOptions(rel, doc.compilerOptions, configDir, resolvedRoot, errors);
      }

      const extendsValue = doc.extends;
      if (extendsValue !== undefined) {
        if (typeof extendsValue === "string") {
          resolveExtendsTarget(rel, configDir, extendsValue, stack);
        } else if (Array.isArray(extendsValue)) {
          if (extendsValue.length === 0) errors.push(`${rel}: extends array must not be empty`);
          for (const specifier of extendsValue) resolveExtendsTarget(rel, configDir, specifier, stack);
        } else {
          errors.push(`${rel}: extends must be a string or array of strings`);
        }
      }

      checkPathList(rel, "include", doc.include, { configDir, root: resolvedRoot, isIgnored, errors });
      checkPathList(rel, "exclude", doc.exclude, { configDir, root: resolvedRoot, isIgnored, errors });
      checkPathList(rel, "files", doc.files, { configDir, root: resolvedRoot, isIgnored, errors, mustExist: "file" });

      if (doc.references !== undefined) {
        if (!Array.isArray(doc.references)) {
          errors.push(`${rel}: references must be an array`);
        } else {
          for (const [index, reference] of doc.references.entries()) {
            if (!isPlainObject(reference) || typeof reference.path !== "string" || Object.keys(reference).some((key) => key !== "path")) {
              errors.push(`${rel}: references[${index}] must be an object with only a string path`);
              continue;
            }
            const reason = unsafePathReason(reference.path);
            if (reason) {
              errors.push(`${rel}: references[${index}].path ${reason}`);
              continue;
            }
            const target = resolveFileTarget(path.resolve(configDir, reference.path));
            if (!target) {
              errors.push(`${rel}: references target does not exist: ${reference.path}`);
              continue;
            }
            const repoRel = toPosix(path.relative(resolvedRoot, target));
            if (repoRel.startsWith("..") || path.isAbsolute(repoRel)) {
              errors.push(`${rel}: references target escapes the repository: ${reference.path}`);
              continue;
            }
            referencedTargets.add(path.resolve(target));
          }
        }
      }
    } finally {
      stack.delete(real);
    }
  }

  for (const rel of sortedPaths) {
    const absolutePath = path.resolve(resolvedRoot, rel);
    if (!fs.existsSync(absolutePath)) {
      errors.push(`${rel}: tracked tsconfig file is missing on disk`);
      continue;
    }
    validateOne(rel, absolutePath, activeStack, extChain);
  }

  for (const rel of sortedPaths) {
    const absolutePath = path.resolve(resolvedRoot, rel);
    if (!fs.existsSync(absolutePath)) continue;
    const dir = path.dirname(absolutePath);
    const packageJsonRel = toPosix(path.relative(resolvedRoot, path.join(dir, "package.json")));
    const hasOwnPackage = trackedSet.has(packageJsonRel);
    const referenced = referencedTargets.has(path.resolve(absolutePath));
    if (!hasOwnPackage && !referenced) {
      errors.push(`${rel}: orphan tsconfig has no package.json in its directory and is not referenced by extends or references`);
    }
  }

  // Every tracked source file under a tsconfig directory must be either covered by an include or
  // explicitly excluded; otherwise it is an orphan source file outside the TypeScript project.
  const validConfigs = sortedPaths
    .filter((rel) => parsed.has(rel) && fs.existsSync(path.resolve(resolvedRoot, rel)))
    .map((rel) => {
      const read = readJsonDocument(path.resolve(resolvedRoot, rel));
      if (read.error || !isPlainObject(read.document)) return null;
      return { rel, dir: path.dirname(path.resolve(resolvedRoot, rel)), doc: read.document };
    })
    .filter(Boolean);

  for (const fileRel of trackedFiles) {
    if (!SOURCE_EXTENSIONS.has(path.extname(fileRel))) continue;
    const absolute = path.resolve(resolvedRoot, fileRel);
    const covering = validConfigs
      .filter(({ dir }) => absolute.startsWith(`${dir}${path.sep}`))
      .map(({ rel, dir, doc }) => {
        const relative = toPosix(path.relative(dir, absolute));
        const includes = doc.include ?? (doc.files ? [] : ["**/*"]);
        const included = includes.some((pattern) => matchesPattern(relative, pattern));
        const excluded = (doc.exclude ?? []).some((pattern) => matchesPattern(relative, pattern));
        return { rel, included, excluded };
      });
    if (covering.length === 0) continue;
    if (covering.some((entry) => entry.included && !entry.excluded)) continue;
    if (covering.some((entry) => entry.excluded)) continue;
    errors.push(`${fileRel}: orphan source file is neither included nor excluded by ${covering.map((entry) => entry.rel).join(", ")}`);
  }

  for (const { rel, dir, doc } of validConfigs) {
    const includes = doc.include ?? (doc.files ? [] : ["**/*"]);
    const includedSource = trackedFiles.some((fileRel) => {
      if (!SOURCE_EXTENSIONS.has(path.extname(fileRel))) return false;
      const absolute = path.resolve(resolvedRoot, fileRel);
      if (!absolute.startsWith(`${dir}${path.sep}`)) return false;
      const relative = toPosix(path.relative(dir, absolute));
      const included = includes.some((pattern) => matchesPattern(relative, pattern));
      const excluded = (doc.exclude ?? []).some((pattern) => matchesPattern(relative, pattern));
      return included && !excluded;
    });
    if (trackedFiles.some((fileRel) => SOURCE_EXTENSIONS.has(path.extname(fileRel)) && path.resolve(resolvedRoot, fileRel).startsWith(`${dir}${path.sep}`)) && !includedSource) {
      errors.push(`${rel}: include patterns match no tracked source file`);
    }
  }

  return {
    errors,
    files: sortedPaths,
    extendsChain: extChain,
  };
}
