import React from 'react'

// Inline stroke icons. Sized by `size`, coloured by the surrounding text, and
// hidden from screen readers: the words next to them carry the meaning.
const make = paths => ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths}</svg>
)

export const Icon = {
  copy: make(<><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></>),
  qr: make(<><rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" /><rect x="3" y="14" width="7" height="7" /><path d="M14 14h3v3h-3z" /><path d="M18 18h3v3h-3z" /></>),
  more: make(<><circle cx="5" cy="12" r="1.5" /><circle cx="12" cy="12" r="1.5" /><circle cx="19" cy="12" r="1.5" /></>),
  search: make(<><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>),
  download: make(<><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" /></>),
  refresh: make(<><path d="M21 12a9 9 0 1 1-3-6.7" /><path d="M21 3v6h-6" /></>),
  archive: make(<><rect x="3" y="4" width="18" height="4" /><path d="M5 8v12h14V8" /><path d="M10 12h4" /></>),
  trash: make(<><path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M6 6l1 14h10l1-14" /></>),
  warning: make(<><path d="M12 3 2 20h20z" /><path d="M12 10v4" /><path d="M12 17h.01" /></>),
  clipboard: make(<><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4V2.5h6V4" /><path d="M9 11h6" /><path d="M9 15h4" /></>),
  back: make(<><path d="m9 14-5-5 5-5" /><path d="M4 9h10a6 6 0 0 1 0 12h-3" /></>),
  monitor: make(<><rect x="2" y="4" width="20" height="13" rx="2" /><path d="M8 21h8" /><path d="M12 17v4" /></>),
  pause: make(<><path d="M9 5v14" /><path d="M15 5v14" /></>),
  check: make(<path d="m5 12 5 5L20 7" />),
  keyboard: make(<><rect x="2" y="6" width="20" height="12" rx="2" /><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8" /></>),
  arrowIn: make(<><path d="M4 12h14" /><path d="m13 7 5 5-5 5" /></>),
  arrowOut: make(<><path d="M20 12H6" /><path d="m11 7-5 5 5 5" /></>),
  edit: make(<><path d="M4 20h4L19 9l-4-4L4 16z" /><path d="m13 7 4 4" /></>),
  key: make(<><circle cx="8" cy="15" r="4" /><path d="m11 12 9-9" /><path d="m16 7 3 3" /></>),
  file: make(<><path d="M6 2h8l5 5v15H6z" /><path d="M14 2v5h5" /></>),
  calculator: make(<><rect x="5" y="2" width="14" height="20" rx="2" /><path d="M9 6h6" /><path d="M9 12h.01M12 12h.01M15 12h.01M9 16h.01M12 16h.01M15 16h.01" /></>),
  block: make(<><circle cx="12" cy="12" r="9" /><path d="m6 6 12 12" /></>),
  up: make(<><path d="M12 19V5" /><path d="m6 11 6-6 6 6" /></>),
  down: make(<><path d="M12 5v14" /><path d="m6 13 6 6 6-6" /></>),
  plus: make(<><path d="M12 5v14" /><path d="M5 12h14" /></>),
  chevron: make(<path d="m6 9 6 6 6-6" />),
  close: make(<><path d="M6 6l12 12" /><path d="M18 6 6 18" /></>),
}
