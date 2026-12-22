param([switch]$DashboardOnly)

$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Windows only' }
$root = Split-Path $PSScriptRoot -Parent
$previousKey = $env:MEKO_BRIDGE_SSH_KEY
$sshKey = if ($previousKey) { $previousKey } else { (Join-Path $env:USERPROFILE '.ssh/pool-id-146-management-key') }
$composeArgs = @('-p', 'mekodatactf-pool146', '-f', 'platform/ForcAD-demo/docker-compose.yml', '-f', 'windows/compose.windows.yml')

Push-Location $root
try {
    if ($DashboardOnly) {
        $env:MEKO_BRIDGE_SSH_KEY = (Resolve-Path -LiteralPath '.\platform\ForcAD-demo\docker_config\bridge\no-ssh-key').Path
        docker compose @composeArgs up -d --build postgres redis rabbitmq nginx
        if ($LASTEXITCODE -ne 0) { throw 'Dashboard startup failed' }
    } else {
        if (!(Test-Path -LiteralPath $sshKey -PathType Leaf)) {
            throw "Pool 146 management key missing: $sshKey. Use -DashboardOnly to open the local dashboard."
        }
        $env:MEKO_BRIDGE_SSH_KEY = (Resolve-Path -LiteralPath $sshKey).Path
        docker compose @composeArgs up -d --build
        if ($LASTEXITCODE -ne 0) { throw 'Docker startup failed' }
        $databaseReady = $false
        for ($attempt = 0; $attempt -lt 30; $attempt++) {
            docker compose @composeArgs exec -T postgres sh -c 'pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"' *> $null
            if ($LASTEXITCODE -eq 0) { $databaseReady = $true; break }
            Start-Sleep -Seconds 2
        }
        if (!$databaseReady) { throw 'PostgreSQL did not become ready within 60 seconds' }
        docker compose @composeArgs exec -T ticker python /app/scripts/setup_round1.py
        if ($LASTEXITCODE -ne 0) { throw 'Schema initialization failed' }
    }
} finally {
    $env:MEKO_BRIDGE_SSH_KEY = $previousKey
    Pop-Location
}

if (!(Get-NetTCPConnection -LocalPort 18090 -State Listen -ErrorAction SilentlyContinue)) {
    $previousBind = $env:MEKO_BRIDGE_BIND
    try {
        $env:MEKO_BRIDGE_BIND = '127.0.0.1'
        Start-Process -FilePath (Get-Command python.exe).Source -ArgumentList '-I','bridge.windows.py' -WorkingDirectory $PSScriptRoot -WindowStyle Hidden
    } finally {
        $env:MEKO_BRIDGE_BIND = $previousBind
    }
}

