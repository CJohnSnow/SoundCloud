const themes = [
  [
    "midnight",
    "午夜漫游",
    "Midnight Drive",
    "合成器 · 夜行",
    "穿过霓虹闪烁的街巷，让节拍接管夜晚。",
  ],
  [
    "coast",
    "海岸来信",
    "Blue Coast",
    "氛围 · 海岸",
    "让轻盈的旋律，和海浪一起抵达耳边。",
  ],
  [
    "daylight",
    "慢速日光",
    "Slow Mornings",
    "Lo-fi · 松弛",
    "为一杯咖啡留出时间，听午后的光慢慢落下。",
  ],
  [
    "forest",
    "林间回声",
    "Forest Echoes",
    "自然 · 环境",
    "在树影与呼吸之间，寻找一段安静的频率。",
  ],
  [
    "afterglow",
    "粉色余晖",
    "Afterglow",
    "电子 · 落日",
    "把日落最后一抹颜色，收藏进柔和的旋律。",
  ],
];
const names = [
  "Neon Drift",
  "Tidal Letters",
  "Sunday Window",
  "Moss & Mist",
  "Pink Horizon",
  "Last Train Home",
  "Sea Glass",
  "Coffee for Two",
  "Pine Canopy",
  "Dusk in Stereo",
];
const artists = [
  "Soundfield Studio",
  "Soundfield Tides",
  "Soundfield Sessions",
  "Soundfield Ambient",
  "Soundfield Studio",
];
const bpm = [92, 83, 74, 68, 96];
export const tracks = names.map((title, i) => {
  const n = i % 5,
    [key, album] = themes[n];
  return {
    id: "studio-" + i,
    title,
    artist: artists[n],
    album,
    cover: "/art/" + key + ".jpg",
    duration: Math.round(
      (60 / (bpm[n] + (i >= 5 ? 5 : 0))) * 4 * (i >= 5 ? 32 : 36) + 3,
    ),
    source: "studio",
    status: "ready",
    audio: "/music/studio-" + i + ".m4a",
  };
});
const sequences = [
  [0, 5, 9, 4],
  [1, 6, 3, 8],
  [2, 7, 1, 6],
  [3, 8, 7, 2],
  [4, 9, 5, 0],
];
export const collections = themes.map(
  ([id, title, english, mood, description], i) => ({
    id,
    title,
    english,
    mood,
    description,
    cover: "/art/" + id + ".jpg",
    hero: "/art/" + (i === 0 ? "hero" : id) + ".jpg",
    tracks: sequences[i].map((n) => "studio-" + n),
    platform: "studio",
  }),
);
