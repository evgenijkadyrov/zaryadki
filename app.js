(() => {
'use strict';
const tg = window.Telegram && window.Telegram.WebApp;
const inTg = !!(tg && tg.platform && tg.platform !== 'unknown');
const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter(k => k != null));
  return n;
};

/* ---------- разбор данных OpenStreetMap ---------- */

const PLUGS = [
  ['ccs2', 'CCS2', ['type2_combo'], true],
  ['type2', 'Type 2', ['type2', 'type2_cable'], false],
  ['gbt', 'GB/T', ['gb_dc', 'gb_ac', 'gbt'], true],
  ['chademo', 'CHAdeMO', ['chademo'], true],
  ['ccs1', 'CCS1', ['type1_combo'], true],
  ['type1', 'Type 1', ['type1'], false],
  ['nacs', 'NACS', ['nacs'], false],
  ['schuko', 'Бытовая розетка', ['schuko'], false],
];
const CAR_PLUGS = ['ccs2', 'type2']; // разъёмы моей машины: включены сразу, остальные лежат в фильтрах
const plugName = id => PLUGS.find(p => p[0] === id)[1];

const NETWORKS = [
  ['Malanka', /malanka|маланка/i],
  ['BatteryFly', /battery\s*fly/i],
  ['Evika', /evi[kc]a|эвика/i],
  ['forEVo', /for\s*evo/i],
  ['Zaryadka', /^\s*(ооо\s*)?["«]?(zaryadka|зарядка)["»]?\s*$/i],
  ['ISKRA', /iskra/i],
  ['Белтелеком', /белтел[еэ]к[оа]м/i],
  ['Malanka', /белоруснефть|belorusneft/i],
];
const NO_NETWORK = 'Сеть не указана';
const OTHER = 'Другие';

function network(t) {
  for (const field of ['brand', 'network', 'name', 'operator']) {
    const v = t[field];
    if (!v) continue;
    const hit = NETWORKS.find(([, re]) => re.test(v));
    if (hit) return hit[0];
  }
  return t.brand || t.network || t.operator || NO_NETWORK;
}

// «50 kW», «50kW», «120», «50000» (ватты) → киловатты
function kw(v) {
  if (!v) return 0;
  return Math.max(0, ...String(v).split(';').map(s => {
    const n = parseFloat(s.replace(',', '.'));
    if (!(n > 0)) return 0;
    return n >= 1000 ? n / 1000 : n;
  }));
}

function plugs(t) {
  const out = [];
  for (const [id, , keys, dc] of PLUGS) {
    let found = false, fast = false, qty = 0, power = 0;
    for (const k of keys) {
      const v = t['socket:' + k];
      const p = kw(t['socket:' + k + ':output']);
      if ((v && v !== 'no' && v !== '0') || p) { found = true; fast = fast || (dc && k !== 'gb_ac'); }
      qty += parseInt(v, 10) || 0;
      power = Math.max(power, p);
    }
    if (found) out.push({ id, qty, power, dc: fast });
  }
  return out;
}

const NOT_FOR_CARS = /самокат|рефрижератор|рэфрыжэратар|электробус/i;
const forCars = t =>
  t.motorcar !== 'no' && t.access !== 'private' && t.access !== 'no' &&
  !NOT_FOR_CARS.test((t.name || '') + ' ' + (t.description || ''));

function station(f, mine) {
  const t = f.properties || {};
  const g = f.geometry;
  if (!g || g.type !== 'Point' || !forCars(t)) return null;
  const pl = plugs(t);
  const power = Math.max(kw(t['charging_station:output']), ...pl.map(p => p.power), 0);
  return { lat: g.coordinates[1], lon: g.coordinates[0], t, mine, net: network(t), plugs: pl, power };
}

