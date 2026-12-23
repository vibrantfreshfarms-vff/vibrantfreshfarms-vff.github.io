$ErrorActionPreference='Stop'
$identity=[Security.Principal.WindowsIdentity]::GetCurrent();$principal=[Security.Principal.WindowsPrincipal]::new($identity)
if(-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){$arg='-NoProfile -ExecutionPolicy Bypass -NoExit -File "'+$PSCommandPath+'"';Start-Process powershell.exe -Verb RunAs -ArgumentList $arg;exit}
$Root=Join-Path $env:ProgramData 'VFFTracker'
$ScriptRoot=Join-Path $Root 'windows-installer'
& (Join-Path $ScriptRoot 'Start-Backend.ps1')
& (Join-Path $ScriptRoot 'Start-Funnel.ps1')
Write-Host "`nStaff website: https://vibrantfreshfarms-vff.github.io/"
Write-Host 'API hostname is in the Funnel status output above. Configure it once in the website or share a link with ?api=https%3A%2F%2F<hostname>.'
