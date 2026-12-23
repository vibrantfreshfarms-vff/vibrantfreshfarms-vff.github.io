# VFF Fresh Tracker guided installer for Windows 10/11.
# Run Install.cmd. Downloads official Node.js LTS and Tailscale installers as needed.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Write-Step([string]$Message) { Write-Host "`n==> $Message" -ForegroundColor Cyan }
function Test-Admin {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = [Security.Principal.WindowsPrincipal]::new($identity)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}
if (-not (Test-Admin)) {
  Write-Host 'Requesting Windows administrator permission for software and scheduled-task setup...' -ForegroundColor Yellow
  Start-Process powershell.exe -Verb RunAs -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',('"{0}"' -f $PSCommandPath))
  exit
}

$InstallRoot = Join-Path $env:ProgramData 'VFFTracker'
$BackendDir = Join-Path $InstallRoot 'backend'
$ScriptsDir = Join-Path $InstallRoot 'windows-installer'
$SourceBackend = Join-Path $PSScriptRoot '..\backend'
$SourceScripts = $PSScriptRoot
$RepoDocs = Join-Path $PSScriptRoot '..\docs'
if (-not (Test-Path (Join-Path $SourceBackend 'package.json'))) { throw 'Could not find the backend folder. Extract the complete VFF Tracker build ZIP, then run windows-installer\Install.cmd.' }

Write-Host 'Vibrant Fresh Tracker — guided Windows setup' -ForegroundColor Green
Write-Host 'This installs the API and local database. Tailscale Funnel requires a suitable Tailscale plan for your farm use. See docs/SETUP-GUIDE.md.'
$confirm = Read-Host 'Continue? Type Y'
if ($confirm -notmatch '^(y|yes)$') { Write-Host 'Setup cancelled.'; exit 0 }
$oldStop = Join-Path $env:ProgramData 'VFFTracker\windows-installer\Stop-All.ps1'
if (Test-Path $oldStop) { Write-Step 'Stopping any existing VFF API/Funnel before an update'; & $oldStop }

Write-Step 'Checking Node.js LTS'
$node = Get-Command node.exe -ErrorAction SilentlyContinue
$needNode = $true
if ($node) {
  try { $major = [int]((& node.exe -p "process.versions.node.split('.')[0]") -join '').Trim(); if ($major -ge 22 -and $major -lt 25) { $needNode = $false; Write-Host "Using Node.js $(& node.exe --version)" } } catch {}
}
if ($needNode) {
  Write-Host 'Downloading the latest official Node.js LTS Windows x64 installer...'
  $releases = Invoke-RestMethod 'https://nodejs.org/dist/index.json'
  $release = $releases | Where-Object { $_.lts -and $_.files -contains 'win-x64-msi' } | Select-Object -First 1
  if (-not $release) { throw 'Could not find an official Node.js LTS MSI.' }
  $version = $release.version
  $msi = Join-Path $env:TEMP "node-$version-x64.msi"
  Invoke-WebRequest "https://nodejs.org/dist/$version/node-$version-x64.msi" -OutFile $msi -UseBasicParsing
  $proc = Start-Process msiexec.exe -ArgumentList @('/i', $msi, '/qn', '/norestart') -Wait -PassThru
  if ($proc.ExitCode -notin @(0,3010)) { throw "Node.js installer failed (code $($proc.ExitCode))." }
  $env:Path = "$env:ProgramFiles\nodejs;$env:Path"
  if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) { throw 'Node.js was installed, but this PowerShell session cannot find node.exe. Close and rerun the installer.' }
}

