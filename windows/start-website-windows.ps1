$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Windows only' }
if (Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue) {
    throw 'Port 3000 is already in use'
}
$node = (Get-Command node.exe).Source
Start-Process -FilePath $node -ArgumentList '-r','./website.windows.cjs','../platform/MekoDataCTF_Website/app.js' -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $PSScriptRoot 'website.log') -RedirectStandardError (Join-Path $PSScriptRoot 'website.error.log')
