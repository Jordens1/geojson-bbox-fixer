import { parseBbox, bboxGeometry } from '../bbox-map/map.js';

export const formats = [
  {
    id: 'bbox', label: 'BBox', extension: 'json', mime: 'application/json',
    hint: 'West, south, east, north. Use four numbers, a JSON array or an object with a top-level bbox.',
    example: '[-10, 35, 30, 60]',
  },
  {
    id: 'geojson', label: 'GeoJSON', extension: 'geojson', mime: 'application/geo+json',
    hint: 'Use a bbox object or a rectangular Polygon. A box crossing 180° splits into two parts in a MultiPolygon.',
    example: '{"type":"Polygon","coordinates":[[[-10,35],[30,35],[30,60],[-10,60],[-10,35]]]}',
  },
  {
    id: 'wkt', label: 'WKT', extension: 'wkt', mime: 'text/plain',
    hint: 'Use a 2D rectangular POLYGON in longitude latitude order, or a MULTIPOLYGON split at ±180°.',
    example: 'POLYGON ((-10 35, 30 35, 30 60, -10 60, -10 35))',
  },
  {
    id: 'csv', label: 'CSV', extension: 'csv', mime: 'text/csv',
    hint: 'One row in west,south,east,north order. The optional header can also be w,s,e,n.',
    example: 'west,south,east,north\n-10,35,30,60',
  },
  {
    id: 'leaflet', label: 'Leaflet', extension: 'json', mime: 'application/json',
    hint: 'Use [[south,west],[north,east]]. For a crossing, extend east past 180° (e.g. 182° for −178°).',
    example: '[[35,-10],[60,30]]',
  },
  {
    id: 'overpass', label: 'Overpass', extension: 'txt', mime: 'text/plain',
    hint: 'South, west, north, east in decimal degrees. For a box crossing 180°, west is greater than east.',
    example: '35,-10,60,30',
  },
];

function validate(box) {
  if (!Array.isArray(box)) throw new Error('Expected a bbox array.');
  return parseBbox(JSON.stringify(box));
}

function parseJSON(text) {
  try { return JSON.parse(text); }
  catch { throw new Error('Check the JSON syntax, including brackets and commas.'); }
}

function decimal(field) {
  const text = field.trim();
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text) || !Number.isFinite(Number(text))) {
    throw new Error('Use only decimal coordinates. Check for missing values or extra columns.');
  }
  return Number(text);
}

function parseCsv(text) {
  const rows = text.split(/\r\n?|\n/);
  const fields = row => row.split(',').map(v => v.trim().replace(/^"([^"]*)"$/, '$1').trim());
  if (rows.length === 2) {
    const header = fields(rows.shift()).join(',').toLowerCase();
    if (header !== 'west,south,east,north' && header !== 'w,s,e,n') {
      throw new Error('Use one data row with the optional header west,south,east,north or w,s,e,n.');
    }
  }
  if (rows.length !== 1) throw new Error('Use just one CSV row of bbox coordinates.');
  return validate(fields(rows[0]).map(decimal));
}

const rectangleError = 'Use a closed, axis-aligned rectangle with four 2D corners and no holes. For complex GeoJSON, calculate the bbox in the checker.';
const isPair = p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);

