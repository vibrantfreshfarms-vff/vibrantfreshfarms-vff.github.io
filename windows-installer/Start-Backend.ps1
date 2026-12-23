$ErrorActionPreference='Stop'
$Root=Join-Path $env:ProgramData 'VFFTracker'
$Backend=Join-Path $Root 'backend'
$Logs=Join-Path $Root 'logs'
New-Item -ItemType Directory -Force -Path $Logs | Out-Null
try { $null=Invoke-RestMethod 'http://127.0.0.1:3000/healthz' -TimeoutSec 2; Write-Host 'VFF API is already running at http://127.0.0.1:3000'; exit 0 } catch {}
$node=Get-Command node.exe -ErrorAction SilentlyContinue
if(-not $node){$candidate=Join-Path $env:ProgramFiles 'nodejs\node.exe';if(Test-Path $candidate){$node=@{Source=$candidate}}else{throw 'Node.js was not found. Rerun the guided installer.'}}
$p=Start-Process -FilePath $node.Source -ArgumentList @('src/server.js') -WorkingDirectory $Backend -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $Logs 'api.log') -RedirectStandardError (Join-Path $Logs 'api-error.log')
Set-Content -Path (Join-Path $Root 'api.pid') -Value $p.Id -Encoding ASCII
for($i=0;$i -lt 20;$i++){Start-Sleep 1;try{$h=Invoke-RestMethod 'http://127.0.0.1:3000/healthz' -TimeoutSec 2;Write-Host 'VFF API is ready.';exit 0}catch{}}
throw "API did not become ready. Check $Logs\api-error.log"
