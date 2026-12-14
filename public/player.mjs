const formatTime = seconds => {
  const time = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  return Math.floor(time / 60) + ':' + String(time % 60).padStart(2, '0');
};

function shuffled(items) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

export function createPlayer({ getTrack, getFavorites, onFavorite, onPlayed, onVolume, onChange, onNeedCache, onDetails, onTrackChange, getDetailTrackId, getDetailQueue, notify, icon, escape }) {
  const footer = document.querySelector('#player');
  const panel = document.querySelector('#queue-panel');
  const audio = document.querySelector('#audio');
  let currentId = null;
  let queue = [];
  let order = [];
  let shuffle = false;
  let repeat = 0;
  let waiting = false;
  let submitting = false;
  let starting = false;
  let generation = 0;
  let recorded = null;
  let restoringVolume = 0.65;
  let scrubbing = false;
  let coverKey = null;
  let displayedId = null;
  const motionPreference = matchMedia('(prefers-reduced-motion: reduce)');

  function button(action, label, graphic, size, extra = '') {
    return '<button type="button" class="pf-button ' + extra + '" data-player="' + action +
      '" title="' + label + '" aria-label="' + label + '">' + icon(graphic, size) + '</button>';
  }

  footer.innerHTML = `
    <div class="pf-now">
      <button type="button" class="pf-detail-link" data-player="details" title="歌曲详情与歌词" aria-label="正在播放的歌曲详情与歌词"><span class="pf-cover"></span>
        <span class="pf-meta"><span class="pf-title"></span><span class="pf-artist"></span></span></button>
      ${button('favorite', '喜欢', 'heart', 17, 'pf-favorite')}
    </div>
    <div class="pf-center">
      <div class="pf-transport">
        ${button('shuffle', '随机播放', 'shuffle', 17)}
        ${button('previous', '上一首', 'previous', 17, 'pf-skip')}
        ${button('toggle', '播放', 'play', 17, 'pf-primary')}
        ${button('next', '下一首', 'next', 17, 'pf-skip')}
        ${button('repeat', '开启列表循环', 'repeat', 17)}
      </div>
      <div class="pf-timeline"><time class="pf-elapsed">0:00</time><input class="pf-seek" type="range" min="0" max="100" step="0.1" value="0" aria-label="播放进度"><time class="pf-duration">0:00</time></div>
    </div>
    <div class="pf-right">
      <div class="pf-volume-group">${button('mute', '静音', 'volume', 18)}<input class="pf-volume" type="range" min="0" max="1" step="0.01" aria-label="音量"></div>
      <span class="pf-separator" aria-hidden="true"></span>
      ${button('lyrics', '查看歌词', 'lyrics', 18)}
      ${button('queue', '播放队列', 'queue', 20)}
    </div>`;
  panel.classList.add('pf-panel');
  panel.hidden = true;
  panel.setAttribute('aria-label', '播放队列');
  panel.innerHTML = '<div class="pf-panel-head"><h2>播放队列</h2>' +
    button('close', '关闭队列', 'close', 17) + '</div><div class="pf-queue-list"></div>';

  const byAction = name => footer.querySelector('[data-player="' + name + '"]');
  const seek = footer.querySelector('.pf-seek');
  const volume = footer.querySelector('.pf-volume');
  const cover = footer.querySelector('.pf-cover');
  const elapsed = footer.querySelector('.pf-elapsed');
  const durationLabel = footer.querySelector('.pf-duration');
  const queueList = panel.querySelector('.pf-queue-list');
  const queueButton = byAction('queue');
  queueButton.setAttribute('aria-controls', panel.id);

  function paintButton(element, graphic, size, label) {
    if (element.dataset.graphic !== graphic) {
      const changed = Boolean(element.dataset.graphic);
      element.innerHTML = icon(graphic, size);
      if (changed && element.dataset.player === 'toggle') element.firstElementChild.classList.add('pf-symbol-enter');
      element.dataset.graphic = graphic;
    }
    element.title = label;
    element.setAttribute('aria-label', label);
  }

  function artwork(track) {
    const fallback = '<span class="pf-art-fallback" aria-hidden="true">' + icon('music', 21) + '</span>';
    return fallback + (track?.cover ? '<img alt="" decoding="async" src="' + escape(track.cover) + '">' : '');
  }

  // A remote album cover can expire independently of the local audio.
  function discardBrokenArt(event) {
    if (event.target.tagName === 'IMG') event.target.remove();
  }
  panel.addEventListener('error', discardBrokenArt, true);
  footer.addEventListener('error', discardBrokenArt, true);

  function paintQueue() {
    if (panel.hidden) return;
    const tracks = order.map(getTrack).filter(Boolean);
    const html = tracks.map((track, i) => {
      const current = track.id === currentId;
      const position = current ? icon(!audio.paused ? 'volume' : 'play', 13) : String(i + 1);
      return '<button type="button" class="pf-queue-row' + (current ? ' pf-selected' : '') +
        '" data-track="' + escape(track.id) + '"' + (current ? ' aria-current="true"' : '') + '>' +
        '<span class="pf-queue-num">' + position + '</span><span class="pf-queue-cover">' + artwork(track) + '</span>' +
        '<span class="pf-queue-meta"><b>' + escape(track.title) + '</b><small>' + escape(track.artist) +
        '</small></span><time>' + formatTime(track.duration) + '</time></button>';
    }).join('') || '<p class="pf-empty">队列为空</p>';
    if (queueList.dataset.key !== html) {
      const top = queueList.scrollTop;
      queueList.innerHTML = html;
      queueList.dataset.key = html;
      queueList.scrollTop = top;
    }
  }

  function paintProgress() {
    const track = getTrack(currentId);
    const total = Number.isFinite(audio.duration) && audio.getAttribute('src') === track?.audio ? audio.duration : Number(track?.duration) || 0;
    const position = scrubbing ? Number(seek.value) : audio.currentTime || 0;
    seek.max = String(total || 1);
    if (!scrubbing) seek.value = String(Math.min(position, total));
    seek.disabled = !track?.audio || !(total > 0);
    seek.style.setProperty('--pf-level', (total ? Math.min(100, position / total * 100) : 0) + '%');
    seek.setAttribute('aria-valuetext', formatTime(position) + ' / ' + formatTime(total));
    elapsed.textContent = formatTime(position);
    durationLabel.textContent = formatTime(total);
  }

  function paintVolume() {
    const level = audio.muted ? 0 : audio.volume;
    volume.value = String(level);
    volume.style.setProperty('--pf-level', level * 100 + '%');
    volume.setAttribute('aria-valuetext', Math.round(level * 100) + '%');
    paintButton(byAction('mute'), level ? 'volume' : 'mute', 18, level ? '静音' : '取消静音');
  }

  function controlFor(id) {
    const selected = Boolean(id && currentId === id);
    const pending = selected && waiting;
    const active = selected && (pending || starting || (!audio.paused && !audio.ended && !audio.error));
    return { active, waiting: pending, graphic: active ? 'pause' : 'play',
      label: pending ? '取消等待播放' : active ? '暂停' : '播放' };
  }

  function refresh() {
    const track = getTrack(currentId);
    const key = track?.cover || '';
    if (coverKey !== key) {
      cover.innerHTML = artwork(track);
      coverKey = key;
    }
    const target = getDetailTrackId?.() || currentId;
    const control = controlFor(target);
    const pending = waiting;
    const title = footer.querySelector('.pf-title'), artist = footer.querySelector('.pf-artist');
    const titleText = track?.title || '尚未选择歌曲';
    const artistText = pending ? '正在准备本地音频…' : track?.artist || '';
    if (title.textContent !== titleText) title.textContent = titleText;
    if (artist.textContent !== artistText) artist.textContent = artistText;
    if (displayedId !== currentId) {
      if (displayedId && !motionPreference.matches) {
        for (const node of [cover, title.parentElement]) {
          node.getAnimations().forEach(animation => animation.cancel());
          node.animate([{ opacity: 0.38, transform: 'translateY(2px)' }, { opacity: 1, transform: 'translateY(0)' }],
            { duration: 175, easing: 'ease-out' });
        }
      }
      displayedId = currentId;
    }
    const favorite = byAction('favorite');
    const liked = getFavorites().includes(currentId);
    paintButton(favorite, 'heart', 17, liked ? '取消喜欢' : '喜欢');
    favorite.disabled = !track;
    favorite.setAttribute('aria-pressed', String(liked));
    const primary = byAction('toggle');
    paintButton(primary, control.graphic, 17, control.label);
    primary.disabled = !getTrack(target);
    if (target !== currentId && !primary.disabled) primary.title = '播放《' + getTrack(target).title + '》';
    primary.classList.toggle('pf-waiting', control.waiting);
    byAction('shuffle').setAttribute('aria-pressed', String(shuffle));
    byAction('repeat').setAttribute('aria-pressed', String(Boolean(repeat)));
    byAction('repeat').classList.toggle('pf-repeat-one', repeat === 2);
    paintButton(byAction('repeat'), 'repeat', 17, ['开启列表循环', '列表循环，切换为单曲循环', '单曲循环，关闭循环'][repeat]);
    byAction('next').disabled = order.length === 0 || (order.indexOf(currentId) >= order.length - 1 && repeat !== 1);
    byAction('previous').disabled = !track;
    panel.inert = panel.hidden;
    queueButton.setAttribute('aria-expanded', String(!panel.hidden));
    queueButton.setAttribute('aria-pressed', String(!panel.hidden));
    paintVolume();
    paintProgress();
    paintQueue();
  }

  function publish() {
    refresh();
    onChange?.();
  }

  function setQueue(ids, id) {
    if (!Array.isArray(ids)) {
      if (order.includes(id)) return;
      ids = [id];
    }
    queue = [...new Set(ids)].filter(item => getTrack(item));
    if (id && !queue.includes(id)) queue.unshift(id);
    order = shuffle ? [id, ...shuffled(queue.filter(item => item !== id))].filter(Boolean) : [...queue];
  }

  function setSource(track) {
    const next = track?.audio || null;
    if (audio.getAttribute('src') === next) return;
    audio.pause();
    if (next) audio.setAttribute('src', next);
    else audio.removeAttribute('src');
    audio.load();
  }

  function init(id, ids = [], level = 0.65) {
    generation++;
    waiting = starting = submitting = false;
    recorded = null;
    currentId = getTrack(id) ? id : ids.find(item => getTrack(item)) || null;
    setQueue(ids, currentId);
    const number = Number(level);
    audio.volume = Number.isFinite(number) ? Math.max(0, Math.min(1, number)) : 0.65;
    if (audio.volume) restoringVolume = audio.volume;
    audio.preload = 'metadata';
    setSource(getTrack(currentId));
    refresh();
  }

  async function startAudio(track, token) {
    waiting = false;
    starting = true;
    setSource(track);
    try {
      if (audio.ended) audio.currentTime = 0;
      const promise = audio.play();
      publish();
      await promise;
    } catch (error) {
      if (token !== generation || error.name === 'AbortError') return;
      if (error.name === 'NotAllowedError') notify('请点一下播放按钮继续播放。');
      else if (!audio.error) notify('这首音频暂时无法播放，请重试。');
    } finally {
      if (token === generation) {
        starting = false;
        publish();
      }
    }
  }

  async function play(id, ids) {
    const track = getTrack(id);
    if (!track) return;
    if (track.source === 'local' && !track.audio) {
      notify('请在「本地音乐」中为这首歌重新关联音频文件。');
      return;
    }
    const token = ++generation;
    const previousId = currentId;
    if (id !== previousId) { recorded = null; scrubbing = false; }
    currentId = id;
    setQueue(ids, id);
    setSource(track);
    waiting = !track.audio;
    starting = Boolean(track.audio);
    submitting = waiting;
    if (id !== previousId) onTrackChange?.(id, previousId);
    if (track.audio) return startAudio(track, token);
    publish();
    try {
      await onNeedCache(id);
      if (token !== generation) return;
      submitting = false;
      updateAfterCache();
    } catch (error) {
      if (token !== generation) return;
      waiting = submitting = false;
      notify(error.message || '暂时无法取得这首歌的音源。');
      publish();
    }
  }

  function updateAfterCache() {
    const track = getTrack(currentId);
    // Release a removed file even if the media element still has buffered audio.
    if (!track?.audio && audio.hasAttribute('src')) {
      generation++;
      waiting = submitting = starting = scrubbing = false;
      recorded = null;
      setSource(null);
      publish();
      return;
    }
    if (waiting && !submitting && track?.audio) {
      void startAudio(track, generation);
      return;
    }
    if (waiting && !submitting && (track?.status === 'failed' || !track)) {
      waiting = false;
      notify(track?.error || '暂时没有找到可播放的音源。');
      publish();
      return;
    }
    refresh();
  }

  function toggleTrack(id, ids) {
    if (!id) return;
    if (!controlFor(id).active) return play(id, ids);
    generation++;
    waiting = submitting = starting = false;
    audio.pause();
    publish();
  }

  function toggle() {
    const target = getDetailTrackId?.() || currentId;
    return toggleTrack(target, target !== currentId ? getDetailQueue?.(target) : undefined);
  }

  function step(direction, automatic = false) {
    if (!order.length) return;
    if (!automatic && direction < 0 && audio.currentTime > 3) {
      audio.currentTime = 0;
      return;
    }
    if (automatic && repeat === 2) {
      audio.currentTime = 0;
      void play(currentId);
      return;
    }
    let index = order.indexOf(currentId);
    for (let count = 0; count < order.length; count++) {
      index += direction;
      if (repeat === 1) index = (index + order.length) % order.length;
      if (index < 0 || index >= order.length) break;
      const next = getTrack(order[index]);
      if (!next || next.status === 'uncached' || (next.source === 'local' && !next.audio)) continue;
      void play(next.id);
      return;
    }
    if (direction < 0 && audio.getAttribute('src')) {
      audio.currentTime = 0;
    } else {
      publish();
    }
  }

  function setPanel(open) {
    panel.hidden = !open;
    refresh();
    if (open) {
      panel.querySelector('.pf-selected')?.scrollIntoView({ block: 'nearest' });
      panel.querySelector('[data-player="close"]').focus({ preventScroll: true });
    } else {
      queueButton.focus({ preventScroll: true });
    }
  }

  const seeLyrics = () => { if (currentId) { panel.hidden = true; refresh(); onDetails(currentId); } };
  const actions = {
    details: seeLyrics, lyrics: seeLyrics,
    toggle, next: () => step(1), previous: () => step(-1),
    favorite: () => onFavorite(currentId, !getFavorites().includes(currentId)),
    shuffle: () => {
      shuffle = !shuffle;
      order = shuffle && currentId ? [currentId, ...shuffled(queue.filter(id => id !== currentId))] : [...queue];
      refresh();
    },
    repeat: () => { repeat = (repeat + 1) % 3; refresh(); },
    mute: () => {
      if (audio.volume) { restoringVolume = audio.volume; audio.volume = 0; }
      else audio.volume = restoringVolume;
      audio.muted = false;
      paintVolume();
      onVolume(audio.volume);
    },
    queue: () => setPanel(panel.hidden)
  };

  footer.addEventListener('click', event => {
    const control = event.target.closest('[data-player]');
    if (control && !control.disabled) actions[control.dataset.player]?.();
  });
  panel.addEventListener('click', event => {
    const row = event.target.closest('[data-track]');
    if (row) void toggleTrack(row.dataset.track);
    else if (event.target.closest('[data-player="close"]')) setPanel(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !panel.hidden) { event.preventDefault(); setPanel(false); }
  });
  document.addEventListener('pointerdown', event => {
    if (!panel.hidden && !panel.contains(event.target) && !queueButton.contains(event.target)) {
      panel.hidden = true;
      refresh();
    }
  });

  seek.addEventListener('input', () => { scrubbing = true; paintProgress(); });
  seek.addEventListener('change', () => {
    const target = Number(seek.value);
    if (audio.readyState >= HTMLMediaElement.HAVE_METADATA) audio.currentTime = target;
    scrubbing = false;
    paintProgress();
  });
  seek.addEventListener('pointercancel', () => { scrubbing = false; paintProgress(); });
  volume.addEventListener('input', () => {
    audio.muted = false;
    audio.volume = Number(volume.value);
    if (audio.volume) restoringVolume = audio.volume;
    paintVolume();
  });
  volume.addEventListener('change', () => onVolume(audio.volume));
  audio.addEventListener('volumechange', paintVolume);
  for (const event of ['timeupdate', 'durationchange', 'loadedmetadata', 'seeked']) audio.addEventListener(event, paintProgress);
  audio.addEventListener('playing', () => {
    if (audio.paused || waiting || !audio.getAttribute('src') || audio.getAttribute('src') !== getTrack(currentId)?.audio) return;
    if (recorded !== currentId) { recorded = currentId; onPlayed(currentId); }
    publish();
  });
  audio.addEventListener('pause', publish);
  audio.addEventListener('ended', () => { if (audio.ended && !waiting) step(1, true); });
  audio.addEventListener('error', () => {
    if (!audio.error || !audio.getAttribute('src')) return;
    starting = false;
    notify('无法读取这首音频，请检查本地文件。');
    publish();
  });

  return { init, play, toggle, toggleTrack, controlFor, refresh, updateAfterCache, get waiting() { return waiting; }, get currentId() { return currentId; }, get playing() { return !audio.paused && !audio.ended && !audio.error; } };
}
