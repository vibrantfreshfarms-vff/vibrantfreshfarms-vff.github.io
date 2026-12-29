$ErrorActionPreference = 'Stop'
$projectUrl = Read-Host 'Supabase project URL (https://your-project.supabase.co)'
try { $u = [Uri]$projectUrl } catch { throw 'Enter a valid HTTPS Supabase project URL.' }
if ($u.Scheme -ne 'https' -or $u.AbsolutePath -ne '/' -or $u.Query -or $u.Fragment) { throw 'Use the project origin only, for example https://your-project.supabase.co.' }
$anon = Read-Host 'Supabase public anon/publishable key'
if ([string]::IsNullOrWhiteSpace($anon)) { throw 'The public project key is required.' }
$secure = Read-Host 'Bootstrap token from Supabase Function Secrets (input hidden)' -AsSecureString
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { $bootstrapToken = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
$farmName = Read-Host 'Farm display name [Vibrant Fresh Farms LLP]'
if ([string]::IsNullOrWhiteSpace($farmName)) { $farmName = 'Vibrant Fresh Farms LLP' }
$farmCode = Read-Host 'Farm code [VFF]'
if ([string]::IsNullOrWhiteSpace($farmCode)) { $farmCode = 'VFF' }
$body = @{ farm_name = $farmName; farm_code = $farmCode.Trim().ToUpperInvariant() } | ConvertTo-Json
$headers = @{ apikey = $anon; 'x-vff-bootstrap-token' = $bootstrapToken }
try {
  $endpoint = $u.GetLeftPart([UriPartial]::Authority) + '/functions/v1/bootstrap-admin'
  $result = Invoke-RestMethod -Uri $endpoint -Method Post -Headers $headers -ContentType 'application/json' -Body $body -TimeoutSec 60
  Write-Host "Created default Superadmin username: $($result.username)" -ForegroundColor Green
  Write-Host "Farm: $($result.farm.name) · $($result.farm.code)"
  Write-Host 'The initial password is held only as a private Supabase Function Secret. Change it in Settings → Users & access after signing in.'
} finally { $bootstrapToken = $null; $body = $null }
