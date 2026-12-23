param(
  [Parameter(Mandatory = $true)][string]$Node,
  [Parameter(Mandatory = $true)][string]$App,
  [Parameter(Mandatory = $true)][string]$Driver,
  [Parameter(Mandatory = $true)][string]$WebView2Version,
  [string]$Spec = "scripts/windows-gui-smoke.mjs",
  [string]$CaptureDir = "gui-smoke-captures",
  [int]$TimeoutSeconds = 300
)

$ErrorActionPreference = "Stop"

$repo = Split-Path -Parent $PSScriptRoot
$nodePath = (Resolve-Path -LiteralPath $Node).Path
$appPath = (Resolve-Path -LiteralPath $App).Path
$driverPath = (Resolve-Path -LiteralPath $Driver).Path
$specPath = (Resolve-Path -LiteralPath (Join-Path $repo $Spec)).Path
$capturePath = if ([System.IO.Path]::IsPathRooted($CaptureDir)) { $CaptureDir } else { Join-Path $repo $CaptureDir }
New-Item -ItemType Directory -Path $capturePath -Force | Out-Null

# The app and msedgedriver must run at the same lowered integrity level: the hosted Windows runner
# runs as an administrator, so both are launched together under a restricted Basic User token.
$work = Join-Path $env:RUNNER_TEMP ("eo-windows-gui-smoke-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $work -Force | Out-Null
$log = Join-Path $work "output.log"
$exitFile = Join-Path $work "exitcode.txt"
$wrapper = Join-Path $work "run.cmd"

$script = @"
@echo off
cd /d "$repo"
set "EO_WINDOWS_GUI_SMOKE_LOWERED=1"
"$nodePath" "$specPath" --app "$appPath" --driver "$driverPath" --webview2-version "$WebView2Version" --capture-dir "$capturePath" --require-lowered > "$log" 2>&1
echo %ERRORLEVEL%> "$exitFile"
"@
Set-Content -LiteralPath $wrapper -Value $script -Encoding ASCII

$runas = Join-Path $env:SystemRoot "System32\runas.exe"
$arguments = '/trustlevel:0x20000 "cmd.exe /c \"' + $wrapper + '\""'
$launcher = Start-Process -FilePath $runas -ArgumentList $arguments -PassThru -Wait
if ($launcher.ExitCode -ne 0) {
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
  throw "runas /trustlevel:0x20000 could not start the lowered-rights smoke (exit code $($launcher.ExitCode))"
}

$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
while (-not (Test-Path -LiteralPath $exitFile)) {
  if ((Get-Date) -ge $deadline) {
    & taskkill.exe /IM msedgedriver.exe /F 2>$null | Out-Null
    & taskkill.exe /IM (Split-Path -Leaf $appPath) /T /F 2>$null | Out-Null
    if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -ErrorAction SilentlyContinue | Write-Host }
    throw "Windows GUI smoke timed out after $TimeoutSeconds seconds"
  }
  Start-Sleep -Milliseconds 500
}

$raw = (Get-Content -Raw -LiteralPath $exitFile).Trim()
$exitCode = 0
if (-not [int]::TryParse($raw, [ref]$exitCode)) {
  throw "Windows GUI smoke wrote an invalid exit code '$raw'"
}
if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -ErrorAction SilentlyContinue | Write-Host }
Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
if ($exitCode -ne 0) {
  throw "Windows GUI smoke failed with exit code $exitCode"
}
Write-Host "Windows GUI smoke passed under lowered rights (msedgedriver matches WebView2 $WebView2Version)"