// Что станция даёт через выбранные разъёмы: мощность GB/T не важна, если нужен CCS2
function offer(s) {
  const fit = filter.plugs.length ? s.plugs.filter(p => filter.plugs.includes(p.id)) : s.plugs;
  const list = fit.length ? fit : s.plugs;
  const power = Math.max(0, ...list.map(p => p.power)) || (s.plugs.some(p => p.power) ? 0 : s.power);
  const dc = list.filter(p => p.dc);
  const kind = !list.length ? (power ? (power >= 43 ? 'fast' : 'slow') : 'unknown')
    : dc.some(p => !(p.power || power) || (p.power || power) >= 43) ? 'fast' : 'slow';
  return { power, kind };
}

/* ---------- состояние ---------- */

const KEY = 'zaryadki-filter-v2';
const fresh = () => ({ plugs: [...CAR_PLUGS], nets: [], power: 0, unknown: true });
let filter = fresh();
try { Object.assign(filter, JSON.parse(localStorage.getItem(KEY)) || {}); } catch (e) { /* первый запуск */ }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(filter)); } catch (e) { /* хранилище закрыто */ } };

let stations = [], mainNets = [], me = null, meMarker = null, active = null;
const netGroup = s => mainNets.includes(s.net) || s.net === NO_NETWORK ? s.net : OTHER;

function matches(s) {
  if (filter.nets.length && !filter.nets.includes(netGroup(s))) return false;
  if (filter.plugs.length) {
    if (!s.plugs.length) { if (!filter.unknown) return false; }
    else if (!s.plugs.some(p => filter.plugs.includes(p.id))) return false;
  }
  if (filter.power) {
    const { power } = offer(s);
    if (!power) { if (!filter.unknown) return false; }
    else if (power < filter.power) return false;
  }
  return true;
}

/* ---------- карта ---------- */

const map = L.map('map', { zoomControl: false, maxZoom: 19 }).setView([53.7, 27.9], 7);
// открываемся там, где были в прошлый раз, пока ищем новое место
const PLACE = 'zaryadki-place', NEAR_ZOOM = 14;
try { const p = JSON.parse(localStorage.getItem(PLACE)); if (p) map.setView(p, NEAR_ZOOM, { animate: false }); } catch (e) { /* первый запуск */ }
map.attributionControl.setPrefix(false);

const OSM_CREDIT = '© <a href="https://www.openstreetmap.org/copyright">Участники OpenStreetMap</a>';

// Схема без рельефа и с русскими названиями
function tidyStyle(style) {
  style.layers = style.layers.filter(l => l.type !== 'raster' && l.id !== 'poi_transit' && !/^poi/.test(l.id));
  delete style.sources.ne2_shaded;
  for (const l of style.layers) {
    const f = l.layout && l.layout['text-field'];
    if (f && JSON.stringify(f).includes('"name')) l.layout['text-field'] = ['coalesce', ['get', 'name:ru'], ['get', 'name']];
  }
  return style;
}

// Схема светлая и в тёмной теме Telegram: так дороги читаются лучше
async function drawBase() {
  try {
    const r = await fetch('https://tiles.openfreemap.org/styles/bright');
    if (!r.ok) throw new Error('style ' + r.status);
    const style = tidyStyle(await r.json());
    L.maplibreGL({ style, attribution: `<a href="https://openfreemap.org">OpenFreeMap</a> © <a href="https://openmaptiles.org">OpenMapTiles</a> ${OSM_CREDIT}` }).addTo(map);
  } catch (e) { // нет WebGL или сервис недоступен
    console.warn(e);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: OSM_CREDIT }).addTo(map);
  }
}

