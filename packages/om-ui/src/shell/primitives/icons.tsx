// A few line icons the shell needs (stroke follows the text colour, so every theme and state works). Decorative: the control
// that holds one always carries its own accessible name.
import type { ReactNode } from "react";

export type IconName =
  | "copy" | "back" | "send" | "settings" | "chevron" | "plus" | "chat" | "share" | "link" | "qr" | "check" | "search" | "lock" | "devices" | "shield" | "delivery" | "userPlus" | "close" | "scan" | "download" | "omni" | "attach" | "mic" | "pin" | "pinned" | "star" | "starred" | "file" | "play" | "users" | "user" | "reply" | "smile" | "edit" | "trash" | "phone" | "video" | "bellOff" | "display" | "forward" | "info" | "folder"
  | "bell" | "bug" | "lightbulb" | "shieldX" | "sparkle" | "book" | "help" | "sliders" | "beacon" | "archive" | "key" | "keyOff" | "fingerprint" | "lockOpen" | "log" | "external" | "eye" | "layers" | "megaphone" | "heart" | "more" | "down" | "micOff" | "videoOff" | "phoneEnd" | "warning" | "speaker";

const PATHS: Readonly<Record<IconName, ReactNode>> = {
  phone: <path d="M6 3h4l1.5 5-2.5 2a13 13 0 0 0 5 5l2-2.5 5 1.5v4c0 1.7-1.4 3-3 3C10 20.5 3.5 14 3 6c0-1.6 1.3-3 3-3z" />,
  video: <><rect x="3" y="6" width="12" height="12" rx="2" /><path d="m15 10 6-4v12l-6-4" /></>,
  back: <path d="M19 12H5M11 5l-7 7 7 7" />,
  down: <path d="M12 5v14M5 13l7 7 7-7" />,
  // A circled "i": more about a choice, shown on press (first-run setup choices).
  folder: <path d="M3 6.5A1.5 1.5 0 0 1 4.500 5H9l2 2.5h8.500A1.500 1.500 0 0 1 21 9v9a1.500 1.500 0 0 1-1.500 1.500h-15A1.500 1.500 0 0 1 3 18z" />,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7.5v.5" /></>,
  // A bell struck through: muted (ADR-0311).
  bellOff: <><path d="M6 16v-5a6 6 0 0 1 9.5-4.9M18 11v5l2 2H4l2-2" /><path d="M10 20.5a2 2 0 0 0 4 0" /><path d="M3 3l18 18" /></>,
  // A circle half filled: light and dark (Settings > Display).
  display: <><circle cx="12" cy="12" r="8.5" /><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" /></>,
  send: <path d="M12 19V5M5 12l7-7 7 7" />,
  chevron: <path d="M9 5l7 7-7 7" />,
  plus: <path d="M12 5v14M5 12h14" />,
  more: <path d="M12 5.5v.01M12 12v.01M12 18.5v.01" strokeWidth={3} />,
  // A cog: eight teeth round a hub (not rays, which read as a sun).
  settings: <><path d="M10.17 4.62L10.36 2.14L13.64 2.14L13.83 4.62L15.92 5.49L17.81 3.86L20.14 6.19L18.51 8.08L19.38 10.17L21.86 10.36L21.86 13.64L19.38 13.83L18.51 15.92L20.14 17.81L17.81 20.14L15.92 18.51L13.83 19.38L13.64 21.86L10.36 21.86L10.17 19.38L8.08 18.51L6.19 20.14L3.86 17.81L5.49 15.92L4.62 13.83L2.14 13.64L2.14 10.36L4.62 10.17L5.49 8.08L3.86 6.19L6.19 3.86L8.08 5.49Z" /><circle cx="12" cy="12" r="3" /></>,
  chat: <path d="M5 4.5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-5 4v-4H5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z" />,
  share: <><circle cx="18" cy="5" r="2.8" /><circle cx="6" cy="12" r="2.8" /><circle cx="18" cy="19" r="2.8" /><path d="M8.5 10.7l7-4.2M8.5 13.3l7 4.2" /></>,
  link: <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />,
  qr: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><path d="M14 14h3v3M21 14v.01M14 21h3M21 17v4" /></>,
  scan: <path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M4 12h16" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></>,
  lock: <><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>,
  devices: <><rect x="3" y="5" width="13" height="10" rx="1.5" /><path d="M1.5 19h16" /><rect x="18" y="9" width="4" height="10" rx="1" /></>,
  shield: <><path d="M12 3l8 3v6c0 4.5-3.2 8-8 9-4.8-1-8-4.5-8-9V6z" /><path d="M9 12l2 2 4-4" /></>,
  delivery: <path d="M21 3L10 14M21 3l-7 18-4-7-7-4z" />,
  userPlus: <><circle cx="10" cy="8" r="4" /><path d="M3 21c0-4 3-6 7-6M18 14v6M15 17h6" /></>,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  download: <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />,
  attach: <path d="M20 11.5l-8 8a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7L9.7 17.2a1.7 1.7 0 0 1-2.4-2.4L15 7" />,
  speaker: <><path d="M4 10v4h3l5 4V6l-5 4z" /><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11" /></>,
  micOff: <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3M3 3l18 18" /></>,
  videoOff: <><path d="M3 7h10a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H3z" /><path d="M15 10l6-3v10l-6-3M3 3l18 18" /></>,
  // The handset laid down: end or decline a call.
  phoneEnd: <path d="M3 13c5-5 13-5 18 0v3l-4 1-1.5-3.2a10 10 0 0 0-7 0L7 17l-4-1z" />,
  mic: <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></>,
  star: <path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1.1 5.9L12 16.9l-5.3 2.8 1.1-5.9-4.3-4.1 5.9-.8z" />,
  starred: <path fill="currentColor" d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1.1 5.9L12 16.9l-5.3 2.8 1.1-5.9-4.3-4.1 5.9-.8z" />,
  pinned: <path d="M9 3h6l-1 6 3 3v2H7v-2l3-3-1-6zM12 14v7" />,
  pin: <><path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11z" /><circle cx="12" cy="10" r="2.4" /></>,
  file: <><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4" /></>,
  play: <path d="M8 5l11 7-11 7z" />,
  // A bent arrow pointing back: reply. Mirrors with reading direction (ICON_SYSTEM_CONSTITUTION: directional relations may mirror).
  smile: <><circle cx="12" cy="12" r="9" /><path d="M8.5 14.2a4.2 4.2 0 0 0 7 0" /><path d="M9 9.5v.01M15 9.5v.01" /></>,
  edit: <><path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17z" /><path d="M14 8l3 3" /></>,
  // Two sheets, one behind the other: copy.
  copy: <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15H4V4h11v1" /></>,
  trash: <><path d="M4 7h16M10 11v6M14 11v6" /><path d="M6 7l1 13h10l1-13M9 7V4h6v3" /></>,
  reply: <><path d="M9 8L4 12l5 4" /><path d="M5 12h7c4 0 7 2 8 6" /></>,
  // The reply arrow turned to point on: forward. Mirrors with reading direction like reply.
  forward: <><path d="M15 8l5 4-5 4" /><path d="M19 12h-7c-4 0-7 2-8 6" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 3.5-6 8-6s8 2 8 6" /></>,
  users: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M16 4.7a3.5 3.5 0 0 1 0 6.6M18.5 14.4c1.9.8 3 2.7 3 5.6" /></>,
  // The Omnibar: a ring with a dot, deliberately not a magnifier (it finds and does).
  omni: <><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="2.6" fill="currentColor" /></>,
  // Settings (ADR-UIUX-0019 amendment, 2026-12-21): each row has its own glyph, so no two rows in Settings share one.
  warning: <><path d="M12 4 2.5 20h19z" /><path d="M12 10v4.5M12 17.3v.2" /></>,
  bell: <><path d="M6 16v-5a6 6 0 0 1 12 0v5l2 2H4z" /><path d="M10 20.5a2 2 0 0 0 4 0" /></>,
  // A beetle: report a problem.
  bug: <><rect x="8" y="8" width="8" height="12" rx="4" /><path d="M9 8.5a3 3 0 0 1 6 0M12 12v8M4 13h4M16 13h4M5 19l3-2M19 19l-3-2M5 7l3 2.5M19 7l-3 2.5" /></>,
  lightbulb: <><path d="M9 18h6M10 21h4" /><path d="M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.4 1.1 2.2h5c0-.8.4-1.6 1.1-2.2A6 6 0 0 0 12 3z" /></>,
  // The shield with an X: something is wrong with safety (report a security problem), never "protected".
  shieldX: <><path d="M12 3l8 3v6c0 4.5-3.2 8-8 9-4.8-1-8-4.5-8-9V6z" /><path d="M9.5 9.5l5 5M14.5 9.5l-5 5" /></>,
  sparkle: <><path d="M11 3l1.8 5.2L18 10l-5.2 1.8L11 17l-1.8-5.2L4 10l5.2-1.8z" /><path d="M19 15v5M16.5 17.5h5" /></>,
  book: <><path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v14H6.5A1.5 1.5 0 0 0 5 18.5z" /><path d="M5 18.5A1.5 1.5 0 0 0 6.5 20H19M9 7h6" /></>,
  // A circled question mark: help.
  help: <><circle cx="12" cy="12" r="9" /><path d="M9.5 9.5a2.5 2.5 0 0 1 4.8 1c0 1.7-2.3 2-2.3 3.5M12 17v.01" /></>,
  sliders: <><path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" /></>,
  // A point sending out rings: the Beacon that carries messages.
  beacon: <><circle cx="12" cy="12" r="2" /><path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8" /></>,
  archive: <><rect x="3" y="4" width="18" height="5" rx="1" /><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4" /></>,
  key: <><circle cx="8" cy="15" r="4" /><path d="M11 12l9-9M17 6l3 3M15 8l2 2" /></>,
  keyOff: <><circle cx="8" cy="15" r="4" /><path d="M11 12l9-9M17 6l3 3" /><path d="M3 3l18 18" /></>,
  fingerprint: <path d="M6.5 7.5A7 7 0 0 1 19 12v1M5 12a7 7 0 0 1 .3-2M8 20a12 12 0 0 1-1-5v-3a5 5 0 0 1 10 0v2M12 12v3a9 9 0 0 0 2 6M15.5 17.5a14 14 0 0 1-.5 3.5" />,
  lockOpen: <><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 7.5-2" /></>,
  // A page with lines: a log to read before copying it.
  log: <><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4M9 12h6M9 16h6" /></>,
  // An arrow leaving a box: opens somewhere else (a new tab).
  external: <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />,
  eye: <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>,
  // Three stacked layers: what OM is made of (the app, your Beacon, your keys).
  layers: <><path d="M12 3l9 4.5-9 4.5-9-4.5z" /><path d="M3 12l9 4.5 9-4.5M3 16.5l9 4.5 9-4.5" /></>,
  // A megaphone: tell more people (a public post).
  megaphone: <><path d="M4 10v4h3l9 5V5l-9 5z" /><path d="M7 14l1.5 5.5h3L10 15.5M19 9.5a3.5 3.5 0 0 1 0 5" /></>,
  // A heart: support development (money, last and quiet).
  heart: <path d="M12 20s-7.5-4.6-7.5-10.2A4.2 4.2 0 0 1 12 7.3a4.2 4.2 0 0 1 7.5 2.5C19.5 15.4 12 20 12 20z" />,
};

export const Icon = ({ name, size = 22 }: { readonly name: IconName; readonly size?: number }) => (
  <svg className="om-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    {PATHS[name]}
  </svg>
);
