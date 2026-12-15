$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if (-not (Test-Path '.venv/Scripts/python.exe')) {
    python -m venv .venv
    if ($LASTEXITCODE -ne 0) { throw 'Could not create Python environment.' }
    & .venv/Scripts/python.exe -m pip install -r requirements.txt
    if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed. Run .venv/Scripts/python.exe -m pip install -r requirements.txt, then retry.' }
}
Write-Host 'Recall bridge: http://127.0.0.1:8765'
Write-Host 'After startup, copy .local/bridge-token.txt into Recall > Connection. Keep this terminal running.'
& .venv/Scripts/python.exe -m uvicorn bridge.server:app --host 127.0.0.1 --port 8765
