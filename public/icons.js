const paths = {
  plus:'M5 12h14M12 5v14',
  edit:'M4 16l12-12a2 2 0 0 1 3 0l1 1a2 2 0 0 1 0 3L8 20l-5 1Z M14 6l4 4',
  history:'M3 4v5h5 M3 9a9 9 0 1 1 1 9 M12 7v5l3 2',
  help:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M9 9a3 3 0 1 1 4.4 2.7Q12 12.4 12 14 M12 17h.01',
  user:'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M4 21v-1a6 5 0 0 1 6-5h4a6 5 0 0 1 6 5v1',
  people:'M13 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M2 21v-1a6 5 0 0 1 6-5h2a6 5 0 0 1 6 5v1 M17 4a4 4 0 0 1 0 8 M18 15a5 5 0 0 1 4 5v1',
  invite:'M14 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M2 21v-1a6 5 0 0 1 6-5h3a6 5 0 0 1 6 5v1 M19 6v6 M16 9h6',
  mic:'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0Z M5 11v1a7 7 0 0 0 14 0v-1 M12 19v3',
  micOff:'m2 2 20 20 M9 9v3a3 3 0 0 0 5 2 M15 10V5a3 3 0 0 0-5.7-1 M5 11v1a7 7 0 0 0 11.8 5 M19 13v-2 M12 19v3',
  headphones:'M3 15v-3a9 9 0 0 1 18 0v3 M3 15a2 2 0 0 1 2-2h2v8H5a2 2 0 0 1-2-2Z M21 15a2 2 0 0 0-2-2h-2v8h2a2 2 0 0 0 2-2Z',
  audio:'M3 10v4 M7.5 6v12 M12 2v20 M16.5 7v10 M21 10v4',
  volume:'M11 4 5 9H2v6h3l6 5Z M15 8q4 4 0 8 M18 5q7 7 0 14',
  mute:'M11 4 5 9H2v6h3l6 5Z M16 9l6 6 M22 9l-6 6',
  screen:'M4 3h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z M12 18v3 M8 21h8',
  share:'M8 18H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-4 M12 21V9 M8 13l4-4 4 4',
  stop:'M5 5h14v14H5Z',
  pip:'M3 4h18a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z M11 11h8v6h-8Z',
  expand:'M8 3H3v5 M16 3h5v5 M3 16v5h5 M21 16v5h-5',
  arrow:'M4 12h16 M13 5l7 7-7 7',
  shuffle:'M3 6h2c6 0 8 12 14 12h2m-3-3 3 3-3 3 M3 18h2q3 0 5-3 M14 9q2-3 5-3h2m-3-3 3 3-3 3',
  lock:'M4 10h16v11H4Z M7 10V7a5 5 0 0 1 10 0v3 M12 15v2',
  unlock:'M4 10h16v11H4Z M7 10V7a5 5 0 0 1 10 0 M12 15v2',
  link:'M10 13a5 5 0 0 0 7 .3l3-3a5 5 0 0 0-7-7l-1.5 1.5 M14 11a5 5 0 0 0-7-.3l-3 3a5 5 0 0 0 7 7l1.5-1.5',
  copy:'M8 8h13v13H8Z M15 4V3H3v12h1',
  settings:'M4 6h4m4 0h8 M4 12h10m4 0h2 M4 18h2m4 0h10 M12 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M18 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M10 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  leave:'M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5 M10 12h11 M16 7l5 5-5 5',
  close:'m6 6 12 12 M18 6 6 18',
  retry:'M20 4v6h-6 M20 10a8 8 0 1 0 0 5',
  network:'M4 20v-3 M9 20v-7 M14 20V9 M19 20V4',
}
export function icon(el, name) {
  if (el.dataset.icon === name && el.firstChild) return
  el.dataset.icon = name
  el.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + paths[name] + '"/></svg>'
}
for (const el of document.querySelectorAll('i[data-icon]')) icon(el, el.dataset.icon)
