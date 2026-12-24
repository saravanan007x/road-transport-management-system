<#
.SYNOPSIS
  Verifies SHA-256 integrity, decrypts an encrypted backup, and restores into a target PostgreSQL database.
.DESCRIPTION
  Refuses to restore over a non-disposable database unless -AllowOverwriteExisting is explicitly specified.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$EncryptedBackupPath,

  [Parameter(Mandatory = $true)]
  [string]$TargetDatabaseUrl,

  [Parameter(Mandatory = $true)]
  [string]$BackupPassphrase,

  [switch]$AllowOverwriteExisting,

  [string]$PgBinDir = 'C:\Program Files\PostgreSQL\17\bin',

  [string]$OpenSslExe = 'C:\Program Files\OpenSSL-Win64\bin\openssl.exe'
)

$ErrorActionPreference = 'Stop'

$pgRestore = Join-Path $PgBinDir 'pg_restore.exe'
if (-not (Test-Path $pgRestore)) { throw "pg_restore not found at $pgRestore" }
if (-not (Test-Path $OpenSslExe)) { throw "openssl not found at $OpenSslExe" }
if (-not (Test-Path $EncryptedBackupPath)) { throw "Backup artifact not found: $EncryptedBackupPath" }

$uri = [System.Uri]$TargetDatabaseUrl
$targetDb = $uri.AbsolutePath.TrimStart('/')
$pgTargetUrl = ($TargetDatabaseUrl -replace '([?&])schema=[^&]*&?', '$1').TrimEnd('?', '&')
if (-not $AllowOverwriteExisting -and ($targetDb -notmatch '(restore|verify|disposable|staging|test)')) {
  throw "SAFETY BLOCK: Target database '$targetDb' does not appear disposable. Pass -AllowOverwriteExisting explicitly after taking a fresh backup."
}

$shaFile = "${EncryptedBackupPath}.sha256"
if (Test-Path $shaFile) {
  $expected = ((Get-Content -Path $shaFile -Raw).Trim() -split '\s+')[0].ToLowerInvariant()
  $actual = (Get-FileHash -Path $EncryptedBackupPath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($expected -ne $actual) {
    throw "CHECKSUM MISMATCH: Expected $expected but got $actual. Aborting restore."
  }
  Write-Host "[restore] SHA-256 checksum verified: $actual"
}

$tmpPlain = Join-Path ([System.IO.Path]::GetTempPath()) "webd3_restore_$([System.Guid]::NewGuid().ToString('N')).dump"

try {
  Write-Host "[restore] Decrypting backup artifact..."
  $env:WEBD3_BACKUP_PASS = $BackupPassphrase
  & $OpenSslExe enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in $EncryptedBackupPath -out $tmpPlain -pass env:WEBD3_BACKUP_PASS
  if ($LASTEXITCODE -ne 0) { throw "OpenSSL decryption failed with exit code $LASTEXITCODE" }

  Write-Host "[restore] Restoring into target database '$targetDb'..."
  & $pgRestore --clean --if-exists --no-owner --no-acl --exit-on-error --dbname=$pgTargetUrl $tmpPlain
  if ($LASTEXITCODE -ne 0) { throw "pg_restore failed with exit code $LASTEXITCODE" }

  Write-Host "[restore] SUCCESS: Restored into '$targetDb'."
}
finally {
  Remove-Item Env:WEBD3_BACKUP_PASS -ErrorAction SilentlyContinue
  if (Test-Path $tmpPlain) { Remove-Item -Path $tmpPlain -Force -ErrorAction SilentlyContinue }
}
