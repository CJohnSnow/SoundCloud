import { closeSheet } from './dialog-motion.mjs';

const localTypes = /\.(mp3|m4a|mp4|flac|aac|ogg|aiff|wav)$/i;

function sourceFromText(value) {
  const link = value.match(/https?:\/\/[^\s<>"'，。！？、；（(）】》]+/i);
  if (!link) return;
  try {
    const { hostname } = new URL(link[0]);
    if (hostname === '163cn.tv' || /(^|\.)music\.163\.com$/.test(hostname)) return 'netease';
    if (/(^|\.)y\.qq\.com$/.test(hostname)) return 'qq';
  } catch { /* A partially typed URL is expected. */ }
}

function readDuration(file, signal) {
  if (signal.aborted) return Promise.resolve(0);
  return new Promise(resolve => {
    const audio = document.createElement('audio');
    const src = URL.createObjectURL(file);
    const finish = () => {
      clearTimeout(timer);
      const seconds = Number.isFinite(audio.duration) ? audio.duration : 0;
      audio.onloadedmetadata = audio.onerror = null;
      signal.removeEventListener('abort', finish);
      audio.removeAttribute('src');
      audio.load();
      URL.revokeObjectURL(src);
      resolve(Math.round(seconds));
    };
    const timer = setTimeout(finish, 3000);
    signal.addEventListener('abort', finish, { once: true });
    audio.preload = 'metadata';
    audio.onloadedmetadata = audio.onerror = finish;
    audio.src = src;
  });
}

async function post(url, body, signal, contentType) {
  const headers = { 'x-soundfield': '1' };
  if (contentType) headers['Content-Type'] = contentType;
  const response = await fetch(url, { method: 'POST', headers, body, signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '导入失败，请重试。');
  return data;
}

export function createImporter({ refresh, navigate, notify, icon }) {
  const dialog = document.getElementById('import-dialog');
  dialog.classList.add('sf-import');
  dialog.setAttribute('aria-labelledby', 'sfi-title');
  dialog.setAttribute('aria-describedby', 'sfi-description');
  dialog.innerHTML = `
    <div class="sfi-sheet">
      <button type="button" class="sfi-dismiss" aria-label="关闭导入窗口">${icon('close', 16)}</button>
      <div class="sfi-symbol" aria-hidden="true">${icon('link', 24)}</div>
      <h2 id="sfi-title"></h2>
      <p id="sfi-description" class="sfi-description"></p>
      <form class="sfi-form" novalidate>
        <label for="sfi-input">歌单分享链接</label>
        <textarea id="sfi-input" rows="3" maxlength="3000" placeholder="粘贴歌单链接，或完整的分享文字…" spellcheck="false" aria-describedby="sfi-hint sfi-message"></textarea>
        <div class="sfi-providers" aria-label="支持的平台">
          <span data-source="netease"><i></i>网易云音乐</span>
          <span data-source="qq"><i></i>QQ 音乐</span>
          <span class="sfi-detection" aria-live="polite"></span>
        </div>
        <p id="sfi-hint" class="sfi-hint">${icon('download', 16)}<span>导入后会从多个音源匹配完整录音，缓存后即可离线播放。</span></p>
        <p id="sfi-message" class="sfi-error" role="alert" hidden></p>
        <button class="sfi-primary" type="submit"><span></span><span aria-hidden="true">${icon('arrowRight', 17)}</span></button>
      </form>
      <div class="sfi-local-panel" hidden>
        <div class="sfi-work" role="status" aria-live="polite" hidden></div>
        <progress class="sfi-progress" hidden></progress>
        <ul class="sfi-errors" aria-label="未导入的文件" hidden></ul>
        <button type="button" class="sfi-primary sfi-choose">${icon('folder', 17)}选择音频文件</button>
        <button type="button" class="sfi-primary sfi-finish" hidden>完成</button>
      </div>
      <div class="sfi-bottom"><button type="button" class="sfi-local">${icon('folder', 16)}导入本地音频</button>
        <button type="button" class="sfi-cancel" hidden>取消导入</button></div>
      <input class="sfi-file" type="file" accept=".mp3,.m4a,.mp4,.flac,.aac,.ogg,.aiff,.wav" multiple hidden>
    </div>`;
  const el = selector => dialog.querySelector(selector);
  const form = el('.sfi-form');
  const submit = el('button[type="submit"]');
  const input = el('#sfi-input');
  const files = el('.sfi-file');
  const local = el('.sfi-local-panel');
  const errors = el('.sfi-errors');
  const status = el('.sfi-work');
  const progress = el('.sfi-progress');
  const choose = el('.sfi-choose');
  const finish = el('.sfi-finish');
  const localButton = el('.sfi-local');
  const cancel = el('.sfi-cancel');
  const bottom = el('.sfi-bottom');
  let active;
  let linkedTrack;

  function updateForm() {
    const source = sourceFromText(input.value);
    for (const chip of el('.sfi-providers').querySelectorAll('[data-source]')) {
      chip.classList.toggle('sfi-detected', chip.dataset.source === source);
    }
    el('.sfi-detection').textContent = source ? '已识别平台' : '';
    submit.disabled = !input.value.trim() || !!active;
    submit.firstElementChild.textContent = active ? '正在读取歌单…' : '导入歌单';
  }

  function setError(message) {
    el('#sfi-message').textContent = message;
    el('#sfi-message').hidden = !message;
    input.setAttribute('aria-invalid', String(!!message));
  }

  function setMode(isLocal) {
    form.hidden = isLocal;
    local.hidden = !isLocal;
    localButton.hidden = isLocal;
    bottom.hidden = isLocal && !active;
    cancel.hidden = !active;
    input.disabled = !!active;
    choose.hidden = !!active;
    finish.hidden = true;
    status.hidden = progress.hidden = errors.hidden = true;
    errors.replaceChildren();
    if (linkedTrack) {
      el('#sfi-title').textContent = '关联本地音频';
      const name = [linkedTrack.title, linkedTrack.artist].filter(Boolean).join(' · ');
      el('#sfi-description').textContent = `为「${name}」选择本地音频文件，关联后即可在原歌单中播放。`;
    } else {
      el('#sfi-title').textContent = isLocal ? '导入本地音频' : '导入歌单';
      el('#sfi-description').textContent = isLocal
        ? '选择文件或把音乐拖入窗口。每个文件最大 300 MB。'
        : '从网易云音乐或 QQ 音乐复制公开歌单的分享链接。';
    }
    el('.sfi-symbol').innerHTML = icon(isLocal ? 'folder' : 'link', 24);
    setError('');
    updateForm();
  }

  function open() {
    if (active || dialog.open) return;
    input.value = '';
    setMode(false);
    dialog.showModal();
    input.focus();
  }

  function selectFiles(track) {
    if (active) return;
    linkedTrack = track;
    files.multiple = !track;
    setMode(true);
    if (!dialog.open) dialog.showModal();
    choose.focus();
    files.click();
  }

  function openLocal() { selectFiles(); }

  function linkLocal(track) {
    if (!track?.id || !['failed', 'uncached'].includes(track.status) || dialog.open) return;
    selectFiles(track);
  }

  async function dismiss() {
    active?.abort();
    active = undefined;
    const target = linkedTrack;
    await closeSheet(dialog);
    if (target && document.activeElement === document.body) {
      document.querySelector(`[data-play="${CSS.escape(target.id)}"]`)?.focus({ preventScroll: true });
    }
    linkedTrack = undefined;
    files.multiple = true;
  }

  async function importLink(event) {
    event.preventDefault();
    if (active || !input.value.trim()) return;
    if (!sourceFromText(input.value)) {
      setError('未识别歌单来源，请粘贴网易云音乐或 QQ 音乐的分享链接。');
      input.focus();
      return;
    }
    const controller = new AbortController();
    active = controller;
    setMode(false);
    localButton.hidden = true;
    try {
      const data = await post('/api/import', JSON.stringify({ input: input.value.trim() }), controller.signal, 'application/json');
      await refresh();
      if (controller.signal.aborted) return;
      await dismiss();
      navigate('playlist', data.id);
      notify(data.warning || '歌单已导入资料库');
    } catch (error) {
      if (active !== controller) return;
      active = undefined;
      setMode(false);
      setError(error.message || '导入失败，请重试。');
      input.focus();
    }
  }

  async function importFiles(selection) {
    if (active || !selection.length) return;
    const target = linkedTrack;
    const controller = new AbortController();
    const { signal } = controller;
    active = controller;
    setMode(true);
    status.hidden = progress.hidden = false;
    progress.max = selection.length;
    let imported = 0;
    let failed = 0;
    for (const [i, file] of selection.entries()) {
      if (signal.aborted) break;
      progress.value = i;
      status.textContent = target ? `正在关联 ${file.name}` : `正在导入 ${i + 1} / ${selection.length} · ${file.name}`;
      try {
        if (!localTypes.test(file.name)) throw new Error('不支持此文件格式');
        if (!file.size) throw new Error('文件为空');
        if (file.size > 300 * 1024 * 1024) throw new Error('超出 300 MB');
        const duration = await readDuration(file, signal);
        if (signal.aborted) break;
        const query = new URLSearchParams({ name: file.name, duration: String(duration) });
        if (target) query.set('track', target.id);
        await post('/api/local?' + query, file, signal);
        imported++;
      } catch (error) {
        if (signal.aborted) break;
        failed++;
        const item = document.createElement('li');
        item.textContent = `${file.name} · ${error.message || '导入失败'}`;
        errors.append(item);
        errors.hidden = false;
      }
    }
    if (imported) {
      try { await refresh(); } catch { notify('音频已保存，资料库暂时无法刷新。'); }
    }
    if (signal.aborted || active !== controller) return;
    active = undefined;
    if (imported && !target) navigate('local');
    if (!failed) {
      await dismiss();
      notify(target ? `已为《${target.title}》关联本地音频` : `已导入 ${imported} 个音频文件`);
      return;
    }
    progress.hidden = bottom.hidden = true;
    status.textContent = target ? '关联失败，请重新选择音频文件。' : `已导入 ${imported} 个文件，${failed} 个文件未能导入。`;
    choose.hidden = false;
    finish.hidden = false;
    finish.focus();
  }

  input.addEventListener('input', () => { setError(''); updateForm(); });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  form.addEventListener('submit', importLink);
  // Prevent Edge from navigating away from the player when Explorer drops a file.
  const fileDrag = event => Array.from(event.dataTransfer?.types || []).includes('Files');
  const canDrop = () => !active && !dialog.inert && !document.querySelector('dialog[open]:not(#import-dialog)');
  document.addEventListener('dragover', event => {
    if (!fileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = canDrop() ? 'copy' : 'none';
  });
  document.addEventListener('drop', event => {
    if (!fileDrag(event)) return;
    event.preventDefault();
    if (!canDrop()) return;
    const selected = Array.from(event.dataTransfer.files);
    if (!selected.length) return;
    if (linkedTrack && selected.length !== 1) { notify('请选择一个音频文件进行关联。'); return; }
    if (!dialog.open) dialog.showModal();
    void importFiles(selected);
  });
  files.addEventListener('change', () => {
    const selected = Array.from(files.files);
    files.value = '';
    void importFiles(linkedTrack ? selected.slice(0, 1) : selected);
  });
  files.addEventListener('cancel', () => { if (linkedTrack && !active) dismiss(); });
  choose.addEventListener('click', () => selectFiles(linkedTrack));
  localButton.addEventListener('click', openLocal);
  finish.addEventListener('click', dismiss);
  cancel.addEventListener('click', dismiss);
  el('.sfi-dismiss').addEventListener('click', dismiss);
  dialog.addEventListener('cancel', event => { event.preventDefault(); dismiss(); });
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dismiss();
  });
  return { open, openLocal, linkLocal };
}
