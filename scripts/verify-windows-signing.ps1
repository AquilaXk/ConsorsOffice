param(
  [Parameter(Mandatory = $true)][string[]]$Paths
)

$ErrorActionPreference = "Stop"

# Current expected Authenticode state of the installer and the application executable. Both are
# unsigned today. When signing is enabled, flip this one line to "Valid"; the check then requires a
# valid signature and a signer certificate instead of accepting an unsigned binary.
$ExpectedStatus = "NotSigned"

try {
  if ($ExpectedStatus -notin @("NotSigned", "Valid")) {
    throw "Unsupported expected signing status '$ExpectedStatus' in scripts/verify-windows-signing.ps1"
  }

  Write-Host "Checking Authenticode signing state (expected $ExpectedStatus) for $($Paths.Count) file(s)"
  foreach ($path in $Paths) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
      throw "Signing check: file not found: $path"
    }
    $signature = Get-AuthenticodeSignature -LiteralPath $path
    $status = $signature.Status.ToString()
    $signer = if ($null -eq $signature.SignerCertificate) { "(none)" } else { $signature.SignerCertificate.Subject }
    Write-Host "Authenticode: $path -> $status, signer $signer (expected $ExpectedStatus)"
    if ($status -ne $ExpectedStatus) {
      throw "Expected Authenticode status '$ExpectedStatus' for $path but found '$status' (signer: $signer). Update `$ExpectedStatus in scripts/verify-windows-signing.ps1 only when the signing state changes."
    }
    if ($ExpectedStatus -eq "Valid" -and $null -eq $signature.SignerCertificate) {
      throw "Expected a valid Authenticode signature with a signer certificate for $path"
    }
  }
  Write-Host "Verified Authenticode status '$ExpectedStatus' for all $($Paths.Count) file(s)."
  return $true
} catch {
  Write-Host "::error::Windows Authenticode signing check failed: $($_.Exception.Message)"
  return $false
}
