import path from "node:path";

const audioExtension = /\.(?:mp3|m4a|mp4|flac|aac|ogg|aiff|wav)$/i;
const windowsDevice = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])(?: *\.|$)/i;

// At load time the library migrates legacy absolute paths to file names.
export function managedAudioPath(cacheDir, track) {
  const name = track?.path;
  if (track?.status !== "ready" || typeof name !== "string" ||
      !audioExtension.test(name) || name.startsWith(".") || windowsDevice.test(name) ||
      /[<>:"/\\|?*\x00-\x1f]/u.test(name)) return null;
  return path.resolve(cacheDir, name);
}
