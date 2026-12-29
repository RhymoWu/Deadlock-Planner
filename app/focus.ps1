#requires -Version 5.1
param([int]$ParentId,[long]$HudHandle)
$ErrorActionPreference='Stop'
Add-Type -Path (Join-Path $PSScriptRoot 'Viewport.cs')
$hud=[IntPtr]::new($HudHandle)
$last=''
$next=[datetime]::MinValue
$gameId=0
while($true){
 if([datetime]::UtcNow -gt $next){
    if(!(Get-Process -Id $ParentId -ErrorAction SilentlyContinue)){ break }
    $gameId=[int](Get-Process -Name deadlock -ErrorAction SilentlyContinue | Where-Object Path -eq 'R:\Steam\steamapps\common\Deadlock\game\bin\win64\deadlock.exe' | Select-Object -First 1 -ExpandProperty Id)
    $next=[datetime]::UtcNow.AddSeconds(2)
 }
 $now=[PlannerViewport]::Read($gameId,$ParentId,$hud)
 if($now -ne $last){[Console]::WriteLine($now);$last=$now}
 Start-Sleep -Milliseconds 120
}
