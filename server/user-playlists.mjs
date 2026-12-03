import { randomUUID } from 'node:crypto';

const unique = ids => [...new Set(ids)];
const error = (message, status = 400) => Object.assign(new Error(message), {status});

export function mergeImport(existing, info, remoteIds) {
  const added = existing?.localAdds || [];
  const removed = existing?.localRemovals || [];
  const overrides = new Set([...added, ...removed]);
  // A partial response cannot tell us which existing remote tracks have actually been removed.
  const source = info.warning && existing ? [...existing.tracks, ...remoteIds] : remoteIds;
  const tracks = unique([...source.filter(id => !overrides.has(id)), ...added]);
  return {...info, tracks, importedAt: Date.now(), localAdds: added, localRemovals: removed};
}

function validateIds(ids) {
  if (!Array.isArray(ids) || !ids.length) throw error('请选择歌曲。');
  if (ids.some(id => typeof id !== 'string' || !id.trim() || id.length > 200)) throw error('无效的歌曲编号。');
  return unique(ids);
}

function requirePlaylist(db, id) {
  if (typeof id !== 'string' || !Object.hasOwn(db.playlists, id)) throw error('找不到这个歌单。', 404);
  return db.playlists[id];
}

function createPlaylist(db, title, tracks) {
  const name = typeof title === 'string' && title.trim();
  if (!name || name.length > 100) throw error('请输入 1 至 100 个字符的歌单名称。');
  const id = 'user-' + randomUUID();
  const playlist = {id, title:name, platform:'local', importedAt:Date.now(), tracks};
  db.playlists[id] = playlist;
  return playlist;
}

function changeTracks(playlist, ids, adding) {
  const present = new Set(playlist.tracks);
  const changed = ids.filter(id => present.has(id) !== adding);
  if (!changed.length) return 0;
  const selected = new Set(changed);
  playlist.tracks = adding ? [...playlist.tracks, ...changed] : playlist.tracks.filter(id => !selected.has(id));
  if (playlist.platform !== 'local') {
    const adds = (playlist.localAdds || []).filter(id => !selected.has(id));
    const removals = (playlist.localRemovals || []).filter(id => !selected.has(id));
    playlist.localAdds = adding ? [...adds, ...changed] : adds;
    playlist.localRemovals = adding ? removals : [...removals, ...changed];
  }
  return changed.length;
}

export function editPlaylist(db, {action, playlistId, trackId, title}) {
  const ids = trackId === undefined ? [] : validateIds([trackId]);
  if (action === 'create') return createPlaylist(db, title, ids);
  if (action !== 'add' && action !== 'remove') throw error('不支持的歌单操作。');
  const list = requirePlaylist(db, playlistId);
  if (!ids.length) throw error('请选择歌曲。');
  changeTracks(list, ids, action === 'add');
  return list;
}

export function editBatch(db, payload, requireTrack) {
  if (!payload || typeof payload !== 'object') throw error('请提交有效的批量操作。');
  const {action, playlistId, title} = payload;
  const ids = validateIds(payload.trackIds);
  if (action === 'unfavorite') {
    const selected = new Set(ids);
    const changed = new Set(db.favorites.filter(id => selected.has(id))).size;
    if (changed) db.favorites = db.favorites.filter(id => !selected.has(id));
    return {result:{changed}, tracks:[]};
  }
  if (!['add', 'create', 'remove'].includes(action)) throw error('不支持的批量操作。');
  // Resolve all additions before changing membership or starting any downloads. Removals may be stale legacy IDs.
  const list = action === 'create' ? undefined : requirePlaylist(db, playlistId);
  const tracks = action === 'remove' ? [] : ids.map(requireTrack);
  if (action === 'create') {
    const created = createPlaylist(db, title, ids);
    return {result:{id:created.id, changed:ids.length}, tracks};
  }
  return {result:{id:list.id, changed:changeTracks(list, ids, action === 'add')}, tracks};
}
