# Put a backup back. THIS REPLACES THE CURRENT DATABASE with the one in the backup folder.
# It first takes a safety backup of what you have now, then asks you to type YES.
#
#   powershell -File Restore-CRM.ps1 -Backup "C:\...\Backups\crm-backup_2026-12-19_06-30-PM"
param(
  [Parameter(Mandatory = $true)][string]$Backup,
  [string]$Database = 'crm',
  [switch]$NoPrompt
)
$ErrorActionPreference = 'Stop'
$sql = Get-ChildItem $Backup -Filter *.sql | Select-Object -First 1 -ExpandProperty FullName
if (-not $sql) { throw "No .sql file found in $Backup" }
$mysql = 'C:\xampp\mysql\bin\mysql.exe'

if (-not $NoPrompt) {
  Write-Host "This will REPLACE the data in database '$Database' with the backup:" -ForegroundColor Yellow
  Write-Host "  $Backup"
  if ((Read-Host 'Type YES to continue') -ne 'YES') { Write-Host 'Cancelled. Nothing changed.'; exit 0 }
}

# safety copy of the current data first (skipped when the database is empty or does not exist yet)
$tables = & $mysql -u root -N -B -e "select count(*) from information_schema.tables where table_schema='$Database'"
if ([int]$tables -gt 0) {
  & (Join-Path $PSScriptRoot 'Backup-CRM.ps1') -Database $Database -BackupRoot (Join-Path $PSScriptRoot 'Backups\before-restore')
}

& $mysql -u root -e ('CREATE DATABASE IF NOT EXISTS `' + $Database + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci')
# let the shell feed the file in, so the text encoding is never changed on the way
cmd /c ('"{0}" -u root --default-character-set=utf8mb4 {1} < "{2}"' -f $mysql, $Database, $sql)
if ($LASTEXITCODE -ne 0) { throw 'Restore failed.' }

$zip = Join-Path $Backup 'uploads.zip'
if ((Test-Path $zip) -and $Database -eq 'crm') {
  $uploads = Join-Path $PSScriptRoot 'api\uploads'
  New-Item -ItemType Directory -Force $uploads | Out-Null
  Expand-Archive -Path $zip -DestinationPath $uploads -Force
}
Write-Host 'Restore finished. Restart the CRM (npm run dev) if it was running.' -ForegroundColor Green
