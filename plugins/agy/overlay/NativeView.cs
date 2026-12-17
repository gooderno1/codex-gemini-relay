using System;
using System.IO;
using System.Linq;
using System.Drawing;
using System.Drawing.Imaging;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using System.Runtime.InteropServices;
using System.Collections.Generic;

// Layout and paint with exactly the same controls used by the WinForms card.
// The native window retains only pixels and accessible hit targets between changes.
internal sealed partial class QuotaCard {
    private bool rendering;
    private readonly List<CardHelpButton> parts = new List<CardHelpButton>();
    private sealed class ViewRequest {
        public Snapshot data {get;set;}
        public CardMode mode {get;set;}
        public CardOptions settings {get;set;}
        public bool detached {get;set;}
        public bool preview {get;set;}
        public bool help {get;set;}
        public bool changing {get;set;}
        public int[] area {get;set;}
        public int[] panel {get;set;}
        public int dpi {get;set;}
        public int width {get;set;}
        public int scroll {get;set;}
        public int x {get;set;}
        public int y {get;set;}
        public bool session {get;set;}
        public bool snapshot {get;set;}
    }
    private static Rectangle RectOf(int[] r) {return new Rectangle(r[0],r[1],r[2],r[3]);}
    private void Frame(ViewRequest v) {
        rendering=true;
        data=v.data;
        if(data!=null && (data.groups==null || data.groups.Length==0)) data=null;
        cardMode=v.mode??new CardMode();
        pendingClick=v.changing;
        showHelp=v.help;
        dark=DarkTheme();
        options=v.settings??new CardOptions();
        detached=v.detached;
        preview=v.preview;
        scale=v.dpi/96f;
        var area=RectOf(v.area);
        int checks=cardMode.checks==null?0:cardMode.checks.Length;
        int rows=Groups.Sum(g=>g.rows.Length);
        Rectangle layout;
        if(detached) {
            int width=Math.Min(area.Width,ToPixels(Math.Max(260,v.width),scale));
            int full=showHelp ? MeasureHelpHeight((int)(width/scale))+21*checks :
                126+24*Groups.Length+21*rows+CurrentBodyOffset;
            int height=Math.Min(area.Height,ToPixels(full,scale));
            scrollLimit=Math.Max(0,full-(int)(height/scale));
            scroll=Math.Min(scrollLimit,Math.Max(0,v.scroll));
            layout=new Rectangle(0,0,width,height);
        } else {
            Rectangle? panel=v.panel==null?null:(Rectangle?)RectOf(v.panel);
            layout=Place(area,v.dpi,Groups.Length,rows,out compact,panel,showHelp,false,cardMode.available,checks,Extra);
            shortHelp=showHelp && layout.IsEmpty;
            if(shortHelp)layout=Place(area,v.dpi,Groups.Length,rows,out compact,panel,true,true);
            if(layout.IsEmpty&&shortHelp) {
                showHelp=false;
                layout=Place(area,v.dpi,Groups.Length,rows,out compact,panel,false,false,cardMode.available,0,Extra);
            }
        }
        if(layout.IsEmpty || layout.Width>16384 || (long)layout.Width*layout.Height>10000000) {
            Console.WriteLine("{\"empty\":true}");return;
        }
        Bounds=new Rectangle(0,0,layout.Width,layout.Height);
        LayoutButtons(Bounds);
        var names=new Dictionary<CardHelpButton,string>{
            {settingsButton,"settings"},{updateButton,"update"},{displayButton,"display"},{helpButton,"help"},
            {hookButton,"hook"},{modeButton,"reception"},{fullExecutionButton,cardMode.kiro ? "kiroFull" : "fullExecution"},{closeButton,"close"},
            {kiroButton,"kiro"},{balanceButton,"kiroUsage"},{modelButton,cardMode.models!=null && cardMode.models.Length>0 ? "models":"kiroModels"}
        };
        var targets=parts.Select(p=>new {action=names[p],box=Box(p.Bounds),
            name=p.Button.AccessibleName??p.Button.Text, label=p.Button.Text,enabled=p.Button.Enabled,
            hint=p.Hint.GetToolTip(p.Button)}).ToArray();
        using(var img=new Bitmap(Width,Height,PixelFormat.Format32bppRgb)){
            using(var g=Graphics.FromImage(img))OnPaint(new PaintEventArgs(g,ClientRectangle));
            foreach(var p in parts)p.Button.DrawToBitmap(img,p.Bounds);
            if(v.snapshot){
                img.MakeTransparent(ClearKey);
                img.Save(Path.Combine(Application.StartupPath,"quota-card.png"),ImageFormat.Png);
                Console.WriteLine("ok");return;
            }
            Console.WriteLine(json.Serialize(new {layout=Box(layout),compact,help=showHelp,scrollLimit,targets}));
            Console.Out.Flush();
            var stream=Console.OpenStandardOutput();
            Pixels(stream,img);
            foreach(var p in parts)using(var hot=new Bitmap(p.Width,p.Height,PixelFormat.Format32bppRgb)){
                p.Button.HoverFrame();
                p.Button.DrawToBitmap(hot,new Rectangle(Point.Empty,p.Size));
                Pixels(stream,hot);
            }
            stream.Flush();
        }
    }
    private static void Pixels(Stream dest,Bitmap image) {
        var rect=new Rectangle(Point.Empty,image.Size);
        var bits=image.LockBits(rect,ImageLockMode.ReadOnly,PixelFormat.Format32bppRgb);
        try{
            var bytes=new byte[bits.Stride*bits.Height];
            Marshal.Copy(bits.Scan0,bytes,0,bytes.Length);
            dest.Write(bytes,0,bytes.Length);
        }finally{image.UnlockBits(bits);}
    }
    private static void AddModels(ContextMenuStrip menu,CardMode mode,Action<string> select) {
        menu.ShowImageMargin=false;
        menu.ShowCheckMargin=true;
        foreach(var model in mode.models ?? new KiroOption[0]) {
            string id=model.id;
            var item=new ToolStripMenuItem(model.label){Checked=id==mode.model};
            item.Click+=delegate {select("kiroModel:"+id);};
            menu.Items.Add(item);
        }
        if(menu.Items.Count!=0) menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("刷新可用模型",null,delegate {select("kiroModels");});
    }
    private static void Popup(ViewRequest v,bool tray) {
        using(var menu=new ContextMenuStrip()){
            string action="";
            float factor=v.dpi/96f;
            menu.ShowImageMargin=false;
            menu.ShowCheckMargin=!tray&&SystemInformation.HighContrast;
            menu.Font=tray?new Font("Microsoft YaHei UI",9.5f):new Font("Microsoft YaHei UI",12*factor,GraphicsUnit.Pixel);
            if(!SystemInformation.HighContrast)
                menu.Renderer=tray?(ToolStripRenderer)new TrayMenuRenderer():new DisplayMenuRenderer(DarkTheme());
            Action<string,string,bool> add=delegate(string name,string op,bool check){
                var item=new ToolStripMenuItem(name){AutoSize=false,Checked=check,Width=ToPixels(tray?196:164,factor),Height=ToPixels(tray?34:32,factor)};
                item.Click+=delegate {action=op;};
                menu.Items.Add(item);
            };
            if(v.mode!=null && v.mode.kiro && !tray){
                menu.RenderMode=ToolStripRenderMode.System;
                AddModels(menu,v.mode,delegate(string op){action=op;});
            }else if(tray){
                menu.Items.Add(new ToolStripLabel("订阅额度"){Font=new Font(menu.Font.FontFamily,11,FontStyle.Bold),AutoSize=false,
                    Height=ToPixels(36,factor),Width=ToPixels(196,factor),TextAlign=ContentAlignment.MiddleLeft});
                menu.Items.Add(new ToolStripSeparator());
                add("检查更新","update",false);
                add(v.settings.detached?"恢复吸附":"切换到独立窗口",v.settings.detached?"dock":"detach",false);
                add("窗口设置…","settings",false);
                menu.Items.Add(new ToolStripSeparator());add("退出组件","quit",false);
            }else{
                menu.AutoSize=false;menu.Padding=new Padding(0,3,0,3);
                menu.Size=new Size(ToPixels(164,factor),ToPixels(32,factor)*2+6);
                add("吸附在 Codex 内","dock",!v.preview&&!v.detached);
                add("独立窗口","detach",!v.preview&&v.detached);
            }
            var point=new Point(v.x,v.y);
            menu.Closed+=delegate {menu.BeginInvoke((Action)Application.ExitThread);};
            menu.Show(point);
            ActivateUpdate(menu.Handle);
            Application.Run();
            Console.WriteLine(action);
        }
    }
    private static void Preferences(ViewRequest v) {
        using(var dialog=new WindowSettings(v.settings)){
            var area=Screen.FromPoint(Cursor.Position).WorkingArea;
            dialog.StartPosition=FormStartPosition.Manual;
            dialog.Location=new Point(area.Left+Math.Max(0,(area.Width-dialog.Width)/2),area.Top+Math.Max(0,(area.Height-dialog.Height)/2));
            dialog.TopMost=v.settings.top;
            dialog.Submit=delegate {
                var next=CardOptions.Read();
                next.detached=dialog.Options.detached;next.resident=dialog.Options.resident;
                next.top=dialog.Options.top;next.remember=dialog.Options.remember;
                if(dialog.ResetRequested)next.Reset();
                dialog.Hide();
                string temp=null;
                try {
                    if(v.detached&&!next.detached) {
                        // The card keeps the verified host while this dialog has focus.
                        // Use the same layout check as the card and tray menus before committing.
                        Console.WriteLine("dock");
                        string reply=Console.ReadLine();
                        if(reply!="ok")throw new IOException(reply??"额度卡已关闭，请重新打开后再试");
                    }
                    bool registered=LoginEntry.Enabled(),changed=registered!=next.resident;
                    temp=next.Stage();
                    if(changed)LoginEntry.Set(next.resident);
                    try{CardOptions.Commit(temp);}catch{if(changed)LoginEntry.Set(registered);throw;}
                    Console.WriteLine(new JavaScriptSerializer().Serialize(new {settings=next,reset=dialog.ResetRequested}));
                    dialog.Close();
                }catch(Exception e){
                    dialog.Show();dialog.Activate();dialog.ShowError(e.Message);
                }finally{if(temp!=null&&File.Exists(temp))File.Delete(temp);}
            };
            dialog.Shown+=delegate {Desktop.ShowWindow(dialog.Handle,9);ActivateUpdate(dialog.Handle);};
            Application.Run(dialog);
        }
    }
    private static void NativeView(string command) {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        var json=new JavaScriptSerializer();
        var v=json.Deserialize<ViewRequest>(Console.ReadLine()??"{}");
        if(command=="frame"){using(var card=new QuotaCard(false))card.Frame(v);}
        else if(command=="settings")Preferences(v);
        else if(command=="menu"||command=="display"||command=="models")Popup(v,command=="menu");
        else if(command=="options"){
            var o=CardOptions.Read();
            o.resident=v.session;
            try{if(LoginEntry.Enabled()){o.resident=true;LoginEntry.Set(true);}}catch(Exception e){Console.Error.WriteLine(e.Message);}
            Console.WriteLine(json.Serialize(o));
        }else if(command=="save"){
            var next=v.settings;
            CardOptions.Commit(next.Stage());
            Console.WriteLine("ok");
        }
    }
}
