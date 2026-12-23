// Only compiled by the disposable Windows CI integration tests; never shipped.
using System;
using System.IO;
using System.Net;
using System.ServiceProcess;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;
class FixtureService : ServiceBase {
    HttpListener listener;
    public FixtureService() { ServiceName = "MiraEngine"; }
    protected override void OnStart(string[] args) {
        listener = new HttpListener(); listener.Prefixes.Add("http://127.0.0.1:18790/"); listener.Start();
        new Thread(() => {
            try { while (listener.IsListening) {
                var context = listener.GetContext();
                string runtime = Path.GetDirectoryName(System.Diagnostics.Process.GetCurrentProcess().MainModule.FileName);
                bool busy = File.Exists(Path.Combine(runtime, "fixture-busy"));
                string payload = context.Request.Url.AbsolutePath.EndsWith("/turns")
                    ? (busy ? "{\"active\":[{\"fixture\":true}]}" : "{\"active\":[]}")
                    : "{\"sessions\":[{\"session_id\":\"fixture\"}]}";
                byte[] data = Encoding.UTF8.GetBytes(payload);
                context.Response.ContentType = "application/json"; context.Response.ContentLength64 = data.Length;
                context.Response.OutputStream.Write(data, 0, data.Length); context.Response.Close();
            }} catch (HttpListenerException) { } catch (ObjectDisposedException) { }
        }) { IsBackground = true }.Start();
    }
    protected override void OnStop() { listener.Stop(); listener.Close(); }
}
class Fixture {
    [STAThread]
    static int Main() {
        AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling", false);
        AppContext.SetSwitch("Switch.System.IO.BlockLongPaths", false);
        string name = Path.GetFileName(System.Diagnostics.Process.GetCurrentProcess().MainModule.FileName);
        if (name.Equals("MIRA.exe", StringComparison.OrdinalIgnoreCase)) {
            var form = new Form { Text = "MIRA migration fixture" };
            form.FormClosing += (sender, e) => { if (File.Exists(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "hold-open"))) e.Cancel = true; };
            Application.Run(form); return 0;
        }
        if (name.Equals("MiraEngineService.exe", StringComparison.OrdinalIgnoreCase)) { ServiceBase.Run(new FixtureService()); return 0; }
        if (name.Equals("mira-engine.exe", StringComparison.OrdinalIgnoreCase)) {
            File.WriteAllText(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Mira-Migration-Unsafe-Hook"), "legacy hook ran"); return 0;
        }
        string command = Environment.CommandLine;
        int offset = command.IndexOf("_?=", StringComparison.Ordinal);
        if (offset < 0) return 90;
        string root = command.Substring(offset + 3).Trim();
        if (!File.Exists(Path.Combine(root, ".mira-migration-fixture"))) return 91;
        if (!command.Contains("/KEEP_APP_DATA") || !command.Contains("--updated")) return 92;
        string engine = Path.Combine(root, @"resources\bundled-engine\win32\mira-engine\mira-engine.exe");
        if (File.Exists(engine)) using (var p = System.Diagnostics.Process.Start(engine, "uninstall-service")) p.WaitForExit();
        if (File.Exists(Path.Combine(root, "fail-uninstall"))) return 71;
        Thread.Sleep(1200);
        var hive = command.Contains("/allusers") ? RegistryHive.LocalMachine : RegistryHive.CurrentUser;
        using (var key = RegistryKey.OpenBaseKey(hive, RegistryView.Registry64)) key.DeleteSubKeyTree(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\5682f52a-4f5e-5489-80d1-2a559fae9bac", false);
        Directory.Delete(@"\\?\" + root, true);
        return 0;
    }
}
