#requires -Version 5.1
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
$source=Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '..\app\Viewport.cs')
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class PlannerProbe {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetActiveWindow();
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h,uint cmd);
  [DllImport("user32.dll",EntryPoint="GetWindowLongW")] static extern int GetWindowLong(IntPtr h,int index);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int w,int height,uint flags);
  public static bool Topmost(IntPtr h) {return (GetWindowLong(h,-20)&8)!=0;}
  public static void Bury(IntPtr h) {SetWindowPos(h,new IntPtr(-2),0,0,0,0,19);}
  public static void Raise(IntPtr h) {SetWindowPos(h,new IntPtr(-1),0,0,0,0,19);}
  public static bool Above(IntPtr hud,IntPtr game){
    IntPtr h=game;
    for(int i=0;i<128;i++){
      h=GetWindow(h,3);
      if(h==hud)return true;
      if(h==IntPtr.Zero)return false;
    }
    return false;
  }
}
'@
$game=New-Object System.Windows.Forms.Form
$panel=New-Object System.Windows.Forms.Form
function Invoke-TestCycle {
  [System.Windows.Forms.Application]::DoEvents()
  Start-Sleep -Milliseconds 70
  [System.Windows.Forms.Application]::DoEvents()
}
function Assert-TopLayer {
  $rect=[PlannerViewport]::Read($PID,$PID,$panel.Handle)
  Invoke-TestCycle
  if([PlannerProbe]::GetForegroundWindow() -ne $original -or [PlannerProbe]::GetActiveWindow() -eq $panel.Handle){throw 'Unexpected focus change'}
  if(![PlannerProbe]::Topmost($panel.Handle) -or ![PlannerProbe]::Above($panel.Handle,$game.Handle)){throw 'HUD not above fullscreen window'}
  Write-Output "PASS placement $rect without focus theft"
}
try {
  $game.Text='Planner fullscreen QA'
  $panel.Text='HUD'
  foreach($w in @($panel,$game)){
    $w.FormBorderStyle='None'
    $w.StartPosition='Manual'
    $w.ShowInTaskbar=$false
    $w.Opacity=0.05
    $w.TopMost=$true
  }
  $game.Bounds=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $panel.SetBounds(20,40,306,179)
  $panel.Show()
  $game.Show()
  $game.Activate()
  Invoke-TestCycle
  $original=[PlannerProbe]::GetForegroundWindow()
  if($original -ne $game.Handle){
    Write-Output 'System foreground unavailable. Simulating foreground HWND only.'
    $source=$source.Replace('[DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();',
      "static IntPtr GetForegroundWindow(){return new IntPtr($($game.Handle.ToInt64()));}")
  }
  Add-Type -TypeDefinition $source
  if([PlannerProbe]::Above($panel.Handle,$game.Handle)){throw 'Expected simulated game above HUD before repair'}
  Assert-TopLayer
  [PlannerProbe]::Raise($game.Handle)
  Invoke-TestCycle
  if([PlannerProbe]::Above($panel.Handle,$game.Handle)){throw 'Expected game to cover still-topmost HUD'}
  Assert-TopLayer
  [PlannerProbe]::Bury($panel.Handle)
  Invoke-TestCycle
  if([PlannerProbe]::Topmost($panel.Handle)){throw 'Could not reset topmost for test'}
  [void][PlannerViewport]::Read($PID,0,$panel.Handle)
  if([PlannerProbe]::Topmost($panel.Handle)){throw 'Changed unowned window'}
  Assert-TopLayer
  $game.SetBounds(50,60,900,600)
  Invoke-TestCycle
  Assert-TopLayer
  $panel.Hide()
  Invoke-TestCycle
  [void][PlannerViewport]::Read($PID,$PID,$panel.Handle)
  if($panel.Visible){throw 'Hidden HUD was shown'}
  if([PlannerViewport]::Read(0,$PID,$panel.Handle) -ne 'null'){throw 'Inactive game not ignored'}
  Write-Output 'PASS ownership, hidden and inactive'
}finally{
  $panel.Dispose()
  $game.Dispose()
}
