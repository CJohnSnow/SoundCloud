import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { managedAudioPath } from "../server/managed-audio.mjs";
import { revealCachedAudio } from "../server/reveal-cache.mjs";

test("仅允许资料库中就绪的音频文件名，包括转移过的中文文件名", () => {
  const dir = path.resolve("Audio");
  const track = { status: "ready", path: "从前 的歌, 01.m4a" };
  assert.equal(managedAudioPath(dir, track), path.join(dir, track.path));
  assert.equal(managedAudioPath(dir, { ...track, status: "failed" }), null);
  for (const name of ["../外部.mp3", "/tmp/a.wav", "C:\\x.mp3", "folder/a.mp3", "name:stream.mp3", "NUL.wav", "LPT¹.mp3", ".part.mp3", "helper.exe", "x.mp3\n"]) {
    assert.equal(managedAudioPath(dir, { ...track, path: name }), null, name);
  }
});

test("Finder 和资源管理器按完整 Unicode 文件路径选中已缓存或导入的音频", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "声场 缓存 [测试]"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const track = { status: "ready", path: "歌曲, 01 $&'.m4a" };
  const file = path.join(dir, track.path);
  await writeFile(file, "test");
  const expected = await realpath(file);
  let called;
  const execute = async (...args) => { called = args; };
  await revealCachedAudio(dir, track, { platform: "darwin", execute });
  assert.deepEqual(called.slice(0, 2), ["/usr/bin/open", ["-R", expected]]);
  await revealCachedAudio(dir, track, { platform: "win32", execute });
  assert.equal(path.win32.basename(called[0]), "powershell.exe");
  assert.equal(called[2].env.SOUNDFIELD_MEDIA_FILE, expected);
  assert.equal(called[1].at(-1).includes(expected), false);
  assert.match(called[1].at(-1), /SHOpenFolderAndSelectItems/);
  await assert.rejects(revealCachedAudio(dir, track, {
    platform: "darwin", execute: async () => { throw Error("system dispatch failed"); },
  }), { status: 500 });
});

test("音频丢失、无缓存、文件夹或软链接均不能触发系统选中", async t => {
  const temporary = await mkdtemp(path.join(tmpdir(), "soundfield-reveal-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const dir = path.join(temporary, "Audio");
  await mkdir(dir);
  const run = track => revealCachedAudio(dir, track, {
    platform: "darwin", execute() { assert.fail("系统打开指令不应执行"); },
  });
  const track = { status: "ready", path: "managed.mp3" };
  await assert.rejects(run(track), { status: 404 });
  await assert.rejects(run({ ...track, status: "matching" }), { status: 404 });
  await assert.rejects(run({ audio: "/music/studio-0.m4a", status: "ready" }), { status: 404 });
  await mkdir(path.join(dir, "directory.mp3"));
  await assert.rejects(run({ ...track, path: "directory.mp3" }), { status: 404 });
  const outside = path.join(temporary, "outside.mp3");
  await writeFile(outside, "test");
  // Windows file symlinks require Developer Mode or elevated permissions. The
  // directory case above exercises the regular-file check on every platform.
  if (process.platform !== "win32") {
    await symlink(outside, path.join(dir, track.path));
    await assert.rejects(run(track), { status: 404 });
  }
});
