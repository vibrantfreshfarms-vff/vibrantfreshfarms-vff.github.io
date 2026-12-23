$ErrorActionPreference='Stop'
Write-Host 'Plan compliance check: Tailscale describes the free Personal plan as non-commercial. This farm/business API should be exposed only from a Tailscale plan that permits your use.' -ForegroundColor Yellow
$planConfirm=Read-Host 'Have you confirmed this Tailscale plan permits this farm/business use? Type YES to continue'
if($planConfirm -cne 'YES'){Write-Host 'Funnel was not enabled. Check https://tailscale.com/pricing and https://tailscale.com/kb/1223/funnel.';exit 2}
try{$null=Invoke-RestMethod 'http://127.0.0.1:3000/healthz' -TimeoutSec 2}catch{throw 'The local API is not running. Start the API first.'}
$setup=Invoke-RestMethod 'http://127.0.0.1:3000/api/setup/status' -TimeoutSec 3
if(-not $setup.initialized){throw 'Initial admin setup is incomplete. Rerun Install.cmd and initialize the farm before enabling public access.'}
$ts=Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
if(-not(Test-Path $ts)){$found=Get-Command tailscale.exe -ErrorAction SilentlyContinue;if($found){$ts=$found.Source}else{throw 'Tailscale is not installed. Run Install.cmd again or install from https://tailscale.com/download/windows.'}}
Write-Host 'Starting the public HTTPS Funnel. If Tailscale asks for approval, complete that in the browser.' -ForegroundColor Cyan
& $ts funnel --bg 3000
if($LASTEXITCODE -ne 0){Write-Host 'If this is the first run: sign in to Tailscale, enable HTTPS/MagicDNS, and approve Funnel for the tailnet in the Tailscale admin console.';exit $LASTEXITCODE}
Start-Sleep -Seconds 2
Write-Host "`nCurrent Funnel status and stable API address:" -ForegroundColor Green
$status = (& $ts funnel status 2>&1 | Out-String)
Write-Host $status
$match = [regex]::Match($status, 'https://[A-Za-z0-9.-]+\.ts\.net')
if ($match.Success) {
  $apiOrigin = $match.Value.TrimEnd('/')
  $siteUrl = 'https://vibrantfreshfarms-vff.github.io/'
  $shareUrl = $siteUrl + '?api=' + [Uri]::EscapeDataString($apiOrigin)
  Write-Host "`nShare this app link with staff (the API address is embedded once):" -ForegroundColor Green
  Write-Host $shareUrl -ForegroundColor Yellow
  Set-Content -Path (Join-Path $env:ProgramData 'VFFTracker\staff-app-link.txt') -Value $shareUrl -Encoding UTF8
} else {
  Write-Host 'Could not parse a Funnel hostname yet. After enabling Funnel, run tailscale funnel status and use the displayed HTTPS .ts.net hostname as the API origin.'
}
Write-Host "`nNever put a Tailscale auth key in GitHub or share it with staff. The app link contains only the public API address, not a credential."
