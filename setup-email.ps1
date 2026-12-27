# One-step Gmail setup for the CRM.
# 1) Create a Google "App password" at https://myaccount.google.com/apppasswords  (16 letters)
# 2) Run this script and paste it when asked. It saves it, tests it, switches the CRM to real sending and restarts the API.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$api = Join-Path $root 'api'
$envFile = Join-Path $api '.env'

Write-Host ''
Write-Host 'CRM email setup (Gmail)' -ForegroundColor Cyan
Write-Host 'Paste the 16-letter App password from https://myaccount.google.com/apppasswords'
$raw = Read-Host 'App password'
$pw = ($raw -replace '\s', '')
if ($pw.Length -ne 16 -or $pw -notmatch '^[A-Za-z]{16}$') {
  Write-Host "That is not a 16-letter App password (got $($pw.Length) characters). A normal Gmail password will not work." -ForegroundColor Red
  exit 1
}

$t = [System.IO.File]::ReadAllText($envFile, [System.Text.Encoding]::UTF8)
$t = [regex]::Replace($t, '(?m)^SMTP_PASS=.*$', "SMTP_PASS=$pw")
$t = [regex]::Replace($t, '(?m)^EMAIL_TRANSPORT=.*$', 'EMAIL_TRANSPORT=smtp')
[System.IO.File]::WriteAllText($envFile, $t, (New-Object System.Text.UTF8Encoding($false)))

Push-Location $api
$user = ([regex]::Match($t, '(?m)^SMTP_USER=(.*)$')).Groups[1].Value.Trim()
Write-Host "Testing the login for $user ..." -ForegroundColor Cyan
npm run email:test -- $user
if ($LASTEXITCODE -ne 0) {
  Write-Host 'The login failed. Reverting to test mode so nothing breaks.' -ForegroundColor Red
  $t = [regex]::Replace($t, '(?m)^SMTP_PASS=.*$', 'SMTP_PASS=')
  $t = [regex]::Replace($t, '(?m)^EMAIL_TRANSPORT=.*$', 'EMAIL_TRANSPORT=console')
  [System.IO.File]::WriteAllText($envFile, $t, (New-Object System.Text.UTF8Encoding($false)))
  Pop-Location
  exit 1
}

Write-Host 'Restarting the CRM API so it uses real email ...' -ForegroundColor Cyan
$c = Get-NetTCPConnection -LocalPort 4000 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($c) { Stop-Process -Id $c.OwningProcess -Force; Start-Sleep -Seconds 2 }
Start-Process -FilePath 'npx.cmd' -ArgumentList 'tsx', 'src/server.ts' -WindowStyle Hidden
Pop-Location
Start-Sleep -Seconds 8
Write-Host 'DONE. The CRM now sends real emails. Check your inbox (and spam) for the test email.' -ForegroundColor Green