function rectangle(polygon) {
  const ring = polygon?.[0];
  if (!Array.isArray(polygon) || polygon.length !== 1 || !Array.isArray(ring) ||
      ring.length !== 5 || !ring.every(isPair)) throw new Error(rectangleError);
  const corners = ring.slice(0, 4);
  if (ring[0][0] !== ring[4][0] || ring[0][1] !== ring[4][1] ||
      new Set(corners.map(point => point.join(','))).size !== 4) throw new Error(rectangleError);
  // Every edge must change exactly one axis. Four distinct vertices and closure force a rectangle.
  for (const [i, [x, y]] of corners.entries()) {
    const [nextX, nextY] = ring[i + 1];
    if ((x === nextX) === (y === nextY)) throw new Error(rectangleError);
  }
  const xs = corners.map(p => p[0]);
  const ys = corners.map(p => p[1]);
  if (new Set(xs).size !== 2 || new Set(ys).size !== 2) throw new Error(rectangleError);
  return validate([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
}

function geometryBounds(type, coordinates) {
  if (type === 'Polygon') return rectangle(coordinates);
  if (type !== 'MultiPolygon' || !Array.isArray(coordinates) || coordinates.length !== 2) {
    throw new Error('Use a rectangle or two rectangles split at ±180°. For other GeoJSON, calculate the bbox in the checker.');
  }
  const [left, right] = coordinates.map(rectangle).sort((a, b) => a[0] - b[0]);
  if (left[0] !== -180 || right[2] !== 180 || left[1] !== right[1] ||
      left[3] !== right[3] || left[2] >= right[0]) {
    throw new Error('A split box needs two disjoint parts meeting at ±180° with the same south and north.');
  }
  return [right[0], left[1], left[2], left[3]];
}

function parseGeoJSON(text) {
  const input = parseJSON(text);
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Use a GeoJSON object. For four numbers, select BBox.');
  }
  if (!input.type && input.bbox !== undefined && !('coordinates' in input)) return validate(input.bbox);
  const shape = input.type === 'Feature' ? input.geometry : input;
  if (input.crs || shape?.crs) throw new Error('Use WGS 84 longitude and latitude without a legacy crs member.');
  const box = geometryBounds(shape?.type, shape?.coordinates);
  // At a dateline endpoint bboxGeometry omits the empty half. Both ±180 spellings are valid.
  let result = box;
  for (const declared of new Set([shape.bbox, input.bbox])) {
    if (declared === undefined) continue;
    const [w, s, e, n] = validate(declared);
    const equivalent = [w === 180 ? -180 : w, s, e === -180 ? 180 : e, n];
    if ((w === 180 && e === -180) || !equivalent.every((v, i) => v === box[i])) {
      throw new Error('The declared bbox and rectangle disagree. Compare them in the GeoJSON checker.');
    }
    result = declared;
  }
  return result;
}

function parseWkt(text) {
  const rings = [];
  const pattern = text.replace(/\(([^()]*)\)/g, (_, content) => {
    const points = content.split(',').map(pair => pair.trim().split(/\s+/).map(decimal));
    rings.push([points]);
    return '#';
  }).toUpperCase().replace(/\s+/g, '');
  if (/^POLYGON\s*\(/i.test(text) && pattern === 'POLYGON(#)') return rectangle(rings[0]);
  if (/^MULTIPOLYGON\s*\(/i.test(text) && pattern === 'MULTIPOLYGON((#),(#))' && rings.length === 2) {
    return geometryBounds('MultiPolygon', rings);
  }
  throw new Error('Use POLYGON ((x y, …)) or a two-part MULTIPOLYGON split at ±180°. Omit SRID and elevation.');
}

// Recover decimal places after adding or subtracting a whole turn, e.g. 181.1 → −178.9.
function shift(value, degrees) {
  const [base, exponent = 0] = String(value).split('e');
  const places = (base.split('.')[1] || '').length - Number(exponent);
  return Number((value + degrees).toFixed(Math.max(0, Math.min(16, places))));
}

function parseLeaflet(text) {
  const corners = parseJSON(text);
  if (!Array.isArray(corners) || corners.length !== 2 || !corners.every(isPair)) {
    throw new Error('Use two numeric Leaflet corners [[south,west],[north,east]].');
  }
  const [[s, w], [n, e]] = corners;
  if (e < w || w < -180 || w > 180 || e > 180 && shift(e, -360) >= w) {
    throw new Error('Start west within ±180°. For a crossing, extend east beyond 180° up to one full turn.');
  }
  return validate([w, s, e > 180 ? shift(e, -360) : e, n]);
}

function requireArea([w, s, e, n]) {
  if (s === n || w === e || (w === 180 && e === -180)) {
    throw new Error('This format needs a box with positive width and height. Use BBox or CSV for a point or line.');
  }
}

export function parseBounds(text, id) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('Enter coordinates or try an example.');
  const source = text.trim();
  if (source.length > 5 * 1024 * 1024) throw new Error('Paste just the bbox from this large file.');
  if (id === 'bbox') return parseBbox(source);
  if (id === 'geojson') return parseGeoJSON(source);
  if (source.length > 8192) throw new Error('Paste a single bounding box or rectangle.');
  if (id === 'wkt') return parseWkt(source);
  if (id === 'csv') return parseCsv(source);
  if (id === 'leaflet') return parseLeaflet(source);
  if (id === 'overpass') {
    const values = source.split(',');
    if (values.length !== 4) throw new Error('Use four Overpass numbers in south,west,north,east order.');
    const [s, w, n, e] = values.map(decimal);
    const box = validate([w, s, e, n]);
    requireArea(box);
    return box;
  }
  throw new Error('Choose a supported input format.');
}

// Overpass expects decimal degrees. Values in range can only have negative exponents.
function decimalDegrees(value) {
  const [mantissa, exponent] = String(Math.abs(value)).split('e-');
  if (!exponent) return String(value);
  return (value < 0 ? '-' : '') + '0.' + '0'.repeat(Number(exponent) - 1) + mantissa.replace('.', '');
}

export function formatBounds(bbox, id) {
  const box = validate(bbox);
  const [w, s, e, n] = box;
  if (id === 'bbox') return JSON.stringify(box);
  if (id === 'csv') return 'west,south,east,north\r\n' + box.join(',');
  if (id === 'leaflet') {
    const east = w > e ? shift(e, 360) : e;
    if (w > e && shift(east, -360) !== e) throw new Error('This crossing is too precise to unwrap safely. Use BBox.');
    return JSON.stringify([[s, w], [n, east]]);
  }
  if (!['geojson', 'wkt', 'overpass'].includes(id)) throw new Error('Choose a supported output format.');
  requireArea(box);
  if (id === 'overpass') return [s, w, n, e].map(decimalDegrees).join(',');
  const geometry = bboxGeometry(box);
  if (id === 'geojson') return JSON.stringify(geometry);
  const polygon = ([ring]) => '((' + ring.map(point => point.join(' ')).join(', ') + '))';
  if (geometry.type === 'Polygon') return 'POLYGON ' + polygon(geometry.coordinates);
  return 'MULTIPOLYGON (' + geometry.coordinates.map(polygon).join(', ') + ')';
}