const BOLT = '<svg viewBox="0 0 24 24"><path d="M13 2 5 13.5h5L9.5 22 19 9.5h-5.5z"/></svg>';
// Цвет и буква говорят о сети, заливка о скорости
const MARKS = { Malanka: ['malanka', 'M'], Evika: ['evika', 'E'], BatteryFly: ['batteryfly', 'B'], forEVo: ['forevo', 'F'], Zaryadka: ['zaryadka', 'Z'] };
const mark = net => MARKS[net] || ['other', BOLT];
const pinClass = (net, kind, mine) => `pin ${mark(net)[0]} ${kind}${mine ? ' mine' : ''}`;
const icon = (s, on) => L.divIcon({ className: pinClass(s.net, s.kind, s.mine) + (on ? ' active' : ''), html: mark(s.net)[1], iconSize: [30, 30] });
const cluster = L.markerClusterGroup({
  maxClusterRadius: 46, showCoverageOnHover: false,
  // цвет: все станции одной сети; кольцо: доля быстрых
  iconCreateFunction: c => {
    const list = c.getAllChildMarkers().map(m => m.station), n = list.length, d = n < 10 ? 38 : n < 100 ? 44 : 52;
    const net = list.every(s => s.net === list[0].net) ? mark(list[0].net)[0] : 'mixed';
    const share = Math.round(list.filter(s => s.kind === 'fast').length / n * 100);
    return L.divIcon({ className: `cluster ${net}${share ? '' : ' slow'}`, html: `<i style="--share:${share}%"></i><b>${n}</b>`, iconSize: [d, d] });
  },
}).addTo(map);
const own = L.layerGroup().addTo(map); // свои точки не прячем в группы
const extra = L.layerGroup().addTo(map); // открытая станция, которую скрывает фильтр

function setActive(s) {
  if (active) active.marker.setIcon(icon(active, false));
  active = s;
  extra.clearLayers();
  if (!s) return;
  s.marker.setIcon(icon(s, true));
  if (!matches(s)) extra.addLayer(s.marker);
}

function plural(n, one, few, many) {
  const a = n % 100, b = n % 10;
  return a > 10 && a < 15 ? many : b === 1 ? one : b > 1 && b < 5 ? few : many;
}

function render() {
  for (const s of stations) {
    const { kind } = offer(s);
    if (kind !== s.kind) { s.kind = kind; s.marker.setIcon(icon(s, s === active)); }
  }
  const list = stations.filter(matches);
  cluster.clearLayers();
  own.clearLayers();
  cluster.addLayers(list.filter(s => !s.mine).map(s => s.marker));
  list.filter(s => s.mine).forEach(s => own.addLayer(s.marker));
  // станции, которые прошли фильтр только потому, что данных о них нет, считаем отдельно
  const vague = list.filter(s => (filter.plugs.length && !s.plugs.length) || (filter.power && !offer(s).power)).length;
  const sure = list.length - vague;
  $('count').textContent = !list.length ? 'Ничего не найдено'
    : `${sure} ${plural(sure, 'станция', 'станции', 'станций')}` + (vague ? ` и ${vague} без данных` : '');
  const n = (filter.nets.length ? 1 : 0) + (filter.power ? 1 : 0) + (filter.unknown ? 0 : 1) + (filter.plugs.some(p => !CAR_PLUGS.includes(p)) ? 1 : 0);
  $('badge').hidden = !n;
  $('badge').textContent = n;
  for (const b of $('sockets').children) b.setAttribute('aria-pressed', filter.plugs.includes(b.dataset.id));
  save();
  return list.length;
}

const toggle = (arr, v) => arr.includes(v) ? arr.filter(x => x !== v) : [...arr, v];

/* ---------- панель снизу ---------- */

function openSheet(...nodes) {
  $('sheet-body').replaceChildren(...nodes);
  $('sheet').hidden = false;
  $('sheet').scrollTop = 0;
  if (inTg && tg.isVersionAtLeast('6.1')) tg.BackButton.show();
}
function closeSheet() {
  $('sheet').hidden = true;
  setActive(null);
  if (inTg && tg.isVersionAtLeast('6.1')) tg.BackButton.hide();
}

function openUrl(url) {
  if (inTg) tg.openLink(url); else window.open(url, '_blank', 'noopener');
}

const meters = (from, s) => map.distance(from, [s.lat, s.lon]);
function far(m) {
  const km = m / 1000;
  return km < 1 ? `${Math.round(m / 50) * 50} м` : `${km < 10 ? km.toFixed(1).replace('.', ',') : Math.round(km)} км`;
}
const distance = s => me ? `${far(meters(me, s))} от вас` : '';

