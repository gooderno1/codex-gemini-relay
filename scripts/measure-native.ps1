param(
  [int]$Seconds=160,
  [uint32]$DesktopServer=0,
  [string]$Output="local_dev_work/relay-memory.csv",
  [string]$Links="local_dev_work/native-links.json"
)
$ErrorActionPreference='Stop'
$cs=@'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;
using System.IO;
using System.Globalization;
public class SnapRelay {
  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct Row{
    public uint size,usage,id; public UIntPtr heap; public uint mod,threads,parent; public int pri; public uint flags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string exe;
  }
  [StructLayout(LayoutKind.Sequential)] struct Mem {public uint cb,faults;public ulong peak,ws,pp,p,np,n,pf,mpf,priv,pws,shared;}
  [DllImport("kernel32.dll")] static extern bool K32GetProcessMemoryInfo(IntPtr h,out Mem data,uint n);
  [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint a,uint b);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool Process32First(IntPtr a,ref Row b);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool Process32Next(IntPtr a,ref Row b);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint a,bool b,uint c);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr a);
  static double Read(uint id){
    var h=OpenProcess(0x1000,false,id);if(h==IntPtr.Zero)return 0;
    try{Mem x; if(K32GetProcessMemoryInfo(h,out x,(uint)Marshal.SizeOf(typeof(Mem))))return x.pws/1048576.0; return 0;}finally{CloseHandle(h);}
  }
  public static void Measure(string file,int seconds,uint tray,uint gui,uint reader,uint[] endpoints,uint host,string binary){
    var sw=System.Diagnostics.Stopwatch.StartNew();
    using(var log=new StreamWriter(file,false)){
      log.AutoFlush=true;log.WriteLine("time,sec,tray,card,reader,mcp,resident,agy,codex,node,dotnet,other,total,links,core");
      while(sw.Elapsed.TotalSeconds<=seconds){
        double t=0,c=0,s=0,m=0,ag=0,cx=0,js=0,net=0,extra=0;int live=0;
        var list=new List<Row>();var snap=CreateToolhelp32Snapshot(2,0);
        Row row=new Row();row.size=(uint)Marshal.SizeOf(typeof(Row));
        try{if(Process32First(snap,ref row)){do{list.Add(row);}while(Process32Next(snap,ref row));}}finally{CloseHandle(snap);}
        var links=new HashSet<uint>(endpoints);
        if(host!=0)foreach(var r in list)if(r.parent==host&&r.exe==binary)links.Add(r.id);
        var ids=new HashSet<uint>(links){tray,gui,reader};
        for(int i=0;i<8;i++)foreach(var r in list) if(ids.Contains(r.parent))ids.Add(r.id);
        foreach(var r in list)if(ids.Contains(r.id)){
          var mem=Read(r.id);var name=r.exe.ToLowerInvariant();
          if(r.id==tray)t=mem;
          else if(r.id==gui)c=mem;
          else if(r.id==reader)s=mem;
          else if(links.Contains(r.id)){m+=mem;live++;}
          else if(links.Contains(r.parent)&&name=="conhost.exe")m+=mem;
          else if(name=="agy.exe")ag+=mem;
          else if(name=="codex.exe")cx+=mem;
          else if(name=="node.exe")js+=mem;
          else if(name.StartsWith("quotacard-"))net+=mem;
          else extra+=mem;
        }
        if(t*c*s==0 || live!=links.Count || live==0)throw new Exception("Process disappeared, discard incomplete measurement");
        var resident=t+c+s+m;
        log.WriteLine(String.Format(CultureInfo.InvariantCulture,"{0:HH:mm:ss.fff},{1:F3},{2:F3},{3:F3},{4:F3},{5:F3},{6:F3},{7:F3},{8:F3},{9:F3},{10:F3},{11:F3},{12:F3},{13},{14:F3}",DateTime.Now,sw.Elapsed.TotalSeconds,t,c,s,m,resident,ag,cx,js,net,extra,resident+ag+cx+js+net+extra,live,t+c+s));
        Thread.Sleep(90);
      }
    }
  }
}
'@
Add-Type -TypeDefinition $cs
$state=node --no-warnings plugins/agy/overlay/overlay.mjs status | ConvertFrom-Json
if(!$state.cardPid -or !$state.trayPid){throw 'Start the native card first'}
$all=Get-CimInstance Win32_Process -Filter "Name like 'Relay-%'"
$reader=$all|Where-Object {$_.ParentProcessId -eq $state.cardPid -and $_.CommandLine -match '--reader'}
$binary=($all|Where-Object ProcessId -eq $state.trayPid).Name
if ($DesktopServer) {
  if(@($all|Where-Object {$_.ParentProcessId -eq $DesktopServer -and $_.Name -eq $binary -and $_.CommandLine -match '--mcp'}).Count -eq 0) {throw 'No active desktop connections'}
  if(Get-CimInstance Win32_Process -Filter "Name='node.exe' and ParentProcessId=$DesktopServer" | Where-Object {$_.CommandLine -match 'codex-agy-local' -and $_.CommandLine -match 'server\.mjs'}){throw 'Legacy Node server connections still present'}
  $ids=[uint32[]]@()
} else {
$ids=[uint32[]](Get-Content -LiteralPath $Links -Raw | ConvertFrom-Json).ids
if(@($reader).Count -ne 1 -or $ids.Count -ne 10 -or @($all | Where-Object {$_.ProcessId -in $ids -and $_.CommandLine -match '--mcp'}).Count -ne 10){throw 'Start scripts/verify-native.mjs with enough hold time for this measurement'}
}
[SnapRelay]::Measure([IO.Path]::GetFullPath($Output),$Seconds,$state.trayPid,$state.cardPid,$reader.ProcessId,$ids,$DesktopServer,$binary)
$data=Import-Csv -LiteralPath $Output
foreach($k in 'core','mcp','resident','agy','codex','node','dotnet','other','total'){
  $v=@($data|ForEach-Object {[double]$_.$k}|Sort-Object)
  "$k n=$($v.Count) nonzero=$(@($v|Where-Object {$_ -gt 0}).Count) min=$($v[0]) median=$($v[[int]($v.Count/2)]) p95=$($v[[int]($v.Count*.95)]) peak=$($v[-1])"
}
