param(
  [Parameter(Mandatory = $true)][string[]]$Paths
)

$ErrorActionPreference = "Stop"

# Current expected Authenticode state of the installer and the application executable. Both are
# unsigned today. When signing is enabled, flip this one line to "Valid"; the check then requires a
# valid signature, a signer certificate and a timestamp certificate on every file instead of
# accepting an unsigned binary. The contract tests in scripts/test-windows-ci.mjs bind this line to
# the signing configuration so enabling signing without flipping the gate fails before release.
$ExpectedStatus = "NotSigned"

try {
  if ($ExpectedStatus -notin @("NotSigned", "Valid")) {
    throw "Unsupported expected signing status '$ExpectedStatus' in scripts/verify-windows-signing.ps1"
  }
  if ($null -eq $Paths -or $Paths.Count -eq 0) {
    throw "Signing check: at least one file path is required"
  }
  $null = Get-Command -Name Get-AuthenticodeSignature -ErrorAction Stop

  Write-Host "Checking Authenticode signing state (expected $ExpectedStatus) for $($Paths.Count) file(s)"
  foreach ($path in $Paths) {
    if ([string]::IsNullOrWhiteSpace($path)) {
      throw "Signing check: empty file path"
    }
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
      throw "Signing check: file not found: $path"
    }
    $signature = Get-AuthenticodeSignature -LiteralPath $path -ErrorAction Stop
    if ($null -eq $signature) {
      throw "Signing check: Get-AuthenticodeSignature returned no result for $path"
    }
    $status = $signature.Status.ToString()
    $signer = if ($null -eq $signature.SignerCertificate) { "(none)" } else { $signature.SignerCertificate.Subject }
    $timeStamper = if ($null -eq $signature.TimeStamperCertificate) { "(none)" } else { $signature.TimeStamperCertificate.Subject }
    Write-Host "Authenticode: $path -> $status, signer $signer, timestamp $timeStamper (expected $ExpectedStatus)"
    if ($status -ne $ExpectedStatus) {
      throw "Expected Authenticode status '$ExpectedStatus' for $path but found '$status' (signer: $signer, timestamp: $timeStamper). Update `$ExpectedStatus in scripts/verify-windows-signing.ps1 only when the signing state changes."
    }
    if ($ExpectedStatus -eq "Valid") {
      if ($null -eq $signature.SignerCertificate) {
        throw "Expected a valid Authenticode signature with a signer certificate for $path"
      }
      if ($null -eq $signature.TimeStamperCertificate) {
        throw "Expected a timestamped Authenticode signature with a time stamper certificate for $path"
      }
    } else {
      if ($null -ne $signature.SignerCertificate -or $null -ne $signature.TimeStamperCertificate) {
        throw "Expected an unsigned artifact for $path but found signer or timestamp certificate metadata"
      }
    }
  }
  Write-Host "Verified Authenticode status '$ExpectedStatus' for all $($Paths.Count) file(s)."
  return $true
} catch {
  Write-Host "::error::Windows Authenticode signing check failed: $($_.Exception.Message)"
  return $false
}
