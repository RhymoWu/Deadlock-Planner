using System;
using System.IO;
using System.Diagnostics;
using Microsoft.Win32;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

// Build once with Viewport.cs. Never open the game for memory access.
// Local process metadata goes to the parent pipe, never to the match journal.
internal static class WindowsWatch {
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int id);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)]
  static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder path, ref int size);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
  static void Send(object data) { Console.WriteLine(Json.Serialize(data)); }
  static object Value(string key, string name) {
    try { return Registry.GetValue(key, name, null); } catch { return null; }
  }

  static string Image(int id) {
    var handle = OpenProcess(0x1000, false, id); // PROCESS_QUERY_LIMITED_INFORMATION
    if(handle==IntPtr.Zero) return null;
    try {
      int n=32768;
      var buffer=new StringBuilder(n);
      return QueryFullProcessImageName(handle,0,buffer,ref n) ? buffer.ToString() : null;
    } finally { CloseHandle(handle); }
  }

  sealed class Game {
    public int pid;
    public string root;
    public long since;
  }

  static Game Find(string selected) {
    const string suffix=@"\game\bin\win64\deadlock.exe";
    using(var me=Process.GetCurrentProcess()) {
      var processes=Process.GetProcessesByName("deadlock");
      try {
        foreach(var p in processes) {
          try {
            if(p.SessionId!=me.SessionId) continue;
            var exe=Image(p.Id);
            if(String.IsNullOrEmpty(exe)||!exe.EndsWith(suffix,StringComparison.OrdinalIgnoreCase)) continue;
            var root=exe.Substring(0,exe.Length-suffix.Length);
            if(selected!=null&&!String.Equals(selected,root,StringComparison.OrdinalIgnoreCase)) continue;
            if(!Directory.Exists(Path.Combine(root,@"game\citadel"))) continue;
            long since=DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            try { since=new DateTimeOffset(p.StartTime).ToUnixTimeSeconds(); } catch {}
            return new Game {pid=p.Id,root=root,since=since};
          } catch(InvalidOperationException) {} catch(System.ComponentModel.Win32Exception) {}
        }
      } finally { foreach(var p in processes) p.Dispose(); }
    }
    return new Game();
  }

  static int Main(string[] args) {
    Console.OutputEncoding=new UTF8Encoding(false);
    if(args.Length==1 && args[0]=="paths") {
      Send(new {game=Find(null).root,steam=new object[]{
        Value(@"HKEY_CURRENT_USER\Software\Valve\Steam","SteamPath"),
        Value(@"HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Valve\Steam","InstallPath"),
        Value(@"HKEY_LOCAL_MACHINE\SOFTWARE\Valve\Steam","InstallPath")
      }});
      return 0;
    }
    bool focus=args.Length==3&&args[0]=="focus";
    if(!focus&&(args.Length<2||args.Length>3||args[0]!="signals")) return 2;
    int owner=Int32.Parse(args[1]);
    var hud=focus?new IntPtr(Int64.Parse(args[2])):IntPtr.Zero;
    var selected=!focus&&args.Length==3?Path.GetFullPath(args[2]).TrimEnd('\\'):null;
    bool created=true;
    using(var parent=Process.GetProcessById(owner))
    using(var guard=focus?null:new Mutex(false,@"Local\DeadlockPlannerHudWriter",out created)) {
      if(!created) {Send(new {type="warning",code="already_running"});return 1;}
      var t=Stopwatch.StartNew();
      long next=0;
      int pid=-1;
      string prev="";
      PlannerViewport.CursorSample lastCursor=null;
      object account=null;
      while(!parent.HasExited) {
        if(t.ElapsedMilliseconds>=next) {
          var game=Find(selected);
          if(pid!=game.pid) {
            pid=game.pid;
            Send(new {type="client",game=game});
          }
          if(!focus) {
            var user=Value(@"HKEY_CURRENT_USER\Software\Valve\Steam\ActiveProcess","ActiveUser");
            if(!Object.Equals(user,account)) {
              account=user;
              Send(new {type="local",value=user});
            }
          }
          next=t.ElapsedMilliseconds+1200;
          if(!focus) Send(new {type="tick"});
        }
        if(focus) {
          var rect=PlannerViewport.Read(pid,owner,hud);
          if(rect!=prev) {Console.WriteLine(rect);prev=rect;}
          var cursor=PlannerViewport.Cursor;
          if(cursor==null) {
            if(lastCursor!=null)Send(new {type="cursor",visible=false});
            lastCursor=null;
          } else if(lastCursor==null||cursor.x!=lastCursor.x||cursor.y!=lastCursor.y||
                    cursor.width!=lastCursor.width||cursor.height!=lastCursor.height||
                    cursor.at-lastCursor.at>=60) {
            Send(cursor);
            lastCursor=cursor;
          }
        }
        // Detect a newly shown menu promptly. Sample fastest over our HUD.
        int delay=!focus?1200:lastCursor!=null?12:PlannerViewport.CursorVisible?24:prev=="null"?120:50;
        if(parent.WaitForExit(delay)) break;
      }
    }
    return 0;
  }
}