Write-Step 'Copying the application and installing backend packages'
New-Item -ItemType Directory -Force -Path $InstallRoot | Out-Null
$PreserveRoot = Join-Path $env:TEMP ('vff-preserve-' + [Guid]::NewGuid().ToString('N'))
$PreserveData = Join-Path $PreserveRoot 'data'
$PreserveEnv = Join-Path $PreserveRoot '.env'
if (Test-Path (Join-Path $BackendDir 'data')) { New-Item -ItemType Directory -Force -Path $PreserveRoot | Out-Null; Copy-Item (Join-Path $BackendDir 'data') $PreserveData -Recurse -Force }
if (Test-Path (Join-Path $BackendDir '.env')) { New-Item -ItemType Directory -Force -Path $PreserveRoot | Out-Null; Copy-Item (Join-Path $BackendDir '.env') $PreserveEnv -Force }
Remove-Item $BackendDir -Recurse -Force -ErrorAction SilentlyContinue
Copy-Item $SourceBackend $BackendDir -Recurse -Force
if (Test-Path $PreserveData) { Remove-Item (Join-Path $BackendDir 'data') -Recurse -Force -ErrorAction SilentlyContinue; Copy-Item $PreserveData (Join-Path $BackendDir 'data') -Recurse -Force }
if (Test-Path $PreserveEnv) { Copy-Item $PreserveEnv (Join-Path $BackendDir '.env') -Force }
Remove-Item $PreserveRoot -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path (Join-Path $BackendDir 'data') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $InstallRoot 'logs') | Out-Null
Push-Location $BackendDir
try {
  & npm.cmd ci --omit=dev
  if ($LASTEXITCODE -ne 0) { throw 'npm ci failed. Check the internet connection and rerun Install.cmd.' }
} finally { Pop-Location }

Write-Step 'Creating local-only API settings and a strong signing key'
$envFile = Join-Path $BackendDir '.env'
if (-not (Test-Path $envFile)) {
  $bytes = New-Object byte[] 48
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  $secret = [Convert]::ToBase64String($bytes)
  $text = "HOST=127.0.0.1`r`nPORT=3000`r`nDB_PATH=./data/vff-tracker.sqlite`r`nJWT_SECRET=$secret`r`nTOKEN_TTL=12h`r`nALLOWED_ORIGINS=https://vibrantfreshfarms-vff.github.io`r`n"
  [IO.File]::WriteAllText($envFile, $text, [Text.UTF8Encoding]::new($false))
} else { Write-Host 'Keeping the existing local .env (JWT key is not being rotated).' }
icacls.exe $envFile /inheritance:r /grant:r "$($env:USERNAME):(R,W)" 'SYSTEM:(R)' 'Administrators:(F)' | Out-Null

Write-Step 'Collecting first farm and administrator details'
$farmName = Read-Host 'Farm display name [Vibrant Fresh Farms LLP]'
if ([string]::IsNullOrWhiteSpace($farmName)) { $farmName = 'Vibrant Fresh Farms LLP' }
$farmCode = Read-Host 'Farm code [VFF]'
if ([string]::IsNullOrWhiteSpace($farmCode)) { $farmCode = 'VFF' }
$farmCode = $farmCode.Trim().ToUpperInvariant()
$adminName = Read-Host 'Administrator display name [Farm Admin]'
if ([string]::IsNullOrWhiteSpace($adminName)) { $adminName = 'Farm Admin' }
$adminUser = Read-Host 'Administrator username [farmadmin]'
if ([string]::IsNullOrWhiteSpace($adminUser)) { $adminUser = 'farmadmin' }
$secure = Read-Host 'Create an initial admin password (14+ characters; not shown)' -AsSecureString
$secure2 = Read-Host 'Repeat the admin password' -AsSecureString
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { $password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
$ptr2 = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure2)
try { $password2 = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr2) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr2) }
if ($password -ne $password2) { throw 'Passwords do not match. Rerun Install.cmd.' }
if ($password.Length -lt 14) { throw 'Use at least 14 characters for the initial admin password. Rerun Install.cmd.' }

Write-Step 'Starting the local API for first-run initialization'
$nodeExe = (Get-Command node.exe).Source
$startScript = Join-Path $ScriptsDir 'Start-Backend.ps1'
New-Item -ItemType Directory -Force -Path $ScriptsDir | Out-Null
Copy-Item (Join-Path $SourceScripts '*.ps1') $ScriptsDir -Force
Copy-Item (Join-Path $SourceScripts '*.cmd') $ScriptsDir -Force
if (Test-Path $RepoDocs) { $installedDocs=Join-Path $InstallRoot 'docs'; Remove-Item $installedDocs -Recurse -Force -ErrorAction SilentlyContinue; Copy-Item $RepoDocs $installedDocs -Recurse -Force }
$proc = Start-Process -FilePath $nodeExe -ArgumentList @('src/server.js') -WorkingDirectory $BackendDir -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $InstallRoot 'logs\api.log') -RedirectStandardError (Join-Path $InstallRoot 'logs\api-error.log')
$pidFile = Join-Path $InstallRoot 'api.pid'
Set-Content -Path $pidFile -Value $proc.Id -Encoding ASCII
$ready = $false
for ($i=0; $i -lt 30; $i++) {
  Start-Sleep -Seconds 1
  try { $null = Invoke-RestMethod 'http://127.0.0.1:3000/healthz' -TimeoutSec 2; $ready=$true; break } catch {}
}
if (-not $ready) { throw "The API did not start. Review $($InstallRoot)\logs\api-error.log" }
$payload = @{ farm=@{name=$farmName;code=$farmCode}; admin=@{username=$adminUser;name=$adminName;password=$password} } | ConvertTo-Json -Depth 5
try {
  $null = Invoke-RestMethod 'http://127.0.0.1:3000/api/setup/initialize' -Method Post -ContentType 'application/json' -Body $payload -TimeoutSec 10
} catch {
  $status = $null
  try { $status = Invoke-RestMethod 'http://127.0.0.1:3000/api/setup/status' -TimeoutSec 3 } catch {}
  if (-not $status.initialized) { throw "Could not initialize the first admin. Check $($InstallRoot)\logs\api-error.log. $($_.Exception.Message)" }
  Write-Host 'An existing farm database was detected; first-run initialization was skipped.'
}
$password = $null; $password2 = $null; $payload = $null

