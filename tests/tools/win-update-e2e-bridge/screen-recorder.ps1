# Records the desktop as numbered PNG frames until -StopFile appears; also grabs the
# "Finishing update" window and, at the end, the main Orca window. Windows PowerShell 5.1, ASCII only.
param(
  [Parameter(Mandatory = $true)][string]$OutDir,
  [Parameter(Mandatory = $true)][string]$StopFile,
  [int]$IntervalMs = 120,
  [int]$MaxFrames = 2400
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type -ReferencedAssemblies System.Drawing @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Drawing;
using System.Drawing.Imaging;
public static class OrcaShot {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  public static List<string[]> List() {
    var rows = new List<string[]>();
    EnumWindows((h, l) => {
      var sb = new StringBuilder(512);
      GetWindowTextW(h, sb, 512);
      uint pid; GetWindowThreadProcessId(h, out pid);
      RECT r; GetWindowRect(h, out r);
      rows.Add(new string[] { h.ToInt64().ToString(), pid.ToString(), IsWindowVisible(h) ? "1" : "0", sb.ToString(), (r.Right - r.Left).ToString(), (r.Bottom - r.Top).ToString() });
      return true;
    }, IntPtr.Zero);
    return rows;
  }
  public static bool SaveWindow(IntPtr h, string path) {
    RECT r; GetWindowRect(h, out r);
    int w = r.Right - r.Left, hh = r.Bottom - r.Top;
    if (w <= 0 || hh <= 0) return false;
    using (var bmp = new Bitmap(w, hh)) {
      bool ok;
      using (var g = Graphics.FromImage(bmp)) { IntPtr dc = g.GetHdc(); ok = PrintWindow(h, dc, 2); g.ReleaseHdc(dc); }
      bmp.Save(path, ImageFormat.Png);
      return ok;
    }
  }
  public static void SaveScreen(string path, int w, int h) {
    using (var bmp = new Bitmap(w, h)) {
      using (var g = Graphics.FromImage(bmp)) { g.CopyFromScreen(0, 0, 0, 0, new Size(w, h)); }
      bmp.Save(path, ImageFormat.Png);
    }
  }
}
"@
[void][OrcaShot]::SetProcessDPIAware()
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
# Clear the desktop (runner console) so the Orca windows are the only thing on screen.
try { (New-Object -ComObject Shell.Application).MinimizeAll() } catch { }
# Runner VMs sometimes show a Windows 'System Properties' paging-file notice; close it so it is not in the recording.
function Close-SystemNotices {
  foreach ($w in @([OrcaShot]::List() | Where-Object { $_[2] -eq '1' -and $_[3] -eq 'System Properties' })) {
    [void][OrcaShot]::PostMessageW([IntPtr][int64]$w[0], 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
  }
}
Close-SystemNotices
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$finishingShots = 0
$screenErrors = 0
$lastError = ''

function Get-OrcaWindows {
  $orcaPids = @(Get-Process -Name Orca -ErrorAction SilentlyContinue | ForEach-Object { [uint32]$_.Id })
  return @([OrcaShot]::List() | Where-Object { $orcaPids -contains [uint32]$_[1] -and $_[3] -ne '' })
}

for ($frame = 1; $frame -le $MaxFrames; $frame++) {
  $stop = Test-Path -LiteralPath $StopFile
  if ($frame % 10 -eq 0) { Close-SystemNotices }
  $wins = Get-OrcaWindows
  $finishing = $wins | Where-Object { $_[3] -eq 'Orca Setup' -or $_[3] -like 'Finishing update*' } | Select-Object -First 1
  $tag = if ($finishing) { '-finishing' } else { '' }
  try {
    [OrcaShot]::SaveScreen((Join-Path $OutDir ('rec-{0:D4}{1}.png' -f $frame, $tag)), $bounds.Width, $bounds.Height)
  } catch { $screenErrors++; $lastError = $_.Exception.Message }
  if ($finishing -and $finishingShots -lt 12) {
    $finishingShots++
    try { [void][OrcaShot]::SaveWindow([IntPtr][int64]$finishing[0], (Join-Path $OutDir ('finishing-window-{0:D2}.png' -f $finishingShots))) } catch { $lastError = $_.Exception.Message }
  }
  if ($stop) {
    $main = $wins | Where-Object { $_[2] -eq '1' -and $_[3] -ne 'Orca Setup' -and $_[3] -notlike 'Finishing update*' -and $_[3] -notlike '*IME*' } |
      Sort-Object { [int]$_[4] * [int]$_[5] } -Descending | Select-Object -First 1
    if ($main) {
      try { [void][OrcaShot]::SaveWindow([IntPtr][int64]$main[0], (Join-Path $OutDir 'newest-app-window.png')) } catch { $lastError = $_.Exception.Message }
    }
    break
  }
  Start-Sleep -Milliseconds $IntervalMs
}
[pscustomobject]@{
  frames = $frame
  screen = "$($bounds.Width)x$($bounds.Height)"
  finishingShots = $finishingShots
  screenErrors = $screenErrors
  lastError = $lastError
} | ConvertTo-Json -Compress
