param([switch]$SkipVmServices)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$problems = [System.Collections.Generic.List[string]]::new()
$vmResults = @()
Push-Location $root
try {
    $names = @(& docker ps --format '{{.Names}}' | Where-Object { $_ -match '^(mekodatactf[-_]|forcad-demo-)' })
    if ($LASTEXITCODE -ne 0) { throw 'Cannot inspect Docker; no containers have been stopped.' }
    if ($names -contains 'mekodatactf-pool146-ticker-1') {
        $pauseCode = 'from lib.storage import round_control,competition; enabled=round_control.get_enabled(); round_control.set_enabled(False) if enabled else None; print(competition.state()["phase"])'
        $phase = & docker exec mekodatactf-pool146-ticker-1 python -c $pauseCode
        if ($LASTEXITCODE -ne 0) { throw 'Cannot pause competition; refusing to stop lab services during an active tick.' }
        $quiet = $false
        for ($attempt = 0; $attempt -lt 90; $attempt++) {
            $phase = (& docker exec mekodatactf-pool146-ticker-1 python -c 'from lib.storage import competition; print(competition.state()["phase"])' | Out-String).Trim()
            if ($LASTEXITCODE -ne 0) { throw 'Cannot confirm competition state.' }
            if ($phase -in @('paused','finished','ready','archived')) { $quiet = $true; break }
            Start-Sleep -Seconds 1
        }
        if (!$quiet) { throw 'Checker has not drained; shutdown stopped before touching VM services.' }
        Write-Output "Competition quiet: $phase"
    }
    function Stop-LabPortProcess([int]$Port, [string]$ExpectedCommand) {
        $listeners = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
        foreach ($owner in @($listeners.OwningProcess | Sort-Object -Unique)) {
            if (!$owner) { continue }
            $info = Get-CimInstance Win32_Process -Filter "ProcessId=$owner"
            if (!$info -or $info.CommandLine -notmatch $ExpectedCommand) {
                $problems.Add("Port $Port belongs to an unrecognized process; left running."); continue
            }
            Stop-Process -Id $owner -Force
            Write-Output "Stopped lab listener on port $Port"
        }
    }
    Stop-LabPortProcess 3000 '(MekoDataCTF_Website[/\\]app\.js|website\.windows\.cjs)'
    Stop-LabPortProcess 18090 '(bridge\.windows\.py|host_bridge\.py)'
    & python khoi-dong/meko.py gateway stop
    if ($LASTEXITCODE -ne 0) { $problems.Add('Gateway stop command failed.') }
    & python khoi-dong/meko.py collector stop
    if ($LASTEXITCODE -ne 0) { $problems.Add('Host collector stop command failed.') }
    if (!$SkipVmServices) {
        foreach ($teamHost in @('team1','team2','team3')) {
            $code = "import json,subprocess`nunits=['meko-checker-apache.service','meko-boutique-checker.service','meko-boutique.service','apache2.service','meko-crypto@curveball.service','meko-crypto@padding_oracle.service','meko-crypto@ecdsa_nonce.service','meko-code-history.service']`nsubprocess.run(['systemctl','stop',*units],check=True,timeout=45)`nrows={}`nfor unit in units:`n p=subprocess.run(['systemctl','is-active',unit],capture_output=True,text=True)`n rows[unit]=p.stdout.strip()`nassert all(state in ('inactive','failed','unknown') for state in rows.values()),rows`nprint(json.dumps(rows))"
            try {
                $result = $code | & ssh -F windows/ops/pool146/management-config -o ConnectTimeout=8 -o ServerAliveInterval=5 -o ServerAliveCountMax=2 $teamHost 'sudo -n /usr/bin/python3 -'
                if ($LASTEXITCODE -ne 0) { throw "SSH/systemctl failed for $teamHost" }
                $vmResults += @{ team=$teamHost; services=($result | ConvertFrom-Json) }
                Write-Output "Stopped Web, Apache and Crypto on $teamHost"
            } catch { $problems.Add($_.Exception.Message) }
        }
        try {
            $code = "import subprocess,json`nu='meko-recovery-mirror.service'`nsubprocess.run(['systemctl','stop',u],check=True,timeout=30)`nr=subprocess.run(['systemctl','is-active',u],capture_output=True,text=True)`nassert r.stdout.strip() in ('inactive','failed','unknown')`nprint(json.dumps({u:r.stdout.strip()}))"
            $result = $code | & ssh -F windows/ops/pool146/management-config -o ConnectTimeout=8 -o ServerAliveInterval=5 -o ServerAliveCountMax=2 checker 'sudo -n /usr/bin/python3 -'
            if ($LASTEXITCODE -ne 0) { throw 'Cannot stop recovery mirror on checker' }
            $vmResults += @{ team='checker'; services=($result | ConvertFrom-Json) }
            Write-Output 'Stopped recovery mirror on checker'
        } catch { $problems.Add($_.Exception.Message) }
    }
    $names = @(& docker ps --format '{{.Names}}' | Where-Object { $_ -match '^(mekodatactf[-_]|forcad-demo-)' })
    $storage = @($names | Where-Object { $_ -match '-(postgres|redis|rabbitmq)-\d+$' })
    $workers = @($names | Where-Object { $_ -notin $storage })
    if ($workers.Count) {
        $null = & docker stop --time 30 @workers
        if ($LASTEXITCODE -ne 0) { $problems.Add('Some application containers could not stop.') }
        Write-Output "Stopped application containers: $($workers.Count)"
    }
    if ($storage.Count) {
        $null = & docker stop --time 30 @storage
        if ($LASTEXITCODE -ne 0) { $problems.Add('Some storage containers could not stop.') }
        Write-Output "Stopped storage containers: $($storage.Count)"
    }
    $remaining = @(& docker ps --format '{{.Names}}' | Where-Object { $_ -match '^(mekodatactf[-_]|forcad-demo-)' })
    $ports = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -in @(3000,18080,18090) -or ($_.LocalPort -ge 20001 -and $_.LocalPort -le 20012) } | Select-Object LocalAddress,LocalPort,OwningProcess)
    if ($remaining.Count) { $problems.Add('Some lab containers remain running.') }
    if ($ports.Count) { $problems.Add('Some lab ports remain open; inspect shutdown-last.json.') }
    @{ stopped_at=(Get-Date).ToString('o'); vm_services=$vmResults; skipped_vm_services=[bool]$SkipVmServices; remaining_containers=$remaining; remaining_ports=$ports; problems=@($problems) } | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'shutdown-last.json') -Encoding utf8
    if ($problems.Count) { throw ($problems -join ' | ') }
    Write-Output 'MekoDataCTF stopped. Data and VM configuration preserved.'
} finally { Pop-Location }