Write-Step 'Adding backend automatic start at Windows sign-in'
$auto = Read-Host 'Start the API automatically when this Windows account signs in? [Y/n]'
if ($auto -notmatch '^(n|no)$') {
  $taskName = 'VFF Fresh Tracker API'
  $startPowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $action = New-ScheduledTaskAction -Execute $startPowerShell -Argument ('-NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $ScriptsDir 'Start-Backend.ps1') + '"')
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
  Write-Host 'API autostart is enabled for this Windows account.'
}

Write-Step 'Installing Tailscale if it is not already present'
$tailscale = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
if (-not (Test-Path $tailscale)) {
  $answer = Read-Host 'Install Tailscale now from its official Windows installer? [Y/n]'
  if ($answer -notmatch '^(n|no)$') {
    $tsMsi = Join-Path $env:TEMP 'tailscale-setup-latest-amd64.msi'
    Invoke-WebRequest 'https://pkgs.tailscale.com/stable/tailscale-setup-latest-amd64.msi' -OutFile $tsMsi -UseBasicParsing
    $tsProc = Start-Process msiexec.exe -ArgumentList @('/i',$tsMsi,'/passive','/norestart') -Wait -PassThru
    if ($tsProc.ExitCode -notin @(0,3010)) { throw "Tailscale installer returned $($tsProc.ExitCode). Install it from https://tailscale.com/download/windows and rerun setup." }
  }
}

Write-Step 'Restricting local database, logs, and configuration to this Windows account/admins'
$account = "$env:USERDOMAIN\$env:USERNAME"
icacls.exe $InstallRoot /inheritance:r /grant:r ('{0}:(OI)(CI)F' -f $account) '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' /T /C | Out-Null

Write-Step 'Creating desktop controls'
$desktop = [Environment]::GetFolderPath('Desktop')
$ws = New-Object -ComObject WScript.Shell
$controls = @(
  @{ Name='Start VFF Tracker'; File='Start-All.cmd' },
  @{ Name='Stop VFF Tracker'; File='Stop-All.cmd' },
  @{ Name='Backup VFF Tracker'; File='Backup.cmd' }
)
foreach ($entry in $controls) {
  $shortcut = $ws.CreateShortcut((Join-Path $desktop ($entry.Name+'.lnk')))
  $shortcut.TargetPath = Join-Path $ScriptsDir $entry.File
  $shortcut.WorkingDirectory = $ScriptsDir
  $shortcut.Save()
}

Write-Host "`nINSTALLATION COMPLETE" -ForegroundColor Green
Write-Host "API local address: http://127.0.0.1:3000"
Write-Host "Data file: $BackendDir\data\vff-tracker.sqlite"
Write-Host "Logs: $InstallRoot\logs"
Write-Host 'Next: sign in to Tailscale on this PC, check that your farm use is permitted by your chosen plan, then double-click Start VFF Tracker.'
Write-Host 'The Start control enables Funnel, prints the stable .ts.net address, and shows how to create the Pages share link.'
Write-Host 'Do not send passwords, JWT secrets, or Tailscale auth keys in chat or commit them to GitHub.'
Write-Host "Guide: $InstallRoot\docs\SETUP-GUIDE.md"
Read-Host 'Press Enter to close'
