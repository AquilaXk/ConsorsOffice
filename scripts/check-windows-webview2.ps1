param()

$ErrorActionPreference = "Stop"

# WebView2 Evergreen Runtime registration (the client GUID is the same for 32-bit and 64-bit and
# for per-machine or per-user installations). A missing runtime would make the desktop smoke tests
# fail with an opaque error, so check it up front and record the version in the job log.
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
  try {
    $key = $candidate.Hive.OpenSubKey($candidate.SubKey)
    if ($null -ne $key) {
      $version = [string]$key.GetValue("pv", $null)
      if (-not [string]::IsNullOrWhiteSpace($version) -and $version -ne "0.0.0.0") {
        $found += "$($candidate.Label): $version"
      }
    }
  } catch {
    # An absent or unreadable key is reported if no installation is found anywhere.
  } finally {
    if ($null -ne $key) { $key.Dispose() }
  }
}

if ($found.Count -eq 0) {
  throw "WebView2 Evergreen Runtime is not installed on this Windows runner (registry client $clientGuid is absent under LocalMachine and CurrentUser)"
}
Write-Output "WebView2 Evergreen Runtime: $($found -join ', ')"
