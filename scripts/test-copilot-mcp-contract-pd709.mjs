import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-709: contract tests locking the embedded MCP server to the Copilot read tool registry and
// locking the one-click external AI app registration path to one allowlisted desktop command layer.

const REPO = new URL("../", import.meta.url);
const read = (rel) => readText(fileURLToPath(new URL(rel, REPO)));
const uiUrl = (name) => fileURLToPath(new URL(`crates/consorsoffice-app/ui/${name}`, REPO));

function loadMcpUi() {
  const env = {};
  loadUiModule(uiUrl("copilot-mcp-ui.js"), env);
  return env.__CONSORSOFFICE_COPILOT_MCP_UI__;
}

function parseSharedReadRegistry(schemaSource) {
  const start = schemaSource.indexOf("const SHARED_READ_TOOLS: &[CopilotToolSpec] = &[");
  assert.ok(start >= 0, "shared read registry array must exist");
  const end = schemaSource.indexOf("];", start);
  assert.ok(end > start, "shared read registry array must terminate");
  const block = schemaSource.slice(start, end);

  const schemas = new Map();
  for (const match of schemaSource.matchAll(/const\s+([A-Z0-9_]+):\s*&str\s*=\s*r#"(.*?)"#;/gs)) {
    schemas.set(match[1], JSON.parse(match[2]));
  }

  const tools = [];
  for (const entry of block.slice(block.indexOf("= &[") + 2).split("CopilotToolSpec").slice(1)) {
    const name = entry.match(/name:\s*"([^"]+)"/)?.[1];
    const description = entry.match(/description:\s*"([^"]+)"/)?.[1];
    const schemaConst = entry.match(/parameters_json:\s*([A-Z0-9_]+)/)?.[1];
    const module = entry.match(/module:\s*CopilotModule::([A-Za-z]+)/)?.[1];
    assert.ok(name && description && schemaConst && module, `complete shared tool spec: ${entry.slice(0, 80)}`);
    const schema = schemas.get(schemaConst);
    assert.ok(schema && schema.type === "object", `${name} must reference a JSON object schema`);
    tools.push({ name, description, schemaConst, module, schema });
  }
  assert.ok(tools.length > 0, "shared read registry must not be empty");
  return tools;
}

test("PD-709: embedded MCP catalog is derived from the shared Copilot read tool registry", () => {
  const schemaSource = read("crates/consorsoffice-app/src/copilot/schema.rs");
  const toolsSource = read("crates/consorsoffice-app/src/mcp/tools.rs");
  const modSource = read("crates/consorsoffice-app/src/mcp/mod.rs");
  const clientSource = read("crates/consorsoffice-app/src/mcp/client.rs");
  const shared = parseSharedReadRegistry(schemaSource);

  assert.match(schemaSource, /SHARED_READ_TOOLS\s*\.iter\(\)\s*\.filter\(\|spec\| spec\.module == target_module\)/);
  const synthBlock = schemaSource.slice(schemaSource.indexOf("else if matches!("));
  const synthEnd = synthBlock.indexOf(") {");
  assert.ok(synthEnd > 0, "native read tool synthesis branch must exist");
  const synthesizedNames = new Set(
    [...synthBlock.slice(0, synthEnd).matchAll(/"([a-z_]+)"/g)].map((match) => match[1]),
  );
  for (const tool of shared) {
    assert.ok(synthesizedNames.has(tool.name), `native tool calls for ${tool.name} must be synthesized`);
  }

  assert.match(toolsSource, /use crate::copilot::schema::shared_read_tool_registry;/);
  assert.match(toolsSource, /for spec in shared_read_tool_registry\(\)\s*\{/);
  const inspectDescription = toolsSource
    .match(/name: "inspect_document"\.to_string\(\),\s*description: "([^"]+)"/)?.[1];
  assert.ok(inspectDescription, "inspect_document entry must exist");

  const inspectSchemaSource = toolsSource.slice(
    toolsSource.indexOf("fn inspect_document_schema()"),
    toolsSource.indexOf("fn build_mcp_schema"),
  );
  for (const property of ["path", "sheet", "range", "maxItems"]) {
    assert.match(inspectSchemaSource, new RegExp(`"${property}":`), `inspect_document schema has ${property}`);
  }
  assert.match(inspectSchemaSource, /"additionalProperties":\s*false/);

  const buildSchemaSource = toolsSource.slice(
    toolsSource.indexOf("fn build_mcp_schema"),
    toolsSource.indexOf("pub fn build_mcp_tool_catalog"),
  );
  assert.match(buildSchemaSource, /"path"\.to_string\(\)/);
  assert.match(buildSchemaSource, /"additionalProperties"\.to_string\(\),\s*Value::Bool\(false\)/);

  const dispatchSource = toolsSource.slice(toolsSource.indexOf("pub fn call_mcp_tool"));
  const dispatched = new Set([...dispatchSource.matchAll(/"([a-z_]+)"\s*=>/g)].map((match) => match[1]));
  for (const name of ["inspect_document", ...shared.map((tool) => tool.name)]) {
    assert.ok(dispatched.has(name), `call_mcp_tool must dispatch ${name}`);
  }

  const protocolVersion = modSource.match(/pub const MCP_PROTOCOL_VERSION: &str = "([^"]+)"/)?.[1];
  const selfServerName = clientSource.match(/pub const SELF_MCP_SERVER_NAME: &str = "([^"]+)"/)?.[1];
  assert.ok(protocolVersion && selfServerName);

  const ui = loadMcpUi();
  const info = ui.DEFAULT_INFO;
  assert.equal(info.serverName, "consorsoffice");
  assert.equal(info.serverName, selfServerName);
  assert.equal(info.protocolVersion, protocolVersion);
  assert.equal(info.command, "consorsoffice-app");
  assert.deepEqual(info.args, ["--mcp"]);
  assert.equal(info.toolCount, shared.length + 1);
  assert.deepEqual(
    info.tools.map(({ name, description }) => ({ name, description })),
    [
      { name: "inspect_document", description: inspectDescription },
      ...shared.map(({ name, description }) => ({ name, description })),
    ],
  );

  const config = JSON.parse(ui.buildClientConfigJson(info));
  assert.deepEqual(config, {
    mcpServers: {
      consorsoffice: { command: "consorsoffice-app", args: ["--mcp"] },
    },
  });
});

