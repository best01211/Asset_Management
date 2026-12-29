# 백업 파일을 다시 확인하거나, 복구할 때 쓸 수 있게 암호를 푼다.
#
#   확인:       powershell -ExecutionPolicy Bypass -File .\backup\restore.ps1 -File <백업 파일>
#   암호 풀기:  powershell -ExecutionPolicy Bypass -File .\backup\restore.ps1 -File <백업 파일> -OpenTo <새 파일>
#
# 저장된 암호를 쓰지 않고 직접 입력받는다. 적어 둔 암호가 맞는지도 함께 확인하기 위해서다.
param([Parameter(Mandatory)][string]$File, [string]$OpenTo)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'secrets.ps1')

if (-not (Test-Path $File)) { Stop-WithMessage "파일이 없어요: $File" }
$source = (Resolve-Path $File).ProviderPath
$env:ASSET_BACKUP_PASSPHRASE = ConvertTo-PlainText (Read-Host "백업 암호" -AsSecureString)
try {
    if ($OpenTo) { & node $backupScript open $source $OpenTo } else { & node $backupScript check $source }
    exit $LASTEXITCODE
} finally { $env:ASSET_BACKUP_PASSPHRASE = $null }
