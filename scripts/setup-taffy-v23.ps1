param(
    [string]$Python = "",
    [string]$DataDir = (Join-Path $env:LOCALAPPDATA "agent-taffy\tts-v23"),
    [string]$ReuseBertDir = (Join-Path $env:LOCALAPPDATA "agent-taffy\tts\model\bert\chinese-roberta-wwm-ext-large"),
    [switch]$CpuOnly
)
$ErrorActionPreference = "Stop"
$DataDir = [IO.Path]::GetFullPath($DataDir)
$venvPython = Join-Path $DataDir "venv\Scripts\python.exe"
function Assert-NativeSuccess([string]$Step) {
    if ($LASTEXITCODE -ne 0) { throw "$Step failed (exit $LASTEXITCODE)." }
}
New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
if (-not (Test-Path -LiteralPath $venvPython)) {
    if ($Python) { & $Python -m venv (Join-Path $DataDir "venv") }
    else { & py -3.11 -m venv (Join-Path $DataDir "venv") }
    Assert-NativeSuccess "Creating Python environment"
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
$downloadArgs = @("-X", "utf8", (Join-Path $PSScriptRoot "download-taffy-v23.py"), "--model-dir", (Join-Path $DataDir "model"))
if (Test-Path -LiteralPath $ReuseBertDir) { $downloadArgs += @("--reuse-bert-dir", $ReuseBertDir) }
& $venvPython @downloadArgs
Assert-NativeSuccess "Downloading and verifying Taffy 2.3"
Write-Host "Taffy 2.3 Chinese test environment ready: $DataDir"
Write-Host "Run npm.cmd run tts:v23:start -- -Background. Existing app configuration is unchanged."
