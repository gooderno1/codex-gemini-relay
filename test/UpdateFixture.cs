using System;
using System.Drawing;
using System.Linq;
using System.Threading;
using System.Windows.Forms;

internal static partial class TrayFixture {
    private static PluginUpdateForm.Hooks HookSample(bool ready) {
        return new PluginUpdateForm.Hooks {
            status=ready?"ready":"action_required",
            hint=ready?null:"在 Codex 选择「文件 → 新建窗口」，打开「设置 → Hooks」，逐项审阅并启用「agy 接待 Hooks」的「登记本条消息」「核对接单与工具顺序」「核对最终回执」。三项就绪后可发送 /agy 开启接待。",
            checks=new[] {
                new HookCheck{name="登记本条消息",status="ready"},
                new HookCheck{name="核对接单与工具顺序",status=ready?"ready":"review_required"},
                new HookCheck{name="核对最终回执",status="ready"}
            }
        };
    }
    private static PluginUpdateForm.Result Response(string status,string installed,string latest,bool ready=true) {
        return new PluginUpdateForm.Result {status=status,installed=installed,latest=latest,hooks=HookSample(ready)};
    }
    private static void Idle(PluginUpdateForm dialog,string label) {
        Wait(()=>!Field<bool>(dialog,"busy") && Field<Button>(dialog,"check").Enabled,label);
        Application.DoEvents();
    }
    private static void Display(PluginUpdateForm dialog,bool pointer) {
        dialog.StartPosition=FormStartPosition.Manual;
        var area=Screen.PrimaryScreen.WorkingArea;
        dialog.Location=new Point(area.Left+(area.Width-dialog.Width)/2,area.Top+(area.Height-dialog.Height)/2);
        if(!pointer) dialog.Location=new Point(-10000,-10000);
        dialog.TopMost=pointer;
        dialog.Show();
        Desktop.ShowWindow(dialog.Handle,5);
        if(pointer) Desktop.SetPinned(dialog.Handle,true);
        Application.DoEvents();
    }
    // Send the same non-client query Windows uses to distinguish title drag from a close click.
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr h,int msg,IntPtr wParam,IntPtr lParam);
    private static int TitleHit(Form form,Point local) {
        var p=form.PointToScreen(local);
        return SendMessage(form.Handle,0x84,IntPtr.Zero,new IntPtr((p.Y<<16)|(p.X & 0xffff))).ToInt32();
    }
    private static void CheckTitleBar(Form form) {
        var button=Field<Button>(form,"close");
        var point=new Point(button.Left+button.Width/2,button.Top+button.Height/2);
        Check(TitleHit(form,new Point(100,point.Y))==2 && TitleHit(form,point)==1,
            "drag title without masking the close button: "+form.Text);
    }
    private static void Fits(PluginUpdateForm form,int dpi) {
        Invoke(form,"SizeFor",dpi);
        Application.DoEvents();
        var visible=form.Controls.Cast<Control>().Where(c=>c.Visible).ToArray();
        foreach(var c in visible) {
            if(!form.ClientRectangle.Contains(c.Bounds))
                throw new Exception("Update control outside form: "+c.AccessibleName+" dpi "+dpi+" bounds "+c.Bounds+" form "+form.ClientRectangle+" scale "+Field<float>(form,"scale"));
            if(c is Label && TextRenderer.MeasureText(c.Text,c.Font,Size.Empty,
                TextFormatFlags.NoPadding|TextFormatFlags.SingleLine).Width>c.Width)
                throw new Exception("Update label too narrow at "+dpi+": "+c.Text);
            if(visible.Any(other=>other!=c && c.Bounds.IntersectsWith(other.Bounds)))
                throw new Exception("Update controls overlap at "+dpi+": "+c.Text+" "+c.Bounds);
        }
        Check(form.Width==(int)Math.Round(444*Field<float>(form,"scale")),"update layout at "+dpi+" DPI");
    }
    private static void Updates(bool pointer) {
        // As in the real updater, async rechecks and installs must resume on the UI thread.
        Control.CheckForIllegalCrossThreadCalls=true;
        Exception failure=null;
        using(var dispatcher=new Control()) {
            var handle=dispatcher.Handle;
            dispatcher.BeginInvoke((Action)delegate {
                try {CheckUpdateWindow(pointer);}
                catch(Exception e) {failure=e;}
                finally {Application.ExitThread();}
            });
            Application.Run();
        }
        if(failure!=null) throw failure;
    }
    // Simulate both native dialogs and the display actions without sending desktop input.
    private static void DialogLayouts() {
        var options=new CardOptions {detached=true,remember=true};
        using(var dialog=new WindowSettings(options)) {
            dialog.StartPosition=FormStartPosition.Manual;
            dialog.Location=new Point(-10000,-10000);
            dialog.Show(); Desktop.ShowWindow(dialog.Handle,4);
            foreach(int dpi in new[]{96,120,144,168,192}) {
                Invoke(dialog,"SizeFor",dpi);
                var scale=Field<float>(dialog,"scale");
                var rects=dialog.Controls.Cast<Control>().Select(c=>c.Bounds).ToArray();
                Check(dialog.Width==(int)Math.Round(444*scale) && rects.All(r=>dialog.ClientRectangle.Contains(r)
                    && rects.Count(other=>other.IntersectsWith(r))==1),"settings layout at "+dpi+" DPI");
            }
            Invoke(dialog,"SizeFor",(int)Desktop.GetDpiForWindow(dialog.Handle));
            CheckTitleBar(dialog);
            Capture(dialog,"A");
            Field<RadioButton>(dialog,"docked").Checked=true;
            Check(!Field<CheckBox>(dialog,"remember").Enabled,"docked disables position options");
            Capture(dialog,"S2");
            Field<RadioButton>(dialog,"window").Checked=true;
            Field<CheckBox>(dialog,"pinned").Checked=true;
            ((Button)dialog.AcceptButton).PerformClick();
            Check(!options.top && dialog.Options.top,"settings edits stay on the draft until accepted");
        }
        string command=null;
        using(var card=new QuotaCard(false,false,null,()=>command="update",s=>command=s)) {
            var opts=new CardOptions {detached=true,placed=true,screen=Screen.PrimaryScreen.DeviceName,x=32,y=53};
            Set(card,"data",Sample());
            Invoke(card,"Configure",new Snapshot{settings=opts,open=true});
            Desktop.ShowWindow(card.Handle,4);
            Set(card,"cardMode",new CardMode{available=true,hookState="ready",token="fixture"});
            Invoke(card,"TickDetached");
            Capture(card,"W1");
            var icons=new[]{"settingsButton","displayButton","helpButton","updateButton","closeButton"}
                .Select(name=>Field<CardHelpButton>(card,name)).ToArray();
            Check(icons.All(i=>i.Visible && i.Bounds.Width>0 && icons.Count(o=>o.Bounds.IntersectsWith(i.Bounds))==1),
                "independent card action rectangles stay separate");
            icons[0].Button.PerformClick();
            Check(command=="settings","card gear dispatches settings");
            icons[3].Button.PerformClick();
            Check(command=="update","card update dispatches update");
            Set(card,"dark",true);
            Invoke(card,"TickDetached");
            Capture(card,"W-dark");
        }
        Docked();
    }
    private static void CheckUpdateWindow(bool pointer) {
        Action<Button> press=delegate(Button button) {
            if(pointer) Click(button);
            else button.PerformClick();
        };
        steps.Add(pointer?"interactive pointer input":"native control actions without pointer input");
        string installed="1.2.3", latest="1.2.4";
        var result=Response("current",installed,installed);
        var gate=new ManualResetEventSlim(false);
        int calls=0;
        string requested=null;
        Func<string,PluginUpdateForm.Result> fake=delegate(string v) {
            Interlocked.Increment(ref calls);
            if(v!=null) {
                requested=v;
                if(!gate.Wait(8000)) throw new Exception("test timeout");
            }
            return result;
        };
        using(var form=new PluginUpdateForm(fake,false)) {
            Display(form,pointer);
            Idle(form,"shown invokes check");
            var heading=Field<Label>(form,"heading");
            var check=Field<Button>(form,"check");
            var install=Field<Button>(form,"install");
            var detail=Field<TextBox>(form,"detail");
            var close=Field<Button>(form,"close");
            var count=Field<Label>(form,"hookCount");
            var states=Field<Label[]>(form,"states");
            Check(calls==1 && heading.Text=="已是最新正式版" && check.Visible && !install.Visible &&
                count.Text=="3/3 就绪" && detail.Text.Contains("当前项目"),"current version and scope");
            CheckTitleBar(form);
            Capture(form,"U-current");
            if(pointer) Check(Desktop.IsWindowVisible(form.Handle),"updater visible natively");
            result=Response("available",installed,latest,false);
            press(check);
            Idle(form,"recheck loads update");
            Check(install.Visible && install.Text=="安装 "+latest && count.Text=="2/3 就绪" &&
                states[1].Text=="待审阅" && detail.Text.Contains("逐项审阅"),"version and outstanding review");
            foreach(var dpi in new[]{96,120,144,168,192}) Fits(form,dpi);
            Invoke(form,"SizeFor",(int)Desktop.GetDpiForWindow(form.Handle));
            Capture(form,"U-available");
            result=Response("error",installed,latest);
            result.message="测试安装失败。请检查本地安装目录。";
            press(install);
            Wait(()=>requested==latest && Field<bool>(form,"installing"),"submit exact selected version");
            Check(!check.Enabled && !close.Enabled && !install.Visible,"block conflicting actions during installation");
            Capture(form,"U-busy");
            form.Close();
            Check(!form.IsDisposed && form.Visible,"block close during installation");
            gate.Set();
            Idle(form,"show installation error");
            Check(install.Visible && install.Text=="安装 "+latest && detail.Text==result.message,"retry retains selected version");
            Capture(form,"U-retry");
            result=Response("updated",latest,latest);
            press(install);
            Idle(form,"retry finishes");
            Check(heading.Text=="已更新至 "+latest && !install.Visible && detail.Text.Contains("新建窗口")
                && !detail.Text.Contains("审阅"),"reload without repeated review when ready");
            Capture(form,"U-updated");
            result=Response("current",latest,latest,false);
            result.hooks.hint="请检查「agy 接待 Hooks」组件是否已安装、启用，并在 Codex 新窗口复查。";
            result.hooks.checks[1].status="missing";
            press(check);
            Idle(form,"missing companion");
            Check(detail.Text.Contains("是否已安装") && !detail.Text.Contains("审阅"),"missing companion needs installation");
            result=Response("ahead",latest,installed);
            press(check);
            Idle(form,"ahead result");
            Check(!install.Visible && heading.Text.Contains("高于"),"never downgrade");
            result=Response("available",installed,"invalid");
            press(check);
            Idle(form,"invalid version handled");
            Check(!install.Visible && heading.Text=="检查更新失败","reject invalid target");
            result=new PluginUpdateForm.Result {status="error",message=String.Concat(Enumerable.Repeat("无法读取远端版本，请检查网络后重试。",48))};
            press(check);
            Idle(form,"long check failure");
            Check(!install.Visible && count.Text=="未核验" && states.All(x=>x.Text=="未核验") &&
                detail.ScrollBars==ScrollBars.Vertical && detail.Text==result.message && check.Bottom<form.ClientSize.Height,
                "unknown hooks and scrollable full error");
            Capture(form,"U-failed");
            result=Response("current",latest,latest);
            press(check);
            Idle(form,"recover after failure");
            Check(detail.ScrollBars==ScrollBars.None && Field<int>(form,"logicalHeight")==418,"return to compact height");
            Invoke(form,"ProcessDialogKey",Keys.Escape);
            Check(!form.Visible,"escape closes idle update");
        }
        gate.Dispose();
        using(var darkDialog=new PluginUpdateForm(v=>Response("available",installed,latest,false),true)) {
            Display(darkDialog,pointer);
            Idle(darkDialog,"dark update state");
            Capture(darkDialog,"U-dark");
            press(Field<Button>(darkDialog,"close"));
            Check(!darkDialog.Visible,"close update using title button");
        }
        DialogLayouts();
    }
}
