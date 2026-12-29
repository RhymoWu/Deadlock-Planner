#requires -Version 5.1
param([string]$SteamPath,[string]$GamePath)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
function Emit-Signal($record){[Console]::WriteLine(($record|ConvertTo-Json -Depth 6 -Compress))}
. (Join-Path $PSScriptRoot 'match-signals.ps1')
$created=$false
$guard=[Threading.Mutex]::new($false,'Local\DeadlockPlannerHudWriter',[ref]$created)
if(!$created){
    $guard.Dispose()
    Emit-Signal @{type='warning';code='already_running'}
    exit 1
}
$expected=if($GamePath){Join-Path $GamePath 'game\bin\win64\deadlock.exe'}
$offset=0
$tail=''
$running=$false
$watch=New-MatchWatch
$gamePid=0
$since=0
$seq=0
$lastAccount=$null
$version=0
try{
    while($true){
        if($env:PLANNER_WATCH_PID -and !(Get-Process -Id ([int]$env:PLANNER_WATCH_PID) -ErrorAction SilentlyContinue)){break}
        $cycle=[Diagnostics.Stopwatch]::StartNew()
        $proc=Get-Process -Name deadlock -ErrorAction SilentlyContinue|Where-Object {if($expected){$_.Path -eq $expected}else{$_.Path -like '*\game\bin\win64\deadlock.exe'}}|Select-Object -First 1
        if($gamePid -ne [int]$proc.Id -or !$seq){
            if($watch.start){Emit-Signal @{type='end';start=$watch.start}}
            $watch=New-MatchWatch
            $gamePid=[int]$proc.Id
            $offset=0;$tail=''
            $running=[bool]$proc
            if(!$running){Emit-Signal @{type='game';running=$false;version=0}}
            else{
            $since=([datetimeoffset]$proc.StartTime).ToUnixTimeSeconds()
            $root=$proc.Path.Substring(0,$proc.Path.Length-'bin\win64\deadlock.exe'.Length)+'citadel'
            $log=Join-Path $root 'console.log'
            $reconnect=Join-Path $root 'reconnect.dat'
            $version=0
            $info=Get-Content -LiteralPath (Join-Path $root 'steam.inf') -ErrorAction SilentlyContinue
            if(($info -join ' ') -match 'ClientVersion=(\d+)'){$version=[int]$Matches[1]}
            Emit-Signal @{type='game';running=$running;version=$version}
            }
        }
        $account=(Get-ItemProperty -LiteralPath 'HKCU:\Software\Valve\Steam\ActiveProcess' -Name ActiveUser -ErrorAction SilentlyContinue).ActiveUser
        if($lastAccount -ne $account){
            # Private pipe only. Parent never logs or transmits the account.
            $lastAccount=$account
            Emit-Signal @{type='local';value=$account}
        }
        $marker=if($running){Get-Item -LiteralPath $reconnect -ErrorAction SilentlyContinue}
        $at=if($marker){([datetimeoffset]$marker.LastWriteTimeUtc).ToUnixTimeSeconds()}else{0}
        $batch=@()
        if($running -and (Test-Path -LiteralPath $log)){
            try {
                $f=[IO.File]::Open($log,'Open','Read','ReadWrite, Delete')
                try{
                    if($f.Length -lt $offset){$offset=0;$tail=''}
                    if($f.Length -gt $offset){
                        $f.Position=[Math]::Max([long]$offset,($f.Length-8MB))
                        if($f.Position -ne $offset){$tail=''}
                        $reader=[IO.StreamReader]::new($f)
                        $part=$tail+$reader.ReadToEnd()
                        $offset=$f.Position
                        $reader.Dispose()
                        $lines=$part -split "\n"
                        $tail=$lines[-1]
                        if($tail.Length -gt 4096){$tail=''}
                        if($lines.Count -gt 1){$batch=$lines[0..($lines.Count-2)]}
                    }
                }finally{$f.Dispose()}
            }catch [IO.IOException]{}
        }
        if($running){Update-MatchWatch $watch $batch $at $since $version}
        $seq++
        Start-Sleep -Milliseconds ([Math]::Max(100,(1200-$cycle.ElapsedMilliseconds)))
    }
}finally{
    if($guard){$guard.Dispose()}
}
