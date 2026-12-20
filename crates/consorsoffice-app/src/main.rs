use consorsoffice_app::cli_args::{parse_cli_args, CliCommand, ServePort, CLI_USAGE};
use consorsoffice_app::inspect_cli::run_inspect_cli;
use consorsoffice_app::mcp::run_mcp_stdio;
#[cfg(feature = "embed-webui")]
use consorsoffice_app::serve_webui;
use consorsoffice_app::{run_self_test, ConsorsOfficeIpcRouter};
use std::env;
use std::process::ExitCode;

#[cfg(not(feature = "embed-webui"))]
fn serve_webui(_port: ServePort, _open_browser: bool) -> ExitCode {
    eprintln!("error: --serve requires the 'embed-webui' feature");
    ExitCode::FAILURE
}

/// Exit code for invalid command-line usage.
const USAGE_ERROR_EXIT: u8 = 2;

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();

    let command = match parse_cli_args(&args) {
        Ok(command) => command,
        Err(err) => {
            eprintln!("error: {err}");
            eprintln!("Run 'consorsoffice-app --help' for usage.");
            return ExitCode::from(USAGE_ERROR_EXIT);
        }
    };

    match command {
        CliCommand::Help => {
            println!("{CLI_USAGE}");
            ExitCode::SUCCESS
        }
        CliCommand::SelfTest => match run_self_test() {
            Ok(report) => {
                println!("{report}");
                ExitCode::SUCCESS
            }
            Err(err) => {
                eprintln!("Self-test failed: {err}");
                ExitCode::FAILURE
            }
        },
        CliCommand::Serve { port, open_browser } => serve_webui(port, open_browser),
        CliCommand::Inspect(ref inspect_args) => match run_inspect_cli(inspect_args) {
            Ok(json) => {
                println!("{json}");
                ExitCode::SUCCESS
            }
            Err(err) => {
                eprintln!("Inspect error: {err}");
                ExitCode::FAILURE
            }
        },
        CliCommand::Mcp(ref mcp_args) => match run_mcp_stdio(mcp_args) {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("MCP server error: {err}");
                ExitCode::FAILURE
            }
        },
        CliCommand::Bootstrap => print_bootstrap(),
        CliCommand::Implicit => {
            let headless = env::var("CONSORSOFFICE_HEADLESS").is_ok() || env::var("CI").is_ok();
            if cfg!(target_os = "windows") && !headless {
                serve_webui(ServePort::Default, true)
            } else {
                print_bootstrap()
            }
        }
    }
}

fn print_bootstrap() -> ExitCode {
    match ConsorsOfficeIpcRouter::dispatch("get_workspace_bootstrap", "") {
        Ok(bootstrap) => {
            println!("ConsorsOffice Desktop Host Ready: {bootstrap}");
            ExitCode::SUCCESS
        }
        Err(err) => {
            eprintln!("Bootstrap error: {err}");
            ExitCode::FAILURE
        }
    }
}
