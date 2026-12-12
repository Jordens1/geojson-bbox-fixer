export const MAX_INPUT_BYTES = 5 * 1024 * 1024;
export const MAX_POSITIONS = 200_000;
export const MAX_DEPTH = 64;
const MAX_JSON_CONTAINERS = 500_000;
const EPSILON = 1e-9;
const WEB_MERCATOR_CRS_NAME = /^(?:EPSG:3857|urn:ogc:def:crs:EPSG:(?:\d+(?:\.\d+)*)?:3857|https?:\/\/www\.opengis\.net\/def\/crs\/EPSG\/0\/3857)$/i;
const GEOMETRY_TYPES = new Set([
  'Point', 'MultiPoint', 'LineString', 'MultiLineString',
  'Polygon', 'MultiPolygon', 'GeometryCollection',
]);
const repairSources = new WeakMap();
// Match complete JSON strings first so quoted digit sequences are never rewritten.
const JSON_STRING = /"[^"\\]*(?:\\[\s\S][^"\\]*)*"/;
const JSON_NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/;
const JSON_STRING_OR_NUMBER = new RegExp(JSON_STRING.source + '|(' + JSON_NUMBER.source + ')', 'g');
const JSON_STRING_OR_BRACE = new RegExp(JSON_STRING.source + '|[{}]', 'g');
const JSON_STRING_AND_SEPARATOR = new RegExp(JSON_STRING.source + '(?:[ \\t\\r\\n]*(:))?', 'g');
const JSON_SPACE = '[ \\t\\r\\n]*';
const JSON_COMMA = `${JSON_SPACE},${JSON_SPACE}`;
const JSON_ARRAY_NUMBER = `${JSON_COMMA}${JSON_NUMBER.source}`;
const JSON_ARRAY_LONGITUDE = `${JSON_COMMA}(${JSON_NUMBER.source})`;
const JSON_BBOX_KEY = /"(?:b|\\u0062)(?:b|\\u0062)(?:o|\\u006[fF])(?:x|\\u0078)"/;
const JSON_BBOX_LONGITUDES = new RegExp(
  `${JSON_BBOX_KEY.source}${JSON_SPACE}:${JSON_SPACE}\\[${JSON_SPACE}(${JSON_NUMBER.source})${JSON_ARRAY_NUMBER}`
    + `(?:${JSON_ARRAY_NUMBER}${JSON_ARRAY_LONGITUDE}(?:${JSON_ARRAY_NUMBER}){2}` // 3D
    + `|${JSON_ARRAY_LONGITUDE}${JSON_ARRAY_NUMBER})${JSON_SPACE}\\]`, // 2D
  'g',
);
// Sixteen digits separated by one decimal point include at least eight consecutive
// digits. Shorter significands can also fold near underflow.
const MAY_FOLD_NUMBER = /\d\d\d\d\d\d\d\d|[eE]-\d{3}/;
// A value just outside 180 that rounds to 180 has at least fourteen zeros
// after its first two significant digits. A decimal point can split the run
// in two. The narrower interval around 90 needs at least as many zeros.
const ROUNDED_LIMIT_ZERO_RUN = '0000000';

export class GeoJSONError extends Error {
  constructor(message, path = '$') {
    super(message);
    this.name = 'GeoJSONError';
    this.path = path;
  }
}

function fail(message, path) {
  throw new GeoJSONError(message, path);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function own(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function formatJSONPath(parts, depth) {
  let path = '$';
  for (let index = 0; index < depth; index++) {
    const part = parts[index];
    if (typeof part === 'number') path += `[${part}]`;
    else if (/^[A-Za-z_$][\w$]*$/.test(part)) path += `.${part}`;
    else path += `[${JSON.stringify(part)}]`;
  }
  return path;
}

function hasDuplicateJSONKeys(text, memberCount) {
  // After syntax validation, a colon following a string identifies a member name.
  // Parsing can remove members only when an object contains a repeated name.
  for (const [, separator] of text.matchAll(JSON_STRING_AND_SEPARATOR)) {
    if (separator && --memberCount < 0) return true;
  }
  return false;
}

function checkUniqueJSONKeys(text) {
  const objects = [];
  const separator = /[ \t\r\n]*:/y;
  // JSON.parse has validated the syntax. Only a key string is followed by a colon.
  for (const token of text.matchAll(JSON_STRING_OR_BRACE)) {
    const value = token[0];
    if (value === '{') objects.push(new Set());
    else if (value === '}') objects.pop();
    else {
      separator.lastIndex = token.index + value.length;
      if (!separator.test(text)) continue;
      const key = value.includes('\\') ? JSON.parse(value) : value.slice(1, -1);
      const keys = objects.at(-1);
      if (keys.has(key)) {
        const lines = text.slice(0, token.index).split(/\r\n?|\n/);
        const column = lines.at(-1).length + 1;
        fail(`Duplicate JSON key ${JSON.stringify(key)} at line ${lines.length}, column ${column}.`, '$');
      }
      keys.add(key);
    }
  }
}

function checkJSONStructure(root, maxContainers) {
  const path = [];
  let containers = 0;
  let memberCount = 0;
  function visit(value, depth) {
    const type = typeof value;
    if (type === 'number' && !Number.isFinite(value)) {
      fail('JSON numbers must be finite.', formatJSONPath(path, depth));
    }
    if (value === null || type !== 'object') return;
    if (depth > MAX_DEPTH) fail('JSON nesting exceeds 64 levels.', '$');
    containers++;
    if (containers > maxContainers) fail('JSON contains too many nested containers.', '$');
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index++) {
        path[depth] = index;
        visit(value[index], depth + 1);
      }
    } else {
      const keys = Object.keys(value);
      memberCount += keys.length;
      for (const key of keys) {
        path[depth] = key;
        visit(value[key], depth + 1);
      }
    }
  }
  visit(root, 0);
  return { containerCount: containers, memberCount };
}

function makeCoverage() {
  return { intervals: [], south: Infinity, north: -Infinity, low: Infinity, high: -Infinity, positions: 0, hasAmbiguousLongitudeRing: false };
}

function appendCoverage(target, child) {
  // The child visit has finished. Any recorded bbox contains its own endpoints.
  if (target.intervals.length === 0) {
    target.intervals = child.intervals;
  } else {
    for (const interval of child.intervals) target.intervals.push(interval);
  }
  target.south = Math.min(target.south, child.south);
  target.north = Math.max(target.north, child.north);
  target.low = Math.min(target.low, child.low);
  target.high = Math.max(target.high, child.high);
  target.positions += child.positions;
  target.hasAmbiguousLongitudeRing ||= child.hasAmbiguousLongitudeRing;
}

function appendCollectionCoverage(coverage, children, state, separateDimensions, visitChild) {
  const dimensions = separateDimensions ? new Set() : null;
  children.forEach((child, index) => {
    if (dimensions) state.dimensions = null;
    appendCoverage(coverage, visitChild(child, index));
    if (state.dimensions !== null) dimensions?.add(state.dimensions);
  });
  if (dimensions) state.dimensions = dimensions.size === 1 ? dimensions.values().next().value : null;
}

function addPosition(coverage, position, path, state, originalPositions, index) {
  if (!Array.isArray(position) || (position.length !== 2 && position.length !== 3)) {
    fail('Each position must contain longitude, latitude, and optional elevation.', path);
  }
  if (!position.every((value) => typeof value === 'number' && Number.isFinite(value))) {
    fail('Coordinates must be finite numbers.', path);
  }
  const [lon, lat, elevation] = position;
  if (lon < -180 || lon > 180 || lat < -90 || lat > 90
    || (originalPositions && outsideRoundedPosition(lon, lat, originalPositions, index))) {
    fail('Longitude must be within −180…180 and latitude within −90…90 (WGS84).', path);
  }
  if (state.dimensions !== null && state.dimensions !== position.length) {
    fail('Mixed 2D and 3D positions cannot be repaired reliably.', path);
  }
  state.dimensions = position.length;
  state.positions++;
  if (state.positions > MAX_POSITIONS) fail(`This file exceeds the ${MAX_POSITIONS.toLocaleString()}-position limit.`, path);
  coverage.positions++;
  coverage.south = Math.min(coverage.south, lat);
  coverage.north = Math.max(coverage.north, lat);
  if (position.length === 3) {
    coverage.low = Math.min(coverage.low, elevation);
    coverage.high = Math.max(coverage.high, elevation);
  }
  return lon;
}

function outsideRoundedPosition(lon, lat, originalPositions, index) {
  const longitudeAtLimit = Math.abs(lon) === 180;
  const latitudeAtLimit = Math.abs(lat) === 90;
  if (!longitudeAtLimit && !latitudeAtLimit) return false;
  const original = originalPositions();
  const position = index === undefined ? original : original?.[index];
  // This shadow quotes only raw tokens outside an exact boundary.
  return (longitudeAtLimit && typeof position?.[0] === 'string')
    || (latitudeAtLimit && typeof position?.[1] === 'string');
}

function addLine(coverage, positions, path, state, originalPositions, ring = false, originalRing) {
  if (!Array.isArray(positions)) fail('Expected an array of positions.', path);
  if (positions.length === 0) return;
  if (positions.length < (ring ? 4 : 2)) fail(ring ? 'A polygon ring needs at least four positions.' : 'A line needs at least two positions.', path);
  if (ring && JSON.stringify(positions[0]) !== JSON.stringify(positions.at(-1))) {
    fail('A polygon ring must end at its first position.', path);
  }
  if (Array.isArray(originalRing?.[0])) {
    const last = originalRing.at(-1);
    if (!originalRing[0].every((value, axis) => value === last[axis] || sameRingNumber(value, last[axis]))) {
      fail('A polygon ring must end at its exact first position in the GeoJSON text before exporting.', path);
    }
  }
  let previous;
  let west;
  let east;
  let longitudeTurns = 0;
  for (let index = 0; index < positions.length; index++) {
    const lon = addPosition(coverage, positions[index], `${path}[${index}]`, state, originalPositions, index);
    if (previous !== undefined) {
      west = Math.min(west, lon);
      east = Math.max(east, lon);
      if (ring) {
        // A ring can turn around the globe if its seam edges are read as
        // short arcs. Keep this evidence separate from Cartesian coverage.
        const delta = lon - previous;
        if (delta > 180) longitudeTurns--;
        else if (delta < -180) longitudeTurns++;
        else if (delta === 180 || delta === -180) coverage.hasAmbiguousLongitudeRing = true;
      }
    } else {
      west = lon;
      east = lon;
    }
    previous = lon;
  }
  // Adjacent segments share a vertex, so each line or ring covers one longitude interval.
  coverage.intervals.push([west, east]);
  coverage.hasAmbiguousLongitudeRing ||= longitudeTurns !== 0;
}

function addPoints(coverage, positions, path, state, originalPositions) {
  if (!Array.isArray(positions)) fail('Expected an array of positions.', path);
  for (let index = 0; index < positions.length; index++) {
    const lon = addPosition(coverage, positions[index], `${path}[${index}]`, state, originalPositions, index);
    coverage.intervals.push([lon, lon]);
  }
}

function readGeometry(coverage, geometry, path, parts, depth, state, visit) {
  const values = geometry.coordinates;
  const kind = geometry.type;
  if (kind === 'GeometryCollection') {
    if (!Array.isArray(geometry.geometries)) fail('GeometryCollection needs a geometries array.', `${path}.geometries`);
    const separateDimensions = depth === 0 && !own(geometry, 'bbox');
    appendCollectionCoverage(coverage, geometry.geometries, state, separateDimensions, (child, index) => {
      if (!isObject(child) || !GEOMETRY_TYPES.has(child.type)) fail('Expected a Geometry object.', `${path}.geometries[${index}]`);
      return visit(child, `${path}.geometries[${index}]`, [...parts, 'geometries', index], depth + 1);
    });
    return;
  }
  if (!Array.isArray(values)) fail(`${kind} needs a coordinates array.`, `${path}.coordinates`);
  let originalValues;
  const original = state.mayRoundPastLimit ? () => {
    if (originalValues === undefined) originalValues = state.originalCoordinates(parts);
    return originalValues;
  } : undefined;
  if (kind === 'Point') {
    if (values.length) {
      const lon = addPosition(coverage, values, `${path}.coordinates`, state, original);
      coverage.intervals.push([lon, lon]);
    }
  } else if (kind === 'MultiPoint') {
    addPoints(coverage, values, `${path}.coordinates`, state, original);
  } else if (kind === 'LineString') {
    addLine(coverage, values, `${path}.coordinates`, state, original);
  } else if (kind === 'MultiLineString' || kind === 'Polygon') {
    const rings = kind === 'Polygon' ? state.originalRings?.(parts) : null;
    values.forEach((line, index) => addLine(
      coverage, line, `${path}.coordinates[${index}]`, state,
      original && (() => original()?.[index]), kind === 'Polygon', rings?.[index],
    ));
  } else if (kind === 'MultiPolygon') {
    const rings = state.originalRings?.(parts);
    values.forEach((polygon, polygonIndex) => {
      if (!Array.isArray(polygon)) fail('Expected a polygon array.', `${path}.coordinates[${polygonIndex}]`);
      polygon.forEach((ring, ringIndex) => addLine(
        coverage, ring, `${path}.coordinates[${polygonIndex}][${ringIndex}]`, state,
        original && (() => original()?.[polygonIndex]?.[ringIndex]), true, rings?.[polygonIndex]?.[ringIndex],
      ));
    });
  }
}

function longitudeBounds(intervals) {
  // A line segment occupies the whole interval between its endpoints in RFC 7946.
  // Taking the complement of the largest uncovered circular gap allows already-cut
  // geometries on either side of the antimeridian to use a short spanning bbox.
  // Keep the original endpoints so shifting longitudes cannot round them.
  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const [planarWest, firstEast] = intervals[0];
  let planarEast = firstEast;
  let largestGap = -1;
  let arcStart = planarWest;
  let arcEnd = planarEast;
  for (let index = 1; index < intervals.length; index++) {
    const [west, east] = intervals[index];
    const gap = west - planarEast;
    if (gap > largestGap) {
      largestGap = gap;
      arcStart = west;
      arcEnd = planarEast;
    }
    planarEast = Math.max(planarEast, east);
  }
  const gapAcrossAntimeridian = 360 - (planarEast - planarWest);
  return largestGap > gapAcrossAntimeridian + EPSILON ? [arcStart, arcEnd] : [planarWest, planarEast];
}

function calculatedBox(coverage, dimensions) {
  if (dimensions === null || coverage.positions === 0) return null;
  const [west, east] = longitudeBounds(coverage.intervals);
  return dimensions === 3
    ? [west, coverage.south, coverage.low, east, coverage.north, coverage.high]
    : [west, coverage.south, east, coverage.north];
}

function longitudeWidth(west, east) {
  return west <= east ? east - west : (180 - west) + (east + 180);
}

function mayFoldDeclaredLongitude(text) {
  if (!MAY_FOLD_NUMBER.test(text)) return false;
  for (const [, west, east3D, east2D] of text.matchAll(JSON_BBOX_LONGITUDES)) {
    const east = east3D ?? east2D;
    if (west !== east && (MAY_FOLD_NUMBER.test(west) || MAY_FOLD_NUMBER.test(east))
      && Number(west) === Number(east)) return true;
  }
  return false;
}

function decimalParts(token) {
  const [mantissa, exponent = '0'] = token.split(/e/i);
  const negative = mantissa.startsWith('-');
  const unsigned = negative ? mantissa.slice(1) : mantissa;
  const point = unsigned.indexOf('.');
  const digits = unsigned.replace('.', '');
  const first = digits.search(/[1-9]/);
  if (first < 0) return { sign: 0 };

  let end = digits.length;
  while (digits[end - 1] === '0') end--;
  const offset = (point < 0 ? digits.length : point) - first;
  const parsedExponent = Number(exponent);
  const order = parsedExponent + offset;
  return {
    sign: negative ? -1 : 1,
    digits: digits.slice(first, end),
    exponent,
    offset,
    order: Number.isSafeInteger(parsedExponent) && Number.isSafeInteger(order) ? order : null,
  };
}

function compareNumberTokens(first, second) {
  const firstText = String(first);
  const secondText = String(second);
  if (firstText === secondText) return 0;
  const left = decimalParts(firstText);
  const right = decimalParts(secondText);
  if (left.sign !== right.sign) return left.sign - right.sign;
  if (!left.sign) return 0;
  const sameExponent = left.exponent === right.exponent;
  const leftOrder = sameExponent ? left.offset : left.order;
  const rightOrder = sameExponent ? right.offset : right.order;
  if (leftOrder === null || rightOrder === null) return null;
  if (leftOrder !== rightOrder) return left.sign * Math.sign(leftOrder - rightOrder);
  if (left.digits === right.digits) return 0;
  return left.sign * (left.digits < right.digits ? -1 : 1);
}

function sameRingNumber(first, second) {
  const comparison = compareNumberTokens(first, second);
  if (comparison !== null) return comparison === 0;

  const left = decimalParts(String(first));
  const right = decimalParts(String(second));
  if (left.digits !== right.digits || !left.exponent.startsWith('-') || !right.exponent.startsWith('-')) return false;
  // A nonzero finite token with such a large exponent can only have a
  // negative exponent. Apply the difference in mantissa offsets to its
  // magnitude one digit at a time instead of allocating an enormous BigInt.
  const leftSize = left.exponent.length - 1;
  const rightSize = right.exponent.length - 1;
  let carry = left.offset - right.offset;
  for (let index = 1; index <= Math.max(leftSize, rightSize); index++) {
    const leftDigit = index <= leftSize ? left.exponent.charCodeAt(leftSize - index + 1) - 48 : 0;
    const rightDigit = index <= rightSize ? right.exponent.charCodeAt(rightSize - index + 1) - 48 : 0;
    const sum = rightDigit + carry;
    carry = Math.floor(sum / 10);
    if (leftDigit !== sum - 10 * carry) return false;
  }
  return carry === 0;
}

function roundsToLimitFromOutside(token) {
  if (!token.includes(ROUNDED_LIMIT_ZERO_RUN)) return false;
  const rounded = Number(token);
  const limit = Math.abs(rounded);
  return (limit === 180 || limit === 90) && compareNumberTokens(token, rounded) === Math.sign(rounded);
}

function differenceKind(declared, calculated, hasAmbiguousLongitudeRing) {
  if (!Array.isArray(declared) || declared.length !== calculated.length
    || !declared.every(Number.isFinite)) return 'malformed';
  const half = declared.length / 2;
  const [west, south] = declared;
  const east = declared[half];
  const north = declared[half + 1];
  if (west < -180 || west > 180 || east < -180 || east > 180
    || south < -90 || south > 90 || north < -90 || north > 90 || south > north
    || (half === 3 && declared[2] > declared[5])) return 'malformed';
  const calculatedWest = calculated[0];
  const calculatedEast = calculated[half];
  const declaredWraps = west > east;
  const calculatedWraps = calculatedWest > calculatedEast;
  const westAlias = Math.abs(west) === 180 && west === -calculatedWest;
  const eastAlias = Math.abs(east) === 180 && east === -calculatedEast;
  // An exact seam alias can change wrap order. Compare widths in that case,
  // since a full circle and a seam point can share equivalent endpoints.
  const compatibleLongitudeRange = westAlias || eastAlias
    ? Math.abs(longitudeWidth(west, east) - longitudeWidth(calculatedWest, calculatedEast)) <= EPSILON
    : declaredWraps === calculatedWraps;
  if (compatibleLongitudeRange && declared.every((value, index) =>
    (index === 0 && westAlias) || (index === half && eastAlias) || Math.abs(value - calculated[index]) <= EPSILON)) return null;

  if (hasAmbiguousLongitudeRing && west === -180 && east === 180 && (south === -90 || north === 90)) {
    const spansAllLongitudes = calculated[0] === -180 && calculated[half] === 180;
    const reachesDeclaredPoles = (south !== -90 || calculated[1] === -90)
      && (north !== 90 || calculated[half + 1] === 90);
    if (!spansAllLongitudes || !reachesDeclaredPoles) return 'polar';
  }

  // Exclusion on either linear axis is conclusive even when longitude wraps.
  if (south > calculated[1] + EPSILON || north < calculated[half + 1] - EPSILON
    || (half === 3 && (declared[2] > calculated[2] + EPSILON || declared[5] < calculated[5] - EPSILON))) return 'outside';

  // Wrapped longitude ranges and the equivalent -180/180 endpoints need a
  // separate geographic containment proof. Keep their wording neutral.
  if (declaredWraps || calculatedWraps
    || [west, east, calculated[0], calculated[half]].some((value) => Math.abs(value) === 180)) return 'uncertain';

  const covers = west <= calculatedWest + EPSILON && east >= calculatedEast - EPSILON;
  return covers ? 'broader' : 'outside';
}

export function analyzeText(text) {
  if (typeof text !== 'string') fail('Paste GeoJSON or choose a file first.', '$');
  if (new TextEncoder().encode(text).length > MAX_INPUT_BYTES) fail('Input exceeds the 5 MiB limit.', '$');
  if (text.trim() === '') fail('Paste GeoJSON or choose a file first.', '$');
  return analyzeJSON(text.startsWith('\uFEFF') ? text.slice(1) : text);
}

function indentationFits(root, budget) {
  function fits(value, depth) {
    if (value === null || typeof value !== 'object') return true;
    const isArray = Array.isArray(value);
    const children = isArray ? value : Object.values(value);
    const count = children.length;
    if (count === 0) return true;
    // Two-space JSON adds a newline and indent before each member and the
    // closing bracket, plus a space after each object member's colon.
    budget -= count * (1 + 2 * (depth + 1)) + 1 + 2 * depth + (isArray ? 0 : count);
    return budget >= 0 && children.every((child) => fits(child, depth + 1));
  }
  return budget >= 0 && fits(root, 0);
}

function analyzeJSON(text, { addedContainers = 0, calculateMissingRootBox = true, ringNumberSource = null } = {}) {
  let document;
  try {
    document = JSON.parse(text);
  } catch (error) {
    fail(`JSON syntax error: ${error.message}`, '$');
  }
  if (!isObject(document)) fail('The top level must be a GeoJSON object.', '$');
  const { containerCount, memberCount } = checkJSONStructure(document, MAX_JSON_CONTAINERS + addedContainers);
  if (hasDuplicateJSONKeys(text, memberCount)) checkUniqueJSONKeys(text);
  if (own(document, 'crs') && document.crs?.type === 'name') {
    const name = document.crs.properties?.name;
    if (typeof name === 'string' && WEB_MERCATOR_CRS_NAME.test(name.trim())) {
      fail('Re-export EPSG:3857 (Web Mercator) as WGS84 longitude and latitude before checking bbox values.', '$.crs.properties.name');
    }
  }
  const rootMissing = !own(document, 'bbox');
  let coordinateNumbers;
  const state = {
    dimensions: null, positions: 0, rows: [], uncheckable: 0,
    mayRoundPastLimit: text.includes(ROUNDED_LIMIT_ZERO_RUN),
    originalCoordinates(parts) {
      if (coordinateNumbers === undefined) {
        coordinateNumbers = numberShadow(text, roundsToLimitFromOutside);
      }
      return coordinateNumbers ? parts.reduce((value, part) => value[part], coordinateNumbers).coordinates : null;
    },
    originalRings: ringNumberSource && ((parts) =>
      parts.reduce((value, part) => value[part], ringNumberSource).coordinates),
  };
  let originalNumbers;
  const visit = (node, path, parts, depth) => {
    if (depth > MAX_DEPTH) fail(`GeoJSON nesting exceeds ${MAX_DEPTH} levels.`, path);
    if (!isObject(node)) fail('Expected a GeoJSON object.', path);
    const coverage = makeCoverage();
    if (GEOMETRY_TYPES.has(node.type)) {
      readGeometry(coverage, node, path, parts, depth, state, visit);
    } else if (node.type === 'Feature') {
      if (!own(node, 'geometry')) fail('Feature needs a geometry member.', `${path}.geometry`);
      if (node.geometry !== null) {
        if (!isObject(node.geometry) || !GEOMETRY_TYPES.has(node.geometry.type)) fail('Feature geometry must be a Geometry object or null.', `${path}.geometry`);
        appendCoverage(coverage, visit(node.geometry, `${path}.geometry`, [...parts, 'geometry'], depth + 1));
      }
    } else if (node.type === 'FeatureCollection') {
      if (!Array.isArray(node.features)) fail('FeatureCollection needs a features array.', `${path}.features`);
      appendCollectionCoverage(coverage, node.features, state, depth === 0 && rootMissing, (feature, index) => {
        if (!isObject(feature) || feature.type !== 'Feature') fail('Expected a Feature object.', `${path}.features[${index}]`);
        return visit(feature, `${path}.features[${index}]`, [...parts, 'features', index], depth + 1);
      });
    } else {
      fail('Unknown GeoJSON type.', `${path}.type`);
    }
    if (own(node, 'bbox')) {
      const computed = calculatedBox(coverage, state.dimensions);
      let reason = computed === null ? null : differenceKind(node.bbox, computed, coverage.hasAmbiguousLongitudeRing);
      if (computed !== null && reason === null && node.bbox[0] === node.bbox[computed.length / 2]) {
        if (originalNumbers === undefined) originalNumbers = mayFoldDeclaredLongitude(text) ? numberShadow(text) : null;
        if (originalNumbers) {
          const original = parts.reduce((value, part) => value[part], originalNumbers).bbox;
          const order = compareNumberTokens(original[0], original[computed.length / 2]);
          if (order === null) reason = 'longitude-precision';
          else if (order > 0) reason = 'rounded-antimeridian';
        }
      }
      const unverifiable = computed === null || reason === 'polar' || reason === 'longitude-precision';
      const status = unverifiable ? 'uncheckable' : reason === null ? 'match' : 'different';
      if (status === 'uncheckable') state.uncheckable++;
      state.rows.push({ path, parts, declared: node.bbox, computed: status === 'uncheckable' ? null : computed, status, reason });
    }
    return coverage;
  };
  const rootCoverage = visit(document, '$', [], 0);
  repairSources.set(document, text);
  let rootBox = null;
  if (!rootMissing) rootBox = state.rows.at(-1).computed;
  else if (calculateMissingRootBox) rootBox = calculatedBox(rootCoverage, state.dimensions);
  const differences = state.rows.filter((row) => row.status === 'different').length;
  return {
    document,
    containerCount,
    rows: state.rows,
    rootBox,
    rootMissing,
    positions: state.positions,
    dimensions: state.dimensions,
    differences,
    uncheckable: state.uncheckable,
    canRepair: state.uncheckable === 0 && (differences > 0 || (rootMissing && rootBox !== null)),
  };
}

function numberShadow(text, preserve = (number) => number !== String(Number(number))) {
  if (!text) return null;
  const needsPreservation = (number) => number !== undefined && preserve(number);
  for (const [, number] of text.matchAll(JSON_STRING_OR_NUMBER)) {
    if (needsPreservation(number)) {
      // Quote selected number spellings while keeping their paths.
      return JSON.parse(text.replace(JSON_STRING_OR_NUMBER, (token, value) =>
        needsPreservation(value) ? `"${value}"` : token));
    }
  }
  return null;
}

function numberSpellings(document, shadow) {
  const spellings = new Map();
  let index = 0;
  function visit(value, source) {
    if (typeof value === 'number') {
      if (typeof source === 'string') spellings.set(index, source);
      index++;
    } else if (value !== null && typeof value === 'object') {
      for (const key of Object.keys(value)) visit(value[key], source[key]);
    }
  }
  if (shadow) visit(document, shadow);
  return spellings;
}

function serialize(document, spellings, indent) {
  const json = JSON.stringify(document, null, indent);
  if (!spellings.size) return json;
  // JSON.stringify emits values in Object.keys order, the same order used to index numbers.
  let index = 0;
  return json.replace(JSON_STRING_OR_NUMBER, (token, number) =>
    number === undefined ? token : (spellings.get(index++) ?? token));
}

export function repairAnalysis(analysis, { addRoot = false, includeDocument = true } = {}) {
  if (analysis.uncheckable > 0) fail('A declared bbox could not be verified; repair is blocked.', '$');
  if (addRoot && !analysis.rootMissing) fail('The root already has a bbox.', '$');
  if (addRoot && analysis.rootBox === null) {
    const memberType = analysis.document.type === 'GeometryCollection' ? 'geometries' : 'features';
    const reason = analysis.positions > 0
      ? `A root bbox cannot be added to a collection with both 2D and 3D ${memberType}.`
      : 'The root has no coordinates from which to create a bbox.';
    fail(reason, '$');
  }
  const canonical = JSON.stringify(analysis.document);
  const source = repairSources.get(analysis.document);
  // Text-only export shares untouched data and copies each edited path on demand.
  const fixed = includeDocument ? JSON.parse(canonical) : { ...analysis.document };
  const copiedContainers = includeDocument ? null : new WeakSet([fixed]);
  const shadow = source?.trim() === canonical ? null : numberShadow(source);
  let changed = 0;
  let addedContainers = 0;
  for (const row of analysis.rows) {
    if (row.status !== 'different') continue;
    let node = fixed;
    let shadowNode = shadow;
    for (const part of row.parts) {
      let child = node[part];
      if (copiedContainers && !copiedContainers.has(child)) {
        child = Array.isArray(child) ? child.slice() : { ...child };
        node[part] = child;
        copiedContainers.add(child);
      }
      node = child;
      if (shadowNode) shadowNode = shadowNode[part];
    }
    if (node.bbox === null || typeof node.bbox !== 'object') addedContainers++;
    node.bbox = [...row.computed];
    if (shadowNode) shadowNode.bbox = node.bbox;
    changed++;
  }
  if (addRoot) {
    fixed.bbox = [...analysis.rootBox];
    if (shadow) shadow.bbox = fixed.bbox;
    changed++;
    addedContainers++;
  }
  const spellings = numberSpellings(fixed, shadow);
  const compact = `${serialize(fixed, spellings)}\n`;
  const indentationBudget = compact.length > MAX_INPUT_BYTES
    ? -1
    : MAX_INPUT_BYTES - new TextEncoder().encode(compact).length;
  const text = indentationFits(fixed, indentationBudget)
    ? `${serialize(fixed, spellings, 2)}\n`
    : compact;
  // Each new bbox is a flat array on an object that already has a child
  // container, so repairing bbox values can increase the count but not depth.
  // Coordinates were not edited. The serialization shadow already contains
  // the exact number tokens needed for the output's polygon ring check.
  const verified = analyzeJSON(text, {
    addedContainers, calculateMissingRootBox: false, ringNumberSource: shadow,
  });
  if (verified.differences !== 0 || verified.uncheckable !== 0) fail('The repaired file did not pass the second bbox check.', '$');
  return {
    ...(includeDocument ? { document: fixed } : {}),
    text,
    changed,
    overImportSize: indentationBudget < 0,
    overImportContainerCount: verified.containerCount > MAX_JSON_CONTAINERS,
  };
}
