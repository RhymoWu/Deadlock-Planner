using System;
using System.Runtime.InteropServices;

// Coordinates arrive at Electron in physical pixels. Only the Planner-owned
// overlay is ever moved in Z order. Window activation stays with the game.
public static class PlannerViewport {
  [StructLayout(LayoutKind.Sequential)] struct Rect { public int x,y,r,b; }
  [StructLayout(LayoutKind.Sequential)] struct Pt { public int x,y; }
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h,out Rect r);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h,ref Pt pt);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h,uint cmd);
  [DllImport("user32.dll",EntryPoint="GetWindowLongW")] static extern int GetWindowLong(IntPtr h,int index);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int w,int height,uint flags);
  const uint SWP_NOSIZE=1, SWP_NOMOVE=2, SWP_NOACTIVATE=16, SWP_NOOWNERZORDER=512, SWP_ASYNCWINDOWPOS=16384;
  const int GWL_EXSTYLE=-20, WS_EX_TOPMOST=8;
  const uint GW_HWNDPREV=3;
  static readonly IntPtr HWND_TOPMOST=new IntPtr(-1);
  static IntPtr lastGame;
  static string lastBounds;
  static bool wasVisible;

  static bool OwnedBy(IntPtr h,int pid) {
    uint owner;
    return pid>0 && h!=IntPtr.Zero && GetWindowThreadProcessId(h,out owner)!=0 && owner==pid;
  }
  static bool Topmost(IntPtr h) {
    return (GetWindowLong(h,GWL_EXSTYLE)&WS_EX_TOPMOST)!=0;
  }
  static bool Above(IntPtr game, IntPtr hud) {
    // Only needed when the foreground game has also joined the topmost band.
    if(!Topmost(game))return true;
    IntPtr w=game;
    for(int i=0;i<128;i++){
      w=GetWindow(w,GW_HWNDPREV);
      if(w==hud)return true;
      if(w==IntPtr.Zero||w==game)return false;
    }
    return false;
  }
  static string Inactive(){
    lastGame=IntPtr.Zero; wasVisible=false; return "null";
  }
  public static string Read(int gamePid,int plannerPid,IntPtr hud) {
    var game=GetForegroundWindow();
    if(!OwnedBy(game,gamePid)||game==hud||IsIconic(game)||!IsWindowVisible(game))return Inactive();
    var old=SetThreadDpiAwarenessContext(new IntPtr(-4));
    try{
      Rect r; Pt p=new Pt();
      if(!GetClientRect(game,out r)||!ClientToScreen(game,ref p)||r.r<640||r.b<360)return Inactive();
      var bounds="["+p.x+","+p.y+","+r.r+","+r.b+"]";
      bool visible=OwnedBy(hud,plannerPid)&&IsWindowVisible(hud)&&!IsIconic(hud);
      if(visible && (!wasVisible||game!=lastGame||bounds!=lastBounds||!Topmost(hud)||!Above(game,hud))){
        if(GetForegroundWindow()!=game)return Inactive();
        SetWindowPos(hud,HWND_TOPMOST,0,0,0,0,
          SWP_NOSIZE|SWP_NOMOVE|SWP_NOACTIVATE|SWP_NOOWNERZORDER|SWP_ASYNCWINDOWPOS);
      }
      lastGame=game;lastBounds=bounds;wasVisible=visible;
      return bounds;
    }finally{if(old!=IntPtr.Zero)SetThreadDpiAwarenessContext(old);}
  }
}
