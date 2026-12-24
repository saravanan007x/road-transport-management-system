<#
.SYNOPSIS
  Creates an AES-256-CBC (PBKDF2) encrypted PostgreSQL custom-format backup with SHA-256 integrity manifest and retention pruning.
.DESCRIPTION
  Runs pg_dump --format=custom against $DatabaseUrl, encrypts with OpenSSL using $BackupPassphrase,
  generates a SHA-256 checksum file, verifies decryption readability in-memory, and prunes backups older than $RetentionDays.
  NEVER stores secrets on disk or logs connection credentials.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$DatabaseUrl,

  [Parameter(Mandatory = $true)]
  [string]$OutputDir,

  [Parameter(Mandatory = $true)]
  [string]$BackupPassphrase,

  [int]$RetentionDays = 30,

  [string]$PgBinDir = 'C:\Program Files\PostgreSQL\17\bin',

  [string]$OpenSslExe = 'C:\Program Files\OpenSSL-Win64\bin\openssl.exe'
)

$ErrorActionPreference = 'Stop'

if ($BackupPassphrase.Length -lt 16) {
  throw 'BackupPassphrase must be at least 16 characters long.'
}

$pgDump = Join-Path $PgBinDir 'pg_dump.exe'
if (-not (Test-Path $pgDump)) { throw "pg_dump not found at $pgDump" }
if (-not (Test-Path $OpenSslExe)) { throw "openssl not found at $OpenSslExe" }

New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null

$timestamp = (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ')
$uri = [System.Uri]$DatabaseUrl
$dbName = $uri.AbsolutePath.TrimStart('/') -replace '[^a-zA-Z0-9_-]', '_'
# Strip Prisma-only query parameter (?schema=...) which libpq/pg_dump rejects
$pgUrl = ($DatabaseUrl -replace '([?&])schema=[^&]*&?', '$1').TrimEnd('?', '&')
$baseName = "webd3_${dbName}_${timestamp}"
$tmpDump = Join-Path $OutputDir "${baseName}.dump.tmp"
$encFile = Join-Path $OutputDir "${baseName}.dump.enc"
$shaFile = Join-Path $OutputDir "${baseName}.dump.enc.sha256"

try {
  Write-Host "[backup] Dumping database '$dbName' in PostgreSQL custom format..."
  & $pgDump --format=custom --no-owner --no-acl --file=$tmpDump $pgUrl
  if ($LASTEXITCODE -ne 0) { throw "pg_dump failed with exit code $LASTEXITCODE" }

  Write-Host "[backup] Encrypting dump with AES-256-CBC (PBKDF2 200k iterations)..."
  $env:WEBD3_BACKUP_PASS = $BackupPassphrase
  & $OpenSslExe enc -aes-256-cbc -salt -pbkdf2 -iter 200000 -in $tmpDump -out $encFile -pass env:WEBD3_BACKUP_PASS
  if ($LASTEXITCODE -ne 0) { throw "OpenSSL encryption failed with exit code $LASTEXITCODE" }

  # Compute SHA-256 checksum of encrypted artifact
  $hash = (Get-FileHash -Path $encFile -Algorithm SHA256).Hash.ToLowerInvariant()
  [System.IO.File]::WriteAllText($shaFile, "$hash  $(Split-Path -Leaf $encFile)`n", (New-Object System.Text.UTF8Encoding($false)))

  # Verify encrypted artifact is decryptable (sanity check without writing plaintext back)
  Write-Host "[backup] Verifying encrypted artifact integrity..."
  & $OpenSslExe enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in $encFile -out NUL -pass env:WEBD3_BACKUP_PASS
  if ($LASTEXITCODE -ne 0) { throw "Encrypted artifact decryption verification failed!" }

  # Prune expired encrypted backups according to retention policy
  if ($RetentionDays -gt 0) {
    $cutoff = (Get-Date).AddDays(-$RetentionDays)
    Get-ChildItem -Path $OutputDir -Filter "webd3_${dbName}_*.dump.enc*" | Where-Object { $_.LastWriteTime -lt $cutoff } | ForEach-Object {
      Remove-Item -Path $_.FullName -Force
      Write-Host "[backup] Pruned expired backup artifact: $($_.Name)"
    }
  }

  $sizeBytes = (Get-Item $encFile).Length
  Write-Host "[backup] SUCCESS: $encFile ($sizeBytes bytes, sha256=$hash)"
  [PSCustomObject]@{
    EncryptedFile = $encFile
    ChecksumFile  = $shaFile
    Sha256        = $hash
    SizeBytes     = $sizeBytes
    TimestampUtc  = $timestamp
  }
}
finally {
  Remove-Item Env:WEBD3_BACKUP_PASS -ErrorAction SilentlyContinue
  if (Test-Path $tmpDump) { Remove-Item -Path $tmpDump -Force -ErrorAction SilentlyContinue }
}
