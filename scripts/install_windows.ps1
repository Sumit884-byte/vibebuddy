# Installs VibeBuddy on Windows: Python environment, web UI, and a Start Menu shortcut.
# From the downloaded zip: double-click "Install VibeBuddy.cmd". It copies VibeBuddy to
# %LOCALAPPDATA%\Programs\VibeBuddy, so the Downloads folder can be deleted afterwards.
# From a clone, in PowerShell (installs in place):
#   powershell -ExecutionPolicy Bypass -File scripts\install_windows.ps1            # Start Menu
#   powershell -ExecutionPolicy Bypass -File scripts\install_windows.ps1 -Desktop   # also Desktop
# Needs Ollama (https://ollama.com). uv is installed if missing; Node.js 20+ only from a clone.
param([switch]$Desktop)
$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
if (Test-Path (Join-Path $Root "RELEASE")) {
    # A downloaded release: install to a fixed place, keeping models and your profile on updates.
    $Dest = Join-Path $env:LOCALAPPDATA "Programs\VibeBuddy"
    if ($Root -ne $Dest) {
        Write-Host "Copying VibeBuddy to $Dest..."
        New-Item -ItemType Directory -Force -Path $Dest | Out-Null
        Get-ChildItem -Force $Root | Where-Object { $_.Name -notin @(".venv", "models", "profile") } |
            ForEach-Object { Copy-Item -Recurse -Force $_.FullName $Dest }
        $Root = $Dest
    }
}
Set-Location $Root

function Need($cmd, $hint) {
    if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) {
        Write-Host "Missing '$cmd'. $hint" -ForegroundColor Red
        exit 1
    }
}
if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
    Write-Host "Installing uv (the Python package manager)..."
    powershell -ExecutionPolicy Bypass -c "irm https://astral.sh/uv/install.ps1 | iex"
    $env:Path = "$env:USERPROFILE\.local\bin;$env:Path"
}
Need "uv" "Install it with: powershell -c `"irm https://astral.sh/uv/install.ps1 | iex`""
$Prebuilt = Test-Path (Join-Path $Root "web\dist\index.html")
if (-not $Prebuilt) { Need "npm" "Install Node.js 20 or newer from https://nodejs.org" }

Write-Host "Setting up Python packages..."
uv sync
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if ($Prebuilt -and (Test-Path (Join-Path $Root "RELEASE"))) {
    Write-Host "The interface is already built."
} else {
    Write-Host "Building the interface..."
    Push-Location web
    npm ci
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    npm run build
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    Pop-Location
}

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
