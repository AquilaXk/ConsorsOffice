param()

$ErrorActionPreference = "Stop"

# WebView2 Evergreen Runtime registration (the client GUID is the same for 32-bit and 64-bit and
# for per-machine or per-user installations). A missing or malformed runtime would make the desktop
# smoke tests fail with an opaque error, so check it up front, assert the version shape and record
# the version in the job log and step summary.
$clientGuid = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
$candidates = @(
  @{ Hive = [Microsoft.Win32.Registry]::LocalMachine; Label = "HKLM"; SubKey = "SOFTWARE\Microsoft\EdgeUpdate\Clients\$clientGuid" },
  @{ Hive = [Microsoft.Win32.Registry]::LocalMachine; Label = "HKLM (32-bit)"; SubKey = "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\$clientGuid" },
  @{ Hive = [Microsoft.Win32.Registry]::CurrentUser; Label = "HKCU"; SubKey = "SOFTWARE\Microsoft\EdgeUpdate\Clients\$clientGuid" },
  @{ Hive = [Microsoft.Win32.Registry]::CurrentUser; Label = "HKCU (32-bit)"; SubKey = "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\$clientGuid" }
)

$found = @()
foreach ($candidate in $candidates) {
  $key = $null
  $version = $null
  try {
    $key = $candidate.Hive.OpenSubKey($candidate.SubKey)
    if ($null -ne $key) {
      $version = [string]$key.GetValue("pv", $null)
    }
  } catch {
    # An absent or unreadable key is reported if no installation is found anywhere.
    $version = $null
  } finally {
    if ($null -ne $key) { $key.Dispose() }
  }
  if ([string]::IsNullOrWhiteSpace($version) -or $version -eq "0.0.0.0") { continue }
  $version = $version.Trim()
  if ($version -notmatch '^\d+\.\d+\.\d+\.\d+$') {
    throw "Unexpected WebView2 Evergreen Runtime version '$version' under $($candidate.Label)"
  }
  $found += "$($candidate.Label): $version"
}

if ($found.Count -eq 0) {
  throw "WebView2 Evergreen Runtime is not installed on this Windows runner (registry client $clientGuid is absent under LocalMachine and CurrentUser)"
}
$summary = "WebView2 Evergreen Runtime: $($found -join ', ')"
Write-Output $summary
if (-not [string]::IsNullOrWhiteSpace($env:GITHUB_STEP_SUMMARY)) {
  Add-Content -LiteralPath $env:GITHUB_STEP_SUMMARY -Value "### WebView2 Evergreen Runtime"
  foreach ($entry in $found) {
    Add-Content -LiteralPath $env:GITHUB_STEP_SUMMARY -Value "- $entry"
  }
}
