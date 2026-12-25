# Verifies Authenticode signatures on Windows release installers (.msi / .exe).
#
# Collects Get-AuthenticodeSignature metadata for every requested file and pipes it
# to scripts/verify-windows-signatures.mjs, which requires:
#   - Status -eq 'Valid'
#   - signer thumbprint matching the imported signing certificate
#   - signer subject containing -ExpectedSubject (when supplied)
#   - a TimeStamperCertificate (timestamped signature)
#   - a signer certificate chain that builds to a trusted root
#
# Usage (from the repo root on Windows):
#   pwsh scripts/verify-windows-release.ps1 -Path release/windows -ExpectedThumbprint $env:SIGNING_THUMBPRINT -ExpectedSubject $env:SIGNING_SUBJECT
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string[]] $Path,

  [Parameter(Mandatory = $true)]
  [string] $ExpectedThumbprint,

  [string] $ExpectedSubject = '',

  [string] $NodeCommand = 'node',

  [string] $Validator = ''
)

$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($Validator)) {
  $Validator = Join-Path $PSScriptRoot 'verify-windows-signatures.mjs'
}
if (-not (Test-Path -LiteralPath $Validator -PathType Leaf)) {
  throw "Windows signature validator not found: $Validator"
}
if ([string]::IsNullOrWhiteSpace($ExpectedThumbprint)) {
  throw 'ExpectedThumbprint is required.'
}

$resolved = New-Object System.Collections.Generic.List[string]
foreach ($item in $Path) {
  if ([string]::IsNullOrWhiteSpace($item)) { continue }
  if (Test-Path -LiteralPath $item -PathType Container) {
    Get-ChildItem -LiteralPath $item -File |
      Where-Object { $_.Extension -in @('.msi', '.exe') } |
      Sort-Object FullName |
      ForEach-Object { $resolved.Add($_.FullName) }
  } elseif (Test-Path -LiteralPath $item -PathType Leaf) {
    $resolved.Add((Resolve-Path -LiteralPath $item).Path)
  } else {
    throw "File not found for signature verification: $item"
  }
}
if ($resolved.Count -eq 0) {
  throw "No .msi/.exe files found to verify in: $($Path -join ', ')"
}

$records = @()
foreach ($file in $resolved) {
  $extension = [System.IO.Path]::GetExtension($file).ToLowerInvariant()
  if ($extension -notin @('.msi', '.exe')) {
    Write-Host "Skipping non-Authenticode file: $file"
    continue
  }
  $sig = Get-AuthenticodeSignature -LiteralPath $file
  $signer = $sig.SignerCertificate
  $timestamper = $sig.TimeStamperCertificate

  $chainValid = $false
  $chainStatus = @()
  if ($null -ne $signer) {
    $chain = New-Object System.Security.Cryptography.X509Certificates.X509Chain
    $chain.ChainPolicy.RevocationMode = [System.Security.Cryptography.X509Certificates.X509RevocationMode]::NoCheck
    $chain.ChainPolicy.RevocationFlag = [System.Security.Cryptography.X509Certificates.X509RevocationFlag]::ExcludeRoot
    $chainValid = $chain.Build($signer)
    $chainStatus = @($chain.ChainStatus | ForEach-Object { $_.Status.ToString() })
  }

  $signerSubject = $null
  $signerThumbprint = $null
  $signerNotBefore = $null
  $signerNotAfter = $null
  if ($null -ne $signer) {
    $signerSubject = $signer.Subject
    $signerThumbprint = $signer.Thumbprint
    $signerNotBefore = $signer.NotBefore.ToUniversalTime().ToString('o')
    $signerNotAfter = $signer.NotAfter.ToUniversalTime().ToString('o')
  }
  $timestamperSubject = $null
  $timestamperNotAfter = $null
  if ($null -ne $timestamper) {
    $timestamperSubject = $timestamper.Subject
    $timestamperNotAfter = $timestamper.NotAfter.ToUniversalTime().ToString('o')
  }

  $records += [pscustomobject]@{
    path                = $file
    status              = $sig.Status.ToString()
    statusMessage       = [string]$sig.StatusMessage
    signerSubject       = $signerSubject
    signerThumbprint    = $signerThumbprint
    signerNotBefore     = $signerNotBefore
    signerNotAfter      = $signerNotAfter
    timestamperSubject  = $timestamperSubject
    timestamperNotAfter = $timestamperNotAfter
    chainValid          = $chainValid
    chainStatus         = $chainStatus
  }
}

if ($records.Count -eq 0) {
  throw 'No .msi/.exe files were checked.'
}

$json = ConvertTo-Json -InputObject @($records) -Depth 6 -Compress
$validatorArgs = @($Validator, '--expected-thumbprint', $ExpectedThumbprint)
if (-not [string]::IsNullOrWhiteSpace($ExpectedSubject)) {
  $validatorArgs += @('--expected-subject', $ExpectedSubject)
}
$output = $json | & $NodeCommand @validatorArgs 2>&1
$exitCode = $LASTEXITCODE
$output | ForEach-Object { Write-Host $_ }
if ($exitCode -ne 0) {
  throw "Windows Authenticode verification failed (validator exit $exitCode)."
}

Write-Host "Windows Authenticode verification passed for $($records.Count) file(s)."
