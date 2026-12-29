param()

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

# WebView2 Evergreen Runtime registration (same client GUID on 32-bit and 64-bit, per-machine and per-user).
$clientGuid = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
$candidates = @(
  @{ Hive = [Microsoft.Win32.Registry]::LocalMachine; SubKey = "SOFTWARE\Microsoft\EdgeUpdate\Clients\$clientGuid" },
  @{ Hive = [Microsoft.Win32.Registry]::LocalMachine; SubKey = "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\$clientGuid" },
  @{ Hive = [Microsoft.Win32.Registry]::CurrentUser; SubKey = "SOFTWARE\Microsoft\EdgeUpdate\Clients\$clientGuid" },
  @{ Hive = [Microsoft.Win32.Registry]::CurrentUser; SubKey = "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\$clientGuid" }
)

$runtimeVersion = $null
foreach ($candidate in $candidates) {
  $key = $null
  try {
    $key = $candidate.Hive.OpenSubKey($candidate.SubKey)
    if ($null -ne $key) {
      $version = [string]$key.GetValue("pv", $null)
      if (-not [string]::IsNullOrWhiteSpace($version) -and $version -ne "0.0.0.0") {
        $runtimeVersion = $version.Trim()
        break
      }
    }
  } finally {
    if ($null -ne $key) { $key.Dispose() }
  }
}

if ([string]::IsNullOrWhiteSpace($runtimeVersion)) {
  throw "WebView2 Evergreen Runtime is not installed on this Windows runner (registry client $clientGuid is absent)"
}
if ($runtimeVersion -notmatch '^\d+\.\d+\.\d+\.\d+$') {
  throw "Unexpected WebView2 Runtime version '$runtimeVersion'"
}

$root = Join-Path $env:RUNNER_TEMP "msedgedriver-$runtimeVersion"
$driver = Join-Path $root "msedgedriver.exe"
$url = "https://msedgedriver.microsoft.com/$runtimeVersion/edgedriver_win64.zip"
if (-not (Test-Path -LiteralPath $driver -PathType Leaf)) {
  $zip = Join-Path $env:RUNNER_TEMP "msedgedriver-$runtimeVersion.zip"
  if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
  Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
  if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
  New-Item -ItemType Directory -Path $root -Force | Out-Null
  Expand-Archive -LiteralPath $zip -DestinationPath $root -Force
  Remove-Item -LiteralPath $zip -Force
  if (-not (Test-Path -LiteralPath $driver -PathType Leaf)) {
    throw "msedgedriver.exe was not found in $url"
  }
}

$versionOutput = (& $driver --version 2>&1 | Out-String).Trim()
if ($LASTEXITCODE -ne 0) {
  throw "msedgedriver --version failed with exit code $($LASTEXITCODE): $versionOutput"
}
if ($versionOutput -notmatch '(\d+\.\d+\.\d+\.\d+)') {
  throw "Could not read the msedgedriver version from '$versionOutput'"
}
$driverVersion = $Matches[1]
$runtimePrefix = ($runtimeVersion.Split('.')[0..2] -join '.')
$driverPrefix = ($driverVersion.Split('.')[0..2] -join '.')
if ($runtimePrefix -ne $driverPrefix) {
  throw "msedgedriver $driverVersion does not match WebView2 Runtime ${runtimeVersion}: the first three parts must match"
}

Write-Host "WebView2 Runtime $runtimeVersion; msedgedriver $driverVersion from $url"
if ($env:GITHUB_ENV) {
  Add-Content -LiteralPath $env:GITHUB_ENV -Value "MSEDGEDRIVER_PATH=$driver"
  Add-Content -LiteralPath $env:GITHUB_ENV -Value "EO_WEBVIEW2_VERSION=$runtimeVersion"
}
return $driver
