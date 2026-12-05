param(
    [string]$DataDir = (Join-Path $env:LOCALAPPDATA "agent-taffy\tts-v23"),
    [ValidateRange(1, 65535)][int]$Port = 9881,
    [ValidateSet("auto", "cuda", "cpu")][string]$Device = "auto",
    [switch]$Background
)
$ErrorActionPreference = "Stop"
$DataDir = [IO.Path]::GetFullPath($DataDir)
$pythonPath = Join-Path $DataDir "venv\Scripts\python.exe"
$modelDir = Join-Path $DataDir "model"
$serverPath = Join-Path $PSScriptRoot "taffy-v23-server.py"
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
function Is-V23($Health) {
    return $Health -and $Health.service -eq "agent-taffy-tts" -and $Health.model_version -eq "2.3"
}
function Assert-Device($Health) {
    if (($Device -eq "cpu" -and $Health.device -ne "cpu") -or ($Device -eq "cuda" -and $Health.device -notlike "cuda*")) {
        throw "The existing service uses $($Health.device), not requested device $Device."
    }
}
$health = Read-Health
if ((Is-V23 $health) -and $health.ready) {
    Assert-Device $health
    Write-Host "Taffy 2.3 ready on port $Port ($($health.device))."
    exit 0
}
if (-not (Is-V23 $health)) {
    if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) { throw "Port $Port belongs to another service." }
    if (-not (Test-Path -LiteralPath $pythonPath)) { throw "Run npm run tts:v23:setup first." }
    if (-not (Test-Path -LiteralPath (Join-Path $modelDir "deployment.json"))) { throw "Taffy 2.3 model files are missing. Run npm run tts:v23:setup." }
    if (-not $Background) {
        & $pythonPath -X utf8 -u $serverPath --model-dir $modelDir --port $Port --device $Device
        exit $LASTEXITCODE
    }
    $serverArgs = @("-X", "utf8", "-u", ('"{0}"' -f $serverPath), "--model-dir", ('"{0}"' -f $modelDir), "--port", "$Port", "--device", $Device)
    $process = Start-Process -FilePath $pythonPath -ArgumentList $serverArgs -WorkingDirectory $modelDir -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $DataDir "server.stdout.log") -RedirectStandardError (Join-Path $DataDir "server.stderr.log")
    [IO.File]::WriteAllText((Join-Path $DataDir "server.pid"), "$($process.Id)")
}
$deadline = (Get-Date).AddMinutes(3)
while ((Get-Date) -lt $deadline) {
    $health = Read-Health
    if ((Is-V23 $health) -and $health.ready) {
        Assert-Device $health
        Write-Host "Taffy 2.3 ready: http://127.0.0.1:$Port ($($health.device), $($health.sample_rate) Hz)."
        exit 0
    }
    if ((Is-V23 $health) -and $health.error) { throw "Model loading failed: $($health.error)" }
    if ($process -and $process.HasExited) { throw "Taffy 2.3 exited. See $DataDir\server.stderr.log" }
    Start-Sleep -Seconds 1
}
throw "Taffy 2.3 startup timed out. See $DataDir\server.stderr.log"
