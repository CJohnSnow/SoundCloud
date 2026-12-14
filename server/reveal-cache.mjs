import { execFile } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { managedAudioPath } from "./managed-audio.mjs";

const exec = promisify(execFile);
const error = (message, status) => Object.assign(new Error(message), { status });

// Call the Windows Shell directly. The selected path is data in the child
// environment, independent of command-line quoting and the console code page.
const selectInExplorer = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class SoundfieldShell {
  [DllImport("shell32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
  public static extern int SHParseDisplayName(string path, IntPtr context, out IntPtr pidl, uint mask, out uint attrs);
  [DllImport("shell32.dll", ExactSpelling=true)]
  public static extern int SHOpenFolderAndSelectItems(IntPtr pidl, uint count, IntPtr children, uint flags);
}
'@
$item = [IntPtr]::Zero
[uint32]$attrs = 0
try {
  $hr = [SoundfieldShell]::SHParseDisplayName($env:SOUNDFIELD_MEDIA_FILE, [IntPtr]::Zero, [ref]$item, 0, [ref]$attrs)
  [Runtime.InteropServices.Marshal]::ThrowExceptionForHR($hr)
  $hr = [SoundfieldShell]::SHOpenFolderAndSelectItems($item, 0, [IntPtr]::Zero, 0)
  [Runtime.InteropServices.Marshal]::ThrowExceptionForHR($hr)
} finally {
  [Runtime.InteropServices.Marshal]::FreeCoTaskMem($item)
}
`;

export async function revealCachedAudio(cacheDir, track, { platform = process.platform, execute = exec } = {}) {
  const file = managedAudioPath(cacheDir, track);
  if (!file) throw error("这首歌曲没有可显示的本地音频。", 404);

  let selected;
  try {
    const root = await realpath(cacheDir);
    const info = await lstat(file);
    selected = await realpath(file);
    if (!info.isFile() || path.dirname(selected) !== root) throw error("无效的缓存文件。", 404);
  } catch {
    throw error("本地音频已移走或无法访问。", 404);
  }
  const options = { timeout: 15_000, windowsHide: true };
  if (platform !== "darwin" && platform !== "win32") throw error("当前系统暂不支持在文件夹中显示。", 501);
  try {
    if (platform === "darwin") {
      await execute("/usr/bin/open", ["-R", selected], options);
    } else {
      const powershell = path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      await execute(powershell, ["-NoProfile", "-NonInteractive", "-STA", "-Command", selectInExplorer], {
        ...options, env: { ...process.env, SOUNDFIELD_MEDIA_FILE: selected },
      });
    }
  } catch {
    throw error("未能在文件夹中显示此音频，请确认文件仍在并重试。", 500);
  }
}
