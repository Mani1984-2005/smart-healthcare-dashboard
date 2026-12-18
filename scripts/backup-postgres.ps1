<#
.SYNOPSIS
  MediCare Pro — Automated Encrypted PostgreSQL Backup Script (Windows)
.DESCRIPTION
  Executes a least-privilege custom-format pg_dump using credentials from
  E:\MediCare-Secrets\.medicare_backup.env (or $env:BACKUP_ENV_FILE),
  optionally encrypts with AES-256-CBC (PBKDF2) using
  E:\MediCare-Secrets\.backup_encryption.key (or $env:BACKUP_KEY_FILE),
  generates a .sha256 sidecar, verifies archive readability via pg_restore --list,
  and applies safe retention pruning (never deleting the last 2 verified archives).
#>
[CmdletBinding()]
param(
    [string]$EnvFile = $(if ($env:BACKUP_ENV_FILE) { $env:BACKUP_ENV_FILE } else { 'E:\MediCare-Secrets\.medicare_backup.env' }),
    [string]$KeyFile = $(if ($env:BACKUP_KEY_FILE) { $env:BACKUP_KEY_FILE } else { 'E:\MediCare-Secrets\.backup_encryption.key' }),
    [string]$BackupDir = $(if ($env:BACKUP_DIR) { $env:BACKUP_DIR } else { 'E:\backups' }),
    [int]$RetentionDays = $(if ($env:RETENTION_DAYS) { [int]$env:RETENTION_DAYS } else { 30 }),
    [switch]$RequireEncryption = $true
)

$ErrorActionPreference = 'Stop'

$LogDir = Join-Path $BackupDir 'logs'
$LogFile = Join-Path $LogDir 'backup.log'
New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null
New-Item -ItemType Directory -Path $LogDir -Force | Out-Null

function Write-BackupLog {
    param([string]$Level, [string]$Message)
    $ts = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    $line = "[$ts] [$Level] $Message"
    Add-Content -Path $LogFile -Value $line -Encoding UTF8
    Write-Output $line
}

function Read-DotEnvFile {
    param([string]$Path)
    if (-not (Test-Path $Path)) {
        throw "Backup credential file not found: $Path"
    }
    $map = @{}
    foreach ($rawLine in (Get-Content -Path $Path -Encoding UTF8)) {
        $line = $rawLine.Trim()
        if (-not $line -or $line.StartsWith('#')) { continue }
        $idx = $line.IndexOf('=')
        if ($idx -lt 1) { continue }
        $k = $line.Substring(0, $idx).Trim()
        $v = $line.Substring($idx + 1).Trim()
        if (($v.StartsWith('"') -and $v.EndsWith('"')) -or ($v.StartsWith("'") -and $v.EndsWith("'"))) {
            $v = $v.Substring(1, $v.Length - 2)
        }
        $map[$k] = $v
    }
    return $map
}

function Find-BackupCryptoScript {
    $scriptDir = Split-Path -Parent $PSCommandPath
    $cryptoPath = Join-Path $scriptDir 'backup-crypto.mjs'
    if (-not (Test-Path $cryptoPath)) {
        throw "Authenticated encryption helper not found: $cryptoPath"
    }
    return $cryptoPath
}

$tempDump = $null
$tempDecrypt = $null
$hadSensitiveEnv = $false

