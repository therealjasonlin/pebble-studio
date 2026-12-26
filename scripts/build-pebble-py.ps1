# Build the relocatable, patched pebble-tool Python bundle for the native-Windows app.
#
#   powershell -ExecutionPolicy Bypass -File scripts\build-pebble-py.ps1 [-OutDir vendor\pebble-py]
#
# Produces a self-contained, RELOCATABLE CPython (python-build-standalone) with
# pebble-tool 5.5.1 + pypkjs 3.1.0 (quickjs-ng; no stpyv8) + pyreadline3 installed
# from the hash lock scripts\pebble-py-requirements.txt,
# and the native-Windows POSIX-ism patches applied
# (scripts\apply-pebble-tool-patches.py). pypkjs has no Windows wheel, so it is
# built from its sdist with MSVC Build Tools 2022 (vcvars64) to get the
# pypkjs.microphone._speex extension; without it pypkjs still runs (Decoder = None).
# The git-tracked Studio helpers already in <OutDir>\Lib\site-packages
# (pebble_studio_*.py, sitecustomize.py) are carried into the new bundle. The app invokes
# it path-independently as:
#     <OutDir>\python.exe -c "from pebble_tool import run_tool; run_tool()" <args>
# (NOT pebble.exe - pip's console launcher bakes in an absolute python path.)
#
# Validated 2026-06-14: runs from an arbitrary path with no system Python on PATH.
param(
  [string]$OutDir = "vendor\pebble-py",
  [string]$PbsTag = "20260610",
  [string]$PyVer  = "3.12.13",
  # Download the CPython asset, print its SHA-256, and exit - use this to
  # (re)generate $ExpectedSha256 below when bumping $PbsTag/$PyVer.
  [switch]$PrintHash
)
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot

