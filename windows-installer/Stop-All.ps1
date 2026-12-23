$identity=[Security.Principal.WindowsIdentity]::GetCurrent();$principal=[Security.Principal.WindowsPrincipal]::new($identity)
if(-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){$arg='-NoProfile -ExecutionPolicy Bypass -NoExit -File "'+$PSCommandPath+'"';Start-Process powershell.exe -Verb RunAs -ArgumentList $arg;exit}
$Root=Join-Path $env:ProgramData 'VFFTracker'
$ScriptRoot=Join-Path $Root 'windows-installer'
& (Join-Path $ScriptRoot 'Stop-Funnel.ps1')
& (Join-Path $ScriptRoot 'Stop-Backend.ps1')
