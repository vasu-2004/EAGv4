$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if (-not (Test-Path '.venv/Scripts/python.exe')) {
    python -m venv .venv
    if ($LASTEXITCODE -ne 0) { throw 'Could not create Python environment.' }
}
# Also installs newly added requirements into an existing environment.
& .venv/Scripts/python.exe -m pip install -r requirements.txt
if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed. Run .venv/Scripts/python.exe -m pip install -r requirements.txt, then retry.' }
Write-Host 'Recall bridge: http://127.0.0.1:8765'
Write-Host 'Models: models.local.json if present, otherwise models.json. Keys: .env or environment.'
Write-Host 'Gemini automatically uses GEMINI_API_KEY when set; otherwise your Google ADC sign-in.'
Write-Host 'Keep this terminal running. No pairing token is needed.'
& .venv/Scripts/python.exe -m uvicorn bridge.server:app --host 127.0.0.1 --port 8765
