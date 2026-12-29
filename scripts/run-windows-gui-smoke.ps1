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

function Save-RunDiagnostics {
  param([string]$Reason, [int]$ExitCode = -1)
  try {
    New-Item -ItemType Directory -Path $capturePath -Force | Out-Null
    if (Test-Path -LiteralPath $log -PathType Leaf) {
      Copy-Item -LiteralPath $log -Destination (Join-Path $capturePath "windows-gui-smoke-output.log") -Force
    }
    $details = [ordered]@{
      reason = $Reason
      exitCode = $ExitCode
      timestamp = (Get-Date).ToUniversalTime().ToString("o")
      node = $nodePath
      app = $appPath
      driver = $driverPath
      webView2Version = $WebView2Version
      captureDir = $capturePath
    }
    $details | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $capturePath "windows-gui-smoke-launcher.json") -Encoding UTF8
  } catch {
    Write-Host "Could not write Windows GUI smoke diagnostics: $($_.Exception.Message)"
  }
}

# The app and msedgedriver must run at the same lowered integrity level: the hosted Windows runner
# runs as an administrator, so both are launched together under a restricted Basic User token.
$work = Join-Path $env:RUNNER_TEMP ("eo-windows-gui-smoke-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $work -Force | Out-Null
$webviewProfile = Join-Path $work "webview2-profile"
New-Item -ItemType Directory -Path $webviewProfile -Force | Out-Null
$log = Join-Path $work "output.log"
$exitFile = Join-Path $work "exitcode.txt"
$wrapper = Join-Path $work "run.cmd"

# WebView2 Runtime 150+ ignores WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS / WEBVIEW2_USER_DATA_FOLDER
# env vars when the runner account carries an elevated token, so configure per-app HKLM WebView2
# policies for the smoke binary and restore them unconditionally in finally.
$probe = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
$probe.Start()
$debugPort = ([System.Net.IPEndPoint]$probe.LocalEndpoint).Port
$probe.Stop()

$appName = Split-Path -Leaf $appPath
$policySpecs = @(
  @{ Path = "HKLM:\Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments"; Value = "--remote-debugging-port=$debugPort" },
  @{ Path = "HKLM:\Software\Policies\Microsoft\Edge\WebView2\UserDataFolder"; Value = $webviewProfile }
)
$savedPolicies = @()
foreach ($policySpec in $policySpecs) {
  $existed = Test-Path -LiteralPath $policySpec.Path
  $prevVal = $null
  $hadValue = $false
  if ($existed) {
    $props = Get-ItemProperty -LiteralPath $policySpec.Path -ErrorAction SilentlyContinue
    if ($null -ne $props -and $null -ne $props.PSObject.Properties[$appName]) {
      $hadValue = $true
      $prevVal = $props.$appName
    }
  }
  $savedPolicies += @{ Path = $policySpec.Path; HadValue = $hadValue; PrevValue = $prevVal }
  New-Item -Path $policySpec.Path -Force | Out-Null
  Set-ItemProperty -LiteralPath $policySpec.Path -Name $appName -Value $policySpec.Value -Type String
}

try {
  $script = @"
@echo off
cd /d "$repo"
set "EO_WINDOWS_GUI_SMOKE_LOWERED=1"
"$nodePath" "$specPath" --app "$appPath" --driver "$driverPath" --webview2-version "$WebView2Version" --debug-port "$debugPort" --capture-dir "$capturePath" --require-lowered > "$log" 2>&1
> "$exitFile" echo %ERRORLEVEL%
"@
  Set-Content -LiteralPath $wrapper -Value $script -Encoding ASCII

  $runas = Join-Path $env:SystemRoot "System32\runas.exe"
  $arguments = '/trustlevel:0x20000 "cmd.exe /c \"' + $wrapper + '\""'
  $launcher = Start-Process -FilePath $runas -ArgumentList $arguments -PassThru -Wait
  if ($launcher.ExitCode -ne 0) {
    Save-RunDiagnostics -Reason "launcher-exit" -ExitCode $launcher.ExitCode
    throw "runas /trustlevel:0x20000 could not start the lowered-rights smoke (exit code $($launcher.ExitCode))"
  }

  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while (-not (Test-Path -LiteralPath $exitFile)) {
    if ((Get-Date) -ge $deadline) {
      & taskkill.exe /IM msedgedriver.exe /F 2>$null | Out-Null
      & taskkill.exe /IM $appName /T /F 2>$null | Out-Null
      Save-RunDiagnostics -Reason "timeout" -ExitCode -1
      if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -ErrorAction SilentlyContinue | Write-Host }
      throw "Windows GUI smoke timed out after $TimeoutSeconds seconds"
    }
    Start-Sleep -Milliseconds 500
  }

  $raw = (Get-Content -Raw -LiteralPath $exitFile).Trim()
  $exitCode = 0
  if (-not [int]::TryParse($raw, [ref]$exitCode)) {
    Save-RunDiagnostics -Reason "invalid-exit-code" -ExitCode -1
    throw "Windows GUI smoke wrote an invalid exit code '$raw'"
  }
  if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -ErrorAction SilentlyContinue | Write-Host }
  if ($exitCode -ne 0) {
    Save-RunDiagnostics -Reason "spec-exit" -ExitCode $exitCode
  }
  if ($exitCode -ne 0) {
    throw "Windows GUI smoke failed with exit code $exitCode"
  }
  Write-Host "Windows GUI smoke passed under lowered rights (msedgedriver matches WebView2 $WebView2Version)"
} finally {
  foreach ($saved in $savedPolicies) {
    try {
      if ($saved.HadValue) {
        Set-ItemProperty -LiteralPath $saved.Path -Name $appName -Value $saved.PrevValue -Type String
      } elseif (Test-Path -LiteralPath $saved.Path) {
        Remove-ItemProperty -LiteralPath $saved.Path -Name $appName -ErrorAction SilentlyContinue
      }
    } catch {}
  }
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
