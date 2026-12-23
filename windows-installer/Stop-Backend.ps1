$ErrorActionPreference='Continue'
$Root=Join-Path $env:ProgramData 'VFFTracker'
$pidFile=Join-Path $Root 'api.pid'
if(Test-Path $pidFile){
  $id=0;[int]::TryParse((Get-Content $pidFile -Raw).Trim(),[ref]$id)|Out-Null
  if($id -gt 0){$p=Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue;if($p -and $p.CommandLine -match 'src[\\/]server\.js'){Stop-Process -Id $id -Force -ErrorAction SilentlyContinue;Write-Host 'Stopped the local VFF API.'}else{Write-Host 'No matching API process was found.'}}
  Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
}else{Write-Host 'No API process id file found.'}
