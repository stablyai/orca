# Visible top-level windows as "pid<TAB>0<TAB>process<TAB>title" lines (the macOS lister's format).
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class OffmainRigWindows {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int max);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
}
"@
$rows = New-Object System.Collections.Generic.List[string]
[OffmainRigWindows]::EnumWindows({ param($h, $l)
  if ([OffmainRigWindows]::IsWindowVisible($h)) {
    $sb = New-Object System.Text.StringBuilder 256
    [void][OffmainRigWindows]::GetWindowText($h, $sb, 256)
    $windowPid = 0
    [void][OffmainRigWindows]::GetWindowThreadProcessId($h, [ref]$windowPid)
    if ($sb.Length -gt 0) {
      $name = (Get-Process -Id $windowPid -ErrorAction SilentlyContinue).ProcessName
      $rows.Add("$windowPid`t0`t$name`t$($sb.ToString())")
    }
  }
  return $true
}, [IntPtr]::Zero) | Out-Null
$rows -join "`n"
