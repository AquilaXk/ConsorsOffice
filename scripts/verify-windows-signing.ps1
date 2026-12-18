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

  foreach ($path in $Paths) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
      throw "Signing check: file not found: $path"
    }
    $signature = Get-AuthenticodeSignature -LiteralPath $path
    $status = $signature.Status.ToString()
    $signer = if ($null -eq $signature.SignerCertificate) { "(none)" } else { $signature.SignerCertificate.Subject }
    Write-Output "Authenticode: $path -> $status, signer $signer"
    if ($status -ne $ExpectedStatus) {
      throw "Expected Authenticode status '$ExpectedStatus' for $path but found '$status' (signer: $signer). Update `$ExpectedStatus in scripts/verify-windows-signing.ps1 only when the signing state changes."
    }
    if ($ExpectedStatus -eq "Valid" -and $null -eq $signature.SignerCertificate) {
      throw "Expected a valid Authenticode signature with a signer certificate for $path"
    }
  }
} catch {
  Write-Host "::error::$($_.Exception.Message)"
  exit 1
}
