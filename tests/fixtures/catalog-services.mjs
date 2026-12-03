// Reproduce the external JSON/audio contracts in a child process while exercising the real HTTP server.
import { readFile } from "node:fs/promises";
const recording = await readFile(
  new URL("../../public/music/studio-0.m4a", import.meta.url),
);
const seconds = 97;
const song = (id) => ({
  id,
  name: "Song " + id,
  ar: [{ name: "Performer" }],
  al: { name: "Record", picUrl: "https://p1.music.126.net/cover.jpg" },
  dt: seconds * 1000,
});

globalThis.fetch = async (input) => {
  const url = new URL(input);
  if (process.env.SF_TEST_OFFLINE) throw Error("unavailable while offline");
  switch (url.pathname) {
    case "/api/cloudsearch/pc":
      return Response.json({
        code: 200,
        result: { songs: [song(101), song(102), song(103)] },
      });
    case "/soso/fcgi-bin/client_search_cp":
      return Response.json({ code: 0, data: { song: { list: [] } } });
    case "/api/song/lyric":
      return Response.json({
        code: 200,
        lrc: {
          lyric: "[00:01.00]First fixture lyric\n[00:18.25]Next fixture lyric",
        },
      });
    case "/api/song/enhance/player/url/v1": {
      const [id] = JSON.parse(url.searchParams.get("ids"));
      return Response.json({
        code: 200,
        data: [
          {
            id,
            code: 200,
            level: "standard",
            size: recording.byteLength,
            time: seconds * 1000,
            url: "https://p1.music.126.net/fixture.m4a",
          },
        ],
      });
    }
    case "/fixture.m4a":
      return new Response(recording, {
        headers: {
          "Content-Type": "audio/mp4",
          "Content-Length": String(recording.byteLength),
        },
      });
    case "/api/v6/playlist/detail":
      return Response.json({
        code: 200,
        playlist: {
          name: "Imported",
          coverImgUrl: "https://p1.music.126.net/list.jpg",
          tracks: [{ id: 101, name: "Song 101", ar: [], al: { name: "" } }],
          trackIds: [{ id: 101 }],
          trackCount: 1,
        },
      });
    default:
      throw Error("Unexpected provider URL in fixture: " + url.pathname);
  }
};
