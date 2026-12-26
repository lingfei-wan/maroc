/* ==========================================================================
   app.js — Destination-Agnostic Travel Guide Engine (Schema v2.0.0)
   Zero build, zero external frameworks, zero destination-specific hardcoding.
   ========================================================================== */

const CATEGORY_META = {
  sight: { label: '游览', icon: '🏛️' },
  dining: { label: '用餐', icon: '🍽️' },
  lodging: { label: '住宿', icon: '🛏️' },
  hub: { label: '交通站点', icon: '✈️' },
};

const PRIORITY_META = {
  must: { label: '必去' },
  optional: { label: '可选' },
  backup: { label: '备选' },
};

const MODE_META = {
  drive: { label: '自驾', icon: '🚗' },
  train: { label: '火车', icon: '🚆' },
  bus: { label: '大巴', icon: '🚌' },
  ferry: { label: '渡轮', icon: '⛴️' },
  flight: { label: '航班', icon: '✈️' },
};

const RISK_META = {
  low: { label: '路况良好' },
  medium: { label: '留意路况' },
  high_winter: { label: '冬季高风险' },
};

const OFFICIAL_LINK_LABELS = {
  weather_alert: '官方气象预警',
  highway_traffic: '高速实时路况',
  highway_tolls: '高速通行费查询',
  consular_risk: '领事安全提醒',
  embassy_notice: '使馆安全公告',
};

const EMERGENCY_LABELS = {
  police: '城市报警',
  gendarmerie: '郊区/公路宪兵',
  ambulance_fire: '急救与消防',
  highway_sos: '高速道路救援',
  china_embassy_consular: '使馆领保热线',
};

const ROUTE_FALLBACK_COLORS = ['#b84a32', '#1d6a7d', '#6b4e9b', '#2a6b5a'];

const state = {
  manifest: null,
  places: {},
  legs: {},
  guide: null,
  routesById: new Map(),
  activeRouteId: null,
  heroPhotos: [],
  heroPhotoIndex: 0,
  viewMode: 'detail', // 'overview' | 'detail'
  categoryFilter: 'all',
  mustOnly: false,
  collapsedBlocks: new Set(),
  expandedInOverview: new Set(),
  atlasScope: 'route',
  atlasRegion: 'all',
  activeDayNum: null,
  activeSightContext: null, // { placeId, activity }
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtDuration(minutes) {
  if (minutes == null || Number.isNaN(Number(minutes))) return '';
  const total = Math.round(Number(minutes));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h && m) return `${h}h${String(m).padStart(2, '0')}m`;
  if (h) return `${h}h`;
  return `${m}m`;
}

function fmtShortDate(isoDate) {
  if (!isoDate || !isoDate.includes('-')) return isoDate || '';
  const [, m, d] = isoDate.split('-');
  return `${m}/${d}`;
}

function fmtDateRange(start, end) {
  if (!start && !end) return '';
  return `${(start || '').replaceAll('-', '.')} — ${(end || '').replaceAll('-', '.')}`;
}

function getCssVar(name, fallback = '') {
  const val = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
  return val || fallback;
}

