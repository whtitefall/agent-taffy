param(
    [string]$DataDir = (Join-Path $env:LOCALAPPDATA "agent-taffy\tts"),
    [ValidateRange(1, 65535)][int]$Port = 9880,
    [ValidateSet("auto", "cuda", "cpu")][string]$Device = "auto",
    [switch]$Background
)
$ErrorActionPreference = "Stop"
$DataDir = [IO.Path]::GetFullPath($DataDir)
$pythonPath = Join-Path $DataDir "venv\Scripts\python.exe"
$modelDir = Join-Path $DataDir "model"
$serverPath = Join-Path $PSScriptRoot "taffy-local-server.py"
$healthUrl = "http://127.0.0.1:$Port/health"
Add-Type -AssemblyName System.Net.Http
function Read-Health {
    $client = [Net.Http.HttpClient]::new()
    $client.Timeout = [TimeSpan]::FromSeconds(2)
    try {
        $response = $client.GetAsync($healthUrl).GetAwaiter().GetResult()
        return $response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
    } catch { return $null }
    finally { $client.Dispose() }
}
function Is-Taffy($Health) {
    # The original service has no model_version; versioned adapters use another model.
    return $Health -and $Health.service -eq "agent-taffy-tts" -and -not $Health.model_version
}
function Assert-RequestedModel($Health) {
    # Older deployments do not report their directory. Keep them compatible.
    if ($null -eq $Health.PSObject.Properties["model_dir"]) { return }
    if ($Health.model_dir -isnot [string] -or [string]::IsNullOrWhiteSpace($Health.model_dir) -or
        -not [IO.Path]::IsPathRooted($Health.model_dir)) {
        throw "The existing Taffy service returned an invalid model_dir."
    }
    $existingModelPath = [IO.Path]::GetFullPath($Health.model_dir).TrimEnd([char[]]"\/")
    $requestedModelPath = [IO.Path]::GetFullPath($modelDir).TrimEnd([char[]]"\/")
    if (-not [string]::Equals($existingModelPath, $requestedModelPath, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Taffy already uses model directory $existingModelPath, not requested $requestedModelPath. Choose another -Port or stop only the verified service."
    }
}
function Assert-RequestedDevice($Health) {
    if (($Device -eq "cuda" -and $Health.device -notlike "cuda*") -or ($Device -eq "cpu" -and $Health.device -ne "cpu")) {
        throw "Taffy already uses $($Health.device); stop it or choose another -Port to use -Device $Device."
    }
}
$health = Read-Health
if (Is-Taffy $health) { Assert-RequestedModel $health }
if ((Is-Taffy $health) -and $health.ready) {
    Assert-RequestedDevice $health
    Write-Host "Taffy is ready on port $Port ($($health.device))."
    exit 0
}
if (-not (Is-Taffy $health)) {
    if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) { throw "Port $Port is occupied by another process." }
    if (-not (Test-Path -LiteralPath $pythonPath)) { throw "Environment missing. Run npm run tts:setup." }
    if (-not (Test-Path -LiteralPath (Join-Path $modelDir "deployment.json"))) { throw "Model missing. Run npm run tts:setup." }
    if (-not $Background) {
        & $pythonPath -B -X utf8 -u $serverPath --model-dir $modelDir --port $Port --device $Device
        exit $LASTEXITCODE
    }
    $serverArgs = @("-B", "-X", "utf8", "-u", ('"{0}"' -f $serverPath), "--model-dir", ('"{0}"' -f $modelDir), "--port", "$Port", "--device", $Device)
    $process = Start-Process -FilePath $pythonPath -ArgumentList $serverArgs -WorkingDirectory $modelDir -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $DataDir "server.stdout.log") -RedirectStandardError (Join-Path $DataDir "server.stderr.log")
    [IO.File]::WriteAllText((Join-Path $DataDir "server.pid"), "$($process.Id)")
}
$deadline = (Get-Date).AddMinutes(3)
while ((Get-Date) -lt $deadline) {
    $health = Read-Health
    if (Is-Taffy $health) { Assert-RequestedModel $health }
    if ((Is-Taffy $health) -and $health.ready) {
        Assert-RequestedDevice $health
        Write-Host "Taffy ready: http://127.0.0.1:$Port ($($health.device), $($health.sample_rate) Hz)."
        exit 0
    }
    if ((Is-Taffy $health) -and $health.error) { throw "Model failed to load: $($health.error)" }
    if ($process -and $process.HasExited) { throw "Taffy exited. See $DataDir\server.stderr.log" }
    Start-Sleep -Seconds 1
}
throw "Startup timed out. See $DataDir\server.stderr.log"
