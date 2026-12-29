$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'match-signals.ps1')
function Emit-Signal($row){$script:events+=($row.type+':'+$row.id)}
function Assert-Events($expected){
    if(($script:events -join ',') -ne $expected){throw "expected $expected got $script:events"}
    $script:events=@()
}
$script:events=@()
$now=[datetimeoffset]::Now
$since=$now.ToUnixTimeSeconds()-60
$stamp=$now.ToString('MM/dd HH:mm:ss',[Globalization.CultureInfo]::InvariantCulture)
$ticket="$stamp [SteamNetSockets] Received Steam datagram ticket for server steamid:0 vport -1. match_id=123456789"
$transition="$stamp [Client] Disconnecting from server: NETWORK_DISCONNECT_LOOPDEACTIVATE"
$connect="$stamp [Client] CL:  Connected to 'server'"
$leave="$stamp [Client] Disconnected from server: NETWORK_DISCONNECT_REMOTE_TIMEOUT"
$hideout="$stamp [SteamNetSockets] Received Steam datagram ticket for server steamid:0 vport -1. hideout_lobby=199999999"
$w=New-MatchWatch
Update-MatchWatch $w @($hideout,$transition,$connect) 0 $since 6948
Assert-Events ''
Update-MatchWatch $w @($ticket) 0 $since 6948
Assert-Events 'window:,ticket:123456789'
Update-MatchWatch $w @($transition,$connect,$ticket) ($since+50) $since 6948
Assert-Events ''
Update-MatchWatch $w @($leave) 0 $since 6948
Assert-Events 'end:'
$w=New-MatchWatch
Update-MatchWatch $w @($ticket,$transition,$connect,$leave) 0 $since 6948
Assert-Events ''
Update-MatchWatch $w @($ticket,$connect,$transition,$hideout) 0 $since 6948
Assert-Events ''
Update-MatchWatch $w @($ticket) 0 ($since+61) 6948
Assert-Events ''
Update-MatchWatch $w @($ticket,$leave,$ticket.Replace('123456789','123456780'),$transition,$connect) 0 $since 6948
Assert-Events 'window:,ticket:123456780'
Update-MatchWatch $w @($transition) 0 $since 6948
Assert-Events 'end:'
Update-MatchWatch $w @() ($since+55) $since 6948
Assert-Events 'window:'
Update-MatchWatch $w @() 0 $since 6948
Assert-Events 'end:'
Update-MatchWatch $w @() ($since+58) $since 6948
Update-MatchWatch $w @($ticket,$transition,$connect) ($since+58) $since 6948
Assert-Events 'window:,ticket:123456789'
$w=New-MatchWatch
Update-MatchWatch $w @("$stamp [Client] Chat match_id=123456789") 0 $since 999999
Assert-Events ''
Update-MatchWatch $w @("$stamp [SteamNetworkingSockets]  Received Steam datagram ticket for game  matchId : 123456789") 0 $since 999999
Assert-Events 'window:,ticket:123456789'
Write-Output 'PASS ticket without marker, late startup, stale logs, map change, duplicate, marker fallback'
