import test from "node:test";
import assert from "node:assert/strict";
import { editBatch, mergeImport } from "../server/user-playlists.mjs";

test("a bad batch never partially changes membership or creates a playlist", () => {
  const db = {
    favorites: ["a"],
    playlists: {
      existing: { id: "existing", platform: "local", tracks: ["a"] },
    },
  };
  const before = structuredClone(db);
  const load = (id) => {
    if (id === "expired")
      throw Object.assign(new Error("expired"), { status: 404 });
    return { id };
  };
  for (const action of ["create", "add"]) {
    assert.throws(
      () =>
        editBatch(
          db,
          {
            action,
            playlistId: "existing",
            title: "new",
            trackIds: ["b", "expired"],
          },
          load,
        ),
      { status: 404 },
    );
    assert.deepEqual(db, before);
  }
  for (const trackIds of [[], null, ["a", null], ["a", "   "]]) {
    assert.throws(
      () => editBatch(db, { action: "unfavorite", trackIds }, load),
      { status: 400 },
    );
    assert.deepEqual(db, before);
  }
});

test("bulk edits preserve order, count unique actual changes, and survive a fresh import", () => {
  const ids = Array.from({ length: 12000 }, (_, i) => "qq-" + (i + 1));
  const info = { id: "imported", title: "big", platform: "qq" };
  const db = {
    playlists: { imported: { ...info, tracks: ids } },
    favorites: ["qq-5", "legacy", "legacy"],
  };
  const load = (id) => ({ id });
  const request = (action, trackIds) =>
    editBatch(db, { action, trackIds, playlistId: "imported" }, load).result;
  const selected = ids.slice(0, 10000);
  assert.equal(request("remove", [...selected, ...selected]).changed, 10000);
  assert.equal(request("remove", selected).changed, 0);
  assert.equal(
    request("add", ["qq-10001", "studio-0", "qq-2", "studio-0"]).changed,
    2,
  );
  assert.deepEqual(db.playlists.imported.tracks, [
    ...ids.slice(10000),
    "studio-0",
    "qq-2",
  ]);
  assert.deepEqual(
    mergeImport(db.playlists.imported, info, ids).tracks,
    db.playlists.imported.tracks,
  );
  assert.deepEqual(request("unfavorite", ["legacy", "legacy", "gone"]), {
    changed: 1,
  });
  assert.deepEqual(db.favorites, ["qq-5"]);
});