# Validate $OutDir is a RELATIVE path that stays under the repo before any code
# derives a delete target from it (the script later does a recursive Delete on
# $dest). A rooted or `..`-containing OutDir could point the delete anywhere.
if ([System.IO.Path]::IsPathRooted($OutDir) -or $OutDir -match '\.\.') {
  throw "OutDir must be a relative path under the repo (got '$OutDir')."
}
$repoFull = [System.IO.Path]::GetFullPath($repo)
$destFull = [System.IO.Path]::GetFullPath((Join-Path $repo $OutDir))
if (-not $destFull.StartsWith($repoFull + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "OutDir escapes the repo root: '$destFull'."
}

# EXPECTED SHA-256 of the python-build-standalone CPython asset for the pinned
# $PbsTag / $PyVer. This interpreter is the supply-chain ROOT of the entire
# bundle (it ships to every user as PebbleStudioEmu.exe), so it MUST be verified
# against a known-good hash. Each release publishes ONE `SHA256SUMS` manifest
# listing every asset (there are no per-asset `.sha256` sidecars):
#   https://github.com/astral-sh/python-build-standalone/releases/download/$PbsTag/SHA256SUMS
# When bumping $PbsTag/$PyVer, take the line for $asset from that manifest - or
# run this script with -PrintHash and cross-check it against the manifest.
$ExpectedSha256 = 'f5e4d9f856567493776f3d1e832c939fbaba5dcbcc5e0492a82ecfceea83b316'

$work = Join-Path $env:TEMP "pebble-py-build"
New-Item -ItemType Directory -Force $work | Out-Null

$asset = "cpython-$PyVer+$PbsTag-x86_64-pc-windows-msvc-install_only.tar.gz"
$url   = "https://github.com/astral-sh/python-build-standalone/releases/download/$PbsTag/" +
         [uri]::EscapeDataString($asset)
$tgz   = Join-Path $work "pbs.tar.gz"
Write-Host "Downloading $asset ..." -ForegroundColor Cyan
Invoke-WebRequest -Uri $url -OutFile $tgz

# Integrity gate - never build on an unverified interpreter.
$actualSha = (Get-FileHash -Algorithm SHA256 $tgz).Hash.ToLower()
if ($PrintHash) {
  Write-Host "SHA256($asset) = $actualSha" -ForegroundColor Yellow
  Write-Host "Paste that into `$ExpectedSha256 in scripts\build-pebble-py.ps1." -ForegroundColor Yellow
  exit 0
}
if ($ExpectedSha256 -notmatch '^[0-9a-fA-F]{64}$') {
  throw "SECURITY: `$ExpectedSha256 is a placeholder - fill in the real hash (run -PrintHash) before building. Refusing to bundle an unverified interpreter."
}
if ($actualSha -ne $ExpectedSha256.ToLower()) {
  throw "SECURITY: CPython asset SHA-256 mismatch! expected $($ExpectedSha256.ToLower()) got $actualSha - aborting."
}
Write-Host "CPython asset SHA-256 verified." -ForegroundColor Green

$py = Join-Path $work "python"
if (Test-Path $py) { [System.IO.Directory]::Delete($py, $true) }
Write-Host "Extracting ..." -ForegroundColor Cyan
# Windows' own bsdtar: a GNU tar earlier on PATH (Git Bash) reads "C:" as a remote host.
$tarExe = Join-Path $env:SystemRoot "System32\tar.exe"
& $tarExe -xzf $tgz -C $work    # creates $work\python
if ($LASTEXITCODE -ne 0) { throw "extracting $asset failed" }

$pyexe = Join-Path $py "python.exe"

# MSVC environment for pypkjs's _speex C extension (pypkjs ships no Windows wheel).
$vswhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio\Installer\vswhere.exe"
if (-not (Test-Path $vswhere)) { throw "vswhere.exe not found at $vswhere - install MSVC Build Tools 2022." }
$vsPath = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vsPath) { throw "No Visual Studio install with the x64 C++ tools (MSVC Build Tools 2022) was found." }
$vcvars = Join-Path $vsPath "VC\Auxiliary\Build\vcvars64.bat"
if (-not (Test-Path $vcvars)) { throw "vcvars64.bat not found at $vcvars" }
Write-Host "Loading MSVC environment from $vcvars ..." -ForegroundColor Cyan
# Run vcvars64 from a tiny .cmd (no nested-quote parsing) and import its environment.
# vcvars64 itself calls vswhere, so put the Installer dir on PATH first.
$env:PATH = (Split-Path -Parent $vswhere) + ";" + $env:PATH
$vcCmd = Join-Path $work "vcvars-env.cmd"
Set-Content -Encoding ascii -Path $vcCmd -Value "@call `"$vcvars`" >nul`r`n@set"
& cmd.exe /d /c $vcCmd | ForEach-Object {
  if ($_ -match '^([^=]+)=(.*)$') { [System.Environment]::SetEnvironmentVariable($matches[1], $matches[2], 'Process') }
}
if (-not (Get-Command cl.exe -EA SilentlyContinue)) { throw "cl.exe is not on PATH after vcvars64.bat" }

# Every package comes from the hash-locked scripts\pebble-py-requirements.txt
# (exact versions + SHA-256; no resolver, no unhashed downloads). The sdists
# (pypkjs, cobs, PyQRCode) build with --no-build-isolation, so their build
# backend is the hashed setuptools + wheel from the same lock, installed first.
$lock = Join-Path $PSScriptRoot "pebble-py-requirements.txt"
$backendLock = Join-Path $work "pebble-py-build-backend.txt"
$backendLines = @(Get-Content $lock | Where-Object { $_ -match '^(setuptools|wheel)==' })
if ($backendLines.Count -ne 2) { throw "lock must have exactly one setuptools and one wheel line (found $($backendLines.Count))" }
Set-Content -Encoding ascii -Path $backendLock -Value $backendLines
Write-Host "Installing the hashed build backend (setuptools, wheel) ..." -ForegroundColor Cyan
& $pyexe -I -m pip install --no-warn-script-location --no-cache-dir --require-hashes --no-deps -r $backendLock
if ($LASTEXITCODE -ne 0) { throw "pip install of the build backend failed" }

Write-Host "Installing pebble-tool 5.5.1 + pypkjs 3.1.0 (sdist, MSVC) from the hash lock ..." -ForegroundColor Cyan
& $pyexe -I -m pip install --no-warn-script-location --no-cache-dir --require-hashes --no-deps `
  --no-binary pypkjs --no-build-isolation -r $lock
if ($LASTEXITCODE -ne 0) { throw "pip install failed" }

# pypkjs runs without _speex (watch-microphone audio is then undecoded), so report
# rather than fail; the task report records the result.
$prevEap = $ErrorActionPreference; $ErrorActionPreference = "Continue"
& $pyexe -I -c "import pypkjs.microphone._speex" *> $null
$speexOk = ($LASTEXITCODE -eq 0)
$ErrorActionPreference = $prevEap
if ($speexOk) { Write-Host "speex: OK" -ForegroundColor Green }
else { Write-Host "speex: MISSING" -ForegroundColor Yellow }