const num = n => String(Math.round(n * 10) / 10).replace('.', ',');
const httpUrl = v => { try { const u = new URL(v); return /^https?:$/.test(u.protocol) ? u.href : null; } catch (e) { return null; } };

// Быстрые для моей машины: CCS2 от 50 кВт, независимо от фильтров
const FAST_KW = 50;
const ccs = s => (s.plugs.find(p => p.id === 'ccs2') || { power: 0 }).power;
const nearestFast = (from, n, skip) => stations
  .filter(s => s !== skip && ccs(s) >= FAST_KW)
  .map(s => ({ s, m: meters(from, s) }))
  .sort((a, b) => a.m - b.m).slice(0, n);
const address = t => t['addr:full'] || [t['addr:city'], t['addr:street'], t['addr:housenumber']].filter(Boolean).join(', ');
const route = s => openUrl(`https://yandex.ru/maps/?rtext=~${s.lat},${s.lon}&rtt=auto`);
const ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 4 4 11l7 2 2 7z"/></svg>';

const stationRows = list => el('ul', { className: 'near' }, ...list.map(({ s, m }) => el('li', {},
  el('button', { className: 'go', type: 'button', onclick: () => reveal(s) },
    el('span', { className: pinClass(s.net, 'fast', s.mine), innerHTML: mark(s.net)[1] }),
    el('span', { className: 'what' },
      el('b', { textContent: `${far(m)} · ${num(ccs(s))} кВт` }),
      el('small', { textContent: [s.net, address(s.t)].filter(Boolean).join(', ') }))),
  el('button', { className: 'way', type: 'button', ariaLabel: `Маршрут: ${s.net}, ${far(m)}`, innerHTML: ARROW, onclick: () => route(s) }))));

// Показать станцию из списка, даже если она в группе или скрыта фильтром
function reveal(s) {
  map.setView([s.lat, s.lon], Math.max(map.getZoom(), 15), { animate: false });
  showStation(s);
  if (cluster.hasLayer(s.marker) && cluster.getVisibleParent(s.marker) !== s.marker) cluster.zoomToShowLayer(s.marker, () => aboveSheet([s.lat, s.lon]));
}

const aboveSheet = point => map.panInside(point, { paddingTopLeft: [40, 90], paddingBottomRight: [70, $('sheet').offsetHeight + 40] });

function showNearest() {
  if (!stations.length) return;
  toast('Определяю, где вы…');
  locate(() => {
    $('toast').hidden = true;
    setActive(null);
    const list = nearestFast(me, 5);
    openSheet(
      el('h2', { id: 'sheet-title', textContent: 'Ближайшие быстрые' }),
      el('p', { className: 'sub', textContent: 'CCS2 от 50 кВт, все сети. Расстояние по прямой, занятость неизвестна' }),
      stationRows(list));
    map.fitBounds([me, ...list.map(({ s }) => [s.lat, s.lon])], { paddingTopLeft: [40, 80], paddingBottomRight: [40, $('sheet').offsetHeight + 30], maxZoom: 15 });
  });
}

// дневная цена быстрой зарядки, evrace.by/operators на 24.12.2026
const TARIFFS = { Malanka: '0,73', Evika: '0,72', forEVo: '0,73', BatteryFly: '0,65', Zaryadka: '0,73' };
const PAYMENTS = [
  [['payment:app', 'authentication:app'], 'приложение'],
  [['payment:cards', 'payment:credit_cards', 'payment:debit_cards', 'payment:visa', 'payment:mastercard', 'payment:maestro'], 'карта'],
  [['payment:contactless'], 'бесконтактно'],
  [['payment:cash'], 'наличные'],
];

