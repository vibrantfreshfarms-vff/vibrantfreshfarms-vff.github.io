$ts=Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
if(-not(Test-Path $ts)){$found=Get-Command tailscale.exe -ErrorAction SilentlyContinue;if($found){$ts=$found.Source}else{Write-Host 'Tailscale not installed; nothing to stop.';exit 0}}
& $ts funnel off
if($LASTEXITCODE -eq 0){Write-Host 'Public Funnel disabled. The GitHub Pages frontend remains online; shared API access is offline.'}else{Write-Host 'Could not disable Funnel. Check Tailscale status.'}
