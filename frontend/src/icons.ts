// Small line icons (24×24, drawn with the current color).

const I: Record<string, string> = {
  menu: `<path d="M4 7h16M4 12h16M4 17h16"/>`,
  undo: `<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>`,
  redo: `<path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>`,
  line: `<path d="M5 19 19 5"/><circle cx="5" cy="19" r="1.8" class="f"/><circle cx="19" cy="5" r="1.8" class="f"/>`,
  circle: `<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="1.2" class="f"/>`,
  arc: `<path d="M5 19A14 14 0 0 1 19 5"/><circle cx="5" cy="19" r="1.8" class="f"/><circle cx="19" cy="5" r="1.8" class="f"/>`,
  point: `<circle cx="12" cy="12" r="2.6" class="f"/><path d="M12 4v4M12 16v4M4 12h4M16 12h4"/>`,
  cline: `<path d="M3 21 21 3" stroke-dasharray="3 2.5"/><circle cx="12" cy="12" r="1.8" class="f"/>`,
  tline: `<circle cx="8" cy="14" r="5"/><circle cx="18" cy="12" r="3"/><path d="M2 9.2 22 8.6"/>`,
  tcircle: `<circle cx="12" cy="12" r="4"/><circle cx="4.5" cy="18" r="2.5"/><circle cx="19.5" cy="18" r="2.5"/><circle cx="12" cy="3.5" r="2.5"/>`,
  trim: `<path d="M3 12h5M16 12h5"/><path d="M8 12h8" stroke-dasharray="2 2"/><path d="M8 6v12M16 6v12"/>`,
  extend: `<path d="M3 12h9"/><path d="M12 12h6" stroke-dasharray="2 2"/><path d="m15 9 3 3-3 3M20 5v14"/>`,
  fillet: `<path d="M5 20v-8a8 8 0 0 1 8-8h7"/>`,
  chamfer: `<path d="M5 20V10l6-6h9"/>`,
  offset: `<path d="M4 20v-9a6 6 0 0 1 6-6h10"/><path d="M9 20v-8a2 2 0 0 1 2-2h9" stroke-dasharray="2.5 2"/>`,
  mirror: `<path d="M12 3v18" stroke-dasharray="2 2"/><path d="M9 7 4 17h5zM15 7l5 10h-5z"/>`,
  rpattern: `<rect x="3" y="9" width="4" height="6" rx=".5"/><rect x="10" y="9" width="4" height="6" rx=".5"/><rect x="17" y="9" width="4" height="6" rx=".5"/>`,
  cpattern: `<circle cx="12" cy="12" r="7" stroke-dasharray="2 2"/><circle cx="12" cy="5" r="1.8" class="f"/><circle cx="19" cy="12" r="1.8" class="f"/><circle cx="12" cy="19" r="1.8" class="f"/><circle cx="5" cy="12" r="1.8" class="f"/>`,
  construction: `<circle cx="12" cy="12" r="8" stroke-dasharray="3 2.5"/>`,
  dimension: `<path d="M4 9v10M20 9v10M4 15h16"/><path d="m7 12.5-3 2.5 3 2.5M17 12.5l3 2.5-3 2.5"/><path d="M9 7h6" />`,
  coincident: `<path d="M4 20 12 12l8 8"/><circle cx="12" cy="12" r="2.6" class="f"/>`,
  collinear: `<path d="M3 18l6-4M15 10l6-4"/><path d="M9 14l6-4" stroke-dasharray="2 2"/>`,
  concentric: `<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/>`,
  midpoint: `<path d="M3 19 21 5"/><path d="m12 9 3 4.5h-6z" class="f"/>`,
  fix: `<rect x="5" y="11" width="14" height="9" rx="1.5"/><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3"/>`,
  parallel: `<path d="M6 20 12 4M12 20l6-16"/>`,
  perpendicular: `<path d="M4 19h16M12 19V5"/>`,
  horizontal: `<path d="M3 12h18M3 9v6M21 9v6"/>`,
  vertical: `<path d="M12 3v18M9 3h6M9 21h6"/>`,
  hv: `<path d="M3 18h11M3 15v6"/><path d="M18 3v11M15 3h6"/>`,
  tangent: `<circle cx="12" cy="14" r="6"/><path d="M3 8h18"/>`,
  equal: `<path d="M5 9h14M5 15h14"/>`,
  symmetric: `<path d="M12 3v18" stroke-dasharray="2 2"/><circle cx="6" cy="12" r="2" class="f"/><circle cx="18" cy="12" r="2" class="f"/>`,
  angle: `<path d="M4 19h16M4 19 15 6"/><path d="M10 19a6 6 0 0 0-1.9-4.4"/>`,
  fit: `<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>`,
  zoomin: `<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5M7.5 10.5h6M10.5 7.5v6"/>`,
  zoomout: `<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5M7.5 10.5h6"/>`,
  left: `<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>`,
  right: `<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>`,
  trash: `<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>`,
  check: `<path d="m5 12 5 5 9-10"/>`,
  close: `<path d="M6 6l12 12M18 6 6 18"/>`,
  plus: `<path d="M12 5v14M5 12h14"/>`,
  dot: `<circle cx="12" cy="12" r="3"/>`,
  select: `<path d="M5 3l14 9-6 1.5L10 20z"/>`,
};

export function icon(name: string, size = 20): string {
  return `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${I[name] ?? ""}</svg>`;
}

/** Icon paths alone, for use inside the drawing. */
export function iconPaths(name: string): string {
  return I[name] ?? "";
}
