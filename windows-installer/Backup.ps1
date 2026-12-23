$ErrorActionPreference='Stop'
$Root=Join-Path $env:ProgramData 'VFFTracker'
$Backend=Join-Path $Root 'backend'
$node=Get-Command node.exe -ErrorAction SilentlyContinue
if(-not $node){$candidate=Join-Path $env:ProgramFiles 'nodejs\node.exe';if(Test-Path $candidate){$node=@{Source=$candidate}}else{throw 'Node.js is not installed.'}}
$destination=Read-Host 'Backup destination folder (choose an external drive or protected share)'
if([string]::IsNullOrWhiteSpace($destination)){throw 'Enter a destination path.'}
New-Item -ItemType Directory -Force -Path $destination | Out-Null
Push-Location $Backend
try{& $node.Source 'scripts/backup.js' $destination;if($LASTEXITCODE -ne 0){throw 'Database backup failed.'}}finally{Pop-Location}
Read-Host 'Press Enter to close'
