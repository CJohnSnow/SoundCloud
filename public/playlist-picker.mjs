import { closeSheet } from './dialog-motion.mjs';

export function createPlaylistPicker({ getPlaylists, mutate, mutateBatch, onBatchSaved, refresh, navigate, notify, icon, escape }) {
  if (!document.querySelector('link[data-playlist-picker-style]')) {
    const style = document.createElement('link');
    style.rel = 'stylesheet';
    style.href = new URL('./playlist-picker.css', import.meta.url).href;
    style.dataset.playlistPickerStyle = '';
    document.head.append(style);
  }
  const dialog = document.createElement('dialog');
  dialog.className = 'sfp-dialog';
  dialog.setAttribute('aria-labelledby', 'sfp-title');
  dialog.innerHTML = `<div class="sfp-sheet">
    <button type="button" class="sfp-close" aria-label="关闭歌单窗口">${icon('close', 15)}</button>
    <h2 id="sfp-title" tabindex="-1"></h2><p class="sfp-track"></p>
    <div class="sfp-browse">
      <div class="sfp-list" role="group" aria-label="可选歌单"></div>
      <button class="sfp-new" type="button">${icon('plus', 16)}新建歌单</button>
    </div>
    <form class="sfp-form" hidden>
      <label for="sfp-name">歌单名称</label>
      <input id="sfp-name" type="text" maxlength="100" placeholder="输入歌单名称" autocomplete="off">
      <div class="sfp-form-actions">
        <button class="sfp-back" type="button">${icon('left', 14)}选择已有歌单</button>
        <button class="sfp-submit" type="submit"></button>
      </div>
    </form>
    <p class="sfp-error" role="alert" hidden></p>
  </div>`;
  document.body.append(dialog);
  const el = selector => dialog.querySelector(selector);
  const browse = el('.sfp-browse');
  const list = el('.sfp-list');
  const form = el('.sfp-form');
  const input = el('#sfp-name');
  const back = el('.sfp-back');
  const submit = el('.sfp-submit');
  const message = el('.sfp-error');
  const platforms = { local: '自建歌单', netease: '网易云音乐', qq: 'QQ 音乐' };
  let track;
  let batchIds;
  let busy = false;

  function setError(text = '') {
    message.textContent = text;
    message.hidden = !text;
  }

  function show(createMode) {
    browse.hidden = createMode;
    form.hidden = !createMode;
    back.hidden = !track && !batchIds;
    input.value = '';
    submit.disabled = true;
    submit.textContent = track || batchIds ? '创建并添加' : '创建歌单';
    el('#sfp-title').textContent = createMode ? '新建歌单' : '添加到歌单';
    const caption = el('.sfp-track');
    caption.textContent = batchIds ? `已选择 ${batchIds.size} 首歌曲` : [track?.title, track?.artist].filter(Boolean).join(' · ');
    caption.title = caption.textContent;
    caption.hidden = !track && !batchIds;
    setError();
    if (!createMode) {
      const playlists = getPlaylists().filter(p => Object.hasOwn(platforms, p.platform));
      list.innerHTML = playlists.map(p => {
        const count = batchIds
          ? p.tracks.reduce((total, id) => total + Number(batchIds.has(id)), 0)
          : Number(p.tracks.includes(track.id));
        const included = count === (batchIds?.size || 1);
        let status = included ? '已添加' : '';
        if (batchIds) status = included ? '全部已添加' : count ? `已添加 ${count}/${batchIds.size} 首` : '均未添加';
        const name = escape(p.title), id = escape(p.id);
        const label = `<span class="sfp-art">${icon('listmusic', 19)}</span>
          <span class="sfp-label"><b title="${name}">${name}</b><span class="sfp-meta">
          <small>${platforms[p.platform]} · ${p.tracks.length} 首</small>
          ${status ? '<span class="' + (count ? 'sfp-included' : 'sfp-remaining') + '">' + (included ? icon('check', 12) : '') + status + '</span>' : ''}</span></span>`;
        if (batchIds && included) return `<div class="sfp-row sfp-member" aria-disabled="true">${label}</div>`;
        return included
          ? `<div class="sfp-row sfp-member">${label}<button type="button" class="sfp-remove"
              data-sfp-remove="${id}" aria-label="从${name}移除">移除</button></div>`
          : `<div class="sfp-row"><button type="button" class="sfp-destination" data-sfp-add="${id}"
              aria-label="添加到${name}${batchIds ? '，' + status : ''}">${label}<span class="sfp-plus">${icon('plus', 15)}</span></button></div>`;
      }).join('');
      if (!playlists.length) {
        const empty = document.createElement('p');
        empty.className = 'sfp-empty';
        empty.textContent = batchIds ? '还没有歌单，可以为所选歌曲新建一个。' : '还没有歌单，可以为这首歌新建一个。';
        list.append(empty);
      }
    }
    if (!dialog.open) dialog.showModal();
    if (!createMode) list.scrollTop = 0;
    (createMode ? input : el('#sfp-title')).focus({ preventScroll: true });
  }

  async function save(action, playlist) {
    if (busy) return;
    const title = action === 'create' ? input.value.trim() : playlist?.title;
    if (action === 'create' && !title) { input.focus(); return; }
    const payload = { action };
    if (batchIds) payload.trackIds = [...batchIds];
    if (track) payload.trackId = track.id;
    if (playlist) payload.playlistId = playlist.id;
    if (action === 'create') payload.title = title;
    busy = true;
    setError();
    dialog.setAttribute('aria-busy', 'true');
    const wasEmptyCreate = !track && !batchIds;
    let result;
    try {
      result = batchIds ? await mutateBatch(payload) : await mutate(payload);
    } catch (error) {
      busy = false;
      dialog.removeAttribute('aria-busy');
      if (dialog.open && !dialog.inert) setError(error.message || '保存失败，请重试。');
      else notify(error.message || '保存歌单失败。');
      return;
    }
    try {
      let refreshed = true;
      try { await refresh(); } catch { refreshed = false; }
      const isOpen = dialog.open && !dialog.inert;
      if (dialog.open) await closeSheet(dialog);
      if (batchIds) onBatchSaved?.(batchIds);
      if (!refreshed) { notify('歌单已保存，资料库暂时无法刷新。'); return; }
      if (wasEmptyCreate && isOpen) navigate('playlist', result.id);
      if (batchIds) {
        notify(result.changed ? `已向「${title}」添加 ${result.changed} 首歌曲` : `所选歌曲已在「${title}」中`);
        return;
      }
      const text = action === 'remove' ? `已从「${title}」移除` : wasEmptyCreate ? `已创建「${title}」` : `已添加到「${title}」`;
      notify(text);
    } catch {
      if (dialog.open) await closeSheet(dialog);
      notify('歌单已保存，资料库暂时无法刷新。');
    } finally {
      busy = false;
      dialog.removeAttribute('aria-busy');
    }
  }

  function open(value) {
    if (!value?.id || busy || dialog.open) return;
    track = value;
    batchIds = null;
    show(false);
  }

  function openBatch(tracks) {
    if (busy || dialog.open || !Array.isArray(tracks)) return false;
    const ids = new Set(tracks.map(t => t?.id).filter(Boolean));
    if (!ids.size) return false;
    track = null;
    batchIds = ids;
    show(false);
    return true;
  }

  function create() {
    if (busy || dialog.open) return;
    track = null;
    batchIds = null;
    show(true);
  }

  list.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button || button.disabled || busy) return;
    const { sfpAdd, sfpRemove } = button.dataset;
    const target = getPlaylists().find(p => p.id === (sfpAdd || sfpRemove));
    if (target) void save(sfpRemove ? 'remove' : 'add', target);
  });
  input.addEventListener('input', () => { submit.disabled = !input.value.trim(); setError(); });
  form.addEventListener('submit', event => { event.preventDefault(); void save('create'); });
  el('.sfp-new').addEventListener('click', () => { if (!busy) show(true); });
  back.addEventListener('click', () => { if (!busy) show(false); });
  el('.sfp-close').addEventListener('click', () => closeSheet(dialog));
  dialog.addEventListener('cancel', event => { event.preventDefault(); void closeSheet(dialog); });
  dialog.addEventListener('keydown', event => event.stopPropagation());
  dialog.addEventListener('click', event => {
    event.stopPropagation();
    if (event.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) void closeSheet(dialog);
  });
  return { open, openBatch, create };
}