function getRegionLabel(region) {
  if (!region) return '';
  const fromManifest = state.manifest?.region_labels?.[region];
  if (fromManifest) return fromManifest;
  const cssVal = getCssVar(`--region-label-${region}`).replace(/^['"]|['"]$/g, '');
  if (cssVal) return cssVal;
  return region.charAt(0).toUpperCase() + region.slice(1);
}

function getRouteColor(routeIndex) {
  const idx = routeIndex % ROUTE_FALLBACK_COLORS.length;
  return getCssVar(`--route-color-${idx}`, ROUTE_FALLBACK_COLORS[idx]);
}

function fmtLocalPrice(amount) {
  if (amount == null) return '';
  if (Number(amount) === 0) return '免费';
  const fx = state.guide?.exchange_rate;
  const base = fx?.base || 'LOCAL';
  const rate = Number(fx?.to_cny);
  if (rate > 0) {
    const cny = Math.round(Number(amount) * rate);
    return `${amount} ${base} (≈ ¥${cny})`;
  }
  return `${amount} ${base}`;
}

function buildPlaceMapsUrl(place) {
  if (!place) return null;
  const query = place.name_en || place.name_zh || '';
  if (!query) return null;
  const params = new URLSearchParams({ api: '1', query });
  if (place.google_place_id) {
    params.set('query_place_id', place.google_place_id);
  }
  return `https://www.google.com/maps/search/?${params.toString()}`;
}

function buildLegMapsUrl(leg) {
  if (!leg) return null;
  if (leg.maps_url) return leg.maps_url;
  const origin = state.places[leg.from];
  const dest = state.places[leg.to];
  if (!origin || !dest) return null;
  const params = new URLSearchParams({
    api: '1',
    origin: origin.name_en || origin.name_zh,
    destination: dest.name_en || dest.name_zh,
    travelmode: leg.mode === 'drive' ? 'driving' : 'transit',
  });
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

/* ==========================================================================
   LocalStorage Persistence (Rental Checklist & Sight Visit Highlights)
   ========================================================================== */

function getChecklistStorageKey() {
  const start = state.manifest?.trip?.date_start || 'trip';
  return `travel-guide-checklist:${start}`;
}

function loadChecklistState() {
  try {
    return JSON.parse(localStorage.getItem(getChecklistStorageKey()) || '{}');
  } catch {
    return {};
  }
}

function saveChecklistState(obj) {
  try {
    localStorage.setItem(getChecklistStorageKey(), JSON.stringify(obj));
  } catch {
    // ignore storage quota errors
  }
}

function getSightChecksStorageKey() {
  const start = state.manifest?.trip?.date_start || 'trip';
  return `travel-guide-sight-checks:${start}`;
}

function loadAllSightChecks() {
  try {
    return JSON.parse(localStorage.getItem(getSightChecksStorageKey()) || '{}');
  } catch {
    return {};
  }
}

function saveAllSightChecks(obj) {
  try {
    localStorage.setItem(getSightChecksStorageKey(), JSON.stringify(obj));
  } catch {
    // ignore storage quota errors
  }
}

function getSightHighlightChecks(placeId) {
  const all = loadAllSightChecks();
  return all[placeId] || {};
}

function setSightHighlightCheck(placeId, idx, checked) {
  const all = loadAllSightChecks();
  if (!all[placeId]) all[placeId] = {};
  if (checked) all[placeId][idx] = true;
  else delete all[placeId][idx];
  saveAllSightChecks(all);
}

function resetSightHighlightChecks(placeId) {
  const all = loadAllSightChecks();
  delete all[placeId];
  saveAllSightChecks(all);
}

function getSightProgress(placeId) {
  const poi = state.places[placeId];
  const total = Array.isArray(poi?.visit_highlights) ? poi.visit_highlights.length : 0;
  if (!total) return { done: 0, total: 0 };
  const map = getSightHighlightChecks(placeId);
  let done = 0;
  for (let i = 0; i < total; i += 1) {
    if (map[i]) done += 1;
  }
  return { done, total };
}

function getTodayInTimezone(tz) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: tz || undefined,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

/* ==========================================================================
   Route & Day Analytics
   ========================================================================== */

function extractDayLodgings(day) {
  const names = [];
  const seen = new Set();
  for (const blk of day.blocks || []) {
    if (blk.type !== 'cluster') continue;
    for (const act of blk.activities || []) {
      const poi = state.places[act.place_ref];
      if (poi && poi.category === 'lodging' && !seen.has(poi.name_zh)) {
        seen.add(poi.name_zh);
        names.push(poi.name_zh);
      }
    }
  }
  return names;
}

function computeDayStats(day) {
  let km = 0;
  let durationMin = 0;
  let hasHighRisk = false;
  let legCount = 0;
  for (const blk of day.blocks || []) {
    if (blk.type !== 'leg') continue;
    const leg = state.legs[blk.leg_ref];
    if (!leg) continue;
    legCount += 1;
    km += Number(leg.distance_km || 0);
    durationMin += Number(leg.duration_min || 0);
    if (leg.road_risk === 'high_winter') hasHighRisk = true;
  }
  return { km, durationMin, hasHighRisk, legCount };
}

function computeRouteStats(route) {
  const days = route?.days || [];
  let totalKm = 0;
  let totalMin = 0;
  let maxDayMin = 0;
  let maxDayNum = null;
  let highRiskLegs = 0;
  let ramadanDays = 0;
  let detailedClusters = 0;
  let totalClusters = 0;
  const clusterIds = [];
  const seenClusters = new Set();
  const stopSequence = []; // ordered deduplicated consecutive clusters

  for (const day of days) {
    if (day.ramadan) ramadanDays += 1;
    const ds = computeDayStats(day);
    totalKm += ds.km;
    totalMin += ds.durationMin;
    if (ds.durationMin > maxDayMin) {
      maxDayMin = ds.durationMin;
      maxDayNum = day.day;
    }
    for (const blk of day.blocks || []) {
      if (blk.type === 'leg') {
        const leg = state.legs[blk.leg_ref];
        if (leg?.road_risk === 'high_winter') highRiskLegs += 1;
      } else if (blk.type === 'cluster') {
        totalClusters += 1;
        if ((blk.activities || []).length > 0) detailedClusters += 1;
        if (blk.cluster_ref) {
          if (!seenClusters.has(blk.cluster_ref)) {
            seenClusters.add(blk.cluster_ref);
            clusterIds.push(blk.cluster_ref);
          }
          if (stopSequence[stopSequence.length - 1] !== blk.cluster_ref) {
            stopSequence.push(blk.cluster_ref);
          }
        }
      }
    }
  }

  return {
    dayCount: days.length,
    nights: Math.max(0, days.length - 1),
    totalKm: Math.round(totalKm),
    totalMin,
    maxDayMin,
    maxDayNum,
    highRiskLegs,
    ramadanDays,
    detailedClusters,
    totalClusters,
    clusterIds,
    stopSequence,
  };
}

function getClusterDaysInRoute(route, clusterId) {
  const dayNums = [];
  for (const day of route?.days || []) {
    const has = (day.blocks || []).some(
      (blk) => blk.type === 'cluster' && blk.cluster_ref === clusterId
    );
    if (has) dayNums.push(day.day);
  }
  return dayNums;
}

/**
 * Extracts ordered geographic/topological edges for a route, respecting `via`
 * nodes from verified `legs.json` entries and marking high-winter segments.
 */
function buildRouteGraph(route) {
  const orderedNodes = [];
  const segments = []; // { from, to, risk }

  let lastCluster = null;
  let pendingLeg = null;

  const pushNode = (id) => {
    if (!id || !state.places[id]) return;
    if (orderedNodes[orderedNodes.length - 1] !== id) {
      orderedNodes.push(id);
    }
  };

  for (const day of route?.days || []) {
    for (const blk of day.blocks || []) {
      if (blk.type === 'leg') {
        pendingLeg = state.legs[blk.leg_ref] || null;
      } else if (blk.type === 'cluster' && blk.cluster_ref) {
        const curr = blk.cluster_ref;
        if (lastCluster && lastCluster !== curr) {
          const viaList = (pendingLeg?.via || []).filter(
            (v) => state.places[v] && v !== lastCluster && v !== curr
          );
          const chain = [lastCluster, ...viaList, curr];
          const risk = pendingLeg?.road_risk || 'low';
          for (let i = 0; i < chain.length - 1; i += 1) {
            segments.push({ from: chain[i], to: chain[i + 1], risk });
            pushNode(chain[i]);
            pushNode(chain[i + 1]);
          }
        } else {
          pushNode(curr);
        }
        lastCluster = curr;
        pendingLeg = null;
      }
    }
  }

  return { orderedNodes, segments };
}

function getHeroPhotosForRoute(routeMeta, route) {
  const list = [];
  const seen = new Set();

  const explicitCover = routeMeta?.cover_photo || state.manifest?.trip?.cover_photo;
  if (explicitCover) {
    list.push({
      src: explicitCover,
      label: routeMeta?.name || state.manifest?.trip?.title || '',
      clusterId: null,
    });
    seen.add(explicitCover);
  }

  const stats = computeRouteStats(route);
  const candidates = stats.clusterIds
    .map((id) => ({ id, place: state.places[id] }))
    .filter((item) => item.place && item.place.photo);

  candidates.sort((a, b) => (b.place.photo_score || 0) - (a.place.photo_score || 0));

  for (const { id, place } of candidates.slice(0, 6)) {
    if (seen.has(place.photo)) continue;
    seen.add(place.photo);
    list.push({
      src: place.photo,
      label: `${place.name_zh} · ${place.name_en}`,
      clusterId: id,
    });
  }

  return list;
}

function parseHash() {
  const raw = window.location.hash.replace(/^#/, '');
  if (!raw || !raw.includes('=')) return {};
  const params = new URLSearchParams(raw);
  return {
    route: params.get('route') || null,
    day: params.get('day') ? Number(params.get('day')) : null,
  };
}

function syncHash(routeId, dayNum = null) {
  const params = new URLSearchParams();
  if (routeId) params.set('route', routeId);
  if (dayNum) params.set('day', String(dayNum));
  const next = `#${params.toString()}`;
  if (window.location.hash !== next) {
    history.replaceState(null, '', next);
  }
}

async function fetchJson(relPath) {
  const res = await fetch(`./${relPath.replace(/^\.\//, '')}`, { cache: 'no-cache' });
  if (!res.ok) {
    throw new Error(`无法读取 ${relPath} (HTTP ${res.status})`);
  }
  return res.json();
}

/* ==========================================================================
   Hero & Swipeable Gallery Rendering
   ========================================================================== */

function renderHero() {
  const trip = state.manifest.trip;
  const routeMeta = state.manifest.routes.find((r) => r.id === state.activeRouteId);
  const route = state.routesById.get(state.activeRouteId);
  const stats = computeRouteStats(route);

  document.title = trip.title || '旅行手册';
  $('#site-brand-title').textContent = trip.title || '旅行手册';
  $('#hero-title').textContent = trip.title || '';
  $('#hero-summary').textContent = routeMeta?.summary || '';

  const metaChips = [
    `<span class="meta-chip">📅 ${esc(fmtDateRange(trip.date_start, trip.date_end))}</span>`,
    `<span class="meta-chip">🌙 ${esc(trip.ground_nights ?? stats.nights)} 晚</span>`,
  ];
  if (trip.gateway) {
    metaChips.push(`<span class="meta-chip">✈️ ${esc(trip.gateway)} 进出</span>`);
  }
  if (trip.ramadan_estimated_start) {
    metaChips.push(
      `<span class="meta-chip meta-chip--ramadan">☪ 斋月预计 ${esc(fmtShortDate(trip.ramadan_estimated_start))} 起</span>`
    );
  }
  $('#hero-meta').innerHTML = metaChips.join('');

  const statTiles = [
    {
      label: '跨城总里程',
      value: stats.totalKm ? `${stats.totalKm.toLocaleString()} km` : '待补齐',
      sub: stats.totalMin ? `净移动约 ${fmtDuration(stats.totalMin)}` : '部分路段待核验',
    },
    {
      label: '单日最长移动',
      value: stats.maxDayMin ? fmtDuration(stats.maxDayMin) : '—',
      sub: stats.maxDayNum ? `出现在 D${String(stats.maxDayNum).padStart(2, '0')}` : '无跨城路段',
    },
    {
      label: '冬季高风险段',
      value: `${stats.highRiskLegs} 段`,
      sub: stats.highRiskLegs > 0 ? '行前须核查气象预警' : '全程避开高危山口',
    },
    {
      label: '已细化节点',
      value: `${stats.detailedClusters} / ${stats.totalClusters}`,
      sub: route.status === 'ready' ? '全部节点已就绪' : '持续细化中',
    },
  ];

  $('#hero-stats').innerHTML = statTiles
    .map(
      (t) => `
      <div class="stat-tile">
        <span class="stat-label">${esc(t.label)}</span>
        <span class="stat-value">${esc(t.value)}</span>
        <span class="stat-sub">${esc(t.sub)}</span>
      </div>`
    )
    .join('');

  renderHeroGallery();
}

function renderHeroGallery() {
  const routeMeta = state.manifest.routes.find((r) => r.id === state.activeRouteId);
  const route = state.routesById.get(state.activeRouteId);
  const photos = getHeroPhotosForRoute(routeMeta, route);
  state.heroPhotos = photos;
  state.heroPhotoIndex = 0;

  const visualEl = $('#hero-visual');
  if (!photos.length) {
    visualEl.hidden = true;
    return;
  }

  visualEl.hidden = false;
  const track = $('#hero-track');
  track.innerHTML = photos
    .map(
      (p, idx) => `
      <div class="hero-slide" data-slide-idx="${idx}" data-cluster-id="${esc(p.clusterId || '')}">
        <img
          src="./${esc(p.src)}"
          alt="${esc(p.label)}"
          ${idx === 0 ? 'fetchpriority="high"' : 'loading="lazy"'}
          decoding="async"
        >
      </div>`
    )
    .join('');

  track.scrollTo({ left: 0, behavior: 'instant' });

  const hasMultiple = photos.length > 1;
  $('#hero-prev').hidden = !hasMultiple;
  $('#hero-next').hidden = !hasMultiple;

  $('#hero-photo-controls').innerHTML = hasMultiple
    ? photos
        .map(
          (p, idx) => `
          <button
            type="button"
            class="hero-dot ${idx === 0 ? 'is-active' : ''}"
            data-hero-idx="${idx}"
            aria-label="查看实景 ${esc(p.label)}"
          ></button>`
        )
        .join('')
    : '';

  syncHeroGalleryOverlay(0);
}

function syncHeroGalleryOverlay(idx) {
  const photos = state.heroPhotos;
  if (!photos.length) return;
  const clamped = Math.max(0, Math.min(idx, photos.length - 1));
  state.heroPhotoIndex = clamped;
  const active = photos[clamped];

  const capBtn = $('#hero-photo-caption');
  capBtn.textContent = active.clusterId ? `${active.label} ↗` : active.label;
  capBtn.dataset.clusterId = active.clusterId || '';

  const counterEl = $('#hero-counter');
  counterEl.textContent = photos.length > 1 ? `${clamped + 1} / ${photos.length}` : '';
  counterEl.hidden = photos.length <= 1;

  $$('#hero-photo-controls .hero-dot').forEach((dot) => {
    dot.classList.toggle('is-active', Number(dot.dataset.heroIdx) === clamped);
  });
}

function goToHeroSlide(idx) {
  const track = $('#hero-track');
  const count = state.heroPhotos.length;
  if (!track || !count) return;
  const target = ((idx % count) + count) % count;
  const width = track.clientWidth || 1;
  track.scrollTo({ left: target * width, behavior: 'smooth' });
  syncHeroGalleryOverlay(target);
}

/* ==========================================================================
   Level 1: Route Tabs + Geographic / Topology Multi-Route Map + Briefing
   ========================================================================== */

function renderRouteSection() {
  renderRouteTabs();
  renderRouteMap();
  renderRouteBrief();
}

function renderRouteTabs() {
  const html = state.manifest.routes
    .map((meta, idx) => {
      const route = state.routesById.get(meta.id);
      const stats = computeRouteStats(route);
      const isActive = meta.id === state.activeRouteId;
      const swatch = getRouteColor(idx);

      return `
        <button
          type="button"
          class="route-tab ${isActive ? 'is-active' : ''}"
          role="tab"
          aria-selected="${isActive}"
          data-route-id="${esc(meta.id)}"
          style="--route-swatch: ${esc(swatch)}"
        >
          <span class="route-swatch" aria-hidden="true"></span>
          <span>${esc(meta.code)} 线 · ${esc(meta.badge || meta.name)}</span>
          <span class="route-tab-meta">${stats.totalKm ? `${stats.totalKm.toLocaleString()} km` : `${stats.dayCount} 天`}</span>
        </button>`;
    })
    .join('');

  $('#route-tabs').innerHTML = html;
}

function projectCoord(lat, lng, mapCfg, W, H) {
  const { west, east, north, south } = mapCfg.bounds;
  const x = ((lng - west) / (east - west)) * W;
  if (mapCfg.projection === 'mercator') {
    const merc = (deg) => Math.log(Math.tan(Math.PI / 4 + (deg * Math.PI) / 360));
    const y = ((merc(north) - merc(lat)) / (merc(north) - merc(south))) * H;
    return { x, y };
  }
  const y = ((north - lat) / (north - south)) * H;
  return { x, y };
}

function computeLabelPlacements(pinEntries, W, H) {
  // Initial candidate offsets around pin (dx, dy, anchor)
  const candidates = [
    { dx: 12, dy: 4, anchor: 'start' },
    { dx: -12, dy: 4, anchor: 'end' },
    { dx: 0, dy: -14, anchor: 'middle' },
    { dx: 0, dy: 21, anchor: 'middle' },
    { dx: 12, dy: -11, anchor: 'start' },
    { dx: -12, dy: -11, anchor: 'end' },
    { dx: 12, dy: 16, anchor: 'start' },
    { dx: -12, dy: 16, anchor: 'end' },
  ];

  const placedBoxes = [];
  const placements = new Map();

  // Place active pins first so they claim best label spots
  const sorted = [...pinEntries].sort((a, b) => Number(b.isActive) - Number(a.isActive));

  for (const pin of sorted) {
    const textW = Math.max(36, pin.shortLabel.length * 12.5);
    const textH = 15;
    let best = null;
    let bestScore = Infinity;

    for (let i = 0; i < candidates.length; i += 1) {
      const c = candidates[i];
      const lx = pin.x + c.dx;
      const ly = pin.y + c.dy;

      let x1 = lx;
      if (c.anchor === 'end') x1 = lx - textW;
      else if (c.anchor === 'middle') x1 = lx - textW / 2;
      const x2 = x1 + textW;
      const y1 = ly - textH + 2;
      const y2 = ly + 3;

      let penalty = i * 4;
      // Keep inside canvas
      if (x1 < 8) penalty += (8 - x1) * 20;
      if (x2 > W - 8) penalty += (x2 - (W - 8)) * 20;
      if (y1 < 12) penalty += (12 - y1) * 20;
      if (y2 > H - 8) penalty += (y2 - (H - 8)) * 20;

      // Penalize overlapping other pin circles
      for (const other of sorted) {
        if (other.id === pin.id) continue;
        if (other.x >= x1 - 8 && other.x <= x2 + 8 && other.y >= y1 - 8 && other.y <= y2 + 8) {
          penalty += 350;
        }
      }

      // Penalize overlapping already-placed labels
      for (const box of placedBoxes) {
        const overlapX = Math.max(0, Math.min(x2 + 4, box.x2) - Math.max(x1 - 4, box.x1));
        const overlapY = Math.max(0, Math.min(y2 + 3, box.y2) - Math.max(y1 - 3, box.y1));
        if (overlapX > 0 && overlapY > 0) {
          penalty += 500 + overlapX * overlapY;
        }
      }

      if (penalty < bestScore) {
        bestScore = penalty;
        best = { lx, ly, anchor: c.anchor, box: { x1, y1, x2, y2 } };
      }
    }

    placedBoxes.push(best.box);
    placements.set(pin.id, best);
  }

  return placements;
}

function renderRouteMap() {
  const routesMeta = state.manifest.routes || [];
  const routeGraphs = routesMeta.map((meta, idx) => ({
    meta,
    idx,
    color: getRouteColor(idx),
    isActive: meta.id === state.activeRouteId,
    graph: buildRouteGraph(state.routesById.get(meta.id)),
  }));

  // Collect all unique cluster IDs across all routes
  const allClusterIds = [];
  const seen = new Set();
  for (const rg of routeGraphs) {
    for (const cid of rg.graph.orderedNodes) {
      if (!seen.has(cid)) {
        seen.add(cid);
        allClusterIds.push(cid);
      }
    }
  }

  const withCoords = allClusterIds.filter((cid) => {
    const p = state.places[cid];
    return p && typeof p.lat === 'number' && typeof p.lng === 'number';
  });
  const useGeo = allClusterIds.length > 0 && withCoords.length === allClusterIds.length;

  let W = 720;
  let H = 660;
  let hasBasemap = false;
  let basemapSrc = null;
  const coords = new Map();

  if (useGeo) {
    const cfg = state.manifest.map;
    if (cfg?.basemap && cfg?.bounds) {
      hasBasemap = true;
      basemapSrc = `./${cfg.basemap.replace(/^\.\//, '')}`;
      if (Array.isArray(cfg.viewbox) && cfg.viewbox.length === 2) {
        [W, H] = cfg.viewbox;
      }
      for (const cid of allClusterIds) {
        const p = state.places[cid];
        coords.set(cid, projectCoord(p.lat, p.lng, cfg, W, H));
      }
    } else {
      // Auto-projected geographic canvas without static basemap image
      W = 720;
      H = 480;
      const lats = allClusterIds.map((id) => state.places[id].lat);
      const lngs = allClusterIds.map((id) => state.places[id].lng);
      const padLat = Math.max(0.4, (Math.max(...lats) - Math.min(...lats)) * 0.14);
      const padLng = Math.max(0.4, (Math.max(...lngs) - Math.min(...lngs)) * 0.14);
      const autoCfg = {
        projection: 'equirectangular',
        bounds: {
          north: Math.max(...lats) + padLat,
          south: Math.min(...lats) - padLat,
          west: Math.min(...lngs) - padLng,
          east: Math.max(...lngs) + padLng,
        },
      };
      for (const cid of allClusterIds) {
        const p = state.places[cid];
        coords.set(cid, projectCoord(p.lat, p.lng, autoCfg, W, H));
      }
    }
  } else {
    // Graceful fallback: logical serpentine topology layout when lat/lng are missing
    W = 720;
    const cols = 4;
    const rows = Math.max(1, Math.ceil(allClusterIds.length / cols));
    H = Math.max(280, rows * 115 + 60);
    allClusterIds.forEach((cid, i) => {
      const row = Math.floor(i / cols);
      const colInRow = i % cols;
      const col = row % 2 === 0 ? colInRow : cols - 1 - colInRow;
      const x = 90 + col * ((W - 180) / Math.max(1, cols - 1));
      const y = 70 + row * 115;
      coords.set(cid, { x, y });
    });
  }

  // Draw inactive routes first, active route on top
  const orderedRoutes = [
    ...routeGraphs.filter((rg) => !rg.isActive),
    ...routeGraphs.filter((rg) => rg.isActive),
  ];

  const routePathsHtml = orderedRoutes
    .map((rg) => {
      const segLines = rg.graph.segments
        .map((seg) => {
          const p1 = coords.get(seg.from);
          const p2 = coords.get(seg.to);
          if (!p1 || !p2) return '';

          // Subtle curve offset so overlapping A/B segments remain distinguishable
          const mx = (p1.x + p2.x) / 2;
          const my = (p1.y + p2.y) / 2;
          const dx = p2.x - p1.x;
          const dy = p2.y - p1.y;
          const len = Math.hypot(dx, dy) || 1;
          const curveBias = rg.isActive ? 0.06 : -0.08;
          const cx = mx - (dy / len) * Math.min(22, len * curveBias);
          const cy = my + (dx / len) * Math.min(22, len * curveBias);
          const d = `M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;

          const isHighRisk = seg.risk === 'high_winter';
          if (rg.isActive) {
            return `
              <path d="${d}" fill="none" stroke="rgba(255,253,249,0.88)" stroke-width="8" stroke-linecap="round"/>
              <path d="${d}" fill="none" stroke="${esc(rg.color)}" stroke-width="4.4" stroke-linecap="round"/>
              ${
                isHighRisk
                  ? `<path d="${d}" fill="none" stroke="#fff" stroke-width="2" stroke-dasharray="4 6" stroke-linecap="round"/>
                     <path d="${d}" fill="none" stroke="#a62e2a" stroke-width="4.4" stroke-dasharray="6 6" stroke-linecap="round" opacity="0.9"/>`
                  : ''
              }`;
          }
          return `
            <path d="${d}" fill="none" stroke="transparent" stroke-width="14" stroke-linecap="round"/>
            <path d="${d}" fill="none" stroke="${esc(rg.color)}" stroke-width="3.2" stroke-dasharray="7 5" stroke-linecap="round"/>`;
        })
        .join('');

      return `
        <g
          class="map-route-group ${rg.isActive ? 'is-active' : 'is-inactive'}"
          data-map-route="${esc(rg.meta.id)}"
          role="button"
          tabindex="0"
          aria-label="切换至 ${esc(rg.meta.name)}"
        >
          <title>${esc(rg.meta.name)}</title>
          ${segLines}
        </g>`;
    })
    .join('');

  // Determine which nodes belong to active route
  const activeRouteGraph = routeGraphs.find((rg) => rg.isActive);
  const activeNodeSet = new Set(activeRouteGraph?.graph.orderedNodes || []);
  const activeColor = activeRouteGraph?.color || ROUTE_FALLBACK_COLORS[0];

  const pinEntries = allClusterIds.map((cid) => {
    const place = state.places[cid];
    const pt = coords.get(cid);
    const shortLabel = (place?.name_zh || cid).split('（')[0];
    return {
      id: cid,
      x: pt.x,
      y: pt.y,
      isActive: activeNodeSet.has(cid),
      name: place?.name_zh || cid,
      shortLabel,
    };
  });

  const labelMap = computeLabelPlacements(pinEntries, W, H);

  // Render inactive pins below active pins
  const orderedPins = [
    ...pinEntries.filter((p) => !p.isActive),
    ...pinEntries.filter((p) => p.isActive),
  ];

  const pinsHtml = orderedPins
    .map((pin) => {
      const lbl = labelMap.get(pin.id);
      const r = pin.isActive ? 6.5 : 4.8;
      const fill = pin.isActive ? activeColor : '#5e5a53';
      return `
        <g
          class="map-pin ${pin.isActive ? 'is-active' : 'is-inactive'}"
          data-open-cluster="${esc(pin.id)}"
          role="button"
          tabindex="0"
          aria-label="查看 ${esc(pin.name)} 片区资料"
        >
          <title>${esc(pin.name)}（点击查看详情）</title>
          <circle cx="${pin.x.toFixed(1)}" cy="${pin.y.toFixed(1)}" r="${r + 2.6}" fill="#fffdf9" fill-opacity="0.92"/>
          <circle cx="${pin.x.toFixed(1)}" cy="${pin.y.toFixed(1)}" r="${r}" fill="${esc(fill)}"/>
          <text
            class="map-pin-label"
            x="${lbl.lx.toFixed(1)}"
            y="${lbl.ly.toFixed(1)}"
            text-anchor="${lbl.anchor}"
          >${esc(pin.shortLabel)}</text>
        </g>`;
    })
    .join('');

  const svgClass = hasBasemap ? 'route-svg route-svg--overlay' : 'route-svg';
  const stageHtml = `
    ${hasBasemap ? `<img class="route-basemap" src="${esc(basemapSrc)}" alt="地理底图">` : ''}
    <svg class="${svgClass}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="group" aria-label="行程路线脉络图">
      ${!hasBasemap ? `<rect width="${W}" height="${H}" fill="var(--bg)"/>` : ''}
      ${routePathsHtml}
      ${pinsHtml}
    </svg>`;

  $('#route-map-stage').innerHTML = stageHtml;

  // Render Legend
  const routeLegendItems = routeGraphs
    .map(
      (rg) => `
      <button
        type="button"
        class="legend-item ${rg.isActive ? '' : 'is-dimmed'}"
        data-route-id="${esc(rg.meta.id)}"
        style="--route-swatch: ${esc(rg.color)}"
      >
        <span class="legend-line ${rg.isActive ? '' : 'legend-line--dashed'}"></span>
        <span>${esc(rg.meta.code)} 线${rg.isActive ? '（当前）' : '（备选）'}</span>
      </button>`
    )
    .join('');

  $('#route-map-legend').innerHTML = `
    <div class="legend-items">
      ${routeLegendItems}
      <span class="legend-item" style="cursor:default;">
        <span class="legend-line legend-line--risk"></span>
        <span>冬季高风险山路</span>
      </span>
    </div>
    <span>${useGeo ? '地理坐标投影 · 点击节点看详情' : '逻辑拓扑视图'}</span>`;
}

function renderRouteBrief() {
  const idx = state.manifest.routes.findIndex((r) => r.id === state.activeRouteId);
  const meta = state.manifest.routes[idx];
  const route = state.routesById.get(state.activeRouteId);
  if (!meta || !route) return;

  const stats = computeRouteStats(route);
  const swatch = getRouteColor(Math.max(0, idx));
  const roleClass =
    meta.role === 'primary'
      ? 'badge--primary'
      : meta.role === 'fallback'
        ? 'badge--fallback'
        : 'badge--variant';
  const statusLabel = route.status === 'ready' ? '已细化' : '持续细化中';
  const statusClass = route.status === 'ready' ? 'badge--ready' : 'badge--outline';

  const stopsHtml = stats.stopSequence
    .map((cid, i) => {
      const name = (state.places[cid]?.name_zh || cid).split('（')[0];
      const arrow = i < stats.stopSequence.length - 1 ? '<span class="stop-arrow" aria-hidden="true">→</span>' : '';
      return `<button type="button" class="stop-pill" data-open-cluster="${esc(cid)}">${esc(name)}</button>${arrow}`;
    })
    .join('');

  const briefEl = $('#route-brief');
  briefEl.style.setProperty('--route-swatch', swatch);
  briefEl.innerHTML = `
    <div class="route-brief-top">
      <div class="route-badges">
        <span class="badge ${roleClass}">${esc(meta.badge || meta.code)}</span>
        <span class="badge ${statusClass}">${statusLabel}</span>
      </div>
      <span class="badge badge--neutral">${stats.dayCount} 天 / ${stats.nights} 晚</span>
    </div>

    <h3 class="route-name">${esc(meta.name)}</h3>
    <p class="route-summary">${esc(meta.summary || '')}</p>

    ${meta.trigger_condition ? `<p class="route-trigger"><strong>适用 / 触发条件：</strong>${esc(meta.trigger_condition)}</p>` : ''}

    <div class="route-brief-metrics">
      <div class="stat-tile">
        <span class="stat-label">已核验跨城里程</span>
        <span class="stat-value">${stats.totalKm ? `${stats.totalKm.toLocaleString()} km` : '待补齐'}</span>
        <span class="stat-sub">${stats.totalMin ? `净移动 ${fmtDuration(stats.totalMin)}` : '—'}</span>
      </div>
      <div class="stat-tile">
        <span class="stat-label">单日最长驾车</span>
        <span class="stat-value">${stats.maxDayMin ? fmtDuration(stats.maxDayMin) : '—'}</span>
        <span class="stat-sub">${stats.maxDayNum ? `D${String(stats.maxDayNum).padStart(2, '0')}` : '—'}</span>
      </div>
      <div class="stat-tile">
        <span class="stat-label">冬季高风险路段</span>
        <span class="stat-value">${stats.highRiskLegs} 段</span>
        <span class="stat-sub">${stats.highRiskLegs ? '需查山路封雪通告' : '避开高危山口'}</span>
      </div>
      <div class="stat-tile">
        <span class="stat-label">覆盖城市 / 斋月</span>
        <span class="stat-value">${stats.clusterIds.length} 处</span>
        <span class="stat-sub">斋月含 ${stats.ramadanDays} 天</span>
      </div>
    </div>

    <div class="route-stops-box">
      <p class="route-stops-label">途经顺序（点击查看片区资料）</p>
      <div class="route-stops-chain">${stopsHtml}</div>
    </div>
  `;
}

/* ==========================================================================
   Level 2 & Level 3: Day-by-Day Itinerary Rendering
   ========================================================================== */

function renderItinerary() {
  const routeMeta = state.manifest.routes.find((r) => r.id === state.activeRouteId);
  const route = state.routesById.get(state.activeRouteId);
  const days = route?.days || [];
  const todayIso = getTodayInTimezone(state.manifest.trip.timezone);

  $('#itinerary-route-label').textContent = routeMeta?.name || route?.name || '';

  $$('[data-view]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.view === state.viewMode);
  });
  $$('#category-filters [data-cat]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.cat === state.categoryFilter);
  });
  $('#toggle-must').checked = state.mustOnly;

  const railHtml = days
    .map((day) => {
      const ds = computeDayStats(day);
      const isToday = day.date === todayIso;
      const isActive = state.activeDayNum === day.day;
      const dCode = `D${String(day.day).padStart(2, '0')}`;
      return `
        <a
          href="#day-${day.day}"
          class="day-chip ${isActive ? 'is-active' : ''} ${isToday ? 'is-today' : ''}"
          data-day-jump="${day.day}"
          title="${esc(day.title)}"
        >
          <span class="day-chip-top">
            <span>${dCode}</span>
            <span class="day-chip-dots">
              ${ds.hasHighRisk ? '<span class="dot-risk" title="含冬季高风险路段"></span>' : ''}
              ${day.ramadan ? '<span class="dot-ramadan" title="斋月期间">☪</span>' : ''}
            </span>
          </span>
          <span class="day-chip-date">${esc(fmtShortDate(day.date))} ${esc(day.weekday || '')}</span>
        </a>`;
    })
    .join('');
  $('#day-rail').innerHTML = railHtml;

  const todayDay = days.find((d) => d.date === todayIso);
  const btnToday = $('#btn-today');
  if (todayDay) {
    btnToday.hidden = false;
    btnToday.textContent = `今日 · D${String(todayDay.day).padStart(2, '0')}`;
    btnToday.dataset.dayNum = String(todayDay.day);
  } else {
    btnToday.hidden = true;
  }

  let prevRamadan = false;
  const daysHtml = days
    .map((day) => {
      const isRamadanStart = Boolean(day.ramadan) && !prevRamadan;
      prevRamadan = Boolean(day.ramadan);
      return renderDayCard(day, isRamadanStart, day.date === todayIso);
    })
    .join('');

  $('#days-container').innerHTML = daysHtml;
}

function renderDayCard(day, isRamadanStart, isToday) {
  const ds = computeDayStats(day);
  const lodgings = extractDayLodgings(day);
  const dCode = `D${String(day.day).padStart(2, '0')}`;

  const pills = [];
  if (isToday) {
    pills.push(`<span class="day-pill day-pill--risk">📍 今日行程</span>`);
  }
  if (ds.km > 0) {
    pills.push(
      `<span class="day-pill">🚗 ${Math.round(ds.km)} km · ${esc(fmtDuration(ds.durationMin))}</span>`
    );
  }
  if (ds.hasHighRisk) {
    pills.push(`<span class="day-pill day-pill--risk">⚠️ 含冬季高风险山路</span>`);
  }
  if (day.ramadan) {
    pills.push(
      `<span class="day-pill day-pill--ramadan">☪ ${isRamadanStart ? '斋月预计首日' : '斋月期间'}</span>`
    );
  }
  if (lodgings.length) {
    pills.push(`<span class="day-pill day-pill--lodging">🛏️ ${esc(lodgings.join(' / '))}</span>`);
  }

  const blocksHtml = (day.blocks || [])
    .map((blk, idx) => {
      if (blk.type === 'leg') return renderLegBlock(blk);
      if (blk.type === 'cluster') return renderClusterBlock(day.day, idx, blk);
      return '';
    })
    .join('');

  return `
    <article
      id="day-${day.day}"
      class="day-card ${isRamadanStart ? 'is-ramadan-start' : ''}"
      data-day="${day.day}"
      data-ramadan="${Boolean(day.ramadan)}"
    >
      <header class="day-header">
        <div>
          <div class="day-id-group">
            <span class="day-num">${dCode}</span>
            <span class="day-date">${esc(day.date)} · ${esc(day.weekday || '')}</span>
          </div>
          <h3 class="day-title">${esc(day.title)}</h3>
        </div>
        <div class="day-summary-pills">${pills.join('')}</div>
      </header>
      <div class="day-body">${blocksHtml}</div>
    </article>`;
}

function renderLegBlock(blk) {
  const leg = state.legs[blk.leg_ref];
  if (!leg) {
    return `<div class="leg-block"><p class="leg-notes">路段数据缺失：${esc(blk.leg_ref)}</p></div>`;
  }

  const fromName = state.places[leg.from]?.name_zh || leg.from;
  const toName = state.places[leg.to]?.name_zh || leg.to;
  const viaNames = (leg.via || []).map((id) => state.places[id]?.name_zh || id);
  const modeInfo = MODE_META[leg.mode] || { label: leg.mode, icon: '🧭' };
  const riskInfo = RISK_META[leg.road_risk] || { label: leg.road_risk || '' };
  const mapsUrl = buildLegMapsUrl(leg);

  // Item 5: place buffer directly after net duration in the same duration metric pill
  const bufferHtml = blk.buffer_min
    ? ` <span class="leg-buffer-inline">(+${esc(blk.buffer_min)}m 缓冲)</span>`
    : '';

  return `
    <div class="leg-block" data-risk="${esc(leg.road_risk || 'low')}" data-mode="${esc(leg.mode || 'drive')}">
      <div class="leg-top">
        <div class="leg-route-line">
          <span>${modeInfo.icon} ${esc(modeInfo.label)}</span>
          <span>${esc(fromName)}${viaNames.length ? ` → 经 ${esc(viaNames.join('、'))}` : ''} → ${esc(toName)}</span>
        </div>
        <div class="leg-metrics-row">
          <span class="leg-stat">${esc(leg.distance_km)} km · 净 ${esc(fmtDuration(leg.duration_min))}${bufferHtml}</span>
          ${blk.time_window ? `<span class="time-chip">🕒 ${esc(blk.time_window)}</span>` : ''}
          <span class="risk-badge risk-badge--${esc(leg.road_risk || 'low')}">${esc(riskInfo.label)}</span>
          ${mapsUrl ? `<a class="maps-btn" href="${esc(mapsUrl)}" target="_blank" rel="noopener">地图导航 ↗</a>` : ''}
        </div>
      </div>
      ${leg.road_note ? `<p class="leg-notes">${esc(leg.road_note)}</p>` : ''}
      ${blk.note ? `<p class="leg-notes"><strong>行程备注：</strong>${esc(blk.note)}</p>` : ''}
    </div>`;
}

function renderClusterBlock(dayNum, blockIdx, blk) {
  const cluster = state.places[blk.cluster_ref];
  if (!cluster) {
    return `<div class="cluster-block"><div class="cluster-head">未知节点：${esc(blk.cluster_ref)}</div></div>`;
  }

  const activities = blk.activities || [];
  const hasActivities = activities.length > 0;
  const key = `${state.activeRouteId}:${dayNum}:${blockIdx}`;

  let isExpanded;
  if (state.viewMode === 'detail') {
    isExpanded = !state.collapsedBlocks.has(key);
  } else {
    isExpanded = state.expandedInOverview.has(key);
  }

  const counts = { sight: 0, dining: 0, lodging: 0, hub: 0 };
  for (const act of activities) {
    const cat = state.places[act.place_ref]?.category;
    if (cat && cat in counts) counts[cat] += 1;
  }

  const countBadges = Object.entries(counts)
    .filter(([, n]) => n > 0)
    .map(
      ([cat, n]) =>
        `<span class="cat-badge cat-badge--${cat}">${CATEGORY_META[cat].label} ${n}</span>`
    )
    .join('');

  const thumbHtml = cluster.photo
    ? `<img class="cluster-thumb" src="./${esc(cluster.photo)}" alt="${esc(cluster.name_zh)}" loading="lazy" decoding="async" data-open-cluster="${esc(blk.cluster_ref)}">`
    : `<div class="cluster-thumb cluster-thumb--placeholder" data-open-cluster="${esc(blk.cluster_ref)}">${esc(cluster.name_zh.slice(0, 1))}</div>`;

  const filteredActivities = activities.filter((act) => {
    const poi = state.places[act.place_ref];
    if (!poi) return false;
    if (state.categoryFilter !== 'all' && poi.category !== state.categoryFilter) return false;
    if (state.mustOnly && act.priority !== 'must') return false;
    return true;
  });

  let bodyHtml = '';
  if (!hasActivities) {
    if (isExpanded) {
      const highlights = (cluster.highlights || [])
        .map((h) => `<li>${esc(h)}</li>`)
        .join('');
      bodyHtml = `
        <div class="cluster-outline-box">
          <div class="poi-badges">
            <span class="badge badge--outline">概览节点 · 具体活动待细化</span>
            ${cluster.photo_score ? `<span class="badge badge--neutral">📷 摄影指数 ${'★'.repeat(cluster.photo_score)}</span>` : ''}
          </div>
          ${highlights ? `<ul class="outline-highlights">${highlights}</ul>` : ''}
          <div class="outline-notes">
            ${cluster.seasonal_notes?.winter ? `<span>❄️ ${esc(cluster.seasonal_notes.winter)}</span>` : ''}
            ${cluster.parking_tip ? `<span>🅿️ ${esc(cluster.parking_tip)}</span>` : ''}
          </div>
        </div>`;
    }
  } else {
    const itemsHtml = filteredActivities.length
      ? filteredActivities
          .map((act, idx) => renderActivityCard(dayNum, blockIdx, idx, act))
          .join('')
      : `<p class="empty-filter-msg">当前筛选条件下无匹配活动（本节点共有 ${activities.length} 项活动）。</p>`;

    bodyHtml = `
      <div class="activities-wrap" ${isExpanded ? '' : 'hidden'}>
        ${itemsHtml}
      </div>`;
  }

  return `
    <div class="cluster-block" data-region="${esc(cluster.region || '')}">
      <div class="cluster-head">
        <div class="cluster-head-left">
          ${thumbHtml}
          <div class="cluster-title-wrap">
            <div class="cluster-title-row">
              <h4 class="cluster-name">${esc(cluster.name_zh)}</h4>
              <span class="cluster-en">${esc(cluster.name_en || '')}</span>
              <span class="region-tag" data-region="${esc(cluster.region || '')}">${esc(getRegionLabel(cluster.region))}</span>
            </div>
            <p class="cluster-summary">${esc(cluster.summary || '')}</p>
          </div>
        </div>

        <div class="cluster-head-actions">
          ${countBadges ? `<div class="cat-counts">${countBadges}</div>` : ''}
          <button type="button" class="mini-btn" data-open-cluster="${esc(blk.cluster_ref)}">片区资料</button>
          ${
            hasActivities
              ? `<button type="button" class="mini-btn" data-toggle-block="${esc(key)}" aria-expanded="${isExpanded}">
                  ${isExpanded ? '收起明细 ▴' : `展开 ${activities.length} 项 ▾`}
                </button>`
              : ''
          }
        </div>
      </div>
      ${bodyHtml}
    </div>`;
}

function renderSightProgressBadge(placeId) {
  const { done, total } = getSightProgress(placeId);
  if (!total) return '';
  const cls = done > 0 ? 'badge badge--checked' : 'badge badge--neutral';
  return `<span class="${cls}" data-sight-progress="${esc(placeId)}">✓ ${done}/${total} 看点</span>`;
}

function renderActivityCard(dayNum, blockIdx, actIdx, act) {
  const poi = state.places[act.place_ref];
  if (!poi) return '';

  const isSight = poi.category === 'sight';
  const catInfo = CATEGORY_META[poi.category] || { label: poi.category, icon: '📍' };
  const prioInfo = PRIORITY_META[act.priority] || { label: act.priority || '' };
  const mapsUrl = buildPlaceMapsUrl(poi);
  const priceText = fmtLocalPrice(poi.ticket_mad);

  const transitHtml = act.transit_from_prev
    ? `<div class="transit-bridge"><span>↳ 衔接：${esc(act.transit_from_prev)}</span></div>`
    : '';

  const facts = [];
  if (poi.opening_hours) facts.push(`<span>🕒 开放：${esc(poi.opening_hours)}</span>`);
  if (priceText) facts.push(`<span>🎫 票价：${esc(priceText)}</span>`);
  if (poi.booking_required) facts.push(`<span class="poi-fact-booking">📌 建议/必须提前预约</span>`);
  if (poi.tips) facts.push(`<span>💡 ${esc(poi.tips)}</span>`);

  // Item 6: sight POI name triggers Sight Detail Drawer; official_url only inside Sight Detail Drawer
  const nameHtml = isSight
    ? `<button
        type="button"
        class="poi-name-btn"
        data-open-sight="${esc(act.place_ref)}"
        data-act-ctx="${esc(`${dayNum}:${blockIdx}:${actIdx}`)}"
        title="查看导览介绍、现场必看清单与官网"
      >
        <span>${esc(poi.name_zh)}</span>
        <span class="poi-name-cue" aria-hidden="true">导览 ›</span>
      </button>`
    : `<h5 class="poi-name">${esc(poi.name_zh)}</h5>`;

  const officialBtnHtml =
    !isSight && poi.official_url
      ? `<a class="mini-btn" href="${esc(poi.official_url)}" target="_blank" rel="noopener">官网 ↗</a>`
      : '';

  return `
    ${transitHtml}
    <div class="poi-card" data-category="${esc(poi.category)}" data-priority="${esc(act.priority || '')}">
      <div class="poi-top">
        <div class="poi-title-area">
          <div class="poi-badges">
            <span class="cat-badge cat-badge--${esc(poi.category)}">${catInfo.icon} ${esc(catInfo.label)}</span>
            ${act.priority ? `<span class="priority-badge priority-badge--${esc(act.priority)}">${esc(prioInfo.label)}</span>` : ''}
            ${act.time_window ? `<span class="time-chip">${esc(act.time_window)}</span>` : ''}
            ${act.duration_min ? `<span class="badge badge--neutral">约 ${esc(fmtDuration(act.duration_min))}</span>` : ''}
            ${isSight ? renderSightProgressBadge(act.place_ref) : ''}
          </div>
          <div class="poi-name-row">
            ${nameHtml}
            ${act.action ? `<span class="poi-action">· ${esc(act.action)}</span>` : ''}
            ${poi.name_en ? `<span class="poi-en">${esc(poi.name_en)}</span>` : ''}
          </div>
        </div>
        <div class="poi-links">
          ${officialBtnHtml}
          ${mapsUrl ? `<a class="maps-btn" href="${esc(mapsUrl)}" target="_blank" rel="noopener">定位 ↗</a>` : ''}
        </div>
      </div>

      ${poi.summary ? `<p class="poi-summary">${esc(poi.summary)}</p>` : ''}
      ${act.note ? `<p class="poi-note"><strong>实操备注：</strong>${esc(act.note)}</p>` : ''}
      ${facts.length ? `<div class="poi-facts">${facts.join('')}</div>` : ''}
    </div>`;
}

/* ==========================================================================
   Places Atlas & On-the-road Reference Guide
   ========================================================================== */

function renderAtlas() {
  const route = state.routesById.get(state.activeRouteId);
  const routeClusterIds = new Set(computeRouteStats(route).clusterIds);

  const allClusters = Object.entries(state.places)
    .filter(([, p]) => p.kind === 'cluster')
    .map(([id, place]) => ({ id, place }));

  const scoped =
    state.atlasScope === 'route'
      ? allClusters.filter(({ id }) => routeClusterIds.has(id))
      : allClusters;

  const regions = Array.from(new Set(scoped.map(({ place }) => place.region).filter(Boolean)));
  if (state.atlasRegion !== 'all' && !regions.includes(state.atlasRegion)) {
    state.atlasRegion = 'all';
  }

  $$('[data-atlas-scope]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.atlasScope === state.atlasScope);
  });

  $('#atlas-region-filters').innerHTML = [
    `<button type="button" class="pill-btn ${state.atlasRegion === 'all' ? 'is-active' : ''}" data-atlas-region="all">全部板块 (${scoped.length})</button>`,
    ...regions.map((r) => {
      const count = scoped.filter(({ place }) => place.region === r).length;
      return `<button type="button" class="pill-btn ${state.atlasRegion === r ? 'is-active' : ''}" data-atlas-region="${esc(r)}">${esc(getRegionLabel(r))} (${count})</button>`;
    }),
  ].join('');

  const visible =
    state.atlasRegion === 'all'
      ? scoped
      : scoped.filter(({ place }) => place.region === state.atlasRegion);

  $('#atlas-grid').innerHTML = visible
    .map(({ id, place }) => {
      const poiCount = Object.values(state.places).filter(
        (p) => p.kind === 'poi' && p.parent_cluster === id
      ).length;
      return `
        <button type="button" class="atlas-card" data-open-cluster="${esc(id)}" data-region="${esc(place.region || '')}">
          <div class="atlas-img-wrap">
            ${
              place.photo
                ? `<img src="./${esc(place.photo)}" alt="${esc(place.name_zh)}" loading="lazy" decoding="async">`
                : `<div class="cluster-thumb--placeholder" style="width:100%;height:100%;font-size:28px;">${esc(place.name_zh.slice(0, 1))}</div>`
            }
            ${place.photo_score ? `<span class="atlas-score">📷 ${'★'.repeat(place.photo_score)}</span>` : ''}
          </div>
          <div class="atlas-card-body">
            <div class="atlas-card-top">
              <span class="region-tag" data-region="${esc(place.region || '')}">${esc(getRegionLabel(place.region))}</span>
              ${poiCount ? `<span class="badge badge--neutral">${poiCount} 个已收录点</span>` : ''}
            </div>
            <h3 class="atlas-name">${esc(place.name_zh)}</h3>
            <span class="atlas-en">${esc(place.name_en || '')}</span>
            <p class="atlas-summary">${esc(place.summary || '')}</p>
          </div>
        </button>`;
    })
    .join('');
}

function renderGuide() {
  const g = state.guide;
  if (!g) return;

  $('#guide-updated').textContent = g.updated_at ? `数据更新：${g.updated_at}` : '';

  const cards = [];

  if (g.emergency_numbers && Object.keys(g.emergency_numbers).length) {
    const items = Object.entries(g.emergency_numbers)
      .map(([k, num]) => {
        const label = EMERGENCY_LABELS[k] || k;
        const telHref = `tel:${String(num).replace(/\s+/g, '')}`;
        return `
          <a class="sos-btn" href="${esc(telHref)}">
            <span class="sos-label">${esc(label)}</span>
            <span class="sos-num">${esc(num)}</span>
          </a>`;
      })
      .join('');
    cards.push(`
      <article class="guide-card">
        <h3 class="guide-card-title">🆘 应急直拨电话</h3>
        <div class="sos-grid">${items}</div>
      </article>`);
  }

  if (Array.isArray(g.key_bookings) && g.key_bookings.length) {
    const items = g.key_bookings
      .map(
        (b) => `
        <div class="booking-item">
          <div class="gate-head">
            <span>${esc(b.name)}</span>
            ${b.est_ticket_mad != null ? `<span class="badge badge--neutral">${esc(fmtLocalPrice(b.est_ticket_mad))}</span>` : ''}
          </div>
          <span>${esc(b.rule || '')}</span>
          ${b.url ? `<a href="${esc(b.url)}" target="_blank" rel="noopener">前往官方预约 / 购票 ↗</a>` : ''}
        </div>`
      )
      .join('');
    cards.push(`
      <article class="guide-card">
        <h3 class="guide-card-title">🎫 核心场馆预约规则</h3>
        <div class="booking-list">${items}</div>
      </article>`);
  }

  if (Array.isArray(g.winter_fallback_gates) && g.winter_fallback_gates.length) {
    const items = g.winter_fallback_gates
      .map(
        (gate) => `
        <div class="gate-item">
          <div class="gate-head">
            <span>📅 ${esc(gate.gate_date)} · ${esc(gate.location)}</span>
          </div>
          <div><strong>核查项：</strong>${esc(gate.check)}</div>
          <div><strong>若受阻：</strong>${esc(gate.action_if_blocked)}</div>
        </div>`
      )
      .join('');
    cards.push(`
      <article class="guide-card guide-card--wide">
        <h3 class="guide-card-title">🏔️ 冬季天气与撤退决策闸口</h3>
        <div class="gates-list">${items}</div>
      </article>`);
  }

  if (g.rental_car) {
    const checkedMap = loadChecklistState();
    const listItems = (g.rental_car.checklist || [])
      .map((item, idx) => {
        const checked = Boolean(checkedMap[idx]);
        return `
          <li>
            <label>
              <input type="checkbox" data-checklist-idx="${idx}" ${checked ? 'checked' : ''}>
              <span>${esc(item)}</span>
            </label>
          </li>`;
      })
      .join('');
    cards.push(`
      <article class="guide-card">
        <h3 class="guide-card-title">🚗 租车提还核查清单</h3>
        ${g.rental_car.pickup_hub ? `<p class="section-desc">取还枢纽：${esc(g.rental_car.pickup_hub)}</p>` : ''}
        <ul class="checklist">${listItems}</ul>
      </article>`);
  }

  if (g.official_links && Object.keys(g.official_links).length) {
    const links = Object.entries(g.official_links)
      .map(([k, url]) => {
        const label = OFFICIAL_LINK_LABELS[k] || k;
        return `<a class="ext-link-pill" href="${esc(url)}" target="_blank" rel="noopener">${esc(label)} ↗</a>`;
      })
      .join('');
    cards.push(`
      <article class="guide-card">
        <h3 class="guide-card-title">🔗 官方实时路况与预警入口</h3>
        <div class="links-list">${links}</div>
        ${
          g.exchange_rate
            ? `<p class="section-desc">参考汇率：1 ${esc(g.exchange_rate.base)} ≈ ¥${Number(g.exchange_rate.to_cny).toFixed(4)}（${esc(g.exchange_rate.source || '')}）</p>`
            : ''
        }
      </article>`);
  }

  $('#guide-grid').innerHTML = cards.join('');
}

function renderFooter() {
  const trip = state.manifest.trip;
  $('#footer-meta').textContent = `数据协议 Schema v${state.manifest.schema_version || '2.0.0'} · 更新于 ${trip.updated_at || ''}`;
}

/* ==========================================================================
   Drawers: Cluster Detail & Sight Detail (with Visit Highlights Checkboxes)
   ========================================================================== */

function openClusterDrawer(clusterId) {
  const cluster = state.places[clusterId];
  if (!cluster) return;

  $('#drawer-region').textContent = getRegionLabel(cluster.region);
  $('#drawer-title').textContent = cluster.name_zh;
  $('#drawer-en').textContent = cluster.name_en || '';

  const activeRoute = state.routesById.get(state.activeRouteId);
  const routeDayNums = getClusterDaysInRoute(activeRoute, clusterId);

  const relatedPois = Object.entries(state.places)
    .filter(([, p]) => p.kind === 'poi' && p.parent_cluster === clusterId)
    .map(([id, p]) => ({ id, p }));

  const mapsUrl = buildPlaceMapsUrl(cluster);
  const highlightsHtml = (cluster.highlights || []).map((h) => `<li>${esc(h)}</li>`).join('');

  const dayJumpsHtml = routeDayNums.length
    ? `<div class="drawer-day-jumps">
        ${routeDayNums
          .map(
            (d) =>
              `<button type="button" class="mini-btn" data-drawer-jump-day="${d}">跳至 D${String(d).padStart(2, '0')} 行程 ↓</button>`
          )
          .join('')}
      </div>`
    : '';

  const poisHtml = relatedPois.length
    ? relatedPois
        .map(({ id, p }) => {
          const isSight = p.category === 'sight';
          const catInfo = CATEGORY_META[p.category] || { label: p.category, icon: '📍' };
          const pMap = buildPlaceMapsUrl(p);
          const priceText = fmtLocalPrice(p.ticket_mad);
          const nameEl = isSight
            ? `<button type="button" class="poi-name-btn" data-open-sight="${esc(id)}"><span>${esc(p.name_zh)}</span><span class="poi-name-cue" aria-hidden="true">导览 ›</span></button>`
            : `<strong class="poi-name">${esc(p.name_zh)}</strong>`;
          return `
            <div class="poi-card" data-category="${esc(p.category)}">
              <div class="poi-top">
                <div class="poi-title-area">
                  <div class="poi-badges">
                    <span class="cat-badge cat-badge--${esc(p.category)}">${catInfo.icon} ${esc(catInfo.label)}</span>
                    ${priceText ? `<span class="badge badge--neutral">${esc(priceText)}</span>` : ''}
                    ${p.booking_required ? `<span class="badge badge--fallback">需预约</span>` : ''}
                    ${isSight ? renderSightProgressBadge(id) : ''}
                  </div>
                  <div class="poi-name-row">
                    ${nameEl}
                    ${p.name_en ? `<span class="poi-en">${esc(p.name_en)}</span>` : ''}
                  </div>
                </div>
                ${pMap ? `<a class="maps-btn" href="${esc(pMap)}" target="_blank" rel="noopener">定位 ↗</a>` : ''}
              </div>
              ${p.summary ? `<p class="poi-summary">${esc(p.summary)}</p>` : ''}
              ${p.opening_hours ? `<div class="poi-facts"><span>🕒 ${esc(p.opening_hours)}</span></div>` : ''}
            </div>`;
        })
        .join('')
    : `<p class="section-desc">该片区暂未收录细分单点，可先按上方核心看点现场灵活探索。</p>`;

  $('#drawer-body').innerHTML = `
    ${cluster.photo ? `<img class="drawer-photo" src="./${esc(cluster.photo)}" alt="${esc(cluster.name_zh)}">` : ''}
    <div class="drawer-action-row">
      ${cluster.photo_score ? `<span class="badge badge--neutral">📷 摄影指数 ${'★'.repeat(cluster.photo_score)}</span>` : '<span></span>'}
      ${mapsUrl ? `<a class="maps-btn" href="${esc(mapsUrl)}" target="_blank" rel="noopener">在 Google Maps 中查看 ↗</a>` : ''}
    </div>
    ${dayJumpsHtml}
    ${cluster.summary ? `<p class="poi-summary">${esc(cluster.summary)}</p>` : ''}
    ${highlightsHtml ? `<div class="drawer-block"><h3>核心看点</h3><ul>${highlightsHtml}</ul></div>` : ''}
    <div class="drawer-notes-grid">
      ${cluster.seasonal_notes?.winter ? `<div class="drawer-note-box"><strong>❄️ 冬季特征</strong>${esc(cluster.seasonal_notes.winter)}</div>` : ''}
      ${cluster.seasonal_notes?.ramadan ? `<div class="drawer-note-box"><strong>☪ 斋月提示</strong>${esc(cluster.seasonal_notes.ramadan)}</div>` : ''}
      ${cluster.parking_tip ? `<div class="drawer-note-box"><strong>🅿️ 停车规律</strong>${esc(cluster.parking_tip)}</div>` : ''}
    </div>
    <div class="drawer-block">
      <h3>片区已收录单点（${relatedPois.length}）</h3>
      <div class="drawer-poi-list">${poisHtml}</div>
    </div>
  `;

  const dialog = $('#place-drawer');
  if (!dialog.open) dialog.showModal();
}

function openSightDrawer(placeId, activity = null) {
  const poi = state.places[placeId];
  if (!poi) return;

  state.activeSightContext = { placeId, activity };

  const parentCluster = poi.parent_cluster ? state.places[poi.parent_cluster] : null;
  const catInfo = CATEGORY_META[poi.category] || { label: '游览', icon: '🏛️' };

  $('#sight-drawer-eyebrow').textContent = `${catInfo.icon} ${catInfo.label}${parentCluster ? ` · ${parentCluster.name_zh}` : ''}`;
  $('#sight-drawer-title').textContent = poi.name_zh;
  $('#sight-drawer-en').textContent = poi.name_en || '';

  const mapsUrl = buildPlaceMapsUrl(poi);
  const priceText = fmtLocalPrice(poi.ticket_mad);
  const highlights = Array.isArray(poi.visit_highlights) ? poi.visit_highlights : [];
  const checks = getSightHighlightChecks(placeId);
  const progress = getSightProgress(placeId);

  const contextHtml =
    activity && (activity.time_window || activity.action || activity.note)
      ? `<div class="sight-context-banner">
          <div>
            ${activity.time_window ? `<strong>🕒 行程时段：${esc(activity.time_window)}</strong>` : ''}
            ${activity.action ? ` · ${esc(activity.action)}` : ''}
          </div>
          ${activity.note ? `<div>${esc(activity.note)}</div>` : ''}
        </div>`
      : '';

  const highlightsHtml = highlights.length
    ? `
      <div class="drawer-block">
        <div class="drawer-block-head">
          <h3>现场必看与拍摄清单</h3>
          <div style="display:flex;align-items:center;gap:8px;">
            <span id="sight-drawer-progress" class="badge ${progress.done > 0 ? 'badge--checked' : 'badge--neutral'}">
              已打卡 ${progress.done} / ${progress.total}
            </span>
            <button
              type="button"
              id="btn-reset-sight-checks"
              class="reset-link-btn"
              data-reset-sight="${esc(placeId)}"
              ${progress.done > 0 ? '' : 'hidden'}
            >重置</button>
          </div>
        </div>
        <ul class="checklist">
          ${highlights
            .map((item, idx) => {
              const checked = Boolean(checks[idx]);
              return `
                <li>
                  <label>
                    <input
                      type="checkbox"
                      data-sight-id="${esc(placeId)}"
                      data-hl-idx="${idx}"
                      ${checked ? 'checked' : ''}
                    >
                    <span>${esc(item)}</span>
                  </label>
                </li>`;
            })
            .join('')}
        </ul>
      </div>`
    : '';

  const descText = poi.description || poi.summary || '';

  $('#sight-drawer-body').innerHTML = `
    ${poi.photo ? `<img class="drawer-photo" src="./${esc(poi.photo)}" alt="${esc(poi.name_zh)}">` : ''}

    <div class="drawer-action-row">
      <div class="poi-badges">
        ${priceText ? `<span class="badge badge--neutral">🎫 ${esc(priceText)}</span>` : ''}
        ${poi.booking_required ? `<span class="badge badge--fallback">📌 需提前预约</span>` : ''}
      </div>
      <div class="poi-links">
        ${poi.official_url ? `<a class="mini-btn" href="${esc(poi.official_url)}" target="_blank" rel="noopener">官网 / 购票 ↗</a>` : ''}
        ${mapsUrl ? `<a class="maps-btn" href="${esc(mapsUrl)}" target="_blank" rel="noopener">Google Maps 定位 ↗</a>` : ''}
      </div>
    </div>

    ${contextHtml}

    ${
      descText
        ? `<div class="drawer-block">
            <h3>导览与背景介绍</h3>
            <p class="sight-description">${esc(descText)}</p>
          </div>`
        : ''
    }

    ${highlightsHtml}

    ${
      poi.opening_hours || poi.tips
        ? `<div class="drawer-notes-grid">
            ${poi.opening_hours ? `<div class="drawer-note-box"><strong>🕒 开放时间</strong>${esc(poi.opening_hours)}</div>` : ''}
            ${poi.tips ? `<div class="drawer-note-box"><strong>💡 实用贴士</strong>${esc(poi.tips)}</div>` : ''}
          </div>`
        : ''
    }
  `;

  // Close place-drawer if it was open beneath, so sight-drawer sits cleanly on top
  const placeDlg = $('#place-drawer');
  if (placeDlg?.open) placeDlg.close();

  const sightDlg = $('#sight-drawer');
  if (!sightDlg.open) sightDlg.showModal();
}

function updateSightProgressBadgesInDom(placeId) {
  const { done, total } = getSightProgress(placeId);
  $$(`[data-sight-progress="${CSS.escape(placeId)}"]`).forEach((badge) => {
    badge.textContent = `✓ ${done}/${total} 看点`;
    badge.className = done > 0 ? 'badge badge--checked' : 'badge badge--neutral';
  });

  const drawerBadge = $('#sight-drawer-progress');
  if (drawerBadge && state.activeSightContext?.placeId === placeId) {
    drawerBadge.textContent = `已打卡 ${done} / ${total}`;
    drawerBadge.className = done > 0 ? 'badge badge--checked' : 'badge badge--neutral';
  }

  const resetBtn = $('#btn-reset-sight-checks');
  if (resetBtn && resetBtn.dataset.resetSight === placeId) {
    resetBtn.hidden = done === 0;
  }
}

/* ==========================================================================
   Currency Converter Modal
   ========================================================================== */

function setupCurrencyModal() {
  const fx = state.guide?.exchange_rate;
  if (!fx || !fx.to_cny) return;

  $('#btn-fx').hidden = false;
  $('#dock-fx').hidden = false;
  $('#fx-base-label').textContent = `${fx.base || '当地货币'}`;
  $('#fx-rate-info').textContent = `1 ${fx.base} ≈ ¥${Number(fx.to_cny).toFixed(4)} · ${fx.source || ''}`;

  const inputBase = $('#fx-input-base');
  const inputCny = $('#fx-input-cny');
  const rate = Number(fx.to_cny);

  const updateFromBase = (val) => {
    const n = Number(val);
    if (!val || Number.isNaN(n)) {
      inputCny.value = '';
      return;
    }
    inputCny.value = (n * rate).toFixed(1);
  };

  const updateFromCny = (val) => {
    const n = Number(val);
    if (!val || Number.isNaN(n)) {
      inputBase.value = '';
      return;
    }
    inputBase.value = (n / rate).toFixed(1);
  };

  inputBase.addEventListener('input', () => updateFromBase(inputBase.value));
  inputCny.addEventListener('input', () => updateFromCny(inputCny.value));

  const presets = [20, 50, 100, 140, 200, 500, 1000];
  $('#fx-presets').innerHTML = presets
    .map((amt) => `<button type="button" class="pill-btn" data-fx-preset="${amt}">${amt} ${esc(fx.base)}</button>`)
    .join('');

  $('#fx-presets').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-fx-preset]');
    if (!btn) return;
    inputBase.value = btn.dataset.fxPreset;
    updateFromBase(inputBase.value);
  });

  const openFx = () => {
    const dialog = $('#fx-dialog');
    if (!dialog.open) dialog.showModal();
    if (!inputBase.value) {
      inputBase.value = '100';
      updateFromBase('100');
    }
  };

  $('#btn-fx').addEventListener('click', openFx);
  $('#dock-fx').addEventListener('click', openFx);
}

/* ==========================================================================
   Navigation & Event Wiring
   ========================================================================== */

function selectRoute(routeId, updateHash = true) {
  if (!state.routesById.has(routeId)) return;
  state.activeRouteId = routeId;
  state.heroPhotoIndex = 0;
  state.activeDayNum = null;
  if (updateHash) syncHash(routeId);
  renderHero();
  renderRouteSection();
  renderItinerary();
  renderAtlas();
}

function scrollToDay(dayNum) {
  const el = document.getElementById(`day-${dayNum}`);
  if (!el) return;
  state.activeDayNum = dayNum;
  syncHash(state.activeRouteId, dayNum);
  $$('.day-chip').forEach((chip) => {
    chip.classList.toggle('is-active', Number(chip.dataset.dayJump) === dayNum);
  });
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function resolveActivityFromCtx(ctxStr) {
  if (!ctxStr) return null;
  const [dayStr, blkStr, actStr] = ctxStr.split(':');
  const route = state.routesById.get(state.activeRouteId);
  const day = (route?.days || []).find((d) => d.day === Number(dayStr));
  const blk = day?.blocks?.[Number(blkStr)];
  return blk?.activities?.[Number(actStr)] || null;
}

function bindEvents() {
  // Hero swipeable track scroll sync (native mobile swipe + trackpad)
  const track = $('#hero-track');
  let scrollRaf = null;
  track.addEventListener(
    'scroll',
    () => {
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = null;
        const width = track.clientWidth || 1;
        const idx = Math.round(track.scrollLeft / width);
        if (idx !== state.heroPhotoIndex) {
          syncHeroGalleryOverlay(idx);
        }
      });
    },
    { passive: true }
  );

  // Clicking a hero slide opens its cluster drawer
  track.addEventListener('click', (e) => {
    const slide = e.target.closest('.hero-slide');
    if (slide?.dataset.clusterId) {
      openClusterDrawer(slide.dataset.clusterId);
    }
  });

  $('#hero-prev').addEventListener('click', () => goToHeroSlide(state.heroPhotoIndex - 1));
  $('#hero-next').addEventListener('click', () => goToHeroSlide(state.heroPhotoIndex + 1));

  $('#hero-photo-controls').addEventListener('click', (e) => {
    const dot = e.target.closest('[data-hero-idx]');
    if (!dot) return;
    goToHeroSlide(Number(dot.dataset.heroIdx));
  });

  $('#hero-photo-caption').addEventListener('click', (e) => {
    const cid = e.currentTarget.dataset.clusterId;
    if (cid) openClusterDrawer(cid);
  });

  // Route Tabs & Legend & SVG Map Route Switching
  $('#route-tabs').addEventListener('click', (e) => {
    const tab = e.target.closest('[data-route-id]');
    if (!tab) return;
    selectRoute(tab.dataset.routeId);
  });

  $('#route-map-legend').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-route-id]');
    if (!btn) return;
    selectRoute(btn.dataset.routeId);
  });

  $('#route-map-stage').addEventListener('click', (e) => {
    const pin = e.target.closest('[data-open-cluster]');
    if (pin) {
      openClusterDrawer(pin.dataset.openCluster);
      return;
    }
    const routeGroup = e.target.closest('[data-map-route]');
    if (routeGroup) {
      selectRoute(routeGroup.dataset.mapRoute);
    }
  });

  $('#route-map-stage').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const pin = e.target.closest('[data-open-cluster]');
    if (pin) {
      e.preventDefault();
      openClusterDrawer(pin.dataset.openCluster);
      return;
    }
    const routeGroup = e.target.closest('[data-map-route]');
    if (routeGroup) {
      e.preventDefault();
      selectRoute(routeGroup.dataset.mapRoute);
    }
  });

  // Day rail jump
  $('#day-rail').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-day-jump]');
    if (!chip) return;
    e.preventDefault();
    scrollToDay(Number(chip.dataset.dayJump));
  });

  $('#btn-today').addEventListener('click', (e) => {
    const d = Number(e.currentTarget.dataset.dayNum);
    if (d) scrollToDay(d);
  });

  $('#btn-print').addEventListener('click', () => window.print());

  // View mode switch
  $$('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.viewMode = btn.dataset.view;
      state.collapsedBlocks.clear();
      state.expandedInOverview.clear();
      renderItinerary();
    });
  });

  // Category filters
  $('#category-filters').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cat]');
    if (!btn) return;
    state.categoryFilter = btn.dataset.cat;
    if (state.categoryFilter !== 'all' && state.viewMode === 'overview') {
      state.viewMode = 'detail';
    }
    renderItinerary();
  });

  $('#toggle-must').addEventListener('change', (e) => {
    state.mustOnly = e.target.checked;
    if (state.mustOnly && state.viewMode === 'overview') {
      state.viewMode = 'detail';
    }
    renderItinerary();
  });

  // Global delegated actions (expand/collapse, cluster drawer, sight drawer, drawer day-jump, close)
  document.addEventListener('click', (e) => {
    const sightBtn = e.target.closest('[data-open-sight]');
    if (sightBtn) {
      const placeId = sightBtn.dataset.openSight;
      const act = resolveActivityFromCtx(sightBtn.dataset.actCtx);
      openSightDrawer(placeId, act);
      return;
    }

    const resetSightBtn = e.target.closest('[data-reset-sight]');
    if (resetSightBtn) {
      const placeId = resetSightBtn.dataset.resetSight;
      resetSightHighlightChecks(placeId);
      $$(`#sight-drawer-body input[data-sight-id="${CSS.escape(placeId)}"]`).forEach((cb) => {
        cb.checked = false;
      });
      updateSightProgressBadgesInDom(placeId);
      return;
    }

    const toggleBtn = e.target.closest('[data-toggle-block]');
    if (toggleBtn) {
      const key = toggleBtn.dataset.toggleBlock;
      if (state.viewMode === 'detail') {
        if (state.collapsedBlocks.has(key)) state.collapsedBlocks.delete(key);
        else state.collapsedBlocks.add(key);
      } else {
        if (state.expandedInOverview.has(key)) state.expandedInOverview.delete(key);
        else state.expandedInOverview.add(key);
      }
      renderItinerary();
      return;
    }

    const drawerJump = e.target.closest('[data-drawer-jump-day]');
    if (drawerJump) {
      const dayNum = Number(drawerJump.dataset.drawerJumpDay);
      const dlg = $('#place-drawer');
      if (dlg?.open) dlg.close();
      scrollToDay(dayNum);
      return;
    }

    const clusterTrigger = e.target.closest('[data-open-cluster]');
    if (clusterTrigger && !clusterTrigger.closest('#route-map-stage')) {
      openClusterDrawer(clusterTrigger.dataset.openCluster);
      return;
    }

    const closeBtn = e.target.closest('[data-close-dialog]');
    if (closeBtn) {
      const dlg = document.getElementById(closeBtn.dataset.closeDialog);
      if (dlg?.open) dlg.close();
    }
  });

  // Sight visit_highlights checkbox persistence
  $('#sight-drawer-body').addEventListener('change', (e) => {
    const cb = e.target.closest('input[data-sight-id][data-hl-idx]');
    if (!cb) return;
    const placeId = cb.dataset.sightId;
    const idx = Number(cb.dataset.hlIdx);
    setSightHighlightCheck(placeId, idx, cb.checked);
    updateSightProgressBadgesInDom(placeId);
  });

  // Backdrop click closes dialogs
  $$('dialog').forEach((dlg) => {
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) dlg.close();
    });
  });

  // Atlas filters
  $$('[data-atlas-scope]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.atlasScope = btn.dataset.atlasScope;
      renderAtlas();
    });
  });

  $('#atlas-region-filters').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-atlas-region]');
    if (!btn) return;
    state.atlasRegion = btn.dataset.atlasRegion;
    renderAtlas();
  });

  // Rental checklist persistence
  $('#guide-grid').addEventListener('change', (e) => {
    const cb = e.target.closest('[data-checklist-idx]');
    if (!cb) return;
    const saved = loadChecklistState();
    saved[cb.dataset.checklistIdx] = cb.checked;
    saveChecklistState(saved);
  });
}

