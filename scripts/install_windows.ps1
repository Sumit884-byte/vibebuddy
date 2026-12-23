# Installs VibeBuddy on Windows: Python environment, web UI, and a Start Menu shortcut.
# Run from the project folder in PowerShell:
#   powershell -ExecutionPolicy Bypass -File scripts\install_windows.ps1            # Start Menu
#   powershell -ExecutionPolicy Bypass -File scripts\install_windows.ps1 -Desktop   # also Desktop
# Needs: uv (https://docs.astral.sh/uv/), Node.js 20+, and Ollama (https://ollama.com).
param([switch]$Desktop)
$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

function Need($cmd, $hint) {
    if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) {
        Write-Host "Missing '$cmd'. $hint" -ForegroundColor Red
        exit 1
    }
}
Need "uv" "Install it with: powershell -c `"irm https://astral.sh/uv/install.ps1 | iex`""
Need "npm" "Install Node.js 20 or newer from https://nodejs.org"

Write-Host "Setting up Python packages..."
uv sync
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "Building the interface..."
Push-Location web
npm ci
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm run build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Pop-Location

if (Get-Command ollama -ErrorAction SilentlyContinue) {
    Write-Host "Downloading the language model (one time, about 5 GB)..."
    ollama pull qwen3:8b
} else {
    Write-Host "Ollama isn't installed. Get it from https://ollama.com, then run: ollama pull qwen3:8b" -ForegroundColor Yellow
}

# pythonw.exe runs the app without a console window.
$Python = Join-Path $Root ".venv\Scripts\pythonw.exe"
$Shell = New-Object -ComObject WScript.Shell
function Make-Shortcut($folder) {
    $link = $Shell.CreateShortcut((Join-Path $folder "VibeBuddy.lnk"))
    $link.TargetPath = $Python
    $link.Arguments = "`"$(Join-Path $Root 'app.py')`""
    $link.WorkingDirectory = $Root
    $link.IconLocation = Join-Path $Root "scripts\icon.ico"
    $link.Description = "VibeBuddy voice assistant"
    $link.Save()
}
Make-Shortcut ([Environment]::GetFolderPath("Programs"))
if ($Desktop) { Make-Shortcut ([Environment]::GetFolderPath("Desktop")) }

Write-Host ""
Write-Host "Installed. Open VibeBuddy from the Start Menu." -ForegroundColor Green
Write-Host "The first start downloads the speech models, so give it a few minutes."
