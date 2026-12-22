# Downloads the latest (or pinned) Goosh Windows release, verifies it against
# SHA256SUMS.txt, and installs or upgrades in place.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1 `
#     [-Version vX.Y.Z] [-Dest <dir>] [-Msi] [-DryRun]
#
# Default uses the NSIS installer with silent /S; -Msi uses msiexec /qn.
param(
  [string]$Version = "",
  [string]$Dest = "",
  [switch]$Msi,
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"
$RepoUrl = "https://github.com/banihas/goosh"
$Asset = if ($Msi) { "Goosh-Windows-x64.msi" } else { "Goosh-Windows-x64-setup.exe" }
$ReleaseBase = if ($Version) {
  "$RepoUrl/releases/download/$Version"
} else {
  "$RepoUrl/releases/latest/download"
}

if ($DryRun) {
  Write-Host "Release base: $ReleaseBase"
  Write-Host "Would download: $ReleaseBase/SHA256SUMS.txt"
  Write-Host "Would download: $ReleaseBase/$Asset"
  Write-Host "Would verify SHA-256 of $Asset against SHA256SUMS.txt"
  if ($Dest) {
    Write-Host "Would install into: $Dest"
  } else {
    Write-Host "Would install with the default per-user install location"
  }
  exit 0
}

$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("goosh-install-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $TmpDir | Out-Null

try {
  Write-Host "Downloading Goosh ($ReleaseBase)..."
  $sumsPath = Join-Path $TmpDir "SHA256SUMS.txt"
  $installerPath = Join-Path $TmpDir $Asset
  Invoke-WebRequest -Uri "$ReleaseBase/SHA256SUMS.txt" -OutFile $sumsPath -UseBasicParsing
  Invoke-WebRequest -Uri "$ReleaseBase/$Asset" -OutFile $installerPath -UseBasicParsing

  $expected = $null
  foreach ($line in Get-Content -Path $sumsPath) {
    $parts = ($line.Trim() -split "\s+")
    if ($parts.Length -ge 2) {
      $name = $parts[1].TrimStart("*")
      if ($name -eq $Asset) {
        $expected = $parts[0].ToLowerInvariant()
        break
      }
    }
  }
  if (-not $expected) {
    throw "SHA256SUMS.txt does not list $Asset."
  }
  $actual = (Get-FileHash -Path $installerPath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actual -ne $expected) {
    throw "Checksum mismatch for ${Asset}: expected $expected, got $actual"
  }
  Write-Host "Verified SHA-256: $actual"

  if ($Msi) {
    $arguments = @("/i", "`"$installerPath`"", "/qn", "/norestart")
    if ($Dest) {
      $arguments += "INSTALLDIR=`"$Dest`""
    }
    $process = Start-Process -FilePath "msiexec.exe" -ArgumentList $arguments -Wait -PassThru
    if ($process.ExitCode -ne 0 -and $process.ExitCode -ne 3010) {
      throw "msiexec failed with exit code $($process.ExitCode)."
    }
  } else {
    # NSIS: /S is silent; /D=<dir> must be the final argument and is unquoted.
    $arguments = @("/S")
    if ($Dest) {
      $arguments += "/D=$Dest"
    }
    $process = Start-Process -FilePath $installerPath -ArgumentList $arguments -Wait -PassThru
    if ($process.ExitCode -ne 0) {
      throw "Goosh setup failed with exit code $($process.ExitCode)."
    }
  }

  Write-Host "Goosh is installed/updated. Re-run this script any time for the latest release."
} finally {
  Remove-Item -Recurse -Force -Path $TmpDir -ErrorAction SilentlyContinue
}
