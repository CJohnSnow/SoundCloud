import { collections, tracks as originals } from "./catalog.mjs";
import { icon } from "./icons.mjs";
import { createPlayer } from "./player.mjs";
import { createImporter } from "./importer.mjs";
import { createLyricsPage } from "./lyrics.mjs";
import { createPlaylistPicker } from "./playlist-picker.mjs";
import { confirmBatchRemoval, confirmCacheDeletion } from "./batch-confirm.mjs";

const $ = (s) => document.querySelector(s),
  main = $("#main"),
  browseView = $("#browse-view"),
  sheet = $("#song-sheet"),
  songContent = $("#song-content"),
  search = $("#search");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
let browseRoute = ["home", ""], detailQueue, detailOpener, goingBack = false;
const getDetailQueue = id => detailQueue?.includes(id) ? detailQueue : undefined;

function fadeIn(element, duration = 180) {
  if (element && !reducedMotion.matches) element.animate(
    [{ opacity: 0 }, { opacity: 1 }], { duration, easing: "ease-out" });
}
function fadeOutAndRemove(element) {
  element.inert = true;
  element.setAttribute("aria-hidden", "true");
  const fade = element.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 170, easing: "ease-in-out" });
  fade.finished.then(() => element.remove(), () => element.remove());
}
function fadeBrowsePage() {
  const stack = $("#view-stack");
  stack.querySelector(".view-snapshot")?.remove();
  const previous = document.createElement("div");
  previous.className = "view-scroll view-snapshot";
  const content = document.createElement("div");
  content.className = "page-content";
  const scrollTop = browseView.scrollTop;
  previous.append(content);
  content.append(...Array.from(main.childNodes));
  stack.insertBefore(previous, browseView);
  previous.scrollTop = scrollTop;
  fadeOutAndRemove(previous);
  fadeIn(main);
}
const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.userAgentData?.platform || navigator.platform);
$(".search-box kbd").textContent = isMac ? "⌘ K" : "Ctrl K";
search.setAttribute("aria-keyshortcuts", isMac ? "Meta+K" : "Control+K");
const escape = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const labels = {
  home: "发现音乐",
  collections: "精选歌单",
  favorites: "喜欢的音乐",
  recent: "最近播放",
  local: "本地音乐",
  downloads: "下载管理",
  playlist: "歌单",
  search: "搜索结果",
  songs: "精选单曲",
  song: "歌曲详情",
};
const statuses = {
  ready: "已缓存",
  uncached: "未缓存",
  matching: "正在匹配",
  queued: "等待匹配",
  failed: "匹配失败",
  pending: "待匹配",
  online: "在线曲目",
};
const platformName = {
  netease: "网易云音乐",
  qq: "QQ 音乐",
  studio: "声场精选",
  local: "自建歌单",
};
let lib = { tracks: [], playlists: [], recent: [], favorites: [], prefs: {} },
  trackMap = new Map(originals.map((t) => [t.id, t]));
let route = "home",
  detail = "",
  heroIndex = 0,
  limit = 80,
  tableQueues = [],
  toastTimer,
  poll,
  refreshSequence = 0,
  player,
  importer,
  lyrics,
  picker;
const onlineTracks = new Map();
let onlineSearch, searchTimer, searchController, detailRequest, navMarkup;
let selection, pickerSelection;
const getTrack = (id) => trackMap.get(id) || onlineTracks.get(id),
  getCollection = (id) =>
    collections.find((p) => p.id === id) ||
    lib.playlists.find((p) => p.id === id);
const duration = (n) =>
  n > 0
    ? Math.floor(n / 60) + ":" + String(Math.floor(n % 60)).padStart(2, "0")
    : "–";
