param(
    [string]$Python = "",
    [string]$DataDir = (Join-Path $env:LOCALAPPDATA "agent-taffy\tts"),
    [ValidateRange(1, 65535)][int]$Port = 9880,
    [switch]$CpuOnly
)
$ErrorActionPreference = "Stop"
$DataDir = [IO.Path]::GetFullPath($DataDir)
$venvPython = Join-Path $DataDir "venv\Scripts\python.exe"
New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
function Assert-NativeSuccess([string]$Step) {
    if ($LASTEXITCODE -ne 0) { throw "$Step failed (exit $LASTEXITCODE)." }
}
if (-not (Test-Path -LiteralPath $venvPython)) {
    if ($Python) { & $Python -m venv (Join-Path $DataDir "venv") }
    else { & py -3.11 -m venv (Join-Path $DataDir "venv") }
    Assert-NativeSuccess "Creating environment"
}
& $venvPython -c "import sys; sys.exit(0 if sys.version_info[:2] == (3, 11) else 1)"
Assert-NativeSuccess "Python 3.11 version check"
& $venvPython -m pip install --upgrade pip
Assert-NativeSuccess "Installing pip"
$torchIndex = if ($CpuOnly) { "https://download.pytorch.org/whl/cpu" } else { "https://download.pytorch.org/whl/cu124" }
$torchVersion = if ($CpuOnly) { "torch==2.5.1+cpu" } else { "torch==2.5.1+cu124" }
& $venvPython -m pip install $torchVersion --index-url $torchIndex
Assert-NativeSuccess "Installing PyTorch"
& $venvPython -m pip install -r (Join-Path $PSScriptRoot "requirements-local-tts.txt")
Assert-NativeSuccess "Installing dependencies"
& $venvPython -X utf8 (Join-Path $PSScriptRoot "download-taffy-model.py") --model-dir (Join-Path $DataDir "model")
Assert-NativeSuccess "Downloading and verifying model"
Push-Location (Split-Path $PSScriptRoot -Parent)
try {
    & npm.cmd run build
    Assert-NativeSuccess "Building application"
    $voiceDevice = if ($CpuOnly) { "cpu" } else { "auto" }
    & node (Join-Path $PSScriptRoot "configure-local-voice.mjs") $Port $DataDir $voiceDevice
    Assert-NativeSuccess "Configuring speech"
} finally { Pop-Location }
Write-Host "Setup complete. Run npm run start:local"
