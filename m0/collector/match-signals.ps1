# A reconnect marker is optional. Reduce a whole log batch before emitting
# anything so a late start cannot subscribe to each finished match in turn.
function New-MatchWatch {
    return @{ start=0; id=''; marker=0; connected=$false; ticketAt=0 }
}
function Update-MatchWatch($watch,[string[]]$lines,[long]$marker,[long]$since,[int]$version){
    $before=$watch.start
    $oldId=$watch.id
    $now=[datetimeoffset]::Now
    $floor=[Math]::Max($since,($now.ToUnixTimeSeconds()-7200))
    $id=$watch.id
    $at=$watch.ticketAt
    foreach($line in $lines){
        if($line -notmatch '^\d\d/\d\d \d\d:\d\d:\d\d (?:\[SteamNet(?:working)?Sockets\]\s+Received\s+Steam\s+datagram\s+ticket|\[Client\] (?:Disconnect(?:ed|ing) from server:|CL:\s+Connected to )|Loading map "dl_hideout")'){continue}
        $stamp=[datetime]::MinValue
        if(![datetime]::TryParseExact("$($now.Year)/"+$line.Substring(0,14),'yyyy/MM/dd HH:mm:ss',[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::AssumeLocal,[ref]$stamp)){continue}
        if($stamp -gt $now.LocalDateTime.AddDays(1)){$stamp=$stamp.AddYears(-1)}
        $time=([datetimeoffset]$stamp).ToUnixTimeSeconds()
        if($time -lt $floor -or $time -gt $now.ToUnixTimeSeconds()+2 -or $time -lt $at){continue}
        if($line -match '\[SteamNet(?:working)?Sockets\]\s+Received\s+Steam\s+datagram\s+ticket\b.*?\bmatch_?id\s*[:=]\s*([1-9]\d{6,10})\b'){
            if($id -ne $Matches[1]){$watch.connected=$false}
            $id=$Matches[1];$at=$time
        }elseif($line -match 'CL:\s+Connected to '){
            if($id){$watch.connected=$true}
        }elseif($line -match 'hideout_lobby=|Loading map "dl_hideout"|Disconnect(?:ed|ing) from server:'){
            # Switching from the hideout to a match disconnects the OLD map
            # immediately after the new ticket, before the remote connect.
            if($line -match 'NETWORK_DISCONNECT_LOOPDEACTIVATE' -and !$watch.connected -and $time-$at -le 15){continue}
            $id='';$at=0;$watch.connected=$false
        }
    }
    if($marker -lt $floor){$marker=0}
    $newMarker=$marker -and $marker -ne $watch.marker
    $markerGone=$watch.marker -and !$marker
    $watch.marker=$marker
    if($before -and (($oldId -and $oldId -ne $id) -or (!$oldId -and ($markerGone -or $newMarker)))){
        Emit-Signal @{type='end';start=$before}
        $watch.start=0
    }
    if(!$watch.start -and ($id -or $newMarker)){
        $watch.start=if($id){$at}else{$marker}
        Emit-Signal @{type='window';start=$watch.start;version=$version}
    }
    if($id -and ($oldId -ne $id -or !$before)){
        Emit-Signal @{type='ticket';id=$id;version=$version}
    }
    $watch.id=$id;$watch.ticketAt=$at
}
