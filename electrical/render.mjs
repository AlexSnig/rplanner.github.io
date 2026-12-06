import { CATALOG } from './model.mjs';
export const escapeXml = (value) => String(value).replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&apos;' }[c]));
export function renderPlan(project, { floorId = project.floors[0].id, mode = 'plan', selectedId = null, grid = true } = {}) {
  const floor = project.floors.find((f) => f.id === floorId);
  if (!floor) throw new Error('Поверх не знайдений');
  const schematic = mode === 'wiring';
  const devices = project.devices.filter((d) => d.floorId === floor.id);
  const positions = new Map(devices.map((d, i) => [d.id, schematic ? { x: 1100 + (i % 5) * 1900, y: 1100 + Math.floor(i / 5) * 2200 } : d]));
  const width = schematic ? 10000 : floor.width;
  const height = schematic ? Math.max(4500, Math.ceil(devices.length / 5) * 2200 + 1000) : floor.height;
  const pick = (collection, item) => `data-collection="${collection}" data-id="${escapeXml(item.id)}" tabindex="0" role="button" aria-label="${escapeXml(item.name)}"`;
  let content = `<defs><pattern id="minor-grid" width="100" height="100" patternUnits="userSpaceOnUse"><circle cx="0" cy="0" r="5" fill="#dce2dc"/></pattern><pattern id="major-grid" width="500" height="500" patternUnits="userSpaceOnUse"><rect width="500" height="500" fill="url(#minor-grid)"/><path d="M500 0H0V500" fill="none" stroke="#e0e5df" stroke-width="5"/></pattern></defs><rect width="${width}" height="${height}" fill="#fbfcf8"/>`;
  if (grid && !schematic) content += `<rect width="${width}" height="${height}" fill="url(#major-grid)"/>`;
  if (floor.background && !schematic) content += `<image href="${escapeXml(floor.background.dataUrl)}" width="${width}" height="${height}" opacity="${floor.background.opacity}" preserveAspectRatio="none"/>`;
  if (!schematic) for (const wall of project.walls.filter((w) => w.floorId === floor.id)) {
    content += `<g ${pick('walls',wall)}><title>${escapeXml(wall.name)}</title><line x1="${wall.x1}" y1="${wall.y1}" x2="${wall.x2}" y2="${wall.y2}" stroke="${selectedId === wall.id ? '#de8455' : '#52615a'}" stroke-width="${wall.thickness}" stroke-linecap="square"/><line x1="${wall.x1}" y1="${wall.y1}" x2="${wall.x2}" y2="${wall.y2}" stroke="#ffffff" stroke-opacity=".3" stroke-width="10"/></g>`;
  }
  for (const cable of project.cables) {
    const from = positions.get(cable.from), to = positions.get(cable.to);
    if (!from || !to) continue;
    const points = [from, ...(schematic ? [{x:from.x,y:(from.y+to.y)/2+400},{x:to.x,y:(from.y+to.y)/2+400}] : cable.route), to];
    const path = points.map((p) => `${p.x},${p.y}`).join(' ');
    const circuit = project.circuits.find((c) => c.id === cable.circuitId);
    content += `<g ${pick('cables',cable)}><title>${escapeXml(cable.name)} · ${escapeXml(circuit?.name ?? 'Без кола')} · ${cable.cores}×${cable.section}</title><polyline points="${path}" fill="none" stroke="transparent" stroke-width="120"/><polyline points="${path}" fill="none" stroke="${selectedId === cable.id ? '#dc7742' : '#6c9e8c'}" stroke-width="24" stroke-dasharray="${cable.status === 'planned' ? '65 35' : 'none'}" stroke-linejoin="round"/>${schematic ? `<text x="${(from.x+to.x)/2}" y="${(from.y+to.y)/2+600}" text-anchor="middle" font-size="100" fill="#65746b">${escapeXml(cable.name)} · ${cable.cores}×${cable.section}</text>`:''}</g>`;
  }
  for (const device of devices) {
    const p = positions.get(device.id), type = CATALOG.find((t) => t.id === device.type);
    content += `<g ${pick('devices',device)} transform="translate(${p.x} ${p.y})" style="cursor:pointer"><title>${escapeXml(device.name)}</title>${selectedId === device.id ? '<circle r="170" fill="#f5e7cd" stroke="#d8a354" stroke-width="15"/>':''}<g transform="rotate(${device.rotation})"><circle r="102" fill="#fff" stroke="${type.color}" stroke-width="20"/><text text-anchor="middle" dominant-baseline="central" font-family="Arial,sans-serif" font-size="145" fill="${type.color}">${type.symbol}</text></g><text x="0" y="245" text-anchor="middle" font-family="Arial,sans-serif" font-size="115" fill="#3e5148" paint-order="stroke" stroke="#fbfcf8" stroke-width="30" stroke-linejoin="round">${escapeXml(device.name)}</text>${device.status === 'checked' ? '<circle cx="82" cy="-80" r="35" fill="#3d8d60" stroke="white" stroke-width="10"/>':''}</g>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" aria-label="${escapeXml(schematic?'Схема з’єднань':'План поверху')}" id="plan-svg" style="font-family:Arial,sans-serif">${content}</svg>`;
}
