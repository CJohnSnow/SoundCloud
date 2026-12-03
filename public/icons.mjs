const paths = {
  checklist: '<path d="m3 6 1.6 1.6L7.6 4M11 6h10M3 15l1.6 1.6 3-3.6M11 15h10"/>',
  down: '<path d="m5 8.5 7 7 7-7"/>',
  lyrics:'<path d="M5 3.5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-8l-5.5 4v-4H5a2 2 0 0 1-2-2v-10a2 2 0 0 1 2-2Z"/><path d="M7 8h10M7 12h7"/>',
  listplus:'<path d="M3 5h15M3 10h12M3 15h7m7-2v8m-4-4h8"/>',
  listminus:'<path d="M3 5h15M3 10h12M3 15h6m5 2h7"/>',
  compass:
    '<circle cx="12" cy="12" r="9.2"/><path d="m16.2 7.8-2.8 5.6-5.6 2.8 2.8-5.6Z"/>',
  grid: '<rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1.7"/><rect x="14" y="3.5" width="6.5" height="6.5" rx="1.7"/><rect x="3.5" y="14" width="6.5" height="6.5" rx="1.7"/><rect x="14" y="14" width="6.5" height="6.5" rx="1.7"/>',
  heart:
    '<path d="M20.7 4.9a5.4 5.4 0 0 0-7.6 0L12 6l-1.1-1.1a5.4 5.4 0 0 0-7.6 7.6L12 21l8.7-8.5a5.4 5.4 0 0 0 0-7.6Z"/>',
  clock: '<circle cx="12" cy="12" r="9.1"/><path d="M12 6.8v5.5l3.6 2.1"/>',
  music:
    '<path d="M9 17V5l11-2v12M9 8l11-2"/><ellipse cx="6" cy="18" rx="3" ry="2.4"/><ellipse cx="17" cy="16" rx="3" ry="2.4"/>',
  download:
    '<path d="M12 3v11m-4-4 4 4 4-4M4 15v3.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V15"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.8 4.8"/>',
  plus: '<path d="M12 4.5v15M4.5 12h15"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  left: '<path d="m14.5 5-7 7 7 7"/>',
  right: '<path d="m9.5 5 7 7-7 7"/>',
  arrowRight: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  play: '<path fill="currentColor" stroke="none" d="M6.6 4.5a1.4 1.4 0 0 1 2.2-1.1l12.1 7.5a1.3 1.3 0 0 1 0 2.2L8.8 20.6a1.4 1.4 0 0 1-2.2-1.1Z"/>',
  pause:
    '<path fill="currentColor" stroke="none" d="M5.5 4.5h4.3v15H5.5zm8.7 0h4.3v15h-4.3z"/>',
  previous:
    '<path fill="currentColor" stroke="none" d="M4 4.5h2.7v15H4zm15.7.6a1 1 0 0 0-1.5-.9l-10.4 7a1 1 0 0 0 0 1.6l10.4 7a1 1 0 0 0 1.5-.9z"/>',
  next: '<path fill="currentColor" stroke="none" d="M17.3 4.5H20v15h-2.7zM4.3 5a1 1 0 0 1 1.5-.9l10.4 7a1 1 0 0 1 0 1.6l-10.4 7a1 1 0 0 1-1.5-.9z"/>',
  shuffle:
    '<path d="M3 6h2c4.5 0 7.5 12 12 12h4m-4-4 4 4-4 4M3 18h2c1.8 0 3.5-2 5-4.5M14 8c1-1.2 2-2 3-2h4m-4-4 4 4-4 4"/>',
  repeat:
    '<path d="M4 10V8a3 3 0 0 1 3-3h13m-4-3 4 3-4 3M20 14v2a3 3 0 0 1-3 3H4m4 3-4-3 4-3"/>',
  volume:
    '<path d="M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
  mute: '<path d="M3 9h4l5-4v14l-5-4H3zM16 9l5 6m0-6-5 6"/>',
  queue:
    '<path d="M4 6h16M4 12h13M4 18h8"/><path fill="currentColor" stroke="none" d="m16 15 5 3-5 3z"/>',
  check: '<path d="m4.5 12 5 5 10-11"/>',
  link: '<path d="m10 14 4-4m-3-3 2-2a4.6 4.6 0 1 1 6.5 6.5l-2 2m-4 4-2 2A4.6 4.6 0 0 1 5 13l2-2"/>',
  upload: '<path d="M12 16V4m-4 4 4-4 4 4M4 16v3h16v-3"/>',
  folder: '<path d="M3 7V5h7l2 3h9v11H3z"/>',
  drive: '<path d="m3 14 3-9h12l3 9v5H3zM3 14h18m-5 3h1"/>',
  disc: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/><path d="M6.5 11A5.8 5.8 0 0 1 11 6.6"/>',
  waveform: '<path d="M3 10v4m4-8v12m5-16v20m5-16v12m4-8v4"/>',
  headphones:
    '<path d="M3.7 15v-3.5a8.3 8.3 0 1 1 16.6 0V15"/><rect x="3" y="12" width="4.5" height="7.5" rx="2"/><rect x="16.5" y="12" width="4.5" height="7.5" rx="2"/>',
  library: '<path d="M3 5v14M8 5v14m4-14 2 14m2-13 5 12"/>',
  refresh: '<path d="M20 10a8 8 0 1 0 0 5m0-10v5h-5"/>',
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  listmusic:
    '<path d="M3 6h13M3 11h9M3 16h6m6.5 1V7l5-1v3l-5 1"/><ellipse cx="13.5" cy="18" rx="2.5" ry="2"/>',
};
export function icon(name, size = 20) {
  return (
    '<svg aria-hidden="true" width="' +
    size +
    '" height="' +
    size +
    '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' +
    (paths[name] || paths.music) +
    "</svg>"
  );
}