// Страницы сетей: установленное приложение открывается сразу (forEVo, на iPhone ещё Evika) или кнопкой «Открыть» в магазине.
// Malanka на iPhone работает только как сайт. У BatteryFly и Zaryadka прямых ссылок нет: на iPhone open.html запускает команду с именем сети из приложения «Команды».
const play = id => 'https://play.google.com/store/apps/details?id=' + id;
const command = name => new URL('open.html?app=' + name, location.href).href;
const APPS = {
  Malanka: { android: play('by.belorusneft.malankaplus'), ios: 'https://customer.malankabn.by/', web: true },
  Evika: { android: play('by.evika.beltel'), ios: 'https://evika.app/' },
  BatteryFly: { android: play('by.batteryfly.ev_charging'), ios: command('BatteryFly') },
  forEVo: { android: 'https://web.forevo.by/dl/v1/map', ios: 'https://web.forevo.by/dl/v1/map' },
  Zaryadka: { android: play('by.zaryadka.main'), ios: command('Zaryadka') },
};
const onApple = inTg && /ios|macos/.test(tg.platform) || /iPhone|iPad|Macintosh/.test(navigator.userAgent);

function hours(v) {
  if (!v) return '';
  if (v === '24/7') return 'Круглосуточно';
  const days = { Mo: 'пн', Tu: 'вт', We: 'ср', Th: 'чт', Fr: 'пт', Sa: 'сб', Su: 'вс', PH: 'праздники', off: 'закрыто' };
  return v.replace(/\b(Mo|Tu|We|Th|Fr|Sa|Su|PH|off)\b/g, d => days[d]).replace(/;\s*/g, ', ');
}

