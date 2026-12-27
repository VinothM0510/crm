# Full backup of the CRM: the whole database (leads, enquiries, bookings, payments, users, settings ...)
# plus the uploaded files and photos. Safe to run any time, even while the CRM is running.
#
# Double-click Backup-CRM.bat  (or run:  powershell -File Backup-CRM.ps1)
param(
  [string]$Database = 'crm',
  [string]$BackupRoot = (Join-Path $PSScriptRoot 'Backups')
)
$ErrorActionPreference = 'Stop'

$mysqldump = 'C:\xampp\mysql\bin\mysqldump.exe'
if (-not (Test-Path $mysqldump)) { throw "mysqldump not found at $mysqldump. Is XAMPP installed?" }

# connection details come from api\.env, so this keeps working if they change
$envFile = Join-Path $PSScriptRoot 'api\.env'
$cfg = @{ DB_HOST = '127.0.0.1'; DB_PORT = '3306'; DB_USER = 'root'; DB_PASSWORD = ''; UPLOAD_DIR = './uploads' }
if (Test-Path $envFile) {
  foreach ($line in Get-Content $envFile) {
    if ($line -match '^\s*(DB_HOST|DB_PORT|DB_USER|DB_PASSWORD|UPLOAD_DIR)\s*=\s*(.*)$') { $cfg[$Matches[1]] = $Matches[2].Trim().Trim('"') }
  }
}

$stamp = Get-Date -Format 'yyyy-MM-dd_hh-mm-tt'   # 12-hour clock, e.g. 2026-12-19_06-30-PM
$dest = Join-Path $BackupRoot "crm-backup_$stamp"
New-Item -ItemType Directory -Force $dest | Out-Null

# 1) the database: every table, with structure, data, triggers and routines
$sql = Join-Path $dest "$Database.sql"
$args = @("--host=$($cfg.DB_HOST)", "--port=$($cfg.DB_PORT)", "--user=$($cfg.DB_USER)", '--single-transaction', '--routines', '--triggers',
          '--default-character-set=utf8mb4', '--add-drop-table', "--result-file=$sql", $Database)
if ($cfg.DB_PASSWORD) { $args = @("--password=$($cfg.DB_PASSWORD)") + $args }
& $mysqldump @args
if ($LASTEXITCODE -ne 0) { throw 'The database backup failed.' }
$sqlSize = (Get-Item $sql).Length
if ($sqlSize -lt 10000) { throw "The backup file is too small ($sqlSize bytes). Something went wrong." }

# 2) uploaded files and photos
$uploads = Join-Path (Join-Path $PSScriptRoot 'api') $cfg.UPLOAD_DIR
$fileCount = 0
if (Test-Path $uploads) {
  $fileCount = (Get-ChildItem $uploads -Recurse -File | Measure-Object).Count
  if ($fileCount -gt 0) { Compress-Archive -Path (Join-Path $uploads '*') -DestinationPath (Join-Path $dest 'uploads.zip') -Force }
}

# 3) a small summary so you can see what is inside
$counts = & 'C:\xampp\mysql\bin\mysql.exe' --host=$($cfg.DB_HOST) --port=$($cfg.DB_PORT) --user=$($cfg.DB_USER) -N -B -e "select 'leads', count(*) from leads union all select 'enquiries', count(*) from enquiries union all select 'bookings', count(*) from bookings union all select 'payments', count(*) from booking_payments union all select 'users', count(*) from users" $Database
$summary = @("CRM backup taken on $(Get-Date -Format 'dd MMM yyyy, h:mm tt')", "Database: $Database  ($([math]::Round($sqlSize/1KB)) KB)", "Uploaded files: $fileCount", '', 'Rows saved:') + ($counts | ForEach-Object { '  ' + ($_ -replace "`t", ': ') })
$summary | Set-Content (Join-Path $dest 'README.txt') -Encoding UTF8

Write-Host ''
Write-Host 'Backup finished.' -ForegroundColor Green
Write-Host "Saved in: $dest"
$summary | ForEach-Object { Write-Host $_ }
