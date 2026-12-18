<#
.SYNOPSIS
  MediCare Pro — Secure Interactive Backup Role & Key Provisioning
.DESCRIPTION
  1. Generates a cryptographic password for `medicare_backup` and a 32-byte
     encryption key for AES-256-GCM backups (never printed to console or logs).
  2. Writes `E:\MediCare-Secrets\.medicare_backup.env` and `.backup_encryption.key`
     with NTFS inheritance disabled (restricted to current user, SYSTEM, Administrators).
  3. Prompts interactively for the PostgreSQL `postgres` administrator password
     using masked input (Read-Host -AsSecureString), and pipes role creation +
     ALTER ROLE + grants to `psql` via stdin (zero passwords in CLI arguments).
#>
[CmdletBinding()]
param(
    [string]$PgHost = '127.0.0.1',
    [string]$PgPort = '5432',
    [string]$PgDatabase = 'medicare_pro',
    [string]$AdminUser = 'postgres',
    [string]$SecretsDir = 'E:\MediCare-Secrets',
    [string]$OwnerPrincipal = 'NAMANKUMAR\naman',
    [switch]$NonInteractiveTest
)

$ErrorActionPreference = 'Stop'

function Set-RestrictedAcl {
    param([string]$TargetPath, [bool]$IsDir)
    if ($IsDir) {
        & icacls $TargetPath /inheritance:r /grant:r "${OwnerPrincipal}:(OI)(CI)F" "NT AUTHORITY\SYSTEM:(OI)(CI)F" "BUILTIN\Administrators:(OI)(CI)F" | Out-Null
    } else {
        & icacls $TargetPath /inheritance:r /grant:r "${OwnerPrincipal}:F" "NT AUTHORITY\SYSTEM:F" "BUILTIN\Administrators:F" | Out-Null
    }
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to apply restricted ACL on $TargetPath (exit $LASTEXITCODE)"
    }
}

$envFile = Join-Path $SecretsDir '.medicare_backup.env'
$keyFile = Join-Path $SecretsDir '.backup_encryption.key'
$roleSqlPath = Join-Path (Split-Path -Parent $PSCommandPath) 'provision-backup-role.sql'

if (-not (Test-Path $roleSqlPath)) {
    throw "Role provisioning SQL not found: $roleSqlPath"
}

if (-not (Test-Path $SecretsDir)) {
    New-Item -ItemType Directory -Path $SecretsDir -Force | Out-Null
}
Set-RestrictedAcl -TargetPath $SecretsDir -IsDir $true

$b1 = New-Object byte[] 24
$b2 = New-Object byte[] 32
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($b1)
$rng.GetBytes($b2)
$backupPw = [Convert]::ToBase64String($b1)
$encKey = [Convert]::ToBase64String($b2)
[Array]::Clear($b1, 0, $b1.Length)
[Array]::Clear($b2, 0, $b2.Length)

$hadPgPassword = Test-Path Env:\PGPASSWORD
$origPgPassword = if ($hadPgPassword) { $env:PGPASSWORD } else { $null }

try {
    if (-not $NonInteractiveTest) {
        $secAdminPw = Read-Host -Prompt "Enter PostgreSQL 'postgres' administrator password" -AsSecureString
        $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secAdminPw)
        try {
            $env:PGPASSWORD = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
        } finally {
            [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
        }
    }

    $roleSql = Get-Content -Path $roleSqlPath -Raw -Encoding UTF8
    $escapedPw = $backupPw.Replace("'", "''")
    $fullSql = $roleSql + "`nALTER ROLE medicare_backup WITH PASSWORD '$escapedPw';`n"

    # Pipe SQL via stdin so NO password appears on psql command-line arguments
    $fullSql | & psql -h $PgHost -p $PgPort -U $AdminUser -d $PgDatabase -v ON_ERROR_STOP=1 -q | Out-Null
    if ($LASTEXITCODE -ne 0) {
        throw "psql provisioning failed with exit code $LASTEXITCODE"
    }

    @"
PGHOST=$PgHost
PGPORT=$PgPort
PGDATABASE=$PgDatabase
PGUSER=medicare_backup
PGPASSWORD=$backupPw
"@ | Set-Content -Path $envFile -Encoding UTF8
    Set-RestrictedAcl -TargetPath $envFile -IsDir $false

    Set-Content -Path $keyFile -Value $encKey -NoNewline -Encoding UTF8
    Set-RestrictedAcl -TargetPath $keyFile -IsDir $false

    Write-Output "PROVISIONING_OK=True"
    Write-Output "ENV_FILE_EXISTS=$(Test-Path $envFile)"
    Write-Output "KEY_FILE_EXISTS=$(Test-Path $keyFile)"
} finally {
    $backupPw = $null
    $encKey = $null
    $fullSql = $null
    $escapedPw = $null
    if ($hadPgPassword) {
        $env:PGPASSWORD = $origPgPassword
    } else {
        Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
    }
}
