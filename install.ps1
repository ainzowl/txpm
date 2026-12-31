#Requires -Version 5.1
<#
.SYNOPSIS
  Installs the txiki.js runtime (tjs) and txpm into %USERPROFILE%\.txpm\bin.
.DESCRIPTION
  Downloads the latest official txiki.js release from GitHub for this
  architecture, extracts tjs.exe into ~/.txpm/bin and adds that folder to the
  user PATH. Then installs txpm: the compiled dist\txpm.exe when present,
  a thin txpm.cmd wrapper around this checkout's src\cli.js, or downloads
  the latest txpm-win32-x64.exe from GitHub Releases when run remotely (iex).
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File install.ps1
  powershell -ExecutionPolicy Bypass -File install.ps1 -Version v26.11.0
  irm https://raw.githubusercontent.com/ainzowl/txpm/main/install.ps1 | iex
#>
param(
  [string]$Version = "latest",
  [string]$InstallDir = (Join-Path $env:USERPROFILE ".txpm\bin"),
  [switch]$NoPath,
  [switch]$NoTxpm
)

$ErrorActionPreference = "Stop"
$Repo = "saghul/txiki.js"
$TxpmRepo = "ainzowl/txpm"
$RepoRoot = if ($MyInvocation.MyCommand.Path) { Split-Path -Parent $MyInvocation.MyCommand.Path } else { $null }
$Headers = @{ "User-Agent" = "txpm-installer" }

function Get-Arch {
  try {
    $a = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
  } catch {
    $a = $env:PROCESSOR_ARCHITECTURE
  }
  switch -Regex ($a) {
    "^(X64|AMD64)$" { return "x86_64" }
    "^(Arm64|ARM64)$" { return "arm64" }
    default { throw "Unsupported architecture: $a" }
  }
}

if ($env:OS -ne "Windows_NT") { throw "install.ps1 is for Windows; use install.sh on macOS/Linux." }

$arch = Get-Arch
if ($arch -ne "x86_64") {
  throw "No official txiki.js Windows build for $arch (only txiki-windows-x86_64.zip is published)."
}
$asset = "txiki-windows-x86_64.zip"

Write-Host "txpm installer: windows/$arch"
if ($Version -eq "latest") {
  $rel = Invoke-RestMethod -Headers $Headers -Uri "https://api.github.com/repos/$Repo/releases/latest"
  $tag = $rel.tag_name
} else {
  $tag = $Version
  if (-not $tag.StartsWith("v")) { $tag = "v$tag" }
}
$url = "https://github.com/$Repo/releases/download/$tag/$asset"
Write-Host "Downloading txiki.js $tag ($asset)..."

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("txpm-install-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
try {
  $zip = Join-Path $tmp $asset
  Invoke-WebRequest -Headers $Headers -Uri $url -OutFile $zip -UseBasicParsing
  # tar.exe (bsdtar) ships with Windows 10 1803+ and handles zip files.
  $extract = Join-Path $tmp "x"
  New-Item -ItemType Directory -Force -Path $extract | Out-Null
  & tar.exe -xf $zip -C $extract
  if ($LASTEXITCODE -ne 0) { throw "failed to extract $asset" }
  $exe = Get-ChildItem -Path $extract -Recurse -Filter "tjs.exe" | Select-Object -First 1
  if (-not $exe) { throw "tjs.exe not found in $asset" }
  $target = Join-Path $InstallDir "tjs.exe"
  Copy-Item -Force $exe.FullName $target
  Write-Host "Installed $target"
  & $target --version
} finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}

if (-not $NoTxpm) {
  $tjs = Join-Path $InstallDir "tjs.exe"
  $targetTxpm = Join-Path $InstallDir "txpm.exe"
  $distExe = if ($RepoRoot) { Join-Path $RepoRoot "dist\txpm.exe" } else { $null }
  $cli = if ($RepoRoot) { Join-Path $RepoRoot "src\cli.js" } else { $null }

  if ($distExe -and (Test-Path $distExe)) {
    Copy-Item -Force $distExe $targetTxpm
    Write-Host "Installed $targetTxpm (standalone, local)"
  } elseif ($cli -and (Test-Path $cli)) {
    $cmd = @"
@ECHO off
"$tjs" run "$cli" %*
"@
    Set-Content -Path (Join-Path $InstallDir "txpm.cmd") -Value $cmd -Encoding ASCII
    Write-Host "Installed $(Join-Path $InstallDir 'txpm.cmd') -> $cli"
  } else {
    Write-Host "Downloading latest txpm binary from github.com/$TxpmRepo..."
    try {
      $txpmRel = Invoke-RestMethod -Headers $Headers -Uri "https://api.github.com/repos/$TxpmRepo/releases/latest"
      $txpmAsset = $txpmRel.assets | Where-Object { $_.name -eq "txpm-win32-x64.exe" } | Select-Object -First 1
      if (-not $txpmAsset) {
        throw "txpm-win32-x64.exe not found in release $($txpmRel.tag_name)"
      }
      Invoke-WebRequest -Headers $Headers -Uri $txpmAsset.browser_download_url -OutFile $targetTxpm -UseBasicParsing
      Write-Host "Installed $targetTxpm ($($txpmRel.tag_name))"
    } catch {
      Write-Warning "Could not download txpm release binary: $($_.Exception.Message)"
    }
  }
}

if (-not $NoPath) {
  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  if ($null -eq $userPath) { $userPath = "" }
  $parts = $userPath.Split(";") | Where-Object { $_ -ne "" }
  if ($parts -notcontains $InstallDir) {
    $newPath = if ($userPath.TrimEnd(";") -eq "") { $InstallDir } else { $userPath.TrimEnd(";") + ";" + $InstallDir }
    [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
    Write-Host "Added $InstallDir to the user PATH (open a new terminal to pick it up)."
  } else {
    Write-Host "$InstallDir is already on the user PATH."
  }
  if (($env:Path.Split(";") -notcontains $InstallDir)) { $env:Path = "$InstallDir;$env:Path" }
}

Write-Host ""
Write-Host "Done. Try: tjs --version ; txpm --help"