async function init() {
  try {
    const manifest = await fetchJson('data/manifest.json');
    state.manifest = manifest;

    const [placesData, legsData, guideData, ...routeList] = await Promise.all([
      fetchJson(manifest.data_files.places),
      fetchJson(manifest.data_files.legs),
      fetchJson(manifest.data_files.guide),
      ...manifest.routes.map((r) => fetchJson(r.file)),
    ]);

    state.places = placesData.places || {};
    state.legs = legsData.legs || {};
    state.guide = guideData || null;

    manifest.routes.forEach((meta, idx) => {
      state.routesById.set(meta.id, routeList[idx]);
    });

    const hash = parseHash();
    const initialRoute =
      hash.route && state.routesById.has(hash.route)
        ? hash.route
        : manifest.default_route_id || manifest.routes[0]?.id;

    state.activeRouteId = initialRoute;

    $('#loading-state').hidden = true;
    $('#content-root').hidden = false;

    bindEvents();
    setupCurrencyModal();
    renderHero();
    renderRouteSection();
    renderItinerary();
    renderAtlas();
    renderGuide();
    renderFooter();

    if (hash.day) {
      requestAnimationFrame(() => scrollToDay(hash.day));
    }
  } catch (err) {
    $('#loading-state').hidden = true;
    $('#error-state').hidden = false;
    $('#error-message').textContent = err?.message || String(err);
  }
}

init();