try {
    $creds = Read-DotEnvFile -Path $EnvFile
    $pgHost = if ($creds['PGHOST']) { $creds['PGHOST'] } else { '127.0.0.1' }
    $pgPort = if ($creds['PGPORT']) { $creds['PGPORT'] } else { '5432' }
    $pgDb = if ($creds['PGDATABASE']) { $creds['PGDATABASE'] } else { 'medicare_pro' }
    $pgUser = $creds['PGUSER']
    $pgPass = $creds['PGPASSWORD']

    if (-not $pgUser -or -not $pgPass) {
        throw 'Backup failed closed: PGUSER and PGPASSWORD are required in backup env file.'
    }
    if ($pgUser -eq 'medicare_app') {
        throw 'Backup failed closed: runtime role medicare_app cannot be used for full database backups.'
    }

    $stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ')
    $baseName = "medicare-pro-$pgDb-$stamp.dump"
    $tempDump = Join-Path $BackupDir "$baseName.tmp"

    $env:PGPASSWORD = $pgPass
    $hadSensitiveEnv = $true

    Write-BackupLog 'INFO' "Starting pg_dump (host=$pgHost port=$pgPort db=$pgDb user=$pgUser)..."
    & pg_dump --format=custom --no-owner --no-privileges -h $pgHost -p $pgPort -U $pgUser -d $pgDb --file="$tempDump"
    if ($LASTEXITCODE -ne 0) {
        throw "pg_dump exited with code $LASTEXITCODE"
    }

    & pg_restore --list "$tempDump" | Out-Null
    if ($LASTEXITCODE -ne 0) {
        throw "pg_restore --list verification failed on dump (exit $LASTEXITCODE)"
    }

    $targetFile = $null
    if (Test-Path $KeyFile) {
        $cryptoScript = Find-BackupCryptoScript
        $encFile = Join-Path $BackupDir "$baseName.enc"
        & node $cryptoScript encrypt --in "$tempDump" --out "$encFile" --key-file "$KeyFile" --db "$pgDb"
        if ($LASTEXITCODE -ne 0) {
            throw "AES-256-GCM encryption failed with exit code $LASTEXITCODE"
        }

        # Verify GCM authentication tag + decryption + pg_restore --list round-trip before deleting temp dump
        $tempDecrypt = Join-Path $BackupDir "$baseName.verify.tmp"
        & node $cryptoScript decrypt --in "$encFile" --out "$tempDecrypt" --key-file "$KeyFile"
        if ($LASTEXITCODE -ne 0) {
            throw "AES-256-GCM authentication/decryption verification failed with exit code $LASTEXITCODE"
        }
        & pg_restore --list "$tempDecrypt" | Out-Null
        if ($LASTEXITCODE -ne 0) {
            throw "Decrypted archive pg_restore --list failed with exit code $LASTEXITCODE"
        }

        Remove-Item -Path $tempDecrypt -Force
        $tempDecrypt = $null
        Remove-Item -Path $tempDump -Force
        $tempDump = $null
        $targetFile = $encFile
    } elseif ($RequireEncryption) {
        throw "Backup failed closed: encryption key file not found ($KeyFile)."
    } else {
        $plainFile = Join-Path $BackupDir $baseName
        Move-Item -Path $tempDump -Destination $plainFile
        $tempDump = $null
        $targetFile = $plainFile
    }

    $hash = (Get-FileHash -Path $targetFile -Algorithm SHA256).Hash.ToLowerInvariant()
    $leaf = Split-Path -Path $targetFile -Leaf
    $shaFile = "$targetFile.sha256"
    Set-Content -Path $shaFile -Value "$hash  $leaf" -Encoding ASCII

    # Safe retention: prune only *.dump.enc (+ .sha256) older than RetentionDays,
    # and NEVER delete if fewer than 2 encrypted backups would remain.
    $cutoff = (Get-Date).AddDays(-$RetentionDays)
    $allEncrypted = @(Get-ChildItem -Path $BackupDir -Filter 'medicare-pro-*.dump.enc' -File | Sort-Object LastWriteTimeUtc -Descending)
    if ($allEncrypted.Count -gt 2) {
        $candidates = @($allEncrypted | Where-Object { $_.LastWriteTimeUtc -lt $cutoff })
        $maxToRemove = $allEncrypted.Count - 2
        $toRemove = @($candidates | Select-Object -First $maxToRemove)
        foreach ($old in $toRemove) {
            Remove-Item -Path $old.FullName -Force -ErrorAction SilentlyContinue
            Remove-Item -Path ($old.FullName + '.sha256') -Force -ErrorAction SilentlyContinue
            Write-BackupLog 'INFO' "Pruned expired backup: $($old.Name)"
        }
    }

    $sizeBytes = (Get-Item $targetFile).Length
    Write-BackupLog 'INFO' "Backup complete: file=$leaf size=$sizeBytes sha256=$hash"
    exit 0
} catch {
    Write-BackupLog 'ERROR' "Backup failed: $($_.Exception.Message)"
    exit 1
} finally {
    if ($hadSensitiveEnv) {
        Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
        Remove-Item Env:\BACKUP_PASSPHRASE -ErrorAction SilentlyContinue
    }
    if ($tempDump -and (Test-Path $tempDump)) {
        Remove-Item -Path $tempDump -Force -ErrorAction SilentlyContinue
    }
    if ($tempDecrypt -and (Test-Path $tempDecrypt)) {
        Remove-Item -Path $tempDecrypt -Force -ErrorAction SilentlyContinue
    }
}
