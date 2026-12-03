const clock = seconds => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');

export function createLyricsPage({main, getTrack, player, getLyrics, icon, escape, notify, onAdd, onFavorite, getFavorites, getQueue}) {
  const audio = document.querySelector('#audio');
  let id, page, scroller, data, lines = [], active = -1, sequence = 0, seekTime = null;
  let scrollFrame = 0, boundaryTimer = 0, resumeTimer = 0, browsing = false, pointerDown = false;
  let nextBoundary = -1;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

  function seekWhenReady() {
    if (seekTime === null || !id || player.currentId !== id || audio.readyState < 1 ||
        audio.getAttribute('src') !== getTrack(id)?.audio) return;
    const target = seekTime;
    seekTime = null;
    audio.currentTime = Math.min(target, Number.isFinite(audio.duration) ? audio.duration : target);
  }

  function cancelMotion() {
    cancelAnimationFrame(scrollFrame);
    scrollFrame = 0;
  }

  function centerLine(animate) {
    cancelMotion();
    const line = lines[active];
    if (!line || !scroller) return;
    const target = Math.max(0, Math.min(scroller.scrollHeight - scroller.clientHeight,
      line.offsetTop - Math.max(16, (scroller.clientHeight - Math.min(line.offsetHeight, scroller.clientHeight)) * 0.35)));
    const start = scroller.scrollTop;
    const distance = target - start;
    if (!animate || reducedMotion.matches || Math.abs(distance) < 2) {
      scroller.scrollTop = target;
      return;
    }
    const duration = Math.min(540, 260 + Math.abs(distance) * 0.7);
    const startTime = performance.now();
    function step(now) {
      const t = Math.min(1, (now - startTime) / duration);
      scroller.scrollTop = start + distance * (1 - (1 - t) ** 3);
      scrollFrame = t < 1 ? requestAnimationFrame(step) : 0;
    }
    scrollFrame = requestAnimationFrame(step);
  }

  function resumeFollowing() {
    clearTimeout(resumeTimer);
    resumeTimer = 0;
    browsing = false;
  }

  function browseLyrics() {
    if (data?.status !== 'synced') return;
    browsing = true;
    cancelMotion();
    clearTimeout(resumeTimer);
    if (pointerDown) return;
    resumeTimer = setTimeout(() => {
      resumeFollowing();
      if (player.playing && player.currentId === id) centerLine(true);
    }, 4500);
  }

  function endDrag() {
    if (!pointerDown) return;
    pointerDown = false;
    if (browsing) browseLyrics();
  }

  function resetBoundary() {
    clearTimeout(boundaryTimer);
    nextBoundary = -1;
  }

  function follow(event) {
    if (!page?.isConnected || data?.status !== 'synced') return;
    const seek = event?.type === 'seeked';
    const resume = event?.type === 'playing';
    if (seek) resumeFollowing();
    const time = player.currentId === id ? audio.currentTime : -1;
    let left = 0, right = data.lines.length;
    while (left < right) {
      const middle = (left + right) >>> 1;
      if (data.lines[middle].time <= time) left = middle + 1;
      else right = middle;
    }
    const next = left - 1;
    const changed = next !== active;
    if (changed) {
      lines[active]?.removeAttribute('aria-current');
      active = next;
      lines[active]?.setAttribute('aria-current', 'true');
    }
    if (!browsing && (seek || resume || (changed && player.playing))) {
      if (seek && next < 0) scroller.scrollTop = 0;
      else centerLine(!seek);
    }

    // timeupdate can arrive late on short lines. Schedule the next timestamp on the media clock.
    const stamp = time >= 0 && !audio.paused && audio.readyState >= 3 ? data.lines[left]?.time : undefined;
    if (stamp === undefined) { resetBoundary(); return; }
    if (stamp === nextBoundary && !seek && event?.type !== 'ratechange') return;
    resetBoundary();
    nextBoundary = stamp;
    boundaryTimer = setTimeout(() => {
      nextBoundary = -1;
      follow();
    }, Math.max(20, Math.ceil((stamp - time) * 1000 / (audio.playbackRate || 1))));
  }

  function motionChanged() {
    if (reducedMotion.matches && !browsing) centerLine(false);
  }

  function update() {
    if (!page?.isConnected) return;
    const track = getTrack(id);
    if (track?.status === 'failed' || player.currentId !== id) seekTime = null;
    const state = player.controlFor(id);
    if (!state.active) seekTime = null;
    const play = page.querySelector('[data-song-button="play"]');
    play.setAttribute('aria-label', state.label);
    play.title = state.label;
    if (play.dataset.graphic !== state.graphic) {
      const changed = Boolean(play.dataset.graphic);
      play.innerHTML = icon(state.graphic, 15) + '<span></span>';
      if (changed) play.firstElementChild.classList.add('pf-symbol-enter');
      play.dataset.graphic = state.graphic;
    }
    const caption = play.querySelector('span');
    if (caption.textContent !== state.label) caption.textContent = state.label;
    const heart = page.querySelector('[data-song-button="favorite"]');
    const liked = getFavorites().includes(id);
    heart.setAttribute('aria-pressed', String(liked));
    heart.title = heart.ariaLabel = liked ? '取消喜欢' : '喜欢这首歌';
    follow();
  }

  function renderLyrics() {
    if (!page?.isConnected) return;
    const source = page.querySelector('.lyric-source');
    const heading = page.querySelector('.lyric-heading h3');
    heading.textContent = data?.status === 'synced' ? '逐句歌词' : '歌词';
    source.textContent = data?.source || '';
    cancelMotion();
    resetBoundary();
    resumeFollowing();
    scroller.scrollTop = 0;
    scroller.classList.toggle('lyric-synced', data?.status === 'synced');
    active = -1;
    lines = [];
    if (data?.status === 'synced' || data?.status === 'plain') {
      scroller.classList.remove('lyric-empty');
      const fragment = document.createDocumentFragment();
      for (const entry of data.lines) {
        const timed = data.status === 'synced';
        const row = document.createElement(timed ? 'button' : 'p');
        row.className = 'lyric-row';
        row.textContent = entry.text;
        if (timed) {
          row.type = 'button';
          row.dataset.seconds = String(entry.time);
          row.title = '从 ' + clock(entry.time) + ' 播放';
        }
        lines.push(row);
        fragment.append(row);
      }
      scroller.replaceChildren(fragment);
      follow();
      if (player.currentId === id) centerLine(false);
      return;
    }
    const status = data?.status || 'loading';
    const states = {
      loading: ['waveform', '正在查找歌词…'], instrumental: ['waveform', '纯音乐'],
      missing: ['music', '暂无歌词'], error: ['refresh', '歌词加载失败']
    };
    const [graphic, title] = states[status] || states.error;
    scroller.classList.add('lyric-empty');
    scroller.innerHTML = '<div class="lyric-empty-content"><span class="lyric-state-icon">' + icon(graphic, 31) +
      '</span><h4>' + title + '</h4>' +
      (status === 'error' ? '<p>' + escape(data.message || '请检查网络后重试。') +
        '</p><button type="button" class="lyric-retry" data-song-button="retry">重新加载</button>' : '') + '</div>';
  }

  async function load() {
    const token = ++sequence;
    data = null;
    renderLyrics();
    try {
      const result = await getLyrics(id);
      if (token === sequence) data = result;
    } catch (error) {
      if (token === sequence) data = {status: 'error', message: error.message};
    }
    if (token === sequence) renderLyrics();
  }

  async function click(event) {
    const button = event.target.closest('button');
    if (!button || !page.contains(button)) return;
    const trackId = id;
    try {
      if (button.dataset.seconds !== undefined) {
        const seconds = Number(button.dataset.seconds);
        resumeFollowing();
        // Register the jump after play selects the track. Metadata can arrive after the cache request completes.
        const playback = player.controlFor(trackId).active ? undefined : player.play(trackId, getQueue?.(trackId));
        seekTime = seconds;
        seekWhenReady();
        await playback;
        if (id === trackId && player.controlFor(trackId).active) { seekWhenReady(); follow(); }
        return;
      }
      switch (button.dataset.songButton) {
        case 'play':
          seekTime = null;
          await player.toggleTrack(trackId, player.currentId === trackId ? undefined : getQueue?.(trackId));
          break;
        case 'favorite': await onFavorite(trackId, !getFavorites().includes(trackId)); update(); break;
        case 'add': await onAdd(trackId); break;
        case 'retry': await load(); break;
      }
    } catch (error) { notify(error.message || '暂时无法完成操作。'); }
  }

  function open(track) {
    if (id === track.id && page?.isConnected) { update(); return; }
    close();
    id = track.id;
    const cover = track.cover ? '<img class="lyric-cover-photo" alt="" src="' + escape(track.cover) + '">' : '';
    const album = [track.album, track.duration > 0 ? clock(track.duration) : ''].filter(Boolean).map(escape).join(' · ');
    main.innerHTML = '<article class="lyric-page">' +
      '<section class="lyric-record" aria-label="歌曲详情">' +
      '<div class="lyric-art">' + icon('music', 64) + cover + '</div><div class="lyric-meta">' +
      '<h2>' + escape(track.title) + '</h2><p class="lyric-artist">' + escape(track.artist) +
      '</p><p class="lyric-album">' + album + '</p>' +
      '<div class="lyric-actions"><button type="button" data-song-button="play" class="lyric-play"></button>' +
      '<button type="button" data-song-button="favorite" class="lyric-round">' + icon('heart', 18) + '</button>' +
      '<button type="button" data-song-button="add" class="lyric-round" aria-label="添加到歌单" title="添加到歌单">' +
      icon('plus', 19) + '</button></div></div></section>' +
      '<section class="lyric-panel" aria-label="歌词"><header class="lyric-heading"><h3>歌词</h3>' +
      '<span class="lyric-source"></span></header><div class="lyric-scroller" tabindex="0" role="region" aria-label="歌词内容"></div></section></article>';
    page = main.querySelector('.lyric-page');
    const image = page.querySelector('img');
    image?.addEventListener('error', () => image.remove(), {once: true});
    scroller = page.querySelector('.lyric-scroller');
    scroller.addEventListener('wheel', browseLyrics, {passive: true});
    scroller.addEventListener('scroll', () => { if (browsing) browseLyrics(); }, {passive: true});
    scroller.addEventListener('pointerdown', () => { pointerDown = true; browseLyrics(); }, {passive: true});
    scroller.addEventListener('keydown', event => {
      if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', 'Tab'].includes(event.key)) browseLyrics();
    });
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
    window.addEventListener('blur', endDrag);
    reducedMotion.addEventListener('change', motionChanged);
    page.addEventListener('click', click);
    for (const event of ['timeupdate', 'seeked', 'playing', 'ratechange']) audio.addEventListener(event, follow);
    for (const event of ['pause', 'waiting', 'ended']) audio.addEventListener(event, resetBoundary);
    audio.addEventListener('loadedmetadata', seekWhenReady);
    audio.addEventListener('playing', seekWhenReady);
    update();
    void load();
  }

  function close() {
    sequence++;
    for (const event of ['timeupdate', 'seeked', 'playing', 'ratechange']) audio.removeEventListener(event, follow);
    for (const event of ['pause', 'waiting', 'ended']) audio.removeEventListener(event, resetBoundary);
    window.removeEventListener('pointerup', endDrag);
    window.removeEventListener('pointercancel', endDrag);
    window.removeEventListener('blur', endDrag);
    reducedMotion.removeEventListener('change', motionChanged);
    cancelMotion();
    resetBoundary();
    resumeFollowing();
    audio.removeEventListener('loadedmetadata', seekWhenReady);
    audio.removeEventListener('playing', seekWhenReady);
    id = page = scroller = data = null;
    lines = [];
    active = -1;
    seekTime = null;
    pointerDown = false;
  }

  return {open, update, close};
}
