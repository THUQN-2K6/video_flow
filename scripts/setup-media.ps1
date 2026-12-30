$ErrorActionPreference = 'Stop'
$projectDir = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $projectDir

$workerPython = Join-Path $projectDir '.venv/Scripts/python.exe'
if (-not (Test-Path -LiteralPath $workerPython)) {
    py -m venv .venv
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

& $workerPython -m pip install --requirement requirements.txt
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

& $workerPython -X utf8 worker/worker.py setup (Join-Path $projectDir '.data/models')
exit $LASTEXITCODE