// Ближайший адрес: один запрос по нажатию на станцию, ответ запоминаем
async function nearestAddress(s) {
  const key = `addr:${s.lat.toFixed(5)},${s.lon.toFixed(5)}`;
  try { const hit = localStorage.getItem(key); if (hit) return hit; } catch (e) { /* хранилище закрыто */ }
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&accept-language=ru&lat=${s.lat}&lon=${s.lon}`);
    if (!r.ok) return '';
    const a = (await r.json()).address || {};
    const town = a.city || a.town || a.village || a.hamlet || a.municipality || a.county;
    const text = [town, a.road && [a.road, a.house_number].filter(Boolean).join(', ')].filter(Boolean).join(', ');
    if (text) try { localStorage.setItem(key, text); } catch (e) { /* не страшно */ }
    return text;
  } catch (e) { return ''; }
}

function showStation(s) {
  setActive(s);
  const t = s.t;
  const title = s.net === NO_NETWORK ? (t.name || 'Зарядная станция') : s.net;
  const addr = address(t);
  const sub = [t.name !== title && t.name, t.ref && t.ref !== t.name && t.ref, distance(s)].filter(Boolean).join(' · ');
  const nodes = [el('h2', { id: 'sheet-title', textContent: title })];
  if (sub) nodes.push(el('p', { className: 'sub', textContent: sub }));

  if (s.plugs.length) {
    nodes.push(el('ul', { className: 'plugs' }, ...s.plugs.map(p => el('li', {},
      el('b', { textContent: plugName(p.id) }),
      el('span', { textContent: [p.qty > 1 && `${p.qty} шт.`, p.power && `${num(p.power)} кВт`].filter(Boolean).join(' · ') || 'мощность не указана' })))));
  } else {
    nodes.push(el('p', { className: 'note', textContent: s.power
      ? `До ${num(s.power)} кВт. Разъёмы не указаны, проверьте в приложении сети.`
      : 'Разъёмы и мощность не указаны, проверьте в приложении сети.' }));
  }

  nodes.push(el('button', { className: 'primary', textContent: 'Маршрут в Яндекс Картах',
    onclick: () => route(s) }));
  const app = APPS[s.net];
  if (app) nodes.push(el('button', { className: 'second', textContent: app.web && onApple ? `Сайт ${s.net}` : `Приложение ${s.net}`, onclick: () => openUrl(app[onApple ? 'ios' : 'android']) }));

  // точка ближе 30 метров скорее всего та же самая
  const spare = nearestFast([s.lat, s.lon], 8, s).filter(({ m }) => m > 30 && m < 30000).slice(0, 3);
  nodes.push(el('h3', { textContent: 'Запасные рядом' }), spare.length ? stationRows(spare)
    : el('p', { className: 'note', textContent: 'В радиусе 30 км нет других станций CCS2 от 50 кВт.' }));

  const facts = [];
  const add = (k, v) => v && facts.push(el('dt', { textContent: k }), el('dd', {}, v));
  const place = el('dd', { textContent: addr || 'Определяю…' });
  const placeName = el('dt', { textContent: addr ? 'Адрес' : 'Рядом' });
  facts.push(placeName, place);
  if (!addr) nearestAddress(s).then(a => { place.textContent = a || 'Адрес не найден'; });
  if (s.power && s.plugs.length) add('Мощность', `до ${num(s.power)} кВт`);
  const cap = parseInt(t.capacity, 10);
  if (cap > 0 && cap < 100) add('Мест', String(cap));
  add('Часы', hours(t.opening_hours) || 'Не указаны');
  add('Доступ', { yes: 'Для всех', permissive: 'Для всех', customers: 'Только для клиентов' }[t.access]);
  add('Цена', t.charge || (t.fee === 'no' ? 'Бесплатно' : null));
  const tariff = TARIFFS[s.net];
  if (tariff && t.fee !== 'no') add('Тариф сети', `${tariff} BYN за кВт·ч на быстрой зарядке днём. На 24.12.2026, уточните в приложении сети`);
  add('Оплата', PAYMENTS.filter(([keys]) => keys.some(k => t[k] === 'yes')).map(([, l]) => l).join(', '));
  add('Владелец', t.operator !== s.net && t.operator);
  add('Стоянка', { yes: 'Платная', no: 'Бесплатная' }[t['parking:fee']]);
  add('Под навесом', { yes: 'Да', no: 'Нет' }[t.covered]);
  add('Этаж', t.level !== '0' && t.level);
  const phone = t['contact:phone'] || t.phone || t['contact:mobile'];
  if (phone) {
    const first = phone.split(/[;,]/)[0].trim();
    add('Телефон', el('a', { href: 'tel:' + first.replace(/[^+\d]/g, ''), textContent: first }));
  }
  const site = httpUrl(t['contact:website'] || t.website);
  if (site) add('Сайт', el('a', { href: site, textContent: new URL(site).hostname, onclick: e => { e.preventDefault(); openUrl(site); } }));
  add('Описание', t.description);
  add('Работает с', t.start_date);
  const lacks = [!s.plugs.length && 'разъёмов', !s.power && 'мощности', !t.opening_hours && 'часов работы'].filter(Boolean);
  const dateStr = t.check_date && !t.check_date.startsWith('1983') ? t.check_date.split('-').reverse().join('.') : '';
  const source = s.mine ? 'Добавлена вами'
    : t.data_source === 'evrace' ? `Каталог EVRACE${dateStr ? `, обновлено ${dateStr}` : ''}`
    : t.check_date ? `OpenStreetMap, проверены ${dateStr}` : 'OpenStreetMap, дата проверки не указана';
  add('Данные', source + (lacks.length ? `. Нет ${lacks.join(', ')}` : ''));
  add('Координаты', `${s.lat.toFixed(5)}, ${s.lon.toFixed(5)}`);
  nodes.push(el('dl', { className: 'facts' }, ...facts));

  const id = t['@id'];
  if (/^(node|way|relation)\/\d+$/.test(id || '')) nodes.push(el('button', { className: 'plain', textContent: 'Исправить в OpenStreetMap',
    onclick: () => openUrl('https://www.openstreetmap.org/' + id) }));
  openSheet(...nodes);
  aboveSheet([s.lat, s.lon]);
}

function chip(label, count, pressed, onclick) {
  const b = el('button', { className: 'chip', type: 'button', onclick }, label);
  if (count != null) b.append(el('small', { textContent: count }));
  b.setAttribute('aria-pressed', pressed);
  return b;
}

function showFilters() {
  setActive(null);
  const redraw = () => { const y = $('sheet').scrollTop; render(); showFilters(); $('sheet').scrollTop = y; };
  const counts = {};
  stations.forEach(s => { const g = netGroup(s); counts[g] = (counts[g] || 0) + 1; });
  const nets = [...mainNets, OTHER, NO_NETWORK].filter(n => counts[n]);
  const check = el('input', { type: 'checkbox', checked: filter.unknown, onchange: () => { filter.unknown = check.checked; redraw(); } });
  const legend = (cls, html, text) => el('div', {}, el('span', { className: 'pin ' + cls, innerHTML: html }), text);
  const plugCount = id => stations.filter(s => s.plugs.some(p => p.id === id)).length;
  openSheet(
    el('h2', { id: 'sheet-title', textContent: 'Фильтры' }),
    el('h3', { textContent: 'Разъём' }),
    el('div', { className: 'chips' }, ...PLUGS.filter(([id]) => plugCount(id)).map(([id, l]) =>
      chip(l, plugCount(id), filter.plugs.includes(id), () => { filter.plugs = toggle(filter.plugs, id); redraw(); }))),
    el('h3', { textContent: 'Сеть' }),
    el('div', { className: 'chips' }, ...nets.map(n => chip(n, counts[n], filter.nets.includes(n), () => { filter.nets = toggle(filter.nets, n); redraw(); }))),
    el('h3', { textContent: 'Мощность' }),
    el('div', { className: 'chips' }, ...[[0, 'Любая'], [22, 'от 22 кВт'], [50, 'от 50 кВт'], [100, 'от 100 кВт']].map(([v, l]) =>
      chip(l, null, filter.power === v, () => { filter.power = v; redraw(); }))),
    el('label', { className: 'check' }, check, 'Показывать станции, где разъём или мощность не указаны'),
    el('h3', { textContent: 'Обозначения' }),
    el('div', { className: 'legend' },
      ...mainNets.filter(n => MARKS[n]).map(n => legend(pinClass(n, 'fast'), mark(n)[1], n)),
      legend('other fast', BOLT, 'Другие сети'),
      legend('other fast', '', 'Залита: быстрая зарядка'), legend('other slow', '', 'Белая: медленная'),
      legend('other unknown', '', 'Пунктир: нет данных'), legend('other slow mine', '', 'Квадрат: ваша точка'),
      el('div', {}, el('span', { className: 'cluster mixed', innerHTML: '<i style="--share:60%"></i><b>5</b>' }), 'Группа: кольцо показывает долю быстрых, цвет есть у групп одной сети')),
    el('button', { className: 'plain', textContent: 'Сбросить фильтры', onclick: () => { filter = fresh(); redraw(); } }),
  );
}

/* ---------- местоположение ---------- */

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4500);
}

const CAR = '<img src="car.webp" alt="" draggable="false">';

// Машина растёт вместе с картой: 22 пикселя на карте страны, 60 на уровне двора
const CAR_SIZES = [[8, 22], [11, 24], [13, 28], [15, 36], [17, 48], [19, 60]];
function carSize(zoom) {
  const i = CAR_SIZES.findIndex(([z]) => zoom <= z);
  if (i === 0) return CAR_SIZES[0][1];
  if (i < 0) return CAR_SIZES[CAR_SIZES.length - 1][1];
  const [z0, a] = CAR_SIZES[i - 1], [z1, b] = CAR_SIZES[i];
  return a + (b - a) * (zoom - z0) / (z1 - z0);
}
const fitCar = zoom => $('map').style.setProperty('--car', carSize(zoom) + 'px');
map.on('zoomanim', e => fitCar(e.zoom));
map.on('zoom zoomend', () => fitCar(map.getZoom()));
fitCar(map.getZoom());

function gotLocation(lat, lon, done) {
  me = [lat, lon];
  try { localStorage.setItem(PLACE, JSON.stringify(me)); } catch (e) { /* хранилище закрыто */ }
  if (meMarker) meMarker.setLatLng(me);
  else meMarker = L.marker(me, { icon: L.divIcon({ className: 'me', html: CAR, iconSize: [0, 0] }), interactive: false, zIndexOffset: 1000 }).addTo(map);
  if (done) done(); else map.setView(me, Math.max(map.getZoom(), NEAR_ZOOM));
}

// auto: запрос при открытии, без сообщений об ошибках
function locate(done, auto) {
  const fail = text => { if (!auto) toast(text); };
  const lm = inTg && tg.isVersionAtLeast('8.0') && tg.LocationManager;
  const browser = () => {
    if (!navigator.geolocation) return fail('Местоположение на этом устройстве недоступно.');
    navigator.geolocation.getCurrentPosition(
      p => gotLocation(p.coords.latitude, p.coords.longitude, done),
      () => fail('Не удалось определить местоположение. Разрешите доступ в настройках.'),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
  };
  if (!lm) return browser();
  const ask = () => {
    if (!lm.isLocationAvailable) return browser();
    // настройки можно открыть только прямо по нажатию
    if (lm.isAccessRequested && !lm.isAccessGranted) return auto ? undefined : lm.openSettings();
    lm.getLocation(d => d ? gotLocation(d.latitude, d.longitude, done) : fail('Доступ к местоположению не разрешён. Нажмите кнопку ещё раз, чтобы открыть настройки.'));
  };
  if (lm.isInited) ask(); else lm.init(ask);
}

/* ---------- запуск ---------- */

async function load(file, mine) {
  const r = await fetch(file, { cache: 'no-cache' });
  if (!r.ok) throw new Error(file + ' ' + r.status);
  const d = await r.json();
  return (d.features || []).map(f => station(f, mine)).filter(Boolean);
}

async function start() {
  drawBase();
  if (inTg) {
    tg.ready();
    tg.expand();
    if (tg.isVersionAtLeast('7.7')) tg.disableVerticalSwipes();
    if (tg.isVersionAtLeast('6.1')) tg.BackButton.onClick(closeSheet);
  }
  $('sockets').append(...CAR_PLUGS.map(id => {
    const b = chip(plugName(id), null, false, () => { filter.plugs = toggle(filter.plugs, id); render(); });
    b.dataset.id = id;
    return b;
  }));
  // сразу показываем, где я, но не сдвигаем карту, если её уже трогают
  let touched = false;
  document.addEventListener('pointerdown', () => { touched = true; }, { once: true, capture: true });
  locate(() => { if (!touched) map.setView(me, NEAR_ZOOM, { animate: false }); }, true);

  $('btn-filter').onclick = showFilters;
  $('btn-locate').onclick = () => locate();
  $('btn-near').onclick = showNearest;
  $('sheet-close').onclick = closeSheet;
  map.on('click', closeSheet);

  $('count').textContent = 'Загружаю станции…';
  const [main, mine] = await Promise.allSettled([load('stations.geojson', false), load('my.geojson', true)]);
  stations = [...(main.value || []), ...(mine.value || [])];
  if (main.status === 'rejected') { console.error(main.reason); toast('Не удалось загрузить stations.geojson. Проверьте, что файл лежит рядом с index.html.'); }
  if (mine.status === 'rejected') { console.error(mine.reason); toast('Ошибка в my.geojson: свои точки не показаны.'); }

  const counts = {};
  stations.forEach(s => { counts[s.net] = (counts[s.net] || 0) + 1; });
  const top = NETWORKS.map(n => n[0]).filter((n, i, a) => a.indexOf(n) === i && counts[n]);
  mainNets = top.sort((a, b) => counts[b] - counts[a]);
  filter.nets = filter.nets.filter(n => mainNets.includes(n) || n === OTHER || n === NO_NETWORK);
  filter.plugs = filter.plugs.filter(id => PLUGS.some(p => p[0] === id));

  for (const s of stations) {
    s.kind = offer(s).kind;
    s.marker = L.marker([s.lat, s.lon], { icon: icon(s, false), title: s.net });
    s.marker.station = s;
    s.marker.on('click', () => showStation(s));
  }
  render();
}
start();
})();
