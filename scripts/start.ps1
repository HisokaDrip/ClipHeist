# Checks the three programs ClipHeist needs, keeps yt-dlp current, then starts the app.
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$Data = Join-Path $Root "data"
New-Item -ItemType Directory -Force -Path $Data | Out-Null
function Have($n) { [bool](Get-Command $n -ErrorAction SilentlyContinue) }
function Refresh-Path { $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User") }
function Need($cmd, $id, $label) {
  if (Have $cmd) { return }
  if (-not (Have "winget")) { Write-Host "$label is missing. Install it, then start again." -ForegroundColor Red; exit 1 }
  Write-Host "Installing $label (one time)..."
  winget install -e --id $id --accept-source-agreements --accept-package-agreements
  Refresh-Path
  if (-not (Have $cmd)) { Write-Host "$label is installed. Close this window and start again." -ForegroundColor Yellow; exit 1 }
}
Refresh-Path
Need "node" "OpenJS.NodeJS.LTS" "Node.js"
Need "ffmpeg" "Gyan.FFmpeg" "FFmpeg"
Need "yt-dlp" "yt-dlp.yt-dlp" "yt-dlp"
if ([int]((node -v).TrimStart("v").Split(".")[0]) -lt 20) { Write-Host "Node.js is too old. Update it from nodejs.org, then start again." -ForegroundColor Red; exit 1 }

# YouTube changes often, so look for a newer yt-dlp once a day
$Stamp = Join-Path $Data "yt-dlp-checked.txt"
$Old = (-not (Test-Path $Stamp)) -or (((Get-Date) - (Get-Item $Stamp).LastWriteTime).TotalHours -ge 24)
if ($Old -and (Have "winget")) {
  Write-Host "Checking for a newer yt-dlp..."
  winget upgrade -e --id yt-dlp.yt-dlp --accept-source-agreements --accept-package-agreements --disable-interactivity | Out-Null
  Get-Date -Format s | Set-Content $Stamp
  Refresh-Path
}
Set-Location $Root
$Log = Join-Path $Data "log.txt"
$ErrorActionPreference = "Continue"
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
& cmd /c "node server.mjs 2>&1" | ForEach-Object { $_; try { [IO.File]::AppendAllText($Log, "$(Get-Date -Format 'HH:mm:ss') $_`r`n") } catch {} }
exit $LASTEXITCODE
