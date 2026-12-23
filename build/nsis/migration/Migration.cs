// Built with the Windows .NET Framework compiler; no additional runtime is installed.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.ServiceProcess;
using System.Threading;
using System.Windows.Forms;
using System.Xml;
using System.Xml.Serialization;
using Microsoft.Win32;

namespace Mira.Installer {
    public sealed class MigrationError : Exception {
        public readonly int Code;
        public MigrationError(int code, string message) : base(message) { Code = code; }
    }
    [XmlInclude(typeof(string[])), XmlInclude(typeof(byte[]))]
    public sealed class RegistryValue {
        public string Name, Kind;
        public object Value;
    }
    public sealed class LegacyApp {
        public bool Machine;
        public string View, Directory;
        public List<RegistryValue> Registration = new List<RegistryValue>();
    }
    public sealed class Snapshot {
        public string Sid, Profile, Id, ServicePath, ServiceDisplay, ServiceEngine, Stage;
        public int ServiceStart;
        public bool HadService, WasRunning, Prepared;
        public List<LegacyApp> Apps = new List<LegacyApp>();
        public List<RegistryValue> ServiceRegistration = new List<RegistryValue>();
    }
    public static class Migration {
        const string LegacyKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\5682f52a-4f5e-5489-80d1-2a559fae9bac";
        const string ServiceKey = @"SYSTEM\CurrentControlSet\Services\MiraEngine";
        const string ServiceName = "MiraEngine";
        const string EngineRelative = @"resources\bundled-engine\win32\mira-engine\mira-engine.exe";
        static bool Silent;
        static bool Chinese { get { return System.Globalization.CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh"; } }
        static string Text(string en, string zh) { return Chinese ? zh : en; }
        static string UserSid { get { return WindowsIdentity.GetCurrent().User.Value; } }
        static string Profile { get { return Environment.GetFolderPath(Environment.SpecialFolder.UserProfile); } }
        static string Journal { get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"MIRA\Installer\migration.xml"); } }
        static string MachineBackups { get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "MIRA-Installer-Backups"); } }
        static bool Admin { get { return new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator); } }
        static string Quote(string value) { return "\"" + value.Replace("\"", "") + "\""; }
        public static string Canonical(string path) {
            if (path.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) path = @"\\" + path.Substring(8);
            else if (path.StartsWith(@"\\?\", StringComparison.Ordinal)) path = path.Substring(4);
            return Path.GetFullPath(path).TrimEnd(Path.DirectorySeparatorChar);
        }
        static string FilePath(string path) {
            string full = Canonical(path);
            return full.StartsWith(@"\\", StringComparison.Ordinal) ? @"\\?\UNC\" + full.Substring(2) : @"\\?\" + full;
        }
        public static bool Same(string a, string b) { return String.Equals(Canonical(a), Canonical(b), StringComparison.OrdinalIgnoreCase); }
        public static bool Under(string child, string parent) { return Canonical(child).StartsWith(Canonical(parent) + "\\", StringComparison.OrdinalIgnoreCase); }
        static void Fail(int code, string en, string zh) { throw new MigrationError(code, Text(en, zh)); }
        public static void NoLinks(string path) {
            for (string p = Canonical(path); !String.IsNullOrEmpty(p); p = Path.GetDirectoryName(p))
                if ((File.Exists(FilePath(p)) || Directory.Exists(FilePath(p))) && (File.GetAttributes(FilePath(p)) & FileAttributes.ReparsePoint) != 0)
                    throw new MigrationError(41, "Automatic migration does not follow junctions or symbolic links: " + p);
        }
        static RegistryKey Root(bool machine, string view) {
            return RegistryKey.OpenBaseKey(machine ? RegistryHive.LocalMachine : RegistryHive.CurrentUser,
                (RegistryView)Enum.Parse(typeof(RegistryView), view));
        }
        static string OwnerProfile(string sid) {
            new SecurityIdentifier(sid);
            using (var root = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
            using (var key = root.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\" + sid)) {
                var value = key == null ? null : key.GetValue("ProfileImagePath") as string;
                if (String.IsNullOrEmpty(value)) throw new MigrationError(41, "Original Windows user profile could not be verified.");
                return Environment.ExpandEnvironmentVariables(value);
            }
        }
        public static string UninstallerDirectory(string value) {
            if (String.IsNullOrEmpty(value) || value[0] != '"') throw new MigrationError(41, "Unrecognized legacy uninstaller registration.");
            int end = value.IndexOf('"', 1);
            if (end < 2) throw new MigrationError(41, "Invalid legacy uninstaller path.");
            string file = value.Substring(1, end - 1);
            if (!String.Equals(Path.GetFileName(file), "Uninstall MIRA.exe", StringComparison.OrdinalIgnoreCase))
                throw new MigrationError(41, "Unrecognized legacy uninstaller executable.");
            return Canonical(Path.GetDirectoryName(file));
        }
        static List<LegacyApp> FindApps(string profile, bool machineOnly) {
            var apps = new List<LegacyApp>();
            foreach (bool machine in machineOnly ? new [] { true } : new [] { false, true })
            foreach (string view in new [] { "Registry64", "Registry32" }) {
                using (var root = Root(machine, view))
                using (var key = root.OpenSubKey(LegacyKey)) {
                    if (key == null) continue;
                    string directory = UninstallerDirectory(key.GetValue("UninstallString") as string);
                    NoLinks(directory);
                    if (machine) {
                        string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
                        string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
                        if (!Under(directory, pf) && (String.IsNullOrEmpty(pf86) || !Under(directory, pf86)))
                            throw new MigrationError(41, "Legacy system installation is outside Program Files; manual migration is required.");
                    } else if (!Under(directory, profile)) {
                        throw new MigrationError(41, "Legacy installation belongs to another user or a custom location.");
                    }
                    if (!File.Exists(Path.Combine(directory, "Uninstall MIRA.exe")))
                        Fail(41, "The old MIRA uninstaller is missing. Repair or uninstall the old installation first.", "旧版 MIRA 卸载程序缺失，请先修复或卸载旧版本。");
                    if (apps.Any(a => Same(a.Directory, directory))) continue;
                    var app = new LegacyApp { Machine = machine, View = view, Directory = directory };
                    foreach (string name in key.GetValueNames()) app.Registration.Add(new RegistryValue {
                        Name = name, Kind = key.GetValueKind(name).ToString(), Value = key.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames)
                    });
                    apps.Add(app);
                }
            }
            return apps;
        }
        static RegistryKey ServiceRegistry() { return Registry.LocalMachine.OpenSubKey(ServiceKey); }
        static bool ServiceExists() {
            IntPtr scm = Native.OpenSCManager(null, null, 1);
            if (scm == IntPtr.Zero) throw new Win32Exception();
            try {
                IntPtr service = Native.OpenService(scm, ServiceName, 4);
                if (service != IntPtr.Zero) { Native.CloseServiceHandle(service); return true; }
                int error = Marshal.GetLastWin32Error();
                if (error == 1060) return false;
                if (error == 1072) return true; // marked for deletion is not yet removed
                throw new Win32Exception(error);
            } finally { Native.CloseServiceHandle(scm); }
        }
        static Snapshot Inspect(string sid, string profile, bool machineOnly) {
            NoLinks(profile);
            var plan = new Snapshot { Sid = sid, Profile = profile, Apps = FindApps(profile, machineOnly) };
            using (var key = ServiceRegistry()) {
                if (key == null) return plan;
                string binary = Convert.ToString(key.GetValue("ImagePath")).Trim();
                string expected = Path.Combine(profile, @".mira\runtime\MiraEngineService.exe");
                if (!String.Equals(binary.Trim('"'), expected, StringComparison.OrdinalIgnoreCase))
                    Fail(41, "MiraEngine belongs to another user or a custom installation. Automatic migration was stopped.", "MiraEngine 属于其他用户或自定义安装，已停止自动迁移。");
                NoLinks(expected);
                string xmlFile = Path.ChangeExtension(expected, ".xml");
                NoLinks(xmlFile);
                var xml = new XmlDocument { XmlResolver = null };
                using (var reader = XmlReader.Create(xmlFile, new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null })) xml.Load(reader);
                var home = xml.SelectSingleNode("/service/env[@name='MIRA_HOME']/@value");
                var user = xml.SelectSingleNode("/service/env[@name='USERPROFILE']/@value");
                var executable = xml.SelectSingleNode("/service/executable");
                if (xml.SelectSingleNode("/service/id") == null || xml.SelectSingleNode("/service/id").InnerText != ServiceName ||
                    home == null || !Same(home.Value, Path.Combine(profile, ".mira")) || user == null || !Same(user.Value, profile) || executable == null)
                    throw new MigrationError(41, "Legacy service identity or data directory does not match the original user.");
                string engine = Canonical(executable.InnerText);
                plan.ServiceEngine = engine;
                bool known = plan.Apps.Any(a => Same(engine, Path.Combine(a.Directory, EngineRelative)) || Same(engine, Path.Combine(a.Directory, @"resources\bundled-engine\win32\mira-engine.exe")));
                // The elevated worker does not read the administrator's HKCU.
                string userPrograms = Path.Combine(profile, @"AppData\Local\Programs");
                if (!known && !(machineOnly && Under(engine, userPrograms)))
                    throw new MigrationError(41, "The service executable does not match a registered legacy MIRA installation.");
                string account = Convert.ToString(key.GetValue("ObjectName"));
                if (account != "LocalSystem") throw new MigrationError(41, "Custom service accounts require manual migration.");
                plan.HadService = true; plan.ServicePath = binary;
                foreach (string name in key.GetValueNames()) plan.ServiceRegistration.Add(new RegistryValue {
                    Name = name, Kind = key.GetValueKind(name).ToString(), Value = key.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames)
                });
                plan.ServiceDisplay = Convert.ToString(key.GetValue("DisplayName"));
                plan.ServiceStart = Convert.ToInt32(key.GetValue("Start"));
                using (var service = new ServiceController(ServiceName)) plan.WasRunning = service.Status != ServiceControllerStatus.Stopped;
            }
            return plan;
        }
        static void Save(string file, Snapshot plan) {
            Directory.CreateDirectory(Path.GetDirectoryName(file));
            using (var writer = new StreamWriter(file + ".tmp")) new XmlSerializer(typeof(Snapshot)).Serialize(writer, plan);
            if (File.Exists(file)) File.Delete(file);
            File.Move(file + ".tmp", file);
        }
        static Snapshot Load(string file) {
            using (var reader = XmlReader.Create(file, new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null }))
                return (Snapshot)new XmlSerializer(typeof(Snapshot)).Deserialize(reader);
        }
        static string Backup(string id) {
            Guid.ParseExact(id, "N");
            return Path.Combine(MachineBackups, id);
        }
        static void ProtectBackup(string directory, string sid) {
            NoLinks(directory);
            Directory.CreateDirectory(directory);
            var acl = new DirectorySecurity(); acl.SetAccessRuleProtection(true, false);
            acl.SetOwner(new SecurityIdentifier("S-1-5-32-544"));
            var inherit = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
            foreach (string owner in new [] { "S-1-5-18", "S-1-5-32-544" }) acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(owner), FileSystemRights.FullControl, inherit, PropagationFlags.None, AccessControlType.Allow));
            // The original user can remove a completed backup, but cannot replace its executable contents.
            acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid), FileSystemRights.ReadAndExecute | FileSystemRights.Delete, inherit, PropagationFlags.None, AccessControlType.Allow));
            Directory.SetAccessControl(directory, acl);
        }
        static long TreeSize(string directory) {
            NoLinks(directory);
            long size = 0;
            foreach (string file in Directory.GetFiles(FilePath(directory))) { NoLinks(file); size += new FileInfo(file).Length; }
            foreach (string child in Directory.GetDirectories(FilePath(directory))) size += TreeSize(child);
            return size;
        }
        static void CopyTree(string source, string target) {
            NoLinks(source); NoLinks(target); Directory.CreateDirectory(FilePath(target));
            foreach (string file in Directory.GetFiles(FilePath(source))) {
                NoLinks(file); string output = Path.Combine(target, Path.GetFileName(file));
                File.Copy(FilePath(file), FilePath(output), true); File.SetAttributes(FilePath(output), FileAttributes.Normal);
            }
            foreach (string child in Directory.GetDirectories(FilePath(source))) CopyTree(child, Path.Combine(target, Path.GetFileName(child)));
        }
        static void CloseApps(List<LegacyApp> apps) {
            var processes = new List<Process>();
            foreach (var process in Process.GetProcessesByName("MIRA")) {
                try {
                    string exe = process.MainModule.FileName;
                    if (apps.Any(a => Same(exe, Path.Combine(a.Directory, "MIRA.exe")))) {
                        processes.Add(process); process.CloseMainWindow();
                    } else process.Dispose();
                } catch (InvalidOperationException) { process.Dispose(); }
                catch (Win32Exception) { process.Dispose(); throw new MigrationError(32, "A MIRA process could not be inspected. Exit MIRA in all Windows sessions first."); }
            }
            var until = DateTime.UtcNow.AddSeconds(5);
            while (processes.Any(p => !p.HasExited) && DateTime.UtcNow < until) Thread.Sleep(100);
            bool busy = processes.Any(p => !p.HasExited);
            foreach (var p in processes) p.Dispose();
            if (busy) Fail(32, "Quit the old MIRA from its system tray after tasks finish, then retry. No service or installation was removed.", "请等待任务结束后，从系统托盘退出旧版 MIRA，再点击重试。尚未移除旧服务或程序。");
        }
        static object ReadApi(string route, string token) {
            var request = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:18790" + route);
            request.Proxy = null; request.AllowAutoRedirect = false;
            request.Timeout = 2000; request.ReadWriteTimeout = 2000;
            request.Headers[HttpRequestHeader.Authorization] = "Bearer " + token;
            using (var response = request.GetResponse())
            using (var reader = new StreamReader(response.GetResponseStream())) {
                char[] buffer = new char[2 * 1024 * 1024 + 1];
                int length = reader.ReadBlock(buffer, 0, buffer.Length);
                if (length == buffer.Length) throw new IOException("Engine status response is too large.");
                return new System.Web.Script.Serialization.JavaScriptSerializer().DeserializeObject(new string(buffer, 0, length));
            }
        }
        static void CollectSessions(object value, HashSet<string> ids) {
            var record = value as Dictionary<string, object>;
            if (record != null) foreach (var pair in record) {
                if ((pair.Key == "id" || pair.Key == "session_id") && pair.Value is string) ids.Add((string)pair.Value);
                else CollectSessions(pair.Value, ids);
            }
            var array = value as object[];
            if (array != null) foreach (var child in array) CollectSessions(child, ids);
        }
        static void CheckTasks(Snapshot plan, bool confirmUnknown) {
            if (!plan.HadService || !plan.WasRunning) return;
            try {
                string token = File.ReadAllText(Path.Combine(plan.Profile, @".mira\runtime\gateway-token")).Trim();
                var ids = new HashSet<string>();
                CollectSessions(ReadApi("/api/sessions", token), ids);
                CollectSessions(ReadApi("/api/organization", token), ids);
                CollectSessions(ReadApi("/api/projects", token), ids);
                if (ids.Count > 256) throw new IOException("Too many sessions to check automatically.");
                var until = DateTime.UtcNow.AddSeconds(15);
                foreach (string id in ids) {
                    if (DateTime.UtcNow > until) throw new IOException("Task check timed out.");
                    var status = ReadApi("/api/sessions/" + Uri.EscapeDataString(id) + "/turns", token) as Dictionary<string, object>;
                    object turns;
                    if (status == null || !status.TryGetValue("active", out turns) || !(turns is object[])) throw new IOException("Unknown task status format.");
                    if (((object[])turns).Length > 0) Fail(32, "MIRA still has a running task. Wait for it to finish, then retry the installation.", "MIRA 仍有任务正在执行，请等待任务结束后重试安装。");
                }
            } catch (MigrationError) { throw; }
            catch {
                if (!confirmUnknown) return; // recheck in the elevated worker immediately before stopping
                if (Silent) throw new MigrationError(47, "Cannot verify that legacy tasks have finished; silent migration was stopped.");
                if (MessageBox.Show(Text("The old Engine's task status is unavailable. Continuing will stop its background service and may interrupt unfinished tasks. Continue?", "无法读取旧 Engine 的任务状态。继续迁移将停止其后台服务，可能中断未完成的任务。是否继续？"), "MIRA", MessageBoxButtons.OKCancel, MessageBoxIcon.Warning) != DialogResult.OK) throw new MigrationError(1223, "Migration cancelled before stopping the service.");
            }
        }
        static void CheckEngineExited(Snapshot plan) {
            var until = DateTime.UtcNow.AddSeconds(15);
            while (true) {
                bool alive = false;
                foreach (var process in Process.GetProcessesByName("mira-engine")) using (process) {
                    try {
                        string exe = process.MainModule.FileName;
                        alive |= (!String.IsNullOrEmpty(plan.ServiceEngine) && Same(exe, plan.ServiceEngine)) || plan.Apps.Any(a => Under(exe, a.Directory));
                    } catch (InvalidOperationException) { }
                }
                if (!alive) return;
                if (DateTime.UtcNow >= until) Fail(32, "The old Engine process has not exited. Stop it from the old MIRA and retry; it was not forcefully terminated.", "旧 Engine 进程尚未退出，请从旧版 MIRA 停止 Engine 后重试。安装器不会强制终止它。");
                Thread.Sleep(200);
            }
        }
        static void StopService(Snapshot plan) {
            if (!plan.HadService || !ServiceExists()) return;
            using (var service = new ServiceController(ServiceName)) {
                if (service.Status != ServiceControllerStatus.Stopped) {
                    if (service.Status != ServiceControllerStatus.StopPending) service.Stop();
                    service.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(45));
                }
            }
        }
        static void DeleteService(Snapshot plan) {
            if (!plan.HadService || !ServiceExists()) return;
            IntPtr scm = Native.OpenSCManager(null, null, 1);
            if (scm == IntPtr.Zero) throw new Win32Exception();
            try {
                IntPtr service = Native.OpenService(scm, ServiceName, 0x10000);
                if (service == IntPtr.Zero) throw new Win32Exception();
                try { if (!Native.DeleteService(service)) throw new Win32Exception(); }
                finally { Native.CloseServiceHandle(service); }
            } finally { Native.CloseServiceHandle(scm); }
            var until = DateTime.UtcNow.AddSeconds(15);
            while (ServiceExists() && DateTime.UtcNow < until) Thread.Sleep(250);
            if (ServiceExists()) Fail(42, "Windows is still removing MiraEngine. Close Services and retry, or restart Windows. New installation has not started.", "Windows 仍在删除 MiraEngine。请关闭服务管理窗口后重试，必要时重启 Windows。尚未开始安装新版。");
        }
        static int Execute(string executable, string args, bool elevated) {
            var info = new ProcessStartInfo(executable, args) { UseShellExecute = elevated, WorkingDirectory = Path.GetDirectoryName(executable) };
            if (elevated) info.Verb = "runas"; else info.CreateNoWindow = true;
            using (var process = Process.Start(info)) { process.WaitForExit(); return process.ExitCode; }
        }
        static void Uninstall(LegacyApp app, string backup) {
            // Old uninstall hooks use the elevated account's $PROFILE. The service is already gone;
            // prevent those hooks from executing a second, incorrectly scoped service operation.
            foreach (string relative in new [] { EngineRelative, @"resources\bundled-engine\win32\mira-engine.exe" }) {
                string engine = Path.Combine(app.Directory, relative);
                if (File.Exists(engine)) File.Move(engine, engine + ".migration-disabled");
            }
            int result = Execute(Path.Combine(backup, "Uninstall MIRA.exe"), "/S /KEEP_APP_DATA --updated " + (app.Machine ? "/allusers" : "/currentuser") + " _?=" + app.Directory, false);
            if (result != 0) throw new MigrationError(result, "The old MIRA uninstaller failed. The old installation will be restored.");
            using (var root = Root(app.Machine, app.View))
            using (var key = root.OpenSubKey(LegacyKey))
                if (key != null || File.Exists(Path.Combine(app.Directory, "MIRA.exe"))) throw new MigrationError(43, "The old MIRA installation was not completely removed.");
        }
        static void Restore(Snapshot plan, string directory) {
            if (plan.Stage != "changing" && plan.Stage != "prepared") return;
            // Restore only known registration paths and program files from this helper's backup.
            for (int i = 0; i < plan.Apps.Count; i++) {
                var app = plan.Apps[i]; string source = Path.Combine(directory, "app-" + i);
                if (!Directory.Exists(source)) continue;
                CopyTree(source, app.Directory);
                foreach (string relative in new [] { EngineRelative, @"resources\bundled-engine\win32\mira-engine.exe" }) {
                    string held = Path.Combine(app.Directory, relative + ".migration-disabled");
                    if (File.Exists(held) && !File.Exists(Path.Combine(source, relative + ".migration-disabled"))) File.Delete(held);
                }
                using (var root = Root(app.Machine, app.View))
                using (var key = root.CreateSubKey(LegacyKey))
                    foreach (var value in app.Registration) key.SetValue(value.Name, value.Value, (RegistryValueKind)Enum.Parse(typeof(RegistryValueKind), value.Kind));
            }
            if (plan.HadService) {
                if (!ServiceExists()) {
                    IntPtr scm = Native.OpenSCManager(null, null, 3);
                    if (scm == IntPtr.Zero) throw new Win32Exception();
                    try {
                        IntPtr service = Native.CreateService(scm, ServiceName, plan.ServiceDisplay, 0xF01FF, 0x10, plan.ServiceStart, 1, plan.ServicePath, null, IntPtr.Zero, null, null, null);
                        if (service == IntPtr.Zero) throw new Win32Exception();
                        Native.CloseServiceHandle(service);
                    } finally { Native.CloseServiceHandle(scm); }
                    using (var key = Registry.LocalMachine.OpenSubKey(ServiceKey, true))
                        foreach (var value in plan.ServiceRegistration) key.SetValue(value.Name, value.Value, (RegistryValueKind)Enum.Parse(typeof(RegistryValueKind), value.Kind));
                }
                if (plan.WasRunning) using (var service = new ServiceController(ServiceName)) {
                    if (service.Status == ServiceControllerStatus.Stopped) service.Start();
                    service.WaitForStatus(ServiceControllerStatus.Running, TimeSpan.FromSeconds(45));
                }
            }
        }
        static int Worker(string sid, string id, bool rollback) {
            if (!Admin) return 740;
            string profile = OwnerProfile(sid), backup = Backup(id);
            if (rollback) {
                NoLinks(backup);
                var saved = Load(Path.Combine(backup, "snapshot.xml"));
                if (saved.Sid != sid || !Same(saved.Profile, profile)) throw new MigrationError(41, "Recovery user does not match.");
                Restore(saved, backup); saved.Stage = "restored"; Save(Path.Combine(backup, "snapshot.xml"), saved); return 0;
            }
            var plan = Inspect(sid, profile, true); plan.Id = id;
            CloseApps(plan.Apps);
            long required = plan.Apps.Sum(a => TreeSize(a.Directory)) + 512L * 1024 * 1024;
            if (new DriveInfo(Path.GetPathRoot(backup)).AvailableFreeSpace < required) throw new MigrationError(44, "Not enough disk space for a recoverable migration.");
            ProtectBackup(MachineBackups, sid);
            if (Directory.Exists(backup)) throw new MigrationError(41, "A migration backup with this identity already exists.");
            ProtectBackup(backup, sid);
            plan.Stage = "backup"; Save(Path.Combine(backup, "snapshot.xml"), plan);
            for (int i = 0; i < plan.Apps.Count; i++) CopyTree(plan.Apps[i].Directory, Path.Combine(backup, "app-" + i));
            try {
                CheckTasks(plan, true);
                plan.Stage = "changing"; Save(Path.Combine(backup, "snapshot.xml"), plan);
                StopService(plan); CheckEngineExited(plan); DeleteService(plan);
                for (int i = 0; i < plan.Apps.Count; i++) Uninstall(plan.Apps[i], Path.Combine(backup, "app-" + i));
                plan.Prepared = true; plan.Stage = "prepared"; Save(Path.Combine(backup, "snapshot.xml"), plan);
                return 0;
            } catch {
                try { Restore(plan, backup); plan.Stage = "restored"; Save(Path.Combine(backup, "snapshot.xml"), plan); }
                catch { throw new MigrationError(45, "Migration stopped and automatic recovery could not finish. Keep the installer backup and retry recovery."); }
                throw;
            }
        }
        static int Elevated(string mode, Snapshot plan) {
            if (Silent && !Admin) return 740;
            try { return Execute(Application.ExecutablePath, mode + " " + Quote(plan.Sid) + " " + plan.Id + (Silent ? " --silent" : ""), !Admin); }
            catch (Win32Exception e) { if (e.NativeErrorCode == 1223) return 1223; throw; }
        }
        static void UpdateServiceMetadata(Snapshot plan) {
            string state = Path.Combine(plan.Profile, @".mira\runtime\agent-service-state.json");
            if (!plan.HadService || !File.Exists(state)) return;
            NoLinks(state);
            var serializer = new System.Web.Script.Serialization.JavaScriptSerializer();
            var data = serializer.Deserialize<Dictionary<string, object>>(File.ReadAllText(state));
            if (Convert.ToString(data["service_mode"]) != "windows-service") throw new MigrationError(41, "Engine runtime changed during migration.");
            File.Copy(state, Path.Combine(Path.GetDirectoryName(Journal), "previous-service-state.json"), true);
            data["installed"] = false; data["running"] = false; data["pid"] = null;
            string temporary = state + ".migration-tmp";
            File.WriteAllText(temporary, serializer.Serialize(data)); File.Replace(temporary, state, null);
        }
        static int Migrate() {
            if (File.Exists(Journal)) {
                if (Load(Journal).Stage == "committed") Finish(false);
                else {
                    if (Silent) return 46;
                    if (MessageBox.Show(Text("A previous migration did not finish. Restore the old MIRA before retrying this installation?", "上次迁移未完成。是否先恢复旧版 MIRA，再重试本次安装？"), "MIRA", MessageBoxButtons.OKCancel, MessageBoxIcon.Warning) != DialogResult.OK) return 1223;
                    int recovered = Finish(true); if (recovered != 0) return recovered;
                }
            }
            var plan = Inspect(UserSid, Profile, false);
            if (plan.Apps.Count == 0 && !plan.HadService) return 0;
            if (!Silent && MessageBox.Show(Text("The old MIRA will be closed and removed, including its background service. Your conversations, projects and settings will be kept. The new MIRA will be installed for this Windows user. Continue?", "将关闭并移除旧版 MIRA 及其后台服务，保留会话、项目和设置。新版仅安装给当前 Windows 用户。是否继续？"), "MIRA", MessageBoxButtons.OKCancel, MessageBoxIcon.Information) != DialogResult.OK) return 1223;
            CheckTasks(plan, false);
            CloseApps(plan.Apps);
            plan.Id = Guid.NewGuid().ToString("N"); Save(Journal, plan);
            bool system = plan.HadService || plan.Apps.Any(a => a.Machine);
            if (system) {
                int result = Elevated("cleanup", plan);
                if (result != 0) {
                    string snapshot = Path.Combine(Backup(plan.Id), "snapshot.xml");
                    bool unchanged = !Directory.Exists(Backup(plan.Id));
                    if (File.Exists(snapshot)) { string stage = Load(snapshot).Stage; unchanged = stage == "backup" || stage == "restored"; }
                    if (unchanged) { if (Directory.Exists(Backup(plan.Id))) Directory.Delete(FilePath(Backup(plan.Id)), true); File.Delete(Journal); }
                    return result;
                }
            }
            string userBackup = Path.Combine(Path.GetDirectoryName(Journal), plan.Id);
            var userPlan = new Snapshot { Sid = plan.Sid, Profile = plan.Profile, Apps = plan.Apps.Where(a => !a.Machine).ToList() };
            try {
                for (int i = 0; i < userPlan.Apps.Count; i++) CopyTree(userPlan.Apps[i].Directory, Path.Combine(userBackup, "app-" + i));
                CheckEngineExited(userPlan);
                userPlan.Stage = "changing"; Save(Path.Combine(userBackup, "snapshot.xml"), userPlan);
                for (int i = 0; i < userPlan.Apps.Count; i++) Uninstall(userPlan.Apps[i], Path.Combine(userBackup, "app-" + i));
                if (plan.HadService && ServiceExists()) throw new MigrationError(42, "The legacy service is still installed.");
                UpdateServiceMetadata(plan); plan.Prepared = true; plan.Stage = "prepared"; Save(Journal, plan); return 0;
            } catch { Restore(userPlan, userBackup); if (system) Elevated("restore", plan); throw; }
        }
        static int Finish(bool rollback) {
            if (!File.Exists(Journal)) return 0;
            var plan = Load(Journal);
            if (plan.Sid != UserSid || !Same(plan.Profile, Profile)) throw new MigrationError(41, "Migration journal belongs to another Windows user.");
            if (plan.Stage == "committed") rollback = false;
            if (!rollback) { plan.Stage = "committed"; Save(Journal, plan); }
            string backup = Backup(plan.Id);
            string local = Path.Combine(Path.GetDirectoryName(Journal), plan.Id);
            if (rollback) {
                if (Directory.Exists(backup)) { int result = Elevated("restore", plan); if (result != 0) return result; }
                string userSnapshot = Path.Combine(local, "snapshot.xml");
                if (File.Exists(userSnapshot)) Restore(Load(userSnapshot), local);
                string previous = Path.Combine(Path.GetDirectoryName(Journal), "previous-service-state.json");
                if (File.Exists(previous)) File.Copy(previous, Path.Combine(Profile, @".mira\runtime\agent-service-state.json"), true);
            }
            foreach (string folder in new [] { backup, local }) if (Directory.Exists(folder)) { NoLinks(folder); Directory.Delete(FilePath(folder), true); }
            string oldState = Path.Combine(Path.GetDirectoryName(Journal), "previous-service-state.json");
            if (File.Exists(oldState)) File.Delete(oldState);
            File.Delete(Journal); return 0;
        }
        [STAThread]
        public static int Main(string[] args) {
            // PyInstaller dependencies can exceed MAX_PATH once copied into a recovery backup.
            // Opt in on the installed Framework runtime without changing machine-wide policy.
            AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling", false);
            AppContext.SetSwitch("Switch.System.IO.BlockLongPaths", false);
            Silent = args.Contains("--silent");
            try {
                bool worker = args.Length > 0 && (args[0] == "cleanup" || args[0] == "restore");
                using (var gate = new Mutex(false, worker ? @"Global\MIRA.LegacyServiceMigration" : @"Local\MIRA.LegacyMigration." + UserSid)) {
                    bool acquired;
                    try { acquired = gate.WaitOne(0); } catch (AbandonedMutexException) { acquired = true; }
                    if (!acquired) return 1618;
                    try { return Dispatch(args); } finally { gate.ReleaseMutex(); }
                }
            } catch (Exception error) {
                var known = error as MigrationError;
                string message = known == null ? Text("Migration could not finish. No new installation will proceed. Details: ", "迁移未能完成，已停止安装新版。详情：") + error.Message : known.Message;
                Console.Error.WriteLine(message);
                if (!Silent) MessageBox.Show(message, "MIRA", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return known == null ? 40 : known.Code;
            }
        }
        static int Dispatch(string[] args) {
                if (args.Length == 0) return 2;
                if (args[0] == "cleanup" || args[0] == "restore") return args.Length >= 3 ? Worker(args[1], args[2], args[0] == "restore") : 2;
                if (args[0] == "migrate") return Migrate();
                if (args[0] == "commit") return Finish(false);
                if (args[0] == "rollback") return Finish(true);
                if (args[0] == "inspect") { var p = Inspect(UserSid, Profile, false); Console.WriteLine("legacy_apps=" + p.Apps.Count + "; service=" + p.HadService); return 0; }
                return 2;
        }
    }
    static class Native {
        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern IntPtr OpenSCManager(string machine, string database, int access);
        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern IntPtr OpenService(IntPtr manager, string name, int access);
        [DllImport("advapi32.dll", SetLastError = true)] public static extern bool DeleteService(IntPtr service);
        [DllImport("advapi32.dll")] public static extern bool CloseServiceHandle(IntPtr handle);
        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern IntPtr CreateService(IntPtr manager, string name, string display, int access, int type, int start, int error, string binary, string group, IntPtr tag, string dependencies, string account, string password);
    }
}
