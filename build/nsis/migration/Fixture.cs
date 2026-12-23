// Only compiled by the disposable Windows CI integration tests; never shipped.
using System;
using System.IO;
using System.ServiceProcess;
using System.Threading;
using Microsoft.Win32;
class FixtureService : ServiceBase {
    public FixtureService() { ServiceName = "MiraEngine"; }
    protected override void OnStart(string[] args) { }
    protected override void OnStop() { }
}
class Fixture {
    static int Main() {
        string name = Path.GetFileName(System.Diagnostics.Process.GetCurrentProcess().MainModule.FileName);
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
        Directory.Delete(root, true);
        return 0;
    }
}