# Carry the git-tracked Studio helpers (simulated weather/location, cache clear,
# and the fake-time sitecustomize) from the existing bundle into the new one, so a
# rebuild never drops them. sitecustomize.py, when present, makes the patch step
# keep the tracked copy instead of writing its built-in template.
$dest = Join-Path $repo $OutDir
$oldSp = Join-Path $dest "Lib\site-packages"
$newSp = Join-Path $py "Lib\site-packages"
foreach ($helper in @("pebble_studio_sim.py", "pebble_studio_clearcache.py", "sitecustomize.py")) {
  $src = Join-Path $oldSp $helper
  if (Test-Path $src) {
    Copy-Item -Force $src (Join-Path $newSp $helper)
    Write-Host "Carried over $helper" -ForegroundColor Cyan
  } elseif ($helper -ne "sitecustomize.py") {
    Write-Host ("WARNING: $helper not found in $oldSp. Restore the tracked helpers with: git checkout -- " +
      "vendor/pebble-py/Lib/site-packages/pebble_studio_sim.py " +
      "vendor/pebble-py/Lib/site-packages/pebble_studio_clearcache.py " +
      "vendor/pebble-py/Lib/site-packages/sitecustomize.py") -ForegroundColor Yellow
  }
}

Write-Host "Applying native-Windows patches ..." -ForegroundColor Cyan
& $pyexe -I (Join-Path $PSScriptRoot "apply-pebble-tool-patches.py") (Join-Path $py "Lib\site-packages")
if ($LASTEXITCODE -ne 0) { throw "patch step failed" }

Write-Host "Pruning (.pdb, __pycache__, tests) ..." -ForegroundColor Cyan
Get-ChildItem $py -Recurse -File -Filter *.pdb -EA SilentlyContinue | Remove-Item -Force -EA SilentlyContinue
Get-ChildItem $py -Recurse -Directory -Filter __pycache__ -EA SilentlyContinue | Remove-Item -Recurse -Force -EA SilentlyContinue
if (Test-Path "$py\Lib\test") { Remove-Item -Recurse -Force "$py\Lib\test" -EA SilentlyContinue }
Get-ChildItem "$py\Lib\site-packages" -Recurse -Directory -EA SilentlyContinue |
  Where-Object { $_.Name -in @('tests','test') } | Remove-Item -Recurse -Force -EA SilentlyContinue

# `pebble --version` through an interpreter, as the app invokes it. stderr is merged
# so a warning on stderr (e.g. libpebble2's SyntaxWarning on first compile) can't
# abort the build under $ErrorActionPreference = "Stop".
function Get-PebbleToolVersion([string]$exe) {
  $ErrorActionPreference = "Continue"
  & $exe -c "from pebble_tool import run_tool; run_tool()" --version 2>&1 |
    ForEach-Object { "$_" } | Select-String "Pebble Tool v5\.5\.1"
}

# self-test (relocatable invocation)
$v = Get-PebbleToolVersion $pyexe
if (-not $v) { throw "self-test failed: pebble-tool did not report Pebble Tool v5.5.1" }
Write-Host "Self-test OK: $v" -ForegroundColor Green

if (Test-Path $dest) { [System.IO.Directory]::Delete($dest, $true) }
New-Item -ItemType Directory -Force (Split-Path -Parent $dest) | Out-Null
Copy-Item -Recurse -Force $py $dest
# Brand the interpreter so the emulator's Python processes (pypkjs/websockify,
# spawned via sys.executable) show as "PebbleStudioEmu.exe" in Task Manager.
# Relocatable CPython resolves its home from the directory, not the exe name.
$branded = Join-Path $dest "PebbleStudioEmu.exe"
Move-Item -Force (Join-Path $dest "python.exe") $branded
$self = Get-PebbleToolVersion $branded
if (-not $self) { throw "branded self-test failed: pebble-tool did not report Pebble Tool v5.5.1 under PebbleStudioEmu.exe" }
Write-Host "Branded interpreter OK: $self" -ForegroundColor Green
# A second copy for Studio jobs that are NOT part of the emulator stack (SDK archive
# extraction, the weather-cache clear): the emulator teardown kills PebbleStudioEmu.exe
# by image name, and must not take those down mid-job.
Copy-Item -Force $branded (Join-Path $dest "PebbleStudioTool.exe")
Write-Host "Bundle ready at $dest" -ForegroundColor Green