test("PD-709: one-click registration targets and shell command wiring stay aligned", () => {
  const registerSource = read("crates/consorsoffice-desktop/src/mcp_register.rs");
  const desktopMain = read("crates/consorsoffice-desktop/src/main.rs");
  const desktopBridge = read("crates/consorsoffice-app/ui/desktop-bridge.js");
  const indexHtml = read("crates/consorsoffice-app/ui/index.html");
  const appCommands = read("crates/consorsoffice-desktop/src/app_commands.rs");
  const shellCaller = read("crates/consorsoffice-desktop/src/shell_caller.rs");
  const capabilities = JSON.parse(read("crates/consorsoffice-desktop/capabilities/main-window.json"));
  const ui = loadMcpUi();

  const parseBlock = registerSource.slice(
    registerSource.indexOf("pub fn parse(id: &str)"),
    registerSource.indexOf("pub const fn id(self)"),
  );
  const variantToId = new Map(
    [...parseBlock.matchAll(/"([a-z_]+)"\s*=>\s*Ok\(Self::(\w+)\)/g)].map((match) => [match[2], match[1]]),
  );
  const labelBlock = registerSource.slice(
    registerSource.indexOf("pub const fn label(self)"),
    registerSource.indexOf("pub const fn all()"),
  );
  const variantToLabel = new Map(
    [...labelBlock.matchAll(/Self::(\w+)\s*=>\s*"([^"]+)"/g)].map((match) => [match[1], match[2]]),
  );
  const rustTargets = [...variantToId.entries()].map(([variant, id]) => ({
    id,
    label: variantToLabel.get(variant),
  }));
  assert.deepEqual(
    ui.DEFAULT_TARGETS.map(({ id, label }) => ({ id, label })),
    rustTargets,
  );

  const selectBlock = indexHtml.slice(
    indexHtml.indexOf('id="copilot-mcp-target"'),
    indexHtml.indexOf("</select>", indexHtml.indexOf('id="copilot-mcp-target"')),
  );
  assert.deepEqual(
    [...selectBlock.matchAll(/<option value="([^"]+)">([^<]+)<\/option>/g)].map((match) => ({
      id: match[1],
      label: match[2],
    })),
    rustTargets,
  );

  const serverKey = registerSource.match(/pub const MCP_SERVER_KEY: &str = "([^"]+)"/)?.[1];
  assert.equal(serverKey, ui.DEFAULT_INFO.serverName);
  assert.match(registerSource, /"args":\s*\["--mcp"\]/);
  assert.match(
    registerSource,
    /fn resolve_mcp_command\(\)[\s\S]*select_mcp_command\(current_exe\.as_deref\(\), sibling_exists, exe_name\)/,
  );
  assert.match(registerSource, /std::env::current_exe\(\)\.ok\(\)/);
  assert.match(registerSource, /pub fn run_mcp_cli_if_requested\(\) -> Option<i32>/);
  assert.match(registerSource, /consorsoffice_app::cli_args::parse_cli_args\(&args\)/);
  assert.match(registerSource, /consorsoffice_app::mcp::run_mcp_stdio\(mcp_args\)/);

  const mcpCall = desktopMain.indexOf("mcp_register::run_mcp_cli_if_requested()");
  assert.ok(mcpCall > 0, "desktop shell must handle --mcp before starting a window");
  assert.ok(mcpCall < desktopMain.indexOf("let context = tauri::generate_context!();"));

  assert.match(desktopBridge, /status:\s*"get_mcp_registration_status"/);
  assert.match(desktopBridge, /register:\s*"register_mcp_server"/);
  for (const command of ["get_mcp_registration_status", "register_mcp_server"]) {
    assert.ok(appCommands.includes(`"${command}"`), `APP_COMMANDS has ${command}`);
    assert.ok(capabilities.permissions.includes(`allow-${command.replaceAll("_", "-")}`), `capability has ${command}`);
    assert.ok(desktopMain.includes(`mcp_register::${command}`), `invoke_handler has ${command}`);
  }
  assert.match(shellCaller, /include_str!\("mcp_register\.rs"\)/);
  for (const id of [
    "btn-copilot-mcp",
    "copilot-mcp-dialog",
    "copilot-mcp-summary",
    "copilot-mcp-tools",
    "copilot-mcp-config",
    "copilot-mcp-target",
    "btn-copilot-mcp-register",
    "btn-copilot-mcp-copy",
    "btn-copilot-mcp-close",
  ]) {
    assert.ok(indexHtml.includes(`id="${id}"`), `MCP dialog element ${id} exists`);
  }
});
