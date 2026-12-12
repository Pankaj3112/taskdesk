// TaskdeskSetup.exe: the Windows download. A small starter around Squirrel's Setup.exe (embedded as the resource
// SquirrelSetup.exe; scripts/build-desktop.mjs --installer builds and signs both). Squirrel's own Setup.exe, started
// while Taskdesk is installed, ends the running app, deletes %LOCALAPPDATA%\taskdesk and installs again ("burning it to
// the ground", Squirrel.Windows src/Update/Program.cs Install); two of them at once delete each other's files and end
// with "Installation has failed". This starter decides first:
//
//   - Another Taskdesk setup runs (a named mutex of this Windows sign-in): "Taskdesk is already being installed"
//     (with --silent: wait until it is done, then go on below).
//   - Taskdesk is installed (Update.exe and an app-<version>\Taskdesk.exe): no new install. The installed app starts
//     (or comes to the front) with --update-now: it looks for a newer version and installs it (electron/main.cjs).
//     With --silent (winget, scripted installs): nothing to do when the installed version is this one or newer; an
//     older one is updated by Squirrel's setup as before.
//   - Else: Squirrel's setup installs Taskdesk, with the same arguments.
//
// Built with the .NET Framework's csc.exe (Squirrel needs .NET Framework 4.6.2 anyway). No third-party code.
using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;

static class TaskdeskSetup
{
    const string AppFolder = "taskdesk"; // Squirrel's package id: %LOCALAPPDATA%\taskdesk
    const string Exe = "Taskdesk.exe";

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int MessageBoxW(IntPtr hWnd, string text, string caption, uint type);
    const uint MB_ICONINFORMATION = 0x40;
    const uint MB_SETFOREGROUND = 0x10000;

    static bool German()
    {
        return CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "de";
    }

    static void Tell(string de, string en)
    {
        MessageBoxW(IntPtr.Zero, German() ? de : en, "Taskdesk", MB_ICONINFORMATION | MB_SETFOREGROUND);
    }

    [STAThread]
    static int Main(string[] args)
    {
        bool silent = args.Any(a => a == "--silent" || a == "-s");
        bool owned;
        // Local\: one per Windows sign-in, like the install (per person, no admin).
        using (var mutex = new Mutex(true, @"Local\Taskdesk.Setup", out owned))
        {
            if (!owned)
            {
                if (!silent)
                {
                    Tell("Taskdesk wird gerade schon installiert. Warte kurz, das andere Setup-Fenster macht es fertig.",
                         "Taskdesk is already being installed. Give it a moment: the other setup finishes it.");
                    return 0;
                }
                try
                {
                    if (!mutex.WaitOne(TimeSpan.FromMinutes(15))) return 1;
                }
                catch (AbandonedMutexException) { } // the other setup ended without releasing it: ours now
            }
            try
            {
                return Run(args, silent);
            }
            finally
            {
                mutex.ReleaseMutex();
            }
        }
    }

    static int Run(string[] args, bool silent)
    {
        string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), AppFolder);
        string update = Path.Combine(root, "Update.exe");
        Version installed = InstalledVersion(root);
        Version ours = Version.Parse(SetupInfo.Version);

        if (installed != null && File.Exists(update))
        {
            if (silent)
            {
                if (installed >= ours) return 0;
                return RunSquirrel(args);
            }
            // The installed app (or the running one, which gets this start as its second instance) looks for a newer
            // version at once and shows it in its window.
            try
            {
                var psi = new ProcessStartInfo(update, "--processStart \"" + Exe + "\" --process-start-args \"--update-now\"");
                psi.UseShellExecute = false;
                Process.Start(psi);
                return 0;
            }
            catch (Exception)
            {
                Tell("Taskdesk ist schon installiert. Starte es über das Startmenü, es aktualisiert sich selbst.",
                     "Taskdesk is already installed. Start it from the Start menu: it updates itself.");
                return 0;
            }
        }
        return RunSquirrel(args);
    }

    /// <summary>The newest app-&lt;version&gt;\Taskdesk.exe under the install folder, else null.</summary>
    static Version InstalledVersion(string root)
    {
        if (!Directory.Exists(root)) return null;
        Version best = null;
        foreach (string dir in Directory.GetDirectories(root, "app-*"))
        {
            Version v;
            string name = Path.GetFileName(dir).Substring("app-".Length);
            int dash = name.IndexOf('-'); // a prerelease suffix: compare the numbers
            if (dash >= 0) name = name.Substring(0, dash);
            if (!Version.TryParse(name, out v)) continue;
            if (!File.Exists(Path.Combine(dir, Exe))) continue;
            if (best == null || v > best) best = v;
        }
        return best;
    }

    /// <summary>Squirrel's Setup.exe out of this file into a folder of its own, run with our arguments.</summary>
    static int RunSquirrel(string[] args)
    {
        string dir = Path.Combine(Path.GetTempPath(), "TaskdeskSetup-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        string setup = Path.Combine(dir, "TaskdeskSetup.exe");
        try
        {
            using (Stream src = Assembly.GetExecutingAssembly().GetManifestResourceStream("SquirrelSetup.exe"))
            using (FileStream dst = File.Create(setup))
            {
                src.CopyTo(dst);
            }
            var psi = new ProcessStartInfo(setup, string.Join(" ", args.Select(Quote)));
            psi.UseShellExecute = false;
            using (Process p = Process.Start(psi))
            {
                p.WaitForExit();
                return p.ExitCode;
            }
        }
        catch (Exception e)
        {
            Tell("Taskdesk konnte nicht installiert werden: " + e.Message, "Taskdesk could not be installed: " + e.Message);
            return 1;
        }
        finally
        {
            try { Directory.Delete(dir, true); } catch (Exception) { } // a setup that restarted itself still runs from it
        }
    }

    static string Quote(string a)
    {
        if (a.Length > 0 && a.IndexOfAny(new[] { ' ', '\t', '"' }) < 0) return a;
        return "\"" + a.Replace("\"", "\\\"") + "\"";
    }
}