const plural = (n) => n + " 首";
function notify(message) {
  if (!message) return;
  const t = $("#toast");
  t.textContent = message;
  t.classList.add("toast-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("toast-visible"), 4000);
}
async function request(url, body, signal) {
  const r = await fetch(
    url,
    body === undefined
      ? { cache: "no-store", signal }
      : {
          method: "POST",
          headers: { "content-type": "application/json", "x-soundfield": "1" },
          body: JSON.stringify(body),
        },
  );
  const result = await r.json();
  if (!r.ok) throw Object.assign(new Error(result.error || "无法完成操作。"), { status: r.status });
  return result;
}
async function trackRequest(id, url, body) {
  try {
    return await request(url, body);
  } catch (error) {
    const query = onlineTracks.get(id)?.searchQuery;
    if (error.status !== 404 || !query || trackMap.has(id)) throw error;
    // A search result can still be on screen or in the queue after the server's cache expires.
    const result = await request("/api/search?q=" + encodeURIComponent(query));
    if (!result.tracks.some(track => track.id === id)) throw error;
    rememberOnline(result.tracks, query);
    return request(url, body);
  }
}
const action = (name, id, value) =>
  trackRequest(id, "/api/actions", { action: name, id, value });
async function refresh() {
  const seq = ++refreshSequence;
  const state = await request("/api/library");
  if (seq !== refreshSequence) return;
  lib = state;
  trackMap = new Map([...originals, ...lib.tracks].map((t) => [t.id, t]));
  renderNav();
  if (route !== "home" || !main.hasChildNodes()) render();
  else markTracks();
  player?.refresh();
  player?.updateAfterCache();
  clearTimeout(poll);
  if (
    lib.tracks.some((t) => ["matching", "queued", "pending"].includes(t.status))
  )
    poll = setTimeout(() => refresh().catch((e) => notify(e.message)), 1500);
}
async function favorite(id, wanted) {
  const yes = wanted ?? !lib.favorites.includes(id);
  await action("favorite", id, yes);
  await refresh();
}
async function played(id) {
  await action("played", id);
  lib.recent = [id, ...lib.recent.filter((x) => x !== id)];
  if (route === "recent") render();
}
async function cache(id) {
  await action("cache", id);
  await refresh();
}
const navEntry = (view, img, text, id = "") =>
  '<button class="nav-link" data-view="' +
  view +
  '" data-id="' +
  escape(id) +
  '">' +
  icon(img, 19) +
  "<span>" +
  escape(text) +
  "</span></button>";
function renderNav() {
  const nav = $("#side-nav");
  const links =
    '<div class="nav-group"><div class="nav-label">浏览</div>' +
    navEntry("home", "compass", "发现音乐") +
    navEntry("collections", "grid", "精选歌单") +
    '</div><div class="nav-group"><div class="nav-label">资料库</div>' +
    navEntry("favorites", "heart", "喜欢的音乐") +
    navEntry("recent", "clock", "最近播放") +
    navEntry("local", "music", "本地音乐") +
    navEntry("downloads", "download", "下载管理") +
    '</div><div class="nav-group"><div class="nav-label">我的歌单<button class="nav-add" data-action="create-playlist" title="新建歌单" aria-label="新建歌单">' +
    icon("plus", 15) +
    "</button></div>" +
    ([...lib.playlists]
      .sort((a, b) => b.importedAt - a.importedAt)
      .map((p) => navEntry("playlist", "listmusic", p.title, p.id))
      .join("") ||
      '<button class="nav-link nav-import" data-action="create-playlist">' +
        icon("plus", 17) +
        "<span>新建第一张歌单</span></button>") +
    "</div>";
  if (links !== navMarkup) {
    nav.innerHTML = links;
    navMarkup = links;
  }
  for (const entry of nav.querySelectorAll("[data-view]")) {
    const selected = entry.dataset.view === route && (!entry.dataset.id || entry.dataset.id === detail);
    entry.classList.toggle("active", selected);
    if (selected) entry.setAttribute("aria-current", "page");
    else entry.removeAttribute("aria-current");
  }
  const count = [...trackMap.values()].filter(
    (t) => t.status === "ready",
  ).length;
  $("#library-status").innerHTML =
    '<button class="local-status" data-view="local"><span class="local-disk">' +
    icon("drive", 18) +
    "</span><span><b>本地资料库</b><small>" +
    count +
    " 首可离线播放</small></span></button>";
}
function showSidebar(open) {
  document.body.classList.toggle("sidebar-open", open);
  $("#scrim").hidden = !open;
}
function readRoute() {
  let view = "home",
    id = "";
  try {
    const parts = location.hash.slice(1).split("/");
    view = parts[0] || "home";
    id = decodeURIComponent(parts.slice(1).join("/"));
  } catch {}
  return [Object.hasOwn(labels, view) ? view : "home", id];
}
function navigate(view, id = "", replace = false) {
  if (!Object.hasOwn(labels, view)) view = "home";
  if (view === "search" && !id.trim()) { view = "home"; id = ""; }
  const changed = route !== view || detail !== id;
  const wasSong = route === "song", isSong = view === "song";
  const sameBrowsePage = browseRoute[0] === view && browseRoute[1] === id;
  const oldFocus = document.activeElement;
  const restoreFocus = wasSong && !isSong &&
    (sheet.contains(oldFocus) || oldFocus === $("#detail-back") || oldFocus === document.body);
  if (changed) {
    selection = undefined;
    if (!isSong && !sameBrowsePage) limit = 80;
    if (!wasSong && !isSong && !(view === "search" && route === "search") && !reducedMotion.matches) fadeBrowsePage();
    if (isSong) sheet.scrollTop = 0;
    if (!isSong && !sameBrowsePage) browseView.scrollTop = 0;
    if (wasSong) {
      detailRequest?.abort();
      detailRequest = null;
      lyrics.close();
    }
    if (!wasSong && isSong) detailOpener = document.activeElement;
  }
  const url = "#" + view + (id ? "/" + encodeURIComponent(id) : "");
  if (location.hash !== url) {
    const state = replace ? history.state : { previous: [route, detail] };
    history[replace ? "replaceState" : "pushState"](state, "", url);
  }
  route = view;
  detail = id;
  if (!isSong) { browseRoute = [view, id]; detailQueue = undefined; }
  $("#view-stack").classList.toggle("song-open", isSong);
  sheet.inert = !isSong;
  browseView.inert = isSong;
  $("#detail-back").hidden = !isSong;
  if (changed && isSong && !wasSong && document.activeElement !== search) $("#detail-back").focus({preventScroll:true});
  sheet.setAttribute("aria-hidden", String(!isSong));
  browseView.setAttribute("aria-hidden", String(isSong));
  showSidebar(false);
  const input = view === "search" ? id : "";
  if (search.value !== input) search.value = input;
  if (view === "search") startSearch(id.trim());
  else if (onlineSearch?.loading) {
    clearTimeout(searchTimer);
    searchController?.abort();
    onlineSearch = null;
  }
  renderNav();
  render();
  if (restoreFocus) {
    let target = main;
    if (sameBrowsePage && detailOpener) {
      if (detailOpener.isConnected) target = detailOpener;
      else if (detailOpener.dataset.view === "song") {
        target = main.querySelector('.track-main[data-id="' + CSS.escape(detailOpener.dataset.id) + '"]') || main;
      }
    }
    target.focus({preventScroll:true});
  }
  if (changed && wasSong && isSong) fadeIn(songContent);
  player?.refresh();
  for (const link of document.querySelectorAll('[data-player="details"],[data-player="lyrics"]')) {
    link.setAttribute("aria-expanded", String(isSong));
    link.setAttribute("aria-controls", "song-sheet");
    const name = isSong ? "收起歌曲详情" : link.dataset.player === "lyrics" ? "查看歌词" : "展开当前歌曲详情与歌词";
    link.title = name;
    link.setAttribute("aria-label", name);
  }
}
function goBack() {
  if (goingBack) return;
  if (history.state?.previous) {
    goingBack = true;
    history.back();
  }
  else navigate("home", "", true);
}
function rememberOnline(tracks, query) {
  for (const track of tracks) {
    onlineTracks.delete(track.id);
    onlineTracks.set(track.id, { ...track, searchQuery: query });
  }
  while (onlineTracks.size > 1200) onlineTracks.delete(onlineTracks.keys().next().value);
}
function startSearch(query, retry = false) {
  if (!retry && onlineSearch?.query === query) return;
  clearTimeout(searchTimer);
  searchController?.abort();
  const state = { query, loading: true, ids: [], message: "", retry: false };
  onlineSearch = state;
  const controller = new AbortController();
  searchController = controller;
  searchTimer = setTimeout(async () => {
    try {
      const result = await request("/api/search?q=" + encodeURIComponent(query), undefined, controller.signal);
      if (onlineSearch !== state) return;
      rememberOnline(result.tracks, query);
      state.ids = result.tracks.map(t => t.id);
      state.message = result.warning || (state.ids.length ? "" : "在线曲库没有找到匹配的歌曲。");
      state.retry = Boolean(result.warning);
    } catch (error) {
      if (controller.signal.aborted) return;
      state.message = error.message;
      state.retry = true;
    } finally {
      state.loading = false;
      if (route === "search" && onlineSearch === state) {
        render();
        fadeIn(main.querySelector('[aria-label="在线曲库"] .song-table, [aria-label="在线曲库"] .search-status'));
      }
    }
  }, retry ? 0 : 280);
}
function heading(title, view, label = "查看全部") {
  return (
    '<div class="section-head"><h2>' +
    escape(title) +
    "</h2>" +
    (view
      ? '<button class="text-button" data-view="' +
        view +
        '">' +
        label +
        icon("right", 13) +
        "</button>"
      : "") +
    "</div>"
  );
}
const artType = {
  midnight: "Midnight<br>Drive",
  coast: "Blue<br>Coast",
  daylight: "Slow<br>Mornings",
  forest: "Forest<br>Echoes",
  afterglow: "After<br>glow",
};
function tile(p) {
  const curated = p.platform === "studio",
    id = escape(p.id),
    image = p.cover
      ? '<img src="' +
        escape(p.cover) +
        '" alt="" loading="lazy" decoding="async">'
      : icon("music", 38);
  return (
    '<article class="tile"><div class="tile-art"><button class="tile-hit" data-view="playlist" data-id="' +
    id +
    '" aria-label="查看' +
    escape(p.title) +
    '">' +
    image +
    (curated
      ? '<span class="art-title ' + id + '">' + artType[p.id] + "</span>"
      : "") +
    '</button><button class="tile-play" data-collection="' +
    id +
    '" aria-label="播放' +
    escape(p.title) +
    '">' +
    icon("play", 12) +
    '</button></div><button class="tile-caption" data-view="playlist" data-id="' +
    id +
    '"><span class="tile-title">' +
    escape(p.title) +
    '</span><span class="tile-meta">' +
    escape(p.mood || platformName[p.platform] || "歌单") +
    "</span></button></article>"
  );
}
function hero() {
  const p = collections[heroIndex];
  return (
    '<section class="hero" style="--hero-image:url(' +
    p.hero +
    ')"><div class="hero-body"><div class="hero-kicker">' +
    icon("waveform", 15) +
    "编辑精选</div><h2>" +
    p.title +
    '</h2><div class="hero-en">' +
    p.english +
    '</div><p class="hero-desc">' +
    p.description +
    '</p><div class="hero-actions"><button class="primary" data-collection="' +
    p.id +
    '">' +
    icon("play", 14) +
    '立即播放</button><button class="hero-open" data-view="playlist" data-id="' +
    p.id +
    '" aria-label="查看' +
    p.title +
    '歌单" title="查看歌单">' +
    icon("listmusic", 17) +
    '</button></div></div><div class="hero-pager">' +
    collections
      .map(
        (v, i) =>
          '<button data-hero="' +
          i +
          '" class="' +
          (i === heroIndex ? "chosen" : "") +
          '" aria-label="切换到' +
          v.title +
          '" aria-pressed="' +
          (i === heroIndex) +
          '"><i></i></button>',
      )
      .join("") +
    "</div></section>"
  );
}
function fallback(cls) {
  return (
    '<span class="cover-fallback ' + cls + '">' + icon("music", 17) + "</span>"
  );
}
function picture(url, cls) {
  return url
    ? '<img class="' +
        cls +
        '" src="' +
        escape(url) +
        '" loading="lazy" decoding="async" alt="">'
    : fallback(cls);
}
function empty(img, title, desc, button = "", act = "") {
  return (
    '<div class="empty-state"><span class="empty-icon">' +
    icon(img, 28) +
    "</span><h2>" +
    escape(title) +
    "</h2><p>" +
    escape(desc) +
    "</p>" +
    (button
      ? '<button class="secondary" data-action="' +
        act +
        '">' +
        escape(button) +
        "</button>"
      : "") +
    "</div>"
  );
}
function batchScope() {
  if (route === "favorites") return { name: labels.favorites, ids: lib.favorites, isFavorites: true };
  const list = route === "playlist" && lib.playlists.find(p => p.id === detail);
  if (list) return { name: list.title, ids: list.tracks, playlistId: list.id };
}
const batchButton = '<button class="secondary" data-action="batch-start">' + icon("checklist", 15) + '批量管理</button>';
function batchToolbar() {
  return '<div class="batch-toolbar" role="group" aria-label="批量管理歌曲">' +
    '<label class="batch-select-all"><input type="checkbox" data-select-all><span>全选</span></label>' +
    '<span class="batch-count" role="status"></span><div class="batch-commands">' +
    '<button class="secondary" data-action="batch-add">' + icon("listplus", 15) + '添加到歌单</button>' +
    '<button class="batch-remove" data-action="batch-remove">' + icon("listminus", 15) +
    (route === "favorites" ? "取消喜欢" : "从歌单移除") + '</button>' +
    '<button class="batch-done" data-action="batch-done">完成</button></div></div>';
}
function updateSelection() {
  if (!selection) return;
  const { selected, members, saving } = selection;
  const all = main.querySelector("[data-select-all]");
  if (!all) return;
  all.checked = members.size > 0 && selected.size === members.size;
  all.indeterminate = selected.size > 0 && !all.checked;
  all.disabled = saving;
  main.querySelector(".batch-count").textContent = "已选 " + selected.size + " / " + members.size + " 首";
  for (const box of main.querySelectorAll("[data-select-track]")) {
    box.checked = selected.has(box.dataset.selectTrack);
    box.disabled = saving;
    box.closest("[data-row]").classList.toggle("is-selected", box.checked);
  }
  for (const button of main.querySelectorAll(".batch-commands button")) {
    button.disabled = saving || (button.dataset.action !== "batch-done" && !selected.size);
  }
}
function finishSelection(session) {
  if (!session || selection !== session) return;
  selection = undefined;
  render();
  (main.querySelector('[data-action="batch-start"]') || main).focus({ preventScroll: true });
}
async function removeSelected() {
  const session = selection, scope = batchScope();
  if (!session || session.saving || !scope || !session.selected.size) return;
  const trackIds = [...session.selected];
  const confirmed = await confirmBatchRemoval({scopeName: scope.name, count: trackIds.length, isFavorites: scope.isFavorites, icon});
  if (!confirmed || selection !== session || session.saving) return;
  session.saving = true;
  updateSelection();
  let result;
  try {
    result = await request("/api/batch", { action: scope.isFavorites ? "unfavorite" : "remove", playlistId: scope.playlistId, trackIds });
    await refresh();
  } catch (error) {
    if (!result) throw error;
    notify("更改已保存，暂时无法刷新资料库。");
    return;
  } finally {
    session.saving = false;
    if (result) finishSelection(session);
    else updateSelection();
  }
  notify(scope.isFavorites ? "已取消喜欢 " + plural(result.changed) : "已从「" + scope.name + "」移除 " + plural(result.changed));
}
main.addEventListener("change", event => {
  if (!selection || selection.saving) return;
  const box = event.target;
  if (box.matches("[data-select-all]")) {
    selection.selected = box.checked ? new Set(selection.members) : new Set();
  } else if (box.matches("[data-select-track]")) {
    if (box.checked) selection.selected.add(box.dataset.selectTrack);
    else selection.selected.delete(box.dataset.selectTrack);
  } else return;
  updateSelection();
});
main.addEventListener("click", event => {
  const row = event.target.closest(".is-selecting[data-row]");
  if (!row || event.target.closest("label, input, button, a, details")) return;
  row.querySelector("[data-select-track]").click();
});
function rows(ids, withStatus = false, showSource = false) {
  const expandedAttempts = new Set(
    Array.from(
      main.querySelectorAll("details[data-attempts][open]"),
      (el) => el.dataset.attempts,
    ),
  );
  const queue = selection ? [...selection.members] : ids.filter(id => getTrack(id));
  const index = tableQueues.push(queue) - 1;
  const out = queue.slice(0, limit).map((id, i) => {
    const t = getTrack(id) || { title: "歌曲信息缺失", artist: id },
      e = escape(id),
      title = escape(t.title);
    let middle =
      '<span class="track-album">' + escape(t.album || "—") + "</span>";
    if (withStatus) {
      const failed = !selection && t.status === "failed";
      const originName =
        t.audioProvider ||
        (t.sourceUrl?.startsWith("https://www.gequke.com/song/")
          ? "歌曲客"
          : "");
      const provider =
        t.status === "ready" && !t.linked ? originName : t.matchingSource;
      const attempts =
        failed && Array.isArray(t.attempts) && t.attempts.length
          ? '<details class="source-attempts" data-attempts="' +
            e +
            '"' +
            (expandedAttempts.has(id) ? " open" : "") +
            "><summary>查看 " +
            t.attempts.length +
            " 个音源结果</summary><ul>" +
            t.attempts
              .map(
                (a) =>
                  "<li><b>" +
                  escape(a.provider) +
                  "</b> " +
                  escape(a.reason) +
                  "</li>",
              )
              .join("") +
            "</ul></details>"
          : "";
      middle =
        '<div class="cache-state"><span class="status-pill ' +
        escape(t.status) +
        '">' +
        (t.source === "studio" ? "内置音频" :
          t.status === "uncached" && t.source === "local" ? "待关联文件" :
          t.status === "ready" && (t.source === "local" || t.linked) ? "本地文件" :
          statuses[t.status] || "待匹配") +
        (provider ? " · " + escape(provider) : "") +
        "</span>" +
        (!selection && t.status === "ready" && t.audio?.startsWith("/audio/")
          ? '<div class="cache-file-actions"><button class="text-button" data-reveal-cache="' + e +
            '">在文件夹中显示</button><button class="text-button cache-delete" data-delete-cache="' + e +
            '">删除本地缓存</button></div>' : "") +
        (!selection && (failed || t.status === "uncached")
          ? '<div class="cache-file-actions">' +
            (t.source !== "local" ? '<button class="text-button" data-retry="' + e + '">' +
              (failed ? "重试" : "重新缓存") + '</button>' : '') +
            '<button class="text-button" data-link-file="' + e + '">关联文件</button></div>' : "") +
        (attempts ||
          (failed
            ? '<p class="track-issue" title="' +
              escape(t.error) +
              '">' +
              escape(t.error) +
              "</p>"
            : "")) +
        "</div>";
    }
    const leading = selection
      ? '<label class="batch-tick"><input type="checkbox" data-select-track="' + e +
        '" aria-label="选择 ' + title + ' · ' + escape(t.artist) + '"></label><span class="track-main">'
      : '<button class="track-no" data-play="' + e + '" aria-label="播放 ' + title +
        '"><span class="row-n">' + String(i + 1).padStart(2, "0") + '</span><span class="row-play">' +
        icon("play", 12) + '</span></button><button class="track-main" data-view="song" data-id="' +
        e + '" title="查看歌曲详情与歌词 · ' + title + '">';
    return (
      '<div class="track-row ' + (withStatus ? "with-status " : "") + (selection ? "is-selecting" : "") +
      '" data-row="' + e + '">' + leading +
      picture(t.cover, "track-art") +
      '<span class="track-text"><b>' +
      title +
      "</b><small>" +
      (showSource ? '<span class="track-source">' + escape(platformName[t.source]) + '</span> ' : '') +
      escape(t.artist) +
      "</small></span>" + (selection ? "</span>" : "</button>") +
      middle +
      '<span class="dur">' +
      duration(t.duration) +
      '</span>' + (selection ? '' : '<span class="track-actions"><button class="like" data-like="' +
      e +
      '" aria-label="喜欢 ' +
      title +
      '">' +
      icon("heart", 15) +
      '</button><button class="add-to-playlist" data-add="' + e +
      '" aria-label="添加到歌单 ' + title + '" title="添加到歌单">' + icon("listplus", 17) + '</button></span>') + '</div>'
    );
  });
  return (
    '<div class="song-table" data-queue="' + index + '"><div class="track-head ' +
    (withStatus ? "with-status" : "") +
    '"><span aria-hidden="true">' + (selection ? "" : "#") + '</span><span>歌曲</span><span class="' +
    (withStatus ? "" : "album-label") +
    '">' +
    (withStatus ? "本地状态" : "专辑") +
    '</span><span class="dur">时长</span><span></span></div>' +
    out.join("") +
    "</div>" +
    (ids.length > limit
      ? '<button class="secondary load-more" data-action="more">显示更多歌曲</button>'
      : "")
  );
}
function markTracks() {
  lyrics?.update();
  if (route === "song") return;
  const fav = new Set(lib.favorites);
  for (const row of main.querySelectorAll("[data-row]")) {
    const id = row.dataset.row,
      active = id === player?.currentId;
    row.classList.toggle("is-current", active);
    row.classList.toggle("is-playing", active && player.playing);
    if (selection) continue;
    row.querySelector(".track-no").setAttribute("aria-label",
      (active && player.playing ? "暂停 " : "播放 ") + getTrack(id).title);
    const b = row.querySelector(".like"),
      liked = fav.has(id);
    b.classList.toggle("liked", liked);
    b.setAttribute("aria-pressed", liked);
    b.setAttribute(
      "aria-label",
      (liked ? "取消喜欢 " : "喜欢 ") + (getTrack(id)?.title || ""),
    );
    row.querySelector(".row-play").innerHTML = icon(
      active && player.playing ? "pause" : "play",
      12,
    );
  }
}
function listPage(ids, emptySpec, opts = {}) {
  const toolbar = selection ? batchToolbar() :
    '<div class="page-info"><span>' +
    plural(ids.length) +
    '</span><div class="toolbar-actions">' +
    (opts.btn || "") +
    (ids.length
      ? '<button class="primary" data-action="playall">' +
        icon("play", 13) +
        "播放全部</button>"
      : "") +
    "</div></div>";
  return (
    toolbar + (ids.length ? rows(ids, opts.withStatus) : empty(...emptySpec))
  );
}
function render() {
  const imported = route === "playlist" ? getCollection(detail) : null;
  let restoreControl;
  if (selection) {
    const scope = batchScope();
    if (!scope || (!scope.ids.length && !selection.saving)) selection = undefined;
    else {
      selection.members = new Set(scope.ids);
      for (const id of selection.selected) if (!selection.members.has(id)) selection.selected.delete(id);
      const active = document.activeElement;
      if (main.contains(active)) {
        for (const attr of ["data-select-track", "data-select-all", "data-action"]) {
          if (active.hasAttribute(attr)) {
            restoreControl = "[" + attr + '="' + CSS.escape(active.getAttribute(attr)) + '"]';
            break;
          }
        }
      }
    }
  }
  const title = route === "playlist" ? "歌单详情" : labels[route];
  if ($("#page-title").textContent !== title) {
    $("#page-title").textContent = title;
    fadeIn($("#page-title"));
  }
  document.title = (imported?.title || labels[route]) + " · 声场";
  let content = "";
  if (route !== "song") tableQueues = [];
  switch (route) {
    case "song": {
      const track = getTrack(detail);
      if (track) {
        document.title = track.title + " · 声场";
        lyrics.open(track);
      } else if (!detailRequest) {
        const controller = new AbortController();
        detailRequest = controller;
        songContent.innerHTML = empty("music", "正在读取歌曲…", "");
        request("/api/track?id=" + encodeURIComponent(detail), undefined, controller.signal)
          .then(track => {
            if (controller.signal.aborted) return;
            rememberOnline([track]);
            render();
            player.refresh();
          })
          .catch(error => {
            if (!controller.signal.aborted) songContent.innerHTML = empty("music", "暂时无法打开歌曲", error.message, "返回", "back");
          });
      }
      return;
    }
    case "home":
      content =
        '<div class="hero-stage">' + hero() + '</div>' +
        '<section class="section">' +
        heading("精选歌单", "collections") +
        '<div class="tile-grid">' +
        collections.map(tile).join("") +
        '</div></section><section class="section">' +
        heading("精选单曲", "songs") +
        rows(originals.slice(0, 5).map((t) => t.id)) +
        "</section>";
      break;
    case "collections":
      content =
        '<div class="tile-grid expanded">' +
        collections.map(tile).join("") +
        "</div>";
      break;
    case "songs":
      content = listPage(
        originals.map((t) => t.id),
        [],
      );
      break;
    case "favorites":
      content = listPage(lib.favorites, [
        "heart",
        "还没有喜欢的音乐",
        "点击歌曲旁的爱心，就能在这里找到它。",
        "去发现音乐",
        "home",
      ], { btn: lib.favorites.length ? batchButton : "" });
      break;
    case "recent":
      content = listPage(lib.recent, [
        "clock",
        "最近播放是空的",
        "播放过的歌曲会出现在这里。",
        "去发现音乐",
        "home",
      ]);
      break;
    case "local": {
      const ids = [
        ...lib.tracks.filter(t => t.status === "ready" || (t.source === "local" && ["uncached", "failed"].includes(t.status))).reverse(),
        ...originals,
      ].map((t) => t.id);
      content = listPage(
        ids,
        ["music", "本地音乐库是空的", "导入音频文件即可离线收听。"],
        {
          withStatus: true,
          btn:
            '<button class="secondary" data-action="localfiles">' +
            icon("folder", 15) +
            "导入音频</button>",
        },
      );
      break;
    }
    case "downloads": {
      const tracks = lib.tracks.filter((t) =>
          ["netease", "qq"].includes(t.source) && t.status !== "online",
        ),
        count = (s) => tracks.filter((t) => t.status === s).length;
      const bar =
        '<div class="page-info"><span>已缓存 ' +
        count("ready") +
        " · 匹配中 " +
        (count("matching") + count("queued")) +
        " · 失败 " +
        count("failed") +
        "</span>" +
        (count("failed")
          ? '<button class="secondary" data-action="retry">' +
            icon("refresh", 15) +
            "重试失败歌曲</button>"
          : "") +
        "</div>";
      content =
        bar +
        (tracks.length
          ? rows(
              tracks.map((t) => t.id),
              true,
            )
          : empty(
              "download",
              "暂无下载任务",
              "导入歌单后，可以在这里查看音源匹配和缓存进度。",
              "导入歌单",
              "import",
            ));
      break;
    }
    case "playlist": {
      const p = imported;
      if (!p) {
        content = empty(
          "music",
          "没有找到这张歌单",
          "可以回到发现音乐浏览其他歌单。",
          "去发现音乐",
          "home",
        );
        break;
      }
      content =
        '<div class="detail-hero">' +
        picture(p.cover, "detail-art") +
        '<div class="detail-copy"><div class="detail-kicker">' +
        escape(platformName[p.platform] || "歌单") +
        "</div><h2>" +
        escape(p.title) +
        "</h2><p>" +
        escape(p.description || "") +
        '</p><div class="detail-meta">' +
        plural(p.tracks.length) +
        (p.mood ? " · " + escape(p.mood) : "") +
        '</div>' +
        (p.tracks.length ? '<div class="hero-actions"><button class="primary" data-collection="' +
          escape(p.id) + '">' + icon("play", 13) + '播放歌单</button>' +
          (p.platform !== "studio" && !selection ? batchButton : "") + '</div>' : '') +
        '</div></div>' +
        (p.warning ? '<p class="warning">' + escape(p.warning) + "</p>" : "") +
        (selection ? batchToolbar() : "") +
        (p.tracks.length ? rows(p.tracks, p.platform !== "studio") :
          empty("listmusic", "歌单里还没有歌曲", "在歌曲旁点击“添加到歌单”，就能把它放进这里。", "搜索歌曲", "focus-search"));
      break;
    }
    case "search": {
      const q = detail.trim().toLocaleLowerCase(),
        hit = (s) =>
          String(s || "")
            .toLocaleLowerCase()
            .includes(q);
      const playlists = [...lib.playlists, ...collections].filter(
          (p) => hit(p.title) || hit(p.english) || hit(p.mood),
        ),
        ids = [...trackMap.values()]
          .filter((t) => hit(t.title) || hit(t.artist) || hit(t.album))
          .map((t) => t.id);
      const state = onlineSearch;
      content = '<section aria-label="在线曲库">' + heading("在线曲库");
      if (state?.loading || !state) {
        content += '<p class="search-status" role="status">正在搜索网易云音乐和 QQ 音乐…</p>';
      } else {
        if (state.message) content += '<p class="search-status" role="status">' +
          escape(state.message) + (state.retry ? ' <button class="text-button" data-action="search-retry">重新搜索</button>' : '') + '</p>';
        if (state.ids.length) content += rows(state.ids, false, true);
      }
      content += '</section>';
      if (ids.length) content += '<section class="section">' + heading("资料库中的歌曲") + rows(ids) + '</section>';
      if (playlists.length) content += '<section class="section">' + heading("歌单") +
        '<div class="tile-grid expanded">' + playlists.slice(0, 30).map(tile).join("") + '</div></section>';
      break;
    }
  }
  main.innerHTML = content;
  updateSelection();
  markTracks();
  if (restoreControl) (main.querySelector(restoreControl) || main).focus({ preventScroll: true });
}
function readyQueue(ids) {
  return ids.filter((id) => getTrack(id)?.audio);
}
function clickTrack(button) {
  const id = button.dataset.play;
  const queue = tableQueues[button.closest(".song-table").dataset.queue];
  const available = route === "search" ? queue : queue.filter(candidate => candidate === id || getTrack(candidate)?.audio);
  player.toggleTrack(id, available);
}
function playAll(ids) {
  if (!ids.length) return;
  const ready = readyQueue(ids);
  if (ready.length) {
    player.play(ready[0], ready);
    return;
  }
  const available = ids.filter((id) => getTrack(id)?.status !== "failed");
  if (available.length) player.play(available[0], available);
  else notify("暂时没有可播放的音频。可重试匹配，或为歌曲关联本地文件。");
}
function playCollection(id) {
  const p = getCollection(id);
  if (p) playAll(p.tracks);
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  try {
    if (b.dataset.view) {
      if (b.dataset.view === "song") detailQueue = tableQueues[b.closest(".song-table")?.dataset.queue];
      return navigate(b.dataset.view, b.dataset.id || "");
    }
    if (b.dataset.hero !== undefined) {
      const next = Number(b.dataset.hero);
      if (next === heroIndex) return;
      heroIndex = next;
      const stage = b.closest(".hero-stage");
      stage.querySelector(".hero-snapshot")?.remove();
      const old = stage.querySelector(".hero");
      const restoreFocus = old.contains(document.activeElement);
      stage.insertAdjacentHTML("beforeend", hero());
      const current = stage.lastElementChild;
      if (reducedMotion.matches) old.remove();
      else {
        old.classList.add("hero-snapshot");
        fadeOutAndRemove(old);
        fadeIn(current, 230);
      }
      if (restoreFocus) current.querySelector('[aria-pressed="true"]').focus({preventScroll:true});
      return;
    }
    if (b.dataset.collection) return playCollection(b.dataset.collection);
    if (b.dataset.play) return clickTrack(b);
    if (b.dataset.add) return picker.open(getTrack(b.dataset.add));
    if (b.dataset.like) return await favorite(b.dataset.like);
    if (b.dataset.revealCache) {
      await action("reveal-cache", b.dataset.revealCache);
      return;
    }
    if (b.dataset.deleteCache) {
      const id = b.dataset.deleteCache, track = getTrack(id);
      if (!track || !await confirmCacheDeletion(track, icon)) return;
      await action("delete-cache", id);
      await refresh();
      if (main.contains(document.activeElement) || document.activeElement === document.body) {
        const row = main.querySelector('[data-row="' + CSS.escape(id) + '"]');
        (row?.querySelector('[data-retry], [data-link-file]') || main).focus({preventScroll: true});
      }
      notify("已删除《" + track.title + "》的本地缓存");
      return;
    }
    if (b.dataset.linkFile) {
      importer.linkLocal(getTrack(b.dataset.linkFile));
      return;
    }
    if (b.dataset.retry) {
      await cache(b.dataset.retry);
      return;
    }
    switch (b.dataset.action) {
      case "batch-start": {
        const scope = batchScope();
        if (scope?.ids.length) {
          selection = { selected: new Set(), members: new Set(scope.ids), saving: false };
          render();
          main.querySelector("[data-select-all]").focus({preventScroll:true});
        }
        break;
      }
      case "batch-add":
        if (selection?.selected.size && !selection.saving) {
          const tracks = [...selection.members].filter(id => selection.selected.has(id)).map(getTrack);
          if (tracks.some(t => !t)) return notify("部分歌曲缺少资料，请取消勾选这些条目后再添加。");
          if (picker.openBatch(tracks)) pickerSelection = selection;
          else notify("上次添加尚未结束，请稍后重试。");
        }
        break;
      case "batch-remove":
        await removeSelected();
        break;
      case "batch-done":
        finishSelection(selection);
        break;
      case "back":
        goBack();
        break;
      case "create-playlist":
        showSidebar(false);
        picker.create();
        break;
      case "focus-search":
        search.focus();
        break;
      case "search-retry":
        startSearch(detail.trim(), true);
        render();
        break;
      case "import":
        showSidebar(false);
        importer.open();
        break;
      case "localfiles":
        importer.openLocal();
        break;
      case "home":
        navigate("home");
        break;
      case "playall":
        playAll(tableQueues[0] || []);
        break;
      case "retry":
        await action("retry");
        await refresh();
        break;
      case "more":
        limit += 100;
        render();
        break;
    }
  } catch (err) {
    notify(err.message);
  }
});
let composing = false;
function applySearch() {
  const q = search.value;
  if (q.trim()) {
    navigate("search", q, route === "search");
    search.focus();
  } else if (route === "search") goBack();
}
search.addEventListener("input", event => { if (!composing && !event.isComposing) applySearch(); });
search.addEventListener("compositionstart", () => { composing = true; });
search.addEventListener("compositionend", () => { composing = false; applySearch(); });
window.addEventListener("popstate", () => {
  goingBack = false;
  navigate(...readRoute());
});
$(".brand").addEventListener("click", (e) => {
  e.preventDefault();
  navigate("home");
});
$("#mobile-menu").innerHTML = icon("menu", 21);
$("#detail-back").innerHTML = icon("down", 18);
$("#detail-back").onclick = goBack;
$("#mobile-menu").onclick = () => showSidebar(true);
$("#scrim").onclick = () => showSidebar(false);
$("#search-icon").innerHTML = icon("search", 15);
$(".import-button").innerHTML = icon("plus", 16) + "导入歌单";
document.addEventListener("keydown", (e) => {
  if (e.defaultPrevented || $("dialog[open]")) return;
  if (selection && e.key === "Escape" && !selection.saving && $("#queue-panel").hidden) {
    e.preventDefault();
    finishSelection(selection);
    return;
  }
  if (route === "song" && e.key === "Escape" && e.target !== search && $("#queue-panel").hidden) {
    e.preventDefault();
    goBack();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    search.focus();
    search.select();
    return;
  }
  if (["INPUT", "TEXTAREA", "BUTTON"].includes(e.target.tagName)) return;
  if (e.code === "Space" && !e.repeat) {
    e.preventDefault();
    player.toggle();
  }
});
document.addEventListener(
  "error",
  (e) => {
    const img = e.target;
    if (img.tagName === "IMG" && img.matches(".track-art,.detail-art"))
      img.outerHTML = fallback(img.className);
  },
  true,
);
async function init() {
  const initialRoute = readRoute();
  importer = createImporter({ refresh, navigate, notify, icon, escape });
  picker = createPlaylistPicker({
    getPlaylists: () => lib.playlists,
    mutate: body => trackRequest(body.trackId, "/api/playlists", body),
    mutateBatch: body => request("/api/batch", body),
    onBatchSaved: savedIds => {
      const selected = pickerSelection?.selected;
      if (selected?.size === savedIds.size && [...savedIds].every(id => selected.has(id))) {
        finishSelection(pickerSelection);
      }
      pickerSelection = undefined;
    },
    refresh, navigate, notify, icon, escape,
  });
  player = createPlayer({
    getTrack,
    getFavorites: () => lib.favorites,
    onFavorite: favorite,
    onPlayed: played,
    onVolume: (value) => action("volume", "", value),
    onChange: markTracks,
    onNeedCache: cache,
    getDetailTrackId: () => route === "song" ? detail : null,
    getDetailQueue,
    onTrackChange: (id, previousId) => {
      if (route === "song" && detail === previousId) navigate("song", id, true);
    },
    onDetails: id => route === "song" ? goBack() : navigate("song", id),
    notify,
    icon,
    escape,
  });
  lyrics = createLyricsPage({ main: songContent, getTrack, player, getQueue: getDetailQueue, getLyrics: id =>
    trackRequest(id, "/api/lyrics?id=" + encodeURIComponent(id)), icon, escape, notify,
    onAdd: id => picker.open(getTrack(id)), onFavorite: favorite, getFavorites: () => lib.favorites });
  await refresh();
  const remembered = lib.prefs.selected,
    id = trackMap.has(remembered) ? remembered : originals[0].id;
  player.init(
    id,
    [id, ...originals.map((t) => t.id).filter((x) => x !== id)],
    lib.prefs.volume ?? 0.68,
  );
  navigate(...initialRoute, true);
}
init().catch((e) => {
  main.innerHTML = empty("drive", "暂时无法打开资料库", e.message);
});
