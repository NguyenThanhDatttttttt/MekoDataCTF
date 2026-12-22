$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Windows only' }
if (Get-NetTCPConnection -LocalPort 18090 -State Listen -ErrorAction SilentlyContinue) {
    Write-Output 'Host bridge port 18090 is already listening.'
    return
}
$previousBind = $env:MEKO_BRIDGE_BIND
try {
    $env:MEKO_BRIDGE_BIND = '127.0.0.1'
    Start-Process -FilePath (Get-Command python.exe).Source -ArgumentList '-I','bridge.windows.py' -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $PSScriptRoot 'bridge.stdout.log') -RedirectStandardError (Join-Path $PSScriptRoot 'bridge.stderr.log')
} finally {
    $env:MEKO_BRIDGE_BIND = $previousBind
}
for ($attempt = 0; $attempt -lt 20; $attempt++) {
    if (Get-NetTCPConnection -LocalPort 18090 -State Listen -ErrorAction SilentlyContinue) {
        Write-Output 'Host bridge is listening on 127.0.0.1:18090.'
        return
    }
    Start-Sleep -Milliseconds 500
}
throw 'Host bridge did not start. Check windows/bridge.stderr.log.'
