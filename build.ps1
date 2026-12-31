#Requires -Version 5.1
<#
.SYNOPSIS
  Compiles txpm into a single standalone executable via tjs compile.
.DESCRIPTION
  tjs compile embeds only the entry module, so the CLI is first bundled into
  dist\txpm.bundle.js with `tjs bundle` (esbuild), then compiled to dist\txpm.exe.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File build.ps1
#>
$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $RepoRoot

$tjs = Join-Path $env:USERPROFILE ".txpm\bin\tjs.exe"
if (-not (Test-Path $tjs)) {
  $cmd = Get-Command tjs -ErrorAction SilentlyContinue
  if ($cmd) { $tjs = $cmd.Source } else { throw "tjs not found; run install.ps1 first" }
}

New-Item -ItemType Directory -Force -Path (Join-Path $RepoRoot "dist") | Out-Null
$bundle = Join-Path $RepoRoot "dist\txpm.bundle.js"
$out = Join-Path $RepoRoot "dist\txpm.exe"

& $tjs bundle (Join-Path $RepoRoot "src\cli.js") $bundle
if ($LASTEXITCODE -ne 0) { throw "tjs bundle failed with exit code $LASTEXITCODE" }

& $tjs compile $bundle $out
if ($LASTEXITCODE -ne 0) { throw "tjs compile failed with exit code $LASTEXITCODE" }

Write-Host "built $out"
