// BO-WERT Konfektionierung
// Auftragsnummer → Artikelbezeichnung → Materialien (Artikelnummer, Beschreibung, Lagerort) + Bestellliste.

import * as store from './store.js';
import {
  $, $$, esc, norm, natCmp, locCmp, matcher, plural, formatDate, toast, icon, attachSuggest,
} from './ui.js';
import { ACCEPT, prepareUpload, renderPdf, fileSize, isPdf } from './files.js';
import { deliveryPdf } from './lieferschein.js';
import { fillUmlagerung, readTemplate, loadFflate, digits } from './umlagerung.js';

const APP_VERSION = '3.12.0';
// Abrechnungs-App (abrechnung/index.html): eigenes Konto, zusätzlich Umsatz, Preise, Rechnungen.
const IS_BILLING = store.IS_BILLING;
const billing = IS_BILLING ? await import('./abrechnung.js') : null;
const APP_NAME = IS_BILLING ? 'Abrechnung' : 'Konfektionierung';
const HOME = IS_BILLING ? '#/umsatz' : '#/suche';
const PREFS_KEY = 'konf.ui';
const LIST_LIMIT = 40;
const CODE_ATTRS = 'autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false"';

// ======================================================================
// Geräte-Einstellungen & Sitzungszustand
// ======================================================================

const prefs = (() => {
  const defaults = { recent: [], numericSearch: false, materialSort: 'location', orderFilter: 'alle' };
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') };
  } catch {
    return defaults;
  }
})();

function savePrefs() {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* egal */ }
}

function rememberOrder(id) {
  prefs.recent = [id, ...prefs.recent.filter((x) => x !== id)].slice(0, 8);
  savePrefs();
}

const state = { query: '', filter: { auftraege: '', artikel: '', material: '', lieferscheine: '' } };

// ======================================================================
// Anmeldung (Firebase Auth – das Passwort wird vom Server geprüft)
// ======================================================================

function showScreen(name) {
  $('#splash').hidden = name !== 'splash';
  $('#login').hidden = name !== 'login';
  $('#app').hidden = name !== 'app';
}

function showLogin() {
  showScreen('login');
  $('#pw').value = '';
  $('#pw').focus();
}

const AUTH_ERRORS = {
  'auth/invalid-credential': 'Das Passwort stimmt nicht.',
  'auth/invalid-login-credentials': 'Das Passwort stimmt nicht.',
  'auth/wrong-password': 'Das Passwort stimmt nicht.',
  'auth/user-not-found': IS_BILLING ? 'Das Abrechnungs-Konto ist noch nicht eingerichtet.' : 'Das Team-Konto ist noch nicht eingerichtet.',
  'auth/network-request-failed': 'Keine Internetverbindung. Für die Anmeldung wird einmal Internet gebraucht.',
  'auth/too-many-requests': 'Zu viele Versuche. Bitte kurz warten.',
  'auth/operation-not-allowed': 'Die Anmeldung ist in Firebase noch nicht aktiviert.',
  'auth/configuration-not-found': 'Die Anmeldung ist in Firebase noch nicht aktiviert.',
};

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pw = $('#pw');
  const msg = $('#login-msg');
  const button = $('#login-form button[type=submit]');
  msg.textContent = '';
  button.disabled = true;
  try {
    // Klein geschrieben – Handy-Tastaturen schreiben gern „Bowert“.
    await store.login(IS_BILLING ? pw.value.trim() : pw.value.trim().toLowerCase());
    pw.blur();
  } catch (ex) {
    msg.textContent = AUTH_ERRORS[ex.code] || `Anmeldung fehlgeschlagen (${ex.code || ex.message}).`;
    pw.select();
    const card = $('.login-card');
    card.classList.remove('shake');
    void card.offsetWidth;
    card.classList.add('shake');
  } finally {
    button.disabled = false;
  }
});

async function logout() {
  await store.logout();
}

// ======================================================================
// Navigation (Hash-Routing mit eigener Verlaufs-Spur für „Zurück“)
// ======================================================================

let stack = [];
let pendingReplace = false;
let renderedHash = null;
let currentView = null;
const scrollPos = new Map();

const currentHash = () => location.hash || HOME;
const go = (hash) => { location.hash = hash; };

function replace(hash) {
  if (currentHash() === hash) { render(); return; }
  pendingReplace = true;
  location.replace(hash);
}

function back(fallback) {
  if (stack.length > 1) history.back();
  else replace(fallback);
}

function onHashChange() {
  if (renderedHash) scrollPos.set(renderedHash, window.scrollY);
  const h = currentHash();
  let wasBack = false;
  if (pendingReplace) {
    stack[stack.length - 1] = h;
    pendingReplace = false;
  } else if (stack.length > 1 && stack[stack.length - 2] === h) {
    stack.pop();
    wasBack = true;
  } else {
    stack.push(h);
  }
  render();
  window.scrollTo(0, wasBack ? scrollPos.get(h) || 0 : 0);
}

const ID = '([^/?]+)';
const Q = '(?:\\?(.*))?';
const route = (pattern) => new RegExp(`^#/${pattern}$`);
const routes = [
  [route(`suche${Q}`), () => viewSearch()],
  [route(`auftraege${Q}`), () => viewOrders()],
  [route(`auftrag/neu${Q}`), (q) => viewOrderEdit(null, q)],
  [route('bestellung'), () => viewOrderImport()],
  [route(`auftrag/${ID}/bearbeiten`), (id) => viewOrderEdit(id)],
  [route(`auftrag/${ID}`), (id) => viewOrder(id)],
  [route(`artikel${Q}`), (q) => viewArticles(q)],
  [route(`artikel/neu${Q}`), (q) => viewArticleEdit(null, q)],
  [route(`artikel/${ID}/bearbeiten`), (id) => viewArticleEdit(id)],
  [route(`artikel/${ID}/material/neu`), (id) => viewAddMaterial(id)],
  [route(`artikel/${ID}/datei/${ID}`), (id, fid) => viewFile(id, fid)],
  [route(`artikel/${ID}`), (id) => viewArticle(id)],
  [route(`material${Q}`), (q) => viewMaterials(q)],
  [route('material/neu'), () => viewMaterial(null)],
  [route(`material/${ID}${Q}`), (id, q) => viewMaterial(id, q)],
  [route('bestellliste'), () => viewOrderList()],
  [route(`lieferscheine/alle${Q}`), (q) => viewDeliveryList(q)],
  [route(`lieferscheine${Q}`), (q) => viewDeliveries(q)],
  [route(`lieferschein/${ID}`), (id) => viewDelivery(id)],
  [route(`eintrag/neu${Q}`), (q) => viewEntryEdit(null, null, q)],
  [route(`eintrag/${ID}/${ID}`), (did, eid) => viewEntryEdit(did, eid)],
  [route('mehr'), () => viewMore()],
  [route('altdaten'), () => viewAltdaten()],
];

function render() {
  if ($('#app').hidden) return;
  const h = currentHash();
  let view = null;
  if (!store.isReady()) {
    view = { title: APP_NAME, loading: true, html:'<div class="loading"><span class="spinner"></span>Daten werden geladen …</div>' };
  } else {
    for (const [re, make] of routes) {
      const m = h.match(re);
      if (m) { view = make(...m.slice(1)); break; }
    }
  }
  mount(view || notFound());
  renderedHash = h;
}

function mount(view) {
  currentView = view;
  $('#title').textContent = view.title;
  document.title = `${view.title} · ${APP_NAME}`;
  const backBtn = $('#back');
  backBtn.hidden = !view.back;
  backBtn.onclick = () => back(view.back);
  $('#brand').hidden = Boolean(view.back);
  $('#topbar-action').innerHTML = view.action
    ?? (view.back ? '' : `<a class="icon-btn" href="#/mehr" aria-label="Mehr: Datensicherung, Abmelden" title="Mehr">${icon.gear}</a>`);
  const main = $('#main');
  main.onchange = null; // Handler der vorigen Ansicht entfernen
  main.innerHTML = view.html;
  for (const tab of $$('.tab')) {
    const active = tab.dataset.tab === view.tab;
    tab.classList.toggle('active', active);
    if (active) tab.setAttribute('aria-current', 'page'); else tab.removeAttribute('aria-current');
  }
  const onData = view.mount?.(main);
  view.onData = typeof onData === 'function' ? onData : null;
  updateChrome();
}

/** Daten haben sich geändert (eigene Eingabe oder ein anderes Handy). */
let refreshQueued = false;
function scheduleRefresh() {
  if (refreshQueued) return;
  refreshQueued = true;
  requestAnimationFrame(() => {
    refreshQueued = false;
    if ($('#app').hidden) return;
    updateChrome();
    if (!currentView || currentView.loading) { render(); return; }
    if (currentView.onData) { currentView.onData(); return; }
    if (currentView.form) return; // Formulare nicht unter den Fingern neu aufbauen
    const y = window.scrollY;
    render();
    window.scrollTo(0, y);
  });
}

/** Badge an der Bestellliste + Sync-Anzeige. */
function updateChrome() {
  const open = store.orderlist().filter((e) => e.status === 'offen').length;
  const badge = $('#orderlist-badge');
  if (badge) {
    badge.textContent = open;
    badge.hidden = !open;
  }
  const sync = $('#sync');
  const { pending } = store.syncState();
  if (!navigator.onLine) {
    sync.hidden = false;
    sync.innerHTML = `${icon.cloudOff}<span>Offline</span>`;
    sync.title = 'Keine Verbindung – Änderungen werden gespeichert und später übertragen.';
  } else if (pending) {
    sync.hidden = false;
    sync.innerHTML = '<span class="spinner small"></span><span>Sync</span>';
    sync.title = 'Änderungen werden übertragen …';
  } else {
    sync.hidden = true;
  }
}

// ======================================================================
// Bausteine
// ======================================================================

const sectionTitle = (text, count, extra = '') =>
  `<h2 class="section-title"><span>${esc(text)}</span>${count != null ? `<span class="count">${count}</span>` : ''}${extra}</h2>`;

const editAction = (href, label) =>
  `<a class="icon-btn" href="${href}" aria-label="${esc(label)}" title="${esc(label)}">${icon.edit}</a>`;

const locBadge = (loc) =>
  loc ? `<span class="loc">${esc(loc)}</span>` : '<span class="loc loc-none">kein Lagerort</span>';

const materialTitle = (m) => m.description || `Nr. ${m.nr}`;

// Auftragsstatus
const STATUS_LABEL = { neu: 'Nicht begonnen', naechstes: 'Als nächstes', arbeit: 'In Arbeit', fertig: 'Abgeschlossen' };
const STATUS_RANK = { arbeit: 0, naechstes: 1, neu: 2, fertig: 3 };
const statusPill = (o) => {
  const s = store.orderStatus(o);
  return `<span class="status st-${s}">${STATUS_LABEL[s]}</span>`;
};
const statusSeg = (current) => `<div class="seg status-seg" role="group" aria-label="Status">
  ${store.ORDER_STATUSES.map((s) => `<button type="button" class="st-${s}" data-status="${s}" aria-pressed="${s === current}">${STATUS_LABEL[s]}</button>`).join('')}
</div>`;
const byStatusThenNewest = (a, b) => STATUS_RANK[store.orderStatus(a)] - STATUS_RANK[store.orderStatus(b)]
  || (store.orderStatus(a) === 'naechstes' ? (a.queuedAt || '').localeCompare(b.queuedAt || '') : 0)
  || (b.createdAt || '').localeCompare(a.createdAt || '');

/** Laufende Aufträge (optional ohne einen bestimmten). */
const runningOrders = (exceptId = '') =>
  store.orders().filter((o) => store.orderStatus(o) === 'arbeit' && o.id !== exceptId).sort(byStatusThenNewest);
/** Bei „Als nächstes“: der Auftrag, nach dem dieser drankommt. */
const predecessor = (o) => (store.orderStatus(o) === 'naechstes' && o.after ? store.getOrder(o.after) : null);
/** Kurztext „→ danach 630-…“ bzw. „nach 630-…“ für Listen. */
function nextRef(o) {
  const nexts = store.orderStatus(o) === 'naechstes' ? [] : store.nextOrders(o.id);
  if (nexts.length) return `→ danach ${nexts[0].nr}${nexts.length > 1 ? ` +${nexts.length - 1}` : ''}`;
  const pre = predecessor(o);
  return pre ? `nach ${pre.nr}` : '';
}
const orderSummary = (o) => [store.getArticle(o.articleId)?.name, o.note].filter(Boolean).join(' · ');

/** Listenzeile; title/sub/tag werden bereits escaped übergeben. */
function row({ href, title, sub = '', tag = '', extra = '' }) {
  return `<li><a class="row" href="${href}">
    <span class="row-main"><span class="row-title">${title}</span>${sub ? `<span class="row-sub">${sub}</span>` : ''}${extra}</span>
    ${tag}${icon.chevron}</a></li>`;
}

function takeButton(m) {
  const q = store.openQty(m.id);
  return `<button type="button" class="take${q ? ' has' : ''}" data-take="${m.id}"
    aria-label="${esc(materialTitle(m))} entnehmen und auf die Bestellliste setzen">
    ${icon.take}<span>Entnehmen</span>${q ? `<b class="take-count">${q}</b>` : ''}</button>`;
}

/** Material-Zeile: Lagerort · Beschreibung/Nummer · „Entnehmen“. */
function materialRow(m, { articleId = '', note = '', take = true } = {}) {
  const href = `#/material/${m.id}${articleId ? `?artikel=${articleId}` : ''}`;
  return `<li class="mat">
    ${locBadge(m.location)}
    <a class="mat-body" href="${href}">
      <span class="mat-name">${esc(materialTitle(m))}</span>
      ${m.description ? `<span class="mat-meta">Nr. ${esc(m.nr)}</span>` : ''}
      ${note ? `<span class="mat-note">${note}</span>` : ''}
    </a>
    ${take ? takeButton(m) : ''}
  </li>`;
}

const sortedMaterials = (a) =>
  store.articleMaterials(a).sort((x, y) => locCmp(x.location, y.location) || natCmp(x.nr, y.nr));

function materialList(a, opts = {}) {
  const mats = sortedMaterials(a);
  if (!mats.length) {
    return `<p class="empty-inline">Noch kein Material hinterlegt.
      <a href="#/artikel/${a.id}/material/neu">Material hinzufügen</a></p>`;
  }
  return `<ul class="mats">${mats.map((m) => materialRow(m, { articleId: a.id, ...opts })).join('')}</ul>`;
}

/** Packhinweise (Fotos/PDFs) als Kachelreihe; mit `add` zusätzlich eine „Hinzufügen“-Kachel. */
function fileStrip(a, { add = false } = {}) {
  const files = store.articleFiles(a);
  if (!files.length && !add) return '';
  const tiles = files.map((f) => `<li><a class="file-tile" href="#/artikel/${a.id}/datei/${f.id}">
      <span class="file-thumb${f.thumb ? '' : ' is-doc'}">${f.thumb ? `<img src="${esc(f.thumb)}" alt="" loading="lazy">` : icon.pdf}</span>
      <span class="file-name">${esc(f.name)}</span></a></li>`).join('');
  const addTile = add ? `<li><button type="button" class="file-tile file-add" data-upload="${a.id}">
      <span class="file-thumb">${icon.camera}</span><span class="file-name">Foto / PDF</span></button></li>` : '';
  return `<ul class="files" aria-label="Packhinweise">${tiles}${addTile}</ul>`;
}

/** Kompakte Packhinweis-Reihe für Auftrags-/Artikelkarten (nur wenn vorhanden). */
const filesBlock = (a) => (store.articleFiles(a).length
  ? `<div class="files-block"><span class="files-label">${icon.clip}Packhinweise</span>${fileStrip(a)}</div>` : '');

function articleBlock(a, opts) {
  return `<section class="art">
    <a class="art-head" href="#/artikel/${a.id}"><span class="eyebrow">Artikel</span><span class="art-name">${esc(a.name)}</span></a>
    ${filesBlock(a)}
    ${materialList(a, opts)}
  </section>`;
}

function orderCard(o, { primary = false } = {}) {
  const a = store.getArticle(o.articleId);
  return `<article class="card">
    <a class="card-head" href="#/auftrag/${o.id}"${primary ? ' data-primary' : ''}>
      <span class="card-head-main">
        <span class="eyebrow-row"><span class="eyebrow">Auftrag</span>${statusPill(o)}</span>
        <span class="card-title">${esc(o.nr)}</span>
        ${o.note ? `<span class="card-sub">${esc(o.note)}</span>` : ''}
        ${nextRef(o) ? `<span class="next-ref">${esc(nextRef(o))}</span>` : ''}
      </span>${icon.chevron}
    </a>
    ${a ? articleBlock(a)
      : `<p class="empty-inline pad">Kein Artikel zugeordnet. <a href="#/auftrag/${o.id}/bearbeiten">Artikel zuordnen</a></p>`}
  </article>`;
}

function articleCard(a, { primary = false } = {}) {
  const ords = store.ordersWithArticle(a.id);
  const shown = ords.slice(0, 6).map((o) => `<a href="#/auftrag/${o.id}">${esc(o.nr)}</a>`).join(', ');
  return `<article class="card">
    <a class="card-head" href="#/artikel/${a.id}"${primary ? ' data-primary' : ''}>
      <span class="card-head-main"><span class="eyebrow">Artikel</span><span class="card-title">${esc(a.name)}</span>${a.artNr ? `<span class="card-sub">Nr. ${esc(a.artNr)}</span>` : ''}</span>
      ${icon.chevron}
    </a>
    <div class="art">${filesBlock(a)}${materialList(a)}</div>
    ${ords.length ? `<p class="card-foot">Aufträge: ${shown}${ords.length > 6 ? ` +${ords.length - 6}` : ''}</p>` : ''}
  </article>`;
}

function orderRow(o) {
  const a = store.getArticle(o.articleId);
  const sub = [a?.name, o.note, progressShort(o)].filter(Boolean).join(' · ');
  const ref = nextRef(o);
  return row({
    href: `#/auftrag/${o.id}`,
    title: esc(o.nr),
    sub: (a ? esc(sub) : `<span class="warn-text">kein Artikel</span>${o.note ? ` · ${esc(o.note)}` : ''}`)
      + (ref ? `<span class="next-ref">${esc(ref)}</span>` : ''),
    tag: statusPill(o),
    extra: miniBar(o),
  }).replace('<li>', `<li class="order-li">${labelButton(o)}`);
}

// ---------- Etiketten: antippen → bestellt (orange) → gedruckt (grün) → noch nichts ----------

const LABEL_TEXT = { '': 'Etiketten offen', bestellt: 'Etiketten bestellt', gedruckt: 'Etiketten gedruckt' };
function labelButton(o, { big = false } = {}) {
  const st = store.labelState(o);
  const next = LABEL_TEXT[store.nextLabelState(o)].replace('Etiketten ', '');
  return `<button type="button" class="label-btn${big ? ' is-big' : ''} lb-${st || 'offen'}" data-label="${o.id}"
    aria-label="Auftrag ${esc(o.nr)}: ${LABEL_TEXT[st]} – antippen: ${next}" title="${LABEL_TEXT[st]}">
    ${icon.label}${big ? `<span>Etiketten<b>${st || 'offen'}</b></span>` : ''}</button>`;
}

function articleRow(a) {
  const nMat = (a.materialIds || []).length;
  const nOrd = store.ordersWithArticle(a.id).length;
  const nFiles = store.articleFiles(a).length;
  return row({
    href: `#/artikel/${a.id}`,
    title: esc(a.name),
    sub: esc([a.artNr ? `Nr. ${a.artNr}` : '', plural(nMat, 'Material', 'Materialien'), plural(nOrd, 'Auftrag', 'Aufträge'),
      nFiles ? plural(nFiles, 'Packhinweis', 'Packhinweise') : ''].filter(Boolean).join(' · ')),
    tag: nMat ? '' : '<span class="tag">kein Material</span>',
  });
}

function field({ id, label, value = '', placeholder = '', optional = false, attrs = '', hint = '', suggest = false }) {
  const input = `<input id="${id}" class="input" value="${esc(value ?? '')}" placeholder="${esc(placeholder)}" ${attrs}>`;
  return `<div class="field">
    <label for="${id}">${esc(label)}${optional ? ' <span class="opt">optional</span>' : ''}</label>
    ${suggest ? `<div class="suggest-wrap">${input}</div>` : input}
    <p class="hint" ${hint ? '' : 'hidden'}>${hint}</p>
  </div>`;
}

const deleteButton = (label, id = 'del') =>
  `<button type="button" class="btn btn-danger btn-block" id="${id}">${icon.trash}<span>${esc(label)}</span></button>`;

function filterField(placeholder, key) {
  return `<label class="filter">${icon.search}
    <input id="filter" type="search" placeholder="${esc(placeholder)}" value="${esc(state.filter[key])}"
      autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="search" aria-label="${esc(placeholder)}">
  </label>`;
}

function bindFilter(root, key, draw) {
  const input = $('#filter', root);
  input.addEventListener('input', () => { state.filter[key] = input.value; draw(); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
}

const filterChip = (label, href) => `<a class="filter-chip" href="${href}">${esc(label)}${icon.close}</a>`;

function emptyBox(title, text, button = '') {
  return `<div class="card empty"><h2>${esc(title)}</h2>${text ? `<p>${text}</p>` : ''}${button}</div>`;
}

/** Enter im Feld springt ins nächste Feld statt das Formular abzuschicken. */
function nextOnEnter(...inputs) {
  inputs.forEach((el, i) => {
    const next = inputs[i + 1];
    if (!next) return;
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); next.focus(); }
    });
  });
}

function locationSuggest(input) {
  attachSuggest(input, {
    source: (q) => {
      const mm = matcher(q);
      return store.locations()
        .filter((l) => (!q.trim() || mm(l)) && norm(l) !== norm(q))
        .map((l) => ({ label: l, value: l }));
    },
    onPick: (it) => { input.value = it.value; input.dispatchEvent(new Event('input', { bubbles: true })); },
  });
}

function rank(list, score, tiebreak) {
  return list
    .map((x) => ({ x, s: score(x) }))
    .filter((r) => r.s > 0)
    .sort((a, b) => b.s - a.s || tiebreak(a.x, b.x));
}

function notFound(kind = 'Seite') {
  return {
    title: 'Nicht gefunden',
    back: HOME,
    html: emptyBox(`${kind} nicht gefunden`, 'Der Eintrag wurde vielleicht gelöscht.',
      `<a class="btn btn-primary" href="${HOME}">Zur Startseite</a>`),
  };
}

// ======================================================================
// Suche (Startseite)
// ======================================================================

function viewSearch() {
  return {
    title: 'Konfektionierung',
    tab: 'suche',
    html: `
      <div class="searchbar">
        <label class="search-field">
          ${icon.search}
          <input id="q" type="search" value="${esc(state.query)}" placeholder="Auftrag, Artikel, Material …"
            aria-label="Suche nach Auftrag, Artikel, Material oder Lagerort"
            autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="search"
            ${prefs.numericSearch ? 'inputmode="numeric"' : ''}>
          <button type="button" class="icon-btn search-clear" id="q-clear" aria-label="Eingabe löschen"
            ${state.query ? '' : 'hidden'}>${icon.close}</button>
        </label>
        <button type="button" class="kbd-toggle" id="kbd"
          aria-label="${prefs.numericSearch ? 'Buchstaben-Tastatur verwenden' : 'Zahlen-Tastatur verwenden'}">
          ${prefs.numericSearch ? 'ABC' : '123'}
        </button>
      </div>
      <div id="results" aria-live="polite"></div>`,
    mount(root) {
      const input = $('#q', root);
      const clear = $('#q-clear', root);
      const kbd = $('#kbd', root);
      const draw = () => { $('#results', root).innerHTML = searchResults(state.query); };

      input.addEventListener('input', () => {
        state.query = input.value;
        clear.hidden = !input.value;
        draw();
      });
      input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const primary = $('#results [data-primary]', root);
        if (primary) go(primary.getAttribute('href'));
        else input.blur();
      });
      clear.addEventListener('click', () => {
        input.value = '';
        state.query = '';
        clear.hidden = true;
        draw();
        input.focus();
      });
      kbd.addEventListener('click', () => {
        prefs.numericSearch = !prefs.numericSearch;
        savePrefs();
        if (prefs.numericSearch) input.setAttribute('inputmode', 'numeric');
        else input.removeAttribute('inputmode');
        kbd.textContent = prefs.numericSearch ? 'ABC' : '123';
        kbd.setAttribute('aria-label', prefs.numericSearch ? 'Buchstaben-Tastatur verwenden' : 'Zahlen-Tastatur verwenden');
        input.blur();
        input.focus();
      });
      draw();
      if (matchMedia('(pointer: fine)').matches) input.focus();
      return draw;
    },
  };
}

function searchResults(q) {
  if (!q.trim()) return searchHome();
  const m = matcher(q);
  const orders = rank(store.orders(), (o) => Math.max(m(o.nr) * 10, m(store.fullNr(o.nr)) * 10, m(o.bestellnr) * 5, m(o.note)),
    (a, b) => natCmp(a.nr, b.nr));
  const arts = rank(store.articles(), (a) => Math.max(m(a.name), m(a.artNr)) * 10, (a, b) => natCmp(a.name, b.name));
  const mats = rank(store.materials(), (x) => Math.max(m(x.nr) * 10, m(x.description) * 2, m(x.location) * 2),
    (a, b) => locCmp(a.location, b.location));

  if (!orders.length && !arts.length && !mats.length) {
    return emptyBox('Nichts gefunden', `Kein Auftrag, Artikel oder Material passt zu „${esc(q.trim())}“.`,
      `<a class="btn btn-primary" href="#/auftrag/neu?nr=${encodeURIComponent(store.shortNr(q.trim()))}">${icon.plus}
        <span>Auftrag „${esc(q.trim())}“ anlegen</span></a>`);
  }

  const out = [];
  let primaryUsed = false;
  // Ein exakter (oder einziger) Treffer wird mit Enter direkt geöffnet.
  const isPrimary = (r, total) => {
    if (primaryUsed || !(total === 1 || r.s >= 30)) return false;
    primaryUsed = true;
    return true;
  };
  // Wenige Treffer: aufgeklappt mit Material + Lagerort. Viele: exakte aufgeklappt, Rest als Liste.
  const section = (title, results, card, compactRow) => {
    if (!results.length) return;
    out.push(sectionTitle(title, results.length));
    const expandAll = results.length <= 3;
    const expanded = expandAll ? results : results.filter((r) => r.s >= 30);
    const rest = expandAll ? [] : results.filter((r) => r.s < 30);
    out.push(expanded.map((r) => card(r.x, { primary: isPrimary(r, results.length) })).join(''));
    if (rest.length) {
      out.push(`<ul class="card list">${rest.slice(0, LIST_LIMIT).map((r) => compactRow(r.x)).join('')}</ul>`);
      if (rest.length > LIST_LIMIT) out.push(`<p class="hint center">… und ${rest.length - LIST_LIMIT} weitere. Suche genauer eingeben.</p>`);
    }
  };
  section('Aufträge', orders, orderCard, orderRow);
  section('Artikel', arts, articleCard, articleRow);
  if (mats.length) {
    out.push(sectionTitle('Material', mats.length));
    out.push(`<div class="card"><ul class="mats pad">${mats.slice(0, LIST_LIMIT).map(({ x }) => {
      const used = store.articlesWithMaterial(x.id).map((a) => esc(a.name));
      return materialRow(x, { note: used.length ? `für ${used.join(', ')}` : '' });
    }).join('')}</ul></div>`);
  }
  return out.join('');
}

function searchHome() {
  if (store.isEmpty()) {
    return `<div class="card intro">
      <h2>So funktioniert’s</h2>
      <ol class="steps">
        <li><b>Auftrag anlegen</b> und eine Artikelbezeichnung zuordnen (z. B. „5er“, „200er“).</li>
        <li><b>Material hinterlegen:</b> beim Artikel die Artikelnummern der Materialien eintragen – Beschreibung und Lagerort optional.</li>
        <li><b>Im Lager:</b> Auftragsnummer eintippen, sehen was wo liegt, und mit <b>Entnehmen</b> auf die Bestellliste setzen.</li>
      </ol>
      <a class="btn btn-primary btn-block" href="#/auftrag/neu">${icon.plus}<span>Ersten Auftrag anlegen</span></a>
    </div>`;
  }
  const working = store.orders().filter((o) => store.orderStatus(o) === 'arbeit').sort(byStatusThenNewest);
  const queued = store.orders().filter((o) => store.orderStatus(o) === 'naechstes').sort(byStatusThenNewest);
  const recent = prefs.recent.map(store.getOrder)
    .filter((o) => o && !['arbeit', 'naechstes'].includes(store.orderStatus(o))).slice(0, 5);
  const open = store.orderlist().filter((e) => e.status === 'offen');
  const noMaterial = store.articles().filter((a) => !(a.materialIds || []).length).length;
  const noLocation = store.materials().filter((m) => !m.location).length;
  const todo = [
    open.length && row({ href: '#/bestellliste', title: esc(`${plural(open.length, 'Position', 'Positionen')} auf der Bestellliste`), sub: 'Entnommenes Material nachbestellen' }),
    noMaterial && row({ href: '#/artikel?offen=1', title: esc(`${plural(noMaterial, 'Artikel', 'Artikel')} ohne Material`), sub: 'Materialien hinterlegen' }),
    noLocation && row({ href: '#/material?offen=1', title: esc(`${plural(noLocation, 'Material', 'Materialien')} ohne Lagerort`), sub: 'Lagerort eintragen' }),
  ].filter(Boolean);
  const coll = store.collected();
  const collOrders = new Set(coll.map((d) => d.orderId)).size;
  const todayNotes = store.deliveriesOn(store.localDate()).filter((d) => d.no);
  const todayBox = coll.length || todayNotes.length ? `${sectionTitle('Fertig gemeldet')}<ul class="card list">${row({
    href: '#/lieferscheine',
    title: esc(coll.length
      ? `Gesammelt: ${palLabel(coll.reduce((s, d) => s + store.deliveryPallets(d), 0))} · ${fmtN(coll.reduce((s, d) => s + store.deliveryQty(d), 0))} Satz`
      : `Heute: ${palLabel(todayNotes.reduce((s, d) => s + store.deliveryPallets(d), 0))} · ${fmtN(todayNotes.reduce((s, d) => s + store.deliveryQty(d), 0))} Satz`),
    sub: esc(coll.length ? `${plural(collOrders, 'Auftrag', 'Aufträge')} noch ohne Lieferschein` : 'Alle Lieferscheine erstellt'),
    tag: coll.length ? `<span class="tag tag-warn">${collOrders} offen</span>` : '',
  })}</ul>` : '';
  return `
    ${todayBox}
    ${working.length ? `${sectionTitle('In Arbeit', working.length)}<ul class="card list">${working.map(orderRow).join('')}</ul>` : ''}
    ${queued.length ? `${sectionTitle('Als nächstes', queued.length)}<ul class="card list">${queued.map(orderRow).join('')}</ul>` : ''}
    ${recent.length ? `${sectionTitle('Zuletzt angesehen')}<ul class="card list">${recent.map(orderRow).join('')}</ul>` : ''}
    ${!working.length && !queued.length && !recent.length ? '<p class="hint center">Auftragsnummer, Artikelbezeichnung, Artikelnummer oder Lagerort eintippen.</p>' : ''}
    ${todo.length ? `${sectionTitle('Zu erledigen')}<ul class="card list">${todo.join('')}</ul>` : ''}
    <div class="btn-pair"><a class="btn btn-secondary" href="#/auftrag/neu">${icon.plus}<span>Neuer Auftrag</span></a>
      <a class="btn btn-secondary" href="#/bestellung">${icon.pdf}<span>Bestell-PDF</span></a></div>`;
}

// ======================================================================
// Aufträge
// ======================================================================

function viewOrders() {
  return {
    title: 'Aufträge',
    tab: 'auftraege',
    html: `<div class="seg kind-seg" role="group" aria-label="Auftragsart" id="kind-seg"></div>
      ${filterField('Aufträge filtern …', 'auftraege')}<div class="chips-row" id="status-filter"></div><div id="list"></div>
      <a class="fab" href="#/auftrag/neu" aria-label="Neuer Auftrag">${icon.plus}</a>`,
    mount(root) {
      const draw = () => {
        const q = state.filter.auftraege;
        const m = matcher(q);
        // Umschalter: Kugelschreiber-Aufträge (Artikel als „Kuli“ markiert) getrennt von den übrigen
        const kuli = store.orders().filter(store.isKuliOrder);
        const kind = kuli.length && prefs.orderKind === 'kuli' ? 'kuli' : 'standard';
        $('#kind-seg', root).hidden = !kuli.length;
        $('#kind-seg', root).innerHTML = kuli.length ? [['standard', 'Aufträge', store.orders().length - kuli.length], ['kuli', 'Kulis', kuli.length]]
          .map(([k, l, n]) => `<button type="button" data-kind="${k}" aria-pressed="${k === kind}">${l} <b>${n}</b></button>`).join('') : '';
        const all = store.orders().filter((o) => store.isKuliOrder(o) === (kind === 'kuli'));
        const count = (s) => all.filter((o) => s === 'alle' || store.orderStatus(o) === s).length;
        const current = prefs.orderFilter || 'alle';
        $('#status-filter', root).innerHTML = ['alle', ...store.ORDER_STATUSES].map((s) => `
          <button type="button" class="chip-btn${s !== 'alle' ? ` st-${s}` : ''}" data-filter="${s}" aria-pressed="${s === current}">
            ${s === 'alle' ? 'Alle' : STATUS_LABEL[s]} <b>${count(s)}</b></button>`).join('');
        let list = all.filter((o) => current === 'alle' || store.orderStatus(o) === current).sort(byStatusThenNewest);
        if (q.trim()) list = list.filter((o) => m(o.nr) || m(o.note) || m(store.getArticle(o.articleId)?.name));
        $('#list', root).innerHTML = list.length
          ? `<ul class="card list">${list.map(orderRow).join('')}</ul>`
          : all.length
            ? emptyBox('Keine Treffer', 'Filter anpassen oder löschen.')
            : emptyBox('Noch keine Aufträge', 'Tippe auf <b>+</b>, um den ersten Auftrag anzulegen.');
      };
      $('#status-filter', root).addEventListener('click', (e) => {
        const b = e.target.closest('[data-filter]');
        if (!b) return;
        prefs.orderFilter = b.dataset.filter;
        savePrefs();
        draw();
      });
      $('#kind-seg', root).addEventListener('click', (e) => {
        const b = e.target.closest('[data-kind]');
        if (!b) return;
        prefs.orderKind = b.dataset.kind;
        savePrefs();
        draw();
      });
      bindFilter(root, 'auftraege', draw);
      draw();
      return draw;
    },
  };
}

function viewOrder(id) {
  const o = store.getOrder(id);
  if (!o) return notFound('Auftrag');
  rememberOrder(o.id);
  const a = store.getArticle(o.articleId);
  return {
    title: 'Auftrag',
    back: '#/auftraege',
    tab: 'auftraege',
    action: editAction(`#/auftrag/${o.id}/bearbeiten`, 'Auftrag bearbeiten'),
    html: `
      <div class="detail-head has-side">
        <div class="detail-main">
          <span class="eyebrow">Auftrag</span>
          <div class="detail-title">${nrHtml(o.nr)}</div>
          ${o.bestellnr ? `<div class="detail-sub">Bestellnummer ${esc(o.bestellnr)}</div>` : ''}
          ${o.note ? `<div class="detail-sub">${esc(o.note)}</div>` : ''}
        </div>
        ${labelButton(o, { big: true })}
      </div>
      ${statusSeg(store.orderStatus(o))}
      <div id="after-pick"></div>
      ${afterInfo(o)}
      ${nextBox(o)}
      ${palletBox(o)}
      ${a ? `<div class="card">${articleBlock(a)}</div>
        <a class="btn btn-secondary btn-block" href="#/artikel/${a.id}/material/neu">${icon.plus}<span>Material zu „${esc(a.name)}“ hinzufügen</span></a>`
        : emptyBox('Kein Artikel zugeordnet', 'Ordne dem Auftrag eine Artikelbezeichnung zu.',
          `<a class="btn btn-primary" href="#/auftrag/${o.id}/bearbeiten">Artikel zuordnen</a>`)}`,
    mount(root) {
      bindPalletBox(root, o);
      const pick = $('#after-pick', root);
      $('.status-seg', root).addEventListener('click', (e) => {
        const b = e.target.closest('[data-status]');
        if (!b) return;
        const status = b.dataset.status;
        if (status === 'naechstes') { queueOrder(o, pick); return; }
        const nexts = store.nextOrders(o.id);
        const wasRunning = store.orderStatus(o) === 'arbeit';
        store.setOrderStatus(o.id, status);
        if (status === 'fertig' && wasRunning && nexts.length) {
          const n = nexts[0];
          toast(`${o.nr} abgeschlossen`, 'ok', { label: `${n.nr} starten`, run: () => startOrder(n) });
        } else {
          toast(`Auftrag ${o.nr}: ${STATUS_LABEL[status]}`);
        }
      });
      pick.addEventListener('click', (e) => {
        const b = e.target.closest('[data-after]');
        if (!b) return;
        setQueued(o, b.dataset.after);
      });

      $('.next-box', root)?.addEventListener('click', (e) => {
        const start = e.target.closest('[data-start]');
        const unlink = e.target.closest('[data-unlink]');
        if (start) {
          const n = store.getOrder(start.dataset.start);
          if (!n) return;
          const stillRunning = store.orderStatus(o) === 'arbeit';
          startOrder(n);
          go(`#/auftrag/${n.id}`);
          if (stillRunning) {
            toast(`${n.nr} gestartet`, 'ok', { label: `${o.nr} abschließen`, run: () => {
              store.setOrderStatus(o.id, 'fertig');
              toast(`${o.nr} abgeschlossen`);
            } });
          }
        }
        if (unlink) {
          const n = store.getOrder(unlink.dataset.unlink);
          if (!n) return;
          store.setOrderStatus(n.id, 'neu');
          toast(`${n.nr}: wieder „Nicht begonnen“`, 'ok', { label: 'Rückgängig', run: () => setQueued(n, o.id, false) });
        }
      });

      const input = $('#next-in', root);
      if (input) {
        const hint = $('#next-hint', root);
        const candidates = () => store.orders().filter((x) => x.id !== o.id
          && ['neu', 'naechstes'].includes(store.orderStatus(x)) && !(store.orderStatus(x) === 'naechstes' && x.after === o.id));
        const choose = (x) => { input.value = ''; hint.hidden = true; input.blur(); setQueued(x, o.id); };
        const newHref = () => `#/auftrag/neu?nr=${encodeURIComponent(input.value.trim())}&nach=${o.id}`;
        attachSuggest(input, {
          source: (q) => {
            const m = matcher(q);
            return rank(candidates(), (x) => (q.trim() ? m(x.nr) || m(x.note) || m(store.getArticle(x.articleId)?.name) : 1), byStatusThenNewest)
              .map(({ x }) => ({ label: x.nr, sub: [orderSummary(x), STATUS_LABEL[store.orderStatus(x)]].filter(Boolean).join(' · '), order: x }));
          },
          onPick: (it) => choose(it.order),
          max: 8,
        });
        input.addEventListener('input', () => {
          const q = input.value.trim();
          hint.hidden = !q || Boolean(store.findOrderByNr(q));
          hint.innerHTML = `Auftrag „${esc(q)}“ gibt es noch nicht. <a href="${esc(newHref())}">Neu anlegen</a>`;
        });
        input.addEventListener('keydown', (e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          const q = input.value.trim();
          if (!q) return;
          const x = store.findOrderByNr(q);
          if (x && x.id !== o.id) choose(x);
          else if (!x) go(newHref());
        });
      }

      // Daten von anderen Handys: neu zeichnen, außer man tippt gerade einen Auftrag ein.
      return () => {
        if (input && document.activeElement === input) return;
        const y = window.scrollY;
        render();
        window.scrollTo(0, y);
      };
    },
  };
}

/** Hinweis am Auftrag „Als nächstes“: nach welchem Auftrag er drankommt. */
function afterInfo(o) {
  if (store.orderStatus(o) !== 'naechstes') return '';
  const pre = predecessor(o);
  if (!pre) return '<p class="context">Kommt als nächstes dran (ohne festen Vorgänger).</p>';
  const queue = store.nextOrders(pre.id);
  const pos = queue.findIndex((x) => x.id === o.id);
  return `<a class="card after-info" href="#/auftrag/${pre.id}">
    ${icon.next}<span class="after-main"><span class="after-label">${pos > 0 ? `${pos + 1}. nach` : 'Kommt nach'}</span>
    <b>${esc(pre.nr)}</b>${orderSummary(pre) ? `<span class="after-sub">${esc(orderSummary(pre))}</span>` : ''}</span>
    ${statusPill(pre)}</a>`;
}

/** Am laufenden Auftrag: welcher Auftrag danach kommt (+ festlegen). */
function nextBox(o) {
  const running = store.orderStatus(o) === 'arbeit';
  const nexts = store.orderStatus(o) === 'naechstes' ? [] : store.nextOrders(o.id);
  if (!running && !nexts.length) return '';
  const items = nexts.map((n, i) => `<li class="next-item">
      <a class="next-main" href="#/auftrag/${n.id}">
        <span class="next-nr">${nexts.length > 1 ? `<span class="next-pos">${i + 1}.</span>` : ''}${esc(n.nr)}</span>
        ${orderSummary(n) ? `<span class="next-sub">${esc(orderSummary(n))}</span>` : ''}
      </a>
      <button type="button" class="btn btn-next" data-start="${n.id}">Starten</button>
      <button type="button" class="icon-btn next-x" data-unlink="${n.id}" aria-label="${esc(n.nr)} nicht mehr als nächstes" title="Entfernen">${icon.close}</button>
    </li>`).join('');
  return `<section class="card next-box">
    <div class="next-head">${icon.next}<span>Als nächstes</span></div>
    ${items ? `<ul class="next-list">${items}</ul>` : ''}
    ${running ? `<div class="next-add"><div class="suggest-wrap"><input id="next-in" class="input" placeholder="${nexts.length ? 'Weiteren Auftrag danach …' : 'Nächsten Auftrag wählen …'}" aria-label="Nächsten Auftrag wählen" ${CODE_ATTRS} enterkeyhint="done"></div>
      <p class="hint" id="next-hint" hidden></p></div>` : ''}
  </section>`;
}

function setQueued(o, after, notify = true) {
  store.setOrderStatus(o.id, 'naechstes', { after });
  if (!notify) return;
  const pre = after ? store.getOrder(after) : null;
  toast(pre ? `${o.nr} kommt nach ${pre.nr}` : `${o.nr}: Als nächstes`);
}

function startOrder(n) {
  store.setOrderStatus(n.id, 'arbeit');
  toast(`Auftrag ${n.nr}: In Arbeit`);
}

/** „Als nächstes“ gewählt: an den laufenden Auftrag koppeln (bei mehreren nachfragen). */
function queueOrder(o, pick) {
  const running = runningOrders(o.id);
  if (running.length === 1) { setQueued(o, running[0].id); return; }
  if (!running.length) { setQueued(o, ''); return; }
  pick.innerHTML = `<div class="card after-pick">
    <p class="after-q">Nach welchem laufenden Auftrag?</p>
    ${running.map((r) => `<button type="button" class="btn btn-secondary btn-block" data-after="${r.id}">
      <span><b>${esc(r.nr)}</b>${orderSummary(r) ? ` · ${esc(orderSummary(r))}` : ''}</span></button>`).join('')}
    <button type="button" class="btn btn-secondary btn-block" data-after="">Keinem bestimmten</button>
  </div>`;
  pick.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function viewOrderEdit(id, query) {
  const o = id ? store.getOrder(id) : null;
  if (id && !o) return notFound('Auftrag');
  const params = new URLSearchParams(query || '');
  const presetNr = params.get('nr') || '';
  const presetAfter = store.getOrder(params.get('nach') || '')?.id || '';
  const currentArticle = o ? store.getArticle(o.articleId) : null;
  const initialStatus = presetAfter ? 'naechstes' : store.orderStatus(o);
  // „Kommt nach“: laufende Aufträge + ein evtl. schon gewählter (auch wenn er nicht mehr läuft)
  const afterOptions = runningOrders(o?.id);
  const keepAfter = presetAfter || o?.after || '';
  if (keepAfter && !afterOptions.some((x) => x.id === keepAfter) && store.getOrder(keepAfter)) afterOptions.push(store.getOrder(keepAfter));
  const initialAfter = presetAfter || (o && store.orderStatus(o) === 'naechstes' ? o.after || ''
    : afterOptions.length === 1 ? afterOptions[0].id : '');

  return {
    title: o ? 'Auftrag bearbeiten' : 'Neuer Auftrag',
    back: o ? `#/auftrag/${o.id}` : presetAfter ? `#/auftrag/${presetAfter}` : '#/auftraege',
    tab: 'auftraege',
    form: true,
    html: `
      ${o ? '' : `<a class="btn btn-secondary btn-block imp-link" href="#/bestellung">${icon.pdf}<span>Aus Bestell-PDF einlesen</span></a>`}
      <form class="card form" id="f" novalidate>
        <div class="field">
          <label for="nr">Auftragsnummer</label>
          <div class="input-prefix"><span>${store.ORDER_PREFIX}</span>
            <input id="nr" class="input" value="${esc(o?.nr ?? store.shortNr(presetNr))}" placeholder="231084" maxlength="12" inputmode="numeric" ${CODE_ATTRS} enterkeyhint="next"></div>
        </div>
        ${field({ id: 'art', label: 'Artikel', value: currentArticle?.name, placeholder: 'Bezeichnung oder Artikelnummer', attrs: 'autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="next"', suggest: true })}
        <div id="art-preview"></div>
        <div class="two-col">
          ${field({ id: 'menge', label: 'Satz im Auftrag', optional: true, value: o?.menge ?? '', placeholder: 'z. B. 1872', attrs: 'inputmode="numeric" autocomplete="off" enterkeyhint="next"' })}
          ${field({ id: 'bestellnr', label: 'Bestellnummer', optional: true, value: o?.bestellnr, placeholder: 'z. B. 630-197844', attrs: `${CODE_ATTRS} enterkeyhint="next"` })}
        </div>
        ${o ? field({ id: 'prev', label: 'Bereits geliefert vor der App', optional: true, value: o.prevQty ?? '', placeholder: 'Satz aus dem alten System',
    attrs: 'inputmode="numeric" autocomplete="off"', hint: 'Zählt im Fortschritt und auf dem Lieferschein bei „Gesamtliefermenge bisher“ – kein Lieferschein, wird nicht abgerechnet.' }) : ''}
        ${field({ id: 'note', label: 'Notiz', optional: true, value: o?.note, placeholder: 'z. B. Kunde', attrs: 'autocomplete="off" enterkeyhint="done"' })}
        <div class="field"><span class="label">Status</span>${statusSeg(initialStatus)}</div>
        <div class="field" id="after-field"${initialStatus === 'naechstes' ? '' : ' hidden'}>
          <label for="after">Kommt nach</label>
          <select id="after" class="input">
            <option value="">– keinem bestimmten Auftrag –</option>
            ${afterOptions.map((x) => `<option value="${x.id}"${x.id === initialAfter ? ' selected' : ''}>${esc(x.nr)}${orderSummary(x) ? ` · ${esc(orderSummary(x))}` : ''} (${STATUS_LABEL[store.orderStatus(x)]})</option>`).join('')}
          </select>
        </div>
        <p class="form-error" id="err" role="alert"></p>
        <button class="btn btn-primary btn-block" type="submit">Speichern</button>
      </form>
      ${o ? deleteButton('Auftrag löschen') : ''}`,
    mount(root) {
      const nr = $('#nr', root);
      const art = $('#art', root);
      const note = $('#note', root);
      const hint = art.closest('.field').querySelector('.hint');

      // Vorschau: welche Materialien hängen an der gewählten Artikelbezeichnung?
      const preview = () => {
        const a = store.findArticle(art.value);
        const box = $('#art-preview', root);
        if (a) {
          const mats = sortedMaterials(a);
          hint.hidden = true;
          box.innerHTML = mats.length
            ? `<ul class="mats preview">${mats.map((m) => materialRow(m, { take: false })).join('')}</ul>`
            : '<p class="hint preview-empty">Für diesen Artikel ist noch kein Material hinterlegt.</p>';
        } else {
          box.innerHTML = '';
          hint.hidden = !art.value.trim();
          hint.textContent = `„${art.value.trim()}“ ist neu und wird beim Speichern angelegt.`;
        }
      };
      attachSuggest(art, {
        source: (q) => {
          const m = matcher(q);
          return rank(store.articles(), (a) => (q.trim() ? Math.max(m(a.name), m(a.artNr)) : 1), (x, y) => natCmp(x.name, y.name))
            .filter(({ x }) => norm(x.name) !== norm(q) && norm(x.artNr) !== norm(q))
            .map(({ x }) => ({
              label: x.name,
              sub: [x.artNr ? `Nr. ${x.artNr}` : 'ohne Artikelnummer', plural((x.materialIds || []).length, 'Material', 'Materialien')].join(' · '),
              name: x.name,
            }));
        },
        onPick: (it) => { art.value = it.name; preview(); note.focus(); },
        max: 12,
      });
      art.addEventListener('input', preview);
      nextOnEnter(nr, art, $('#menge', root), $('#bestellnr', root), note);

      let status = initialStatus;
      const seg = $('.status-seg', root);
      seg.addEventListener('click', (e) => {
        const b = e.target.closest('[data-status]');
        if (!b) return;
        status = b.dataset.status;
        $$('[data-status]', seg).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        $('#after-field', root).hidden = status !== 'naechstes';
      });

      $('#f', root).addEventListener('submit', (e) => {
        e.preventDefault();
        try {
          const after = status === 'naechstes' ? $('#after', root).value : '';
          const saved = store.saveOrder({ id: o?.id, nr: nr.value, note: note.value, articleName: art.value, status, after,
            menge: $('#menge', root).value, bestellnr: $('#bestellnr', root).value,
            ...($('#prev', root) ? { prevQty: $('#prev', root).value } : {}) });
          toast(presetAfter && after === presetAfter ? `${saved.nr} kommt nach ${store.getOrder(after)?.nr}` : 'Auftrag gespeichert');
          if (o || (presetAfter && after === presetAfter)) back(o ? `#/auftrag/${saved.id}` : `#/auftrag/${presetAfter}`);
          else replace(`#/auftrag/${saved.id}`);
        } catch (ex) {
          $('#err', root).textContent = ex.message;
        }
      });
      $('#del', root)?.addEventListener('click', () => {
        const blocker = store.deleteOrderBlocker(o.id);
        if (blocker) { $('#err', root).textContent = blocker; return; }
        if (!confirm(`Auftrag ${o.nr} löschen?\n\nArtikel und Materialien bleiben erhalten.`)) return;
        try { store.deleteOrder(o.id); } catch (ex) { $('#err', root).textContent = ex.message; return; }
        toast('Auftrag gelöscht');
        replace('#/auftraege');
      });

      preview();
      if (!o) (presetNr ? art : nr).focus();
    },
  };
}

// ======================================================================
// Artikel
// ======================================================================

/** Umschalter Artikel ↔ Material (beide unter dem Tab „Artikel“). */
const pageSeg = (current) => `<nav class="seg page-seg" aria-label="Ansicht">
  <a href="#/artikel" aria-pressed="${current === 'artikel'}">Artikel</a>
  <a href="#/material" aria-pressed="${current === 'material'}">Material</a></nav>`;

// ======================================================================
// Bestellung (PDF) einlesen: Auftrag + Artikel + Materialien + Pläne in einem Schritt
// ======================================================================

let imp = null; // { fileName, bytes, numPages, d, thumbs, choice, picked, form } – bleibt bis zum Übernehmen erhalten
const materialByDigits = (d) => (d ? store.materials().find((m) => digits(m.nr) === d) : undefined);
const articleByArtNr = (nr) => (nr ? store.findArticleByNr(nr) || store.articles().find((a) => digits(a.artNr) && digits(a.artNr) === nr) : undefined);

/** Ziel-Artikel: per Artikelnummer gefunden, gewählter vorhandener oder null (= neu anlegen). */
function impTarget() {
  return articleByArtNr(imp.d.artNr) || (imp.choice && imp.choice !== 'neu' ? store.getArticle(imp.choice) : null) || null;
}

/**
 * Alle Artikel für die Suche „Vorhandenen Artikel wählen“: mit Suchtext nach Treffer (Bezeichnung/Nummer),
 * sonst nach Anzahl passender Materialien. Artikel mit anderer Nummer sind sichtbar, aber nicht wählbar.
 */
function impCandidates(q = '') {
  const want = new Set(imp.d.bom.map((b) => b.nr));
  const m = matcher(q);
  return store.articles()
    .map((a) => ({
      a,
      hits: store.articleMaterials(a).filter((x) => want.has(digits(x.nr))).length,
      score: q.trim() ? Math.max(m(a.name), m(a.artNr)) : 1,
    }))
    .filter((x) => x.score > 0)
    .sort((x, y) => y.score - x.score || Number(Boolean(x.a.artNr)) - Number(Boolean(y.a.artNr)) || y.hits - x.hits || natCmp(x.a.name, y.a.name));
}

function impMaterialRows(target) {
  const have = new Set(store.articleMaterials(target).map((m) => digits(m.nr)));
  return imp.d.bom.map((b) => {
    const known = materialByDigits(b.nr);
    const attached = have.has(b.nr);
    const pick = imp.picked.mat[b.nr];
    const checked = attached || (pick ?? false);
    const tag = attached ? '<span class="tag tag-ok">schon dabei</span>'
      : known ? `<span class="tag">im Lager${known.location ? ` · ${esc(known.location)}` : ''}</span>`
        : '<span class="tag tag-warn">neu</span>';
    const kind = b.type === 'EK' ? 'Einkaufsteil' : b.type === 'Fertigung' ? 'Fertigungsteil' : '';
    return `<label class="pick-row"><input type="checkbox" data-mat="${b.nr}" ${checked ? 'checked' : ''} ${attached ? 'disabled' : ''}>
      <span class="pick-main"><b>${esc(known?.description || b.description)}</b>
        <small>${esc([b.display, kind].filter(Boolean).join(' · '))}</small></span>${tag}</label>`;
  }).join('');
}

function impPlanRows(target) {
  const names = new Set(store.articleFiles(target).map((f) => norm(f.name)));
  return imp.d.plans.map((p, i) => {
    const exists = names.has(norm(p.name));
    const checked = imp.picked.plan[i] ?? false; // nichts vorab anhaken – selbst auswählen
    return `<label class="pick-row"><input type="checkbox" data-plan="${i}" ${checked ? 'checked' : ''}>
      ${imp.thumbs[i] ? `<img class="imp-thumb" src="${imp.thumbs[i]}" alt="">` : `<span class="imp-thumb">${icon.pdf}</span>`}
      <span class="pick-main"><b>${esc(p.name)}</b>
        <small>${esc(`${p.pages.length === 1 ? 'Seite' : 'Seiten'} ${p.pages.join(', ')}${p.nr ? ` · ${p.nr}` : ''}`)}</small></span>
      ${exists ? '<span class="tag tag-ok">schon da</span>' : ''}</label>`;
  }).join('');
}

function impArticleBox(target) {
  const d = imp.d;
  const diff = (a) => [
    d.perPallet && a.perPallet && a.perPallet !== d.perPallet
      ? `<p class="notice notice-soft">Laut Bestellung ${fmtN(d.perPallet)} Satz pro Palette, am Artikel ${fmtN(a.perPallet)} – wird nicht geändert.</p>` : '',
    d.perPallet && !a.perPallet ? `<p class="hint">Satz pro Palette fehlt am Artikel – wird mit ${fmtN(d.perPallet)} ergänzt.</p>` : '',
  ].join('');
  const byNr = articleByArtNr(d.artNr);
  if (byNr) {
    return `<p class="notice notice-ok">Artikelnummer ${esc(d.artNr)} gibt es schon: <a href="#/artikel/${byNr.id}"><b>${esc(byNr.name)}</b></a></p>${diff(byNr)}`;
  }
  const head = `<p class="imp-art-head">Artikelnummer <b>${esc(d.artNr || '–')}</b> ist noch unbekannt – „${esc(d.name)}“</p>`;
  const change = (label) => `<button type="button" class="link-btn imp-change" id="imp-change">${esc(label)}</button>`;
  // Vorhandener Artikel gewählt
  if (target) {
    return `${head}
      <p class="notice notice-ok">„${esc(target.name)}“ bekommt die Artikelnummer ${esc(d.artNr)}.</p>${diff(target)}
      ${change('Anderen Artikel wählen')}`;
  }
  // Neuer Artikel
  if (imp.choice === 'neu') {
    return `${head}
      ${field({ id: 'imp-name', label: 'Artikelbezeichnung', value: imp.form?.name ?? d.name, attrs: 'autocomplete="off" autocorrect="off" spellcheck="false"' })}
      <div class="two-col">
        ${field({ id: 'imp-artnr', label: 'Artikelnummer', value: imp.form?.artNr ?? d.artNr, attrs: CODE_ATTRS })}
        ${field({ id: 'imp-per', label: 'Satz pro Palette', value: imp.form?.per ?? d.perPallet ?? '', attrs: 'inputmode="numeric" autocomplete="off"' })}
      </div>
      ${change('Doch vorhandenen Artikel wählen')}`;
  }
  // Noch nichts gewählt: suchen oder neu anlegen
  const best = impCandidates().find((x) => !x.a.artNr && x.hits >= 2);
  return `${head}
    <div class="field">
      <label for="imp-search">Vorhandenem Artikel die Nummer geben</label>
      <div class="suggest-wrap"><input id="imp-search" class="input" type="search" placeholder="Bezeichnung oder Nummer" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="search"></div>
      <p class="hint" id="imp-search-hint">${best ? `Vorschlag: <b>${esc(best.a.name)}</b> hat schon ${best.hits} dieser Materialien – evtl. derselbe Artikel.` : 'Antippen zeigt die passendsten Artikel zuerst.'}</p>
    </div>
    <button type="button" class="btn btn-secondary btn-block" id="imp-new">${icon.plus}<span>Neuen Artikel anlegen</span></button>`;
}

function impPriceNote(target) {
  const d = imp.d;
  if (!IS_BILLING || !d.price) return '';
  const cur = target ? store.currentPrice(target.id) : null;
  const t = (n) => n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  if (cur == null) return `<p class="notice notice-soft">Preis laut Bestellung: <b>${t(d.price)} €</b> je Satz – am Artikel ist noch kein Preis hinterlegt.</p>`;
  if (Math.abs(cur - d.price) > 0.00005) return `<p class="notice notice-soft">Preis laut Bestellung <b>${t(d.price)} €</b>, am Artikel <b>${t(cur)} €</b> je Satz – wird nicht geändert.</p>`;
  return `<p class="hint">Preis ${t(d.price)} € je Satz stimmt mit dem Artikel überein.</p>`;
}

function viewOrderImport() {
  const base = { title: 'Bestellung einlesen', back: '#/auftraege', tab: 'auftraege', form: true };
  if (!imp) {
    return {
      ...base,
      html: `
        <div class="card box imp-drop" id="drop">
          <p>Eppendorf-Bestellung als PDF wählen. Die App liest <b>Auftrag, Bestellnummer, Menge und Artikel</b>,
            schlägt die <b>Materialien aus der Stückliste</b> vor und legt <b>Beladungsplan und Packplan</b> als Packhinweise ab.</p>
          <p class="hint">Vor dem Anlegen wird alles angezeigt und kann geändert werden.</p>
          <label class="btn btn-primary btn-block imp-pick">${icon.pdf}<span>Bestell-PDF wählen</span>
            <input type="file" id="imp-file" accept="application/pdf,.pdf" hidden></label>
          <p class="form-error" id="err" role="alert"></p>
        </div>`,
      mount(root) {
        const drop = $('#drop', root);
        const read = async (file) => {
          if (!file) return;
          const err = $('#err', root);
          err.textContent = '';
          if (!(isPdf(file) || /\.pdf$/i.test(file.name))) { err.textContent = 'Bitte eine PDF-Datei wählen.'; return; }
          drop.classList.add('is-busy');
          err.innerHTML = '<span class="spinner small"></span> PDF wird gelesen …';
          try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            const { readPdfText, parseOrderPages, pdfThumb } = await import('./bestellung.js');
            const t = await readPdfText(bytes);
            const d = parseOrderPages(t.pages, file.name);
            if (!d.nr && !d.artNr && !d.bom.length) throw new Error('In diesem PDF wurde keine Bestellung erkannt (kein Auftrag, kein Artikel, keine Stückliste).');
            const thumbs = await Promise.all(d.plans.map((p) => pdfThumb(bytes, p.pages[0]).catch(() => '')));
            imp = { fileName: file.name, bytes, numPages: t.numPages, d, thumbs, choice: '', picked: { mat: {}, plan: {} }, form: null };
            render(); // Artikel wird nur per Artikelnummer automatisch gewählt, sonst wählt man selbst

          } catch (ex) {
            err.textContent = ex.message || String(ex);
            drop.classList.remove('is-busy');
          }
        };
        $('#imp-file', root).addEventListener('change', (e) => read(e.target.files[0]));
        drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('is-over'); });
        drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
        drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('is-over'); read(e.dataTransfer.files[0]); });
      },
    };
  }

  const d = imp.d;
  const existing = d.nr ? store.findOrderByNr(imp.form?.nr ?? d.nr) : null;
  const target = impTarget();
  return {
    ...base,
    html: `
      <div class="card imp-file">${icon.pdf}<span class="imp-file-name"><b>${esc(imp.fileName)}</b><small>${plural(imp.numPages, 'Seite', 'Seiten')}</small></span>
        <button type="button" class="btn btn-secondary btn-small" id="imp-reset">Andere Datei</button></div>

      ${sectionTitle('Auftrag')}
      <div class="card form">
        <div class="field">
          <label for="imp-nr">Auftragsnummer</label>
          <div class="input-prefix"><span>${store.ORDER_PREFIX}</span>
            <input id="imp-nr" class="input" value="${esc(imp.form?.nr ?? d.nr)}" maxlength="12" inputmode="numeric" ${CODE_ATTRS}></div>
        </div>
        <div class="two-col">
          ${field({ id: 'imp-menge', label: 'Satz im Auftrag', value: imp.form?.menge ?? d.menge ?? '', attrs: 'inputmode="numeric" autocomplete="off"' })}
          ${field({ id: 'imp-best', label: 'Bestellnummer', value: imp.form?.best ?? d.bestellnr, attrs: CODE_ATTRS })}
        </div>
        ${existing ? `<p class="notice">Auftrag <a href="#/auftrag/${existing.id}"><b>${esc(existing.nr)}</b></a> gibt es schon (${STATUS_LABEL[store.orderStatus(existing)]}).
          Übernommen werden Bestellnummer, Menge und Artikel – Status, Etiketten und gemeldete Paletten bleiben.</p>` : ''}
        ${impPriceNote(target)}
      </div>

      ${sectionTitle('Artikel')}
      <div class="card form" id="imp-art">${impArticleBox(target)}</div>

      ${d.bom.length ? `${sectionTitle('Materialien aus der Stückliste', d.bom.length)}
        <div class="card pick-list imp-list" id="imp-mats">${impMaterialRows(target)}</div>
        <p class="hint">Gewünschte Materialien anhaken. Neues Material wird ohne Lagerort angelegt, vorhandenes behält seinen Lagerort.</p>` : ''}

      ${d.plans.length ? `${sectionTitle('Pläne als Packhinweise', d.plans.length)}
        <div class="card pick-list imp-list" id="imp-plans">${impPlanRows(target)}</div>
        <p class="hint">Gewünschte Pläne anhaken – sie werden als eigene PDF an den Artikel gehängt.</p>` : '<p class="hint">Kein Beladungsplan / Packplan im PDF gefunden.</p>'}

      <p class="form-error" id="err" role="alert"></p>
      <button type="button" class="btn btn-primary btn-block" id="imp-go">${icon.check}<span>${existing ? 'Übernehmen' : 'Alles anlegen'}</span></button>`,
    mount(root) {
      const keepForm = () => {
        imp.form = {
          nr: $('#imp-nr', root).value, menge: $('#imp-menge', root).value, best: $('#imp-best', root).value,
          name: $('#imp-name', root)?.value ?? imp.form?.name, artNr: $('#imp-artnr', root)?.value ?? imp.form?.artNr,
          per: $('#imp-per', root)?.value ?? imp.form?.per,
        };
      };
      const rerender = () => { keepForm(); const y = window.scrollY; render(); window.scrollTo(0, y); };
      // genau ein Handler (root = #main bleibt beim Neuzeichnen bestehen → addEventListener würde sich ansammeln)
      root.onchange = (e) => {
        const el = e.target;
        if (el.dataset.mat) imp.picked.mat[el.dataset.mat] = el.checked;
        if (el.dataset.plan) imp.picked.plan[el.dataset.plan] = el.checked;
        if (el.id === 'imp-nr') rerender();
      };
      // Artikel wählen: suchen (alle Artikel) oder neu anlegen
      const setChoice = (c) => { imp.choice = c; imp.picked = { mat: {}, plan: {} }; rerender(); };
      $('#imp-new', root)?.addEventListener('click', () => setChoice('neu'));
      $('#imp-change', root)?.addEventListener('click', () => setChoice(''));
      const search = $('#imp-search', root);
      if (search) {
        attachSuggest(search, {
          source: (q) => impCandidates(q).map(({ a, hits }) => ({
            label: a.name,
            sub: [a.artNr ? `hat schon Nr. ${a.artNr}` : 'ohne Artikelnummer', hits ? plural(hits, 'Material passt', 'Materialien passen') : ''].filter(Boolean).join(' · '),
            a,
          })),
          onPick: ({ a }) => {
            if (a.artNr) {
              $('#imp-search-hint', root).innerHTML = `<span class="warn-text">„${esc(a.name)}“ hat schon die Artikelnummer ${esc(a.artNr)}. Ein Artikel kann nur eine Artikelnummer haben.</span>`;
              return;
            }
            setChoice(a.id);
          },
          max: 12,
        });
      }
      $('#imp-reset', root).addEventListener('click', () => { imp = null; render(); });
      $('#imp-go', root).addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const err = $('#err', root);
        err.textContent = '';
        keepForm();
        const f = imp.form;
        try {
          // Erst alles prüfen, dann schreiben.
          const nr = store.shortNr(f.nr).replace(/\s/g, '');
          if (!/^\d{6}$/.test(nr)) throw new Error('Die Auftragsnummer hat 6 Ziffern, z. B. 231156.');
          const menge = store.parseCount(f.menge, 'Satz im Auftrag');
          const order = store.findOrderByNr(nr);
          let art = impTarget();
          let artFields = null;
          if (!art) {
            if (imp.choice !== 'neu') throw new Error('Bitte beim Artikel wählen: neuen Artikel anlegen oder einem vorhandenen die Artikelnummer geben.');
            const name = String(f.name || '').trim();
            const artNr = String(f.artNr || '').trim();
            if (!name) throw new Error('Bitte eine Artikelbezeichnung eingeben.');
            const dupe = store.findArticleByName(name);
            if (dupe) throw new Error(`Artikel „${dupe.name}“ gibt es schon – oben „Doch vorhandenen Artikel wählen“ und ihn suchen oder anders benennen.`);
            if (articleByArtNr(digits(artNr)) || store.findArticleByNr(artNr)) throw new Error(`Die Artikelnummer ${artNr} ist schon vergeben.`);
            const per = store.parseCount(f.per, 'Satz pro Palette');
            if (per === 0) throw new Error('Satz pro Palette: bitte mindestens 1 eingeben (oder leer lassen).');
            artFields = { name, artNr, perPallet: f.per };
          }
          const mats = $$('[data-mat]:checked:not(:disabled)', root).map((el) => imp.d.bom.find((b) => b.nr === el.dataset.mat));
          const plans = $$('[data-plan]:checked', root).map((el) => Number(el.dataset.plan));

          btn.disabled = true;
          err.innerHTML = '<span class="spinner small"></span> Wird angelegt …';
          // 1. Artikel (vorhandener: nur Nummer und ggf. fehlenden Satz pro Palette ergänzen)
          if (artFields) art = store.saveArticle(artFields);
          else if (!art.artNr || (!art.perPallet && imp.d.perPallet)) {
            art = store.saveArticle({ id: art.id, name: art.name, artNr: art.artNr || imp.d.artNr,
              perPallet: art.perPallet || imp.d.perPallet || '', lsText: art.lsText || '' });
          }
          // 2. Materialien (vorhandene behalten Beschreibung und Lagerort)
          for (const b of mats) {
            const m = materialByDigits(b.nr);
            store.addMaterialToArticle(art.id, m
              ? { nr: m.nr, description: m.description || b.description, location: m.location || '' }
              : { nr: b.nr, description: b.description, location: '' });
          }
          // 3. Pläne als eigene PDFs
          const { extractPages } = await import('./bestellung.js');
          for (const i of plans) {
            const p = imp.d.plans[i];
            const blob = await extractPages(imp.bytes, p.pages);
            await store.addArticleFile(art.id, { blob, name: p.name, type: 'application/pdf', thumb: imp.thumbs[i] || '' });
          }
          // 4. Auftrag
          const saved = order
            ? store.saveOrder({ id: order.id, nr: order.nr, note: order.note, articleName: art.name, status: store.orderStatus(order),
              after: order.after || '', bestellnr: f.best, menge: menge ?? '' })
            : store.saveOrder({ nr, articleName: art.name, bestellnr: f.best, menge: menge ?? '', status: 'neu' });
          toast(`Auftrag ${saved.nr} eingelesen · ${plural(mats.length, 'Material', 'Materialien')} · ${plural(plans.length, 'Plan', 'Pläne')}`);
          imp = null;
          replace(`#/auftrag/${saved.id}`);
        } catch (ex) {
          btn.disabled = false;
          err.textContent = ex.message || String(ex);
        }
      });
    },
  };
}

function viewArticles(query) {
  const onlyOpen = new URLSearchParams(query || '').get('offen') === '1';
  return {
    title: 'Artikel',
    tab: 'artikel',
    html: `${pageSeg('artikel')}${filterField('Artikel filtern …', 'artikel')}
      ${onlyOpen ? filterChip('Nur Artikel ohne Material', '#/artikel') : ''}
      <div id="list"></div>
      <a class="fab" href="#/artikel/neu" aria-label="Neuer Artikel">${icon.plus}</a>`,
    mount(root) {
      const draw = () => {
        const q = state.filter.artikel;
        const m = matcher(q);
        let list = store.articles().filter((a) => !onlyOpen || !(a.materialIds || []).length);
        if (q.trim()) {
          list = list.filter((a) => m(a.name) || m(a.artNr)
            || store.articleMaterials(a).some((x) => m(x.nr) || m(x.description)));
        }
        list.sort((a, b) => natCmp(a.name, b.name));
        $('#list', root).innerHTML = list.length
          ? `<ul class="card list">${list.map(articleRow).join('')}</ul>`
          : store.articles().length
            ? emptyBox('Keine Treffer', onlyOpen ? 'Alle Artikel haben Material hinterlegt.' : 'Filter anpassen oder löschen.')
            : emptyBox('Noch keine Artikel', 'Artikel entstehen beim Anlegen eines Auftrags – oder tippe auf <b>+</b>.');
      };
      bindFilter(root, 'artikel', draw);
      draw();
      return draw;
    },
  };
}

function viewArticle(id) {
  const a = store.getArticle(id);
  if (!a) return notFound('Artikel');
  const ords = store.ordersWithArticle(a.id);
  const nMat = (a.materialIds || []).length;
  const nFiles = store.articleFiles(a).length;
  return {
    title: 'Artikel',
    back: '#/artikel',
    tab: 'artikel',
    action: editAction(`#/artikel/${a.id}/bearbeiten`, 'Artikel bearbeiten'),
    html: `
      <div class="detail-head">
        <span class="eyebrow">Artikel</span>
        <div class="detail-title">${esc(a.name)}</div>
      </div>
      <a class="card kvs kvs-link" href="#/artikel/${a.id}/bearbeiten">
        <div class="kv"><span>Artikelnummer</span><span>${a.artNr ? `<b>${esc(a.artNr)}</b>` : '<span class="muted">noch keine</span>'}</span></div>
        <div class="kv"><span>Satz pro Palette</span><span>${a.perPallet ? `<b>${fmtN(a.perPallet)}</b>` : '<span class="warn-text">fehlt</span>'}</span></div>
        <div class="kv"><span>Lieferschein-Text</span><span>${esc(store.lsTextOf(a))}</span></div>
      </a>
      ${billing ? billing.articlePriceBox(a) : ''}
      ${sectionTitle('Materialien', nMat)}
      ${nMat ? `<div class="card art">${materialList(a)}</div>` : ''}
      <a class="btn btn-primary btn-block" href="#/artikel/${a.id}/material/neu">${icon.plus}<span>Material hinzufügen</span></a>
      ${sectionTitle('Packhinweise', nFiles)}
      <div class="card files-card">${fileStrip(a, { add: true })}
        ${nFiles ? '' : '<p class="hint">Foto oder PDF mit Packschema, Lagenbild o. Ä. – erscheint dann bei jedem Auftrag mit diesem Artikel.</p>'}</div>
      ${sectionTitle('Aufträge mit diesem Artikel', ords.length)}
      ${ords.length ? `<ul class="card list">${ords.map(orderRow).join('')}</ul>`
        : '<p class="hint">Noch keinem Auftrag zugeordnet.</p>'}`,
    mount(root) {
      billing?.bindArticlePriceBox(root, a);
    },
  };
}

function viewArticleEdit(id, query) {
  const a = id ? store.getArticle(id) : null;
  if (id && !a) return notFound('Artikel');
  const preset = new URLSearchParams(query || '').get('name') || '';
  return {
    title: a ? 'Artikel bearbeiten' : 'Neuer Artikel',
    back: a ? `#/artikel/${a.id}` : '#/artikel',
    tab: 'artikel',
    form: true,
    html: `
      <form class="card form" id="f" novalidate>
        ${field({ id: 'name', label: 'Artikelbezeichnung', value: a?.name ?? preset, placeholder: 'z. B. 5er, 200er', attrs: 'autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="next"' })}
        ${field({ id: 'artnr', label: 'Artikelnummer', optional: true, value: a?.artNr ?? '', placeholder: 'z. B. 100245', attrs: `${CODE_ATTRS} enterkeyhint="next"` })}
        ${field({ id: 'per', label: 'Satz pro Palette', value: a?.perPallet ?? '', placeholder: 'z. B. 144', attrs: 'inputmode="numeric" autocomplete="off" enterkeyhint="next"', hint: 'Für „1 Palette“ beim Fertigmelden.' })}
        <div class="field">
          <label for="lstext">Text auf dem Lieferschein <span class="opt">optional</span></label>
          <textarea id="lstext" class="input textarea" rows="2" placeholder="${esc(a ? store.lsTextOf({ name: a.name }) : 'Konfektionierung - <Artikelbezeichnung>')}">${esc(a?.lsText || '')}</textarea>
          <p class="hint">Leer lassen = „Konfektionierung - Artikelbezeichnung“.</p>
        </div>
        <label class="check-field"><input type="checkbox" id="kuli" ${a?.kuli ? 'checked' : ''}>
          <span><b>Kuli-Artikel</b><small>Aufträge erscheinen in der Auftragsliste unter „Kulis“.</small></span></label>
        <p class="form-error" id="err" role="alert"></p>
        <button class="btn btn-primary btn-block" type="submit">Speichern</button>
      </form>
      ${a ? deleteButton('Artikel löschen') : ''}`,
    mount(root) {
      const name = $('#name', root);
      nextOnEnter(name, $('#artnr', root), $('#per', root));
      $('#f', root).addEventListener('submit', (e) => {
        e.preventDefault();
        try {
          const saved = store.saveArticle({ id: a?.id, name: name.value, artNr: $('#artnr', root).value, perPallet: $('#per', root).value, lsText: $('#lstext', root).value, kuli: $('#kuli', root).checked });
          toast('Artikel gespeichert');
          if (a) back(`#/artikel/${saved.id}`);
          else replace(`#/artikel/${saved.id}`);
        } catch (ex) {
          $('#err', root).textContent = ex.message;
        }
      });
      $('#del', root)?.addEventListener('click', () => {
        const blocker = store.deleteArticleBlocker(a.id);
        if (blocker) { $('#err', root).textContent = blocker; return; }
        const n = store.ordersWithArticle(a.id).length;
        const extra = n ? `\n\nEr wird aus ${plural(n, 'Auftrag', 'Aufträgen')} entfernt.` : '';
        if (!confirm(`Artikel „${a.name}“ löschen?${extra}\n\nDie Materialien bleiben erhalten.`)) return;
        try { store.deleteArticle(a.id); } catch (ex) { $('#err', root).textContent = ex.message; return; }
        toast('Artikel gelöscht');
        replace('#/artikel');
      });
      if (!a) name.focus();
    },
  };
}

/** Material (per Artikelnummer) einem Artikel zuordnen. */
function viewAddMaterial(articleId) {
  const a = store.getArticle(articleId);
  if (!a) return notFound('Artikel');
  return {
    title: 'Material hinzufügen',
    back: `#/artikel/${a.id}`,
    tab: 'artikel',
    form: true,
    html: `
      <p class="context">für Artikel <b>${esc(a.name)}</b></p>
      <form class="card form" id="f" novalidate>
        ${field({ id: 'm-nr', label: 'Artikelnummer', value: '', placeholder: 'z. B. 001240007100', attrs: `${CODE_ATTRS} enterkeyhint="next"`, suggest: true })}
        ${field({ id: 'm-desc', label: 'Beschreibung', optional: true, placeholder: 'z. B. Lagerbeutel 70x100', attrs: 'autocomplete="off" enterkeyhint="next"', suggest: true })}
        ${field({ id: 'm-loc', label: 'Lagerort', optional: true, placeholder: 'z. B. R3-F2', attrs: `${CODE_ATTRS} enterkeyhint="done"`, suggest: true })}
        <p class="info" id="shared-info" hidden></p>
        <p class="form-error" id="err" role="alert"></p>
        <button class="btn btn-primary btn-block" type="submit">Speichern</button>
        <button class="btn btn-secondary btn-block" type="button" id="save-next">Speichern &amp; nächstes Material</button>
      </form>
      <div id="existing"></div>`,
    mount(root) {
      const nr = $('#m-nr', root);
      const desc = $('#m-desc', root);
      const loc = $('#m-loc', root);
      const info = $('#shared-info', root);
      const err = $('#err', root);
      // Zuletzt automatisch übernommene Werte – nur diese dürfen wieder überschrieben/geleert werden.
      let auto = { desc: null, loc: null };

      const updateInfo = () => {
        const match = store.findMaterialByNr(nr.value);
        if (!match) { info.hidden = true; return; }
        const others = store.articlesWithMaterial(match.id).filter((x) => x.id !== a.id).length;
        const inThis = (a.materialIds || []).includes(match.id);
        info.hidden = false;
        info.textContent = [
          'Bekanntes Material.',
          inThis ? 'Ist diesem Artikel schon zugeordnet.' : '',
          others ? `Auch in ${plural(others, 'anderem Artikel', 'anderen Artikeln')} verwendet – Beschreibung und Lagerort gelten überall.` : '',
        ].filter(Boolean).join(' ');
      };
      const fill = (m) => {
        nr.value = m.nr;
        desc.value = m.description || '';
        loc.value = m.location || '';
        auto = { desc: desc.value, loc: loc.value };
        updateInfo();
      };
      nr.addEventListener('input', () => {
        const match = store.findMaterialByNr(nr.value);
        if (match) {
          if (!desc.value || desc.value === auto.desc) desc.value = match.description || '';
          if (!loc.value || loc.value === auto.loc) loc.value = match.location || '';
          auto = { desc: match.description || '', loc: match.location || '' };
        } else {
          if (auto.desc !== null && desc.value === auto.desc) desc.value = '';
          if (auto.loc !== null && loc.value === auto.loc) loc.value = '';
          auto = { desc: null, loc: null };
        }
        updateInfo();
      });

      const suggestMaterials = (q, score, exact) => {
        if (!q.trim()) return [];
        const mm = matcher(q);
        return rank(store.materials(), (x) => score(mm, x), (x, y) => natCmp(x.nr, y.nr))
          .filter(({ x }) => norm(exact(x)) !== norm(q))
          .map(({ x }) => ({
            label: x.description ? `${x.nr} – ${x.description}` : x.nr,
            sub: [x.location ? `Lagerort ${x.location}` : 'kein Lagerort',
              (a.materialIds || []).includes(x.id) ? 'schon im Artikel' : ''].filter(Boolean).join(' · '),
            mat: x,
          }));
      };
      attachSuggest(nr, {
        source: (q) => suggestMaterials(q, (mm, x) => Math.max(mm(x.nr) * 10, mm(x.description)), (x) => x.nr),
        onPick: (it) => fill(it.mat),
      });
      attachSuggest(desc, {
        source: (q) => suggestMaterials(q, (mm, x) => Math.max(mm(x.description) * 10, mm(x.nr)), (x) => x.description),
        onPick: (it) => fill(it.mat),
      });
      locationSuggest(loc);
      nextOnEnter(nr, desc, loc);

      const drawExisting = () => {
        const mats = sortedMaterials(a);
        $('#existing', root).innerHTML = mats.length
          ? `${sectionTitle('Bereits zugeordnet', mats.length)}<div class="card"><ul class="mats pad">${mats.map((m) => materialRow(m, { take: false })).join('')}</ul></div>`
          : '';
      };
      const save = (andNext) => {
        err.textContent = '';
        try {
          store.addMaterialToArticle(a.id, { nr: nr.value, description: desc.value, location: loc.value });
        } catch (ex) {
          err.textContent = ex.message;
          return;
        }
        if (andNext) {
          toast('Gespeichert – nächstes Material');
          for (const el of [nr, desc, loc]) el.value = '';
          auto = { desc: null, loc: null };
          info.hidden = true;
          drawExisting();
          nr.focus();
        } else {
          toast('Material gespeichert');
          back(`#/artikel/${a.id}`);
        }
      };
      $('#f', root).addEventListener('submit', (e) => { e.preventDefault(); save(false); });
      $('#save-next', root).addEventListener('click', () => save(true));
      drawExisting();
      nr.focus();
    },
  };
}

// ======================================================================
// Material
// ======================================================================

// ======================================================================
// Paletten & Lieferscheine
// ======================================================================

const fmtN = (n) => Number(n || 0).toLocaleString('de-DE');
const fmtDay = (iso) => (iso ? iso.split('-').reverse().join('.') : '');
/** Zeitpunkt „19.11., 14:20“. */
const fmtStamp = (at) => new Date(at).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const dayLabel = (iso) => new Date(`${iso}T12:00`).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const shiftDay = (iso, n) => { const d = new Date(`${iso}T12:00`); d.setDate(d.getDate() + n); return store.localDate(d); };
const isIsoDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
const palLabel = (n) => `${fmtN(n)} ${n === 1 ? 'Palette' : 'Paletten'}`;
const nrHtml = (nr) => `<span class="nr-prefix">${store.ORDER_PREFIX}</span>${esc(nr)}`;

/** Fortschritt eines Auftrags: fertig gemeldete Satz (auf Lieferscheinen + noch ohne) von der Auftragsmenge. */
function progressHtml(o) {
  const p = store.orderProgress(o.id);
  if (!p.total && !p.done) return '<p class="hint progress-none">Noch nichts fertig gemeldet.</p>';
  const pct = (n) => (p.total ? Math.min(100, (n / p.total) * 100) : 0);
  const dPct = pct(p.delivered);
  const oPct = Math.max(0, Math.min(100 - dPct, pct(p.open)));
  return `<div class="progress">
    <div class="progress-top"><span><b>${fmtN(p.done)}</b>${p.total ? ` von ${fmtN(p.total)}` : ''} Satz fertig</span>
      ${p.total ? `<span class="progress-pct">${Math.round((p.done / p.total) * 100)} %</span>` : ''}</div>
    ${p.total ? `<div class="bar"><span class="bar-done" style="width:${dPct}%"></span><span class="bar-open" style="width:${oPct}%"></span></div>` : ''}
    <div class="progress-legend">
      <span class="lg lg-done">${p.prev ? `${fmtN(p.delivered)} geliefert (davon ${fmtN(p.prev)} vor der App)` : `${fmtN(p.delivered)} auf Lieferscheinen`}</span>
      ${p.open ? `<span class="lg lg-open">${fmtN(p.open)} gesammelt</span>` : ''}
      ${p.total && p.total > p.done ? `<span class="lg">noch ${fmtN(p.total - p.done)}</span>` : ''}
    </div>
  </div>`;
}

/** Schmaler Balken für Listenzeilen (nur mit Auftragsmenge): grün auf Lieferscheinen, orange gesammelt. */
function miniBar(o) {
  const p = store.orderProgress(o.id);
  if (!p.total) return '';
  const d = Math.min(100, (p.delivered / p.total) * 100);
  const op = Math.max(0, Math.min(100 - d, (p.open / p.total) * 100));
  return `<span class="mini-bar" aria-hidden="true"><span class="bar-done" style="width:${d}%"></span><span class="bar-open" style="width:${op}%"></span></span>`;
}

/** Kurzform für Listen: „1.200 / 5.000 Satz“. */
function progressShort(o) {
  const p = store.orderProgress(o.id);
  if (p.total) return `${fmtN(p.done)} / ${fmtN(p.total)} Satz`;
  return p.done ? `${fmtN(p.done)} Satz fertig` : '';
}

/** Am Auftrag: Paletten melden + Fortschritt + heutige Lieferung. */
function palletBox(o) {
  const a = store.getArticle(o.articleId);
  const per = a?.perPallet || 0;
  const coll = store.collectedOf(o.id);
  const collQty = coll.reduce((s, d) => s + store.deliveryQty(d), 0);
  const collPal = coll.reduce((s, d) => s + store.deliveryPallets(d), 0);
  const todayNotes = store.deliveriesOn(store.localDate()).filter((d) => d.no && d.orderId === o.id);
  const n = store.deliveriesOfOrder(o.id).filter((d) => d.no).length;
  return `<section class="card pallet-box">
    <div class="box-head"><span>Fertig gemeldet</span>
      ${n ? `<a href="#/lieferscheine/alle?auftrag=${o.id}">${plural(n, 'Lieferschein', 'Lieferscheine')}</a>` : ''}</div>
    ${progressHtml(o)}
    <div class="pallet-actions">
      <button type="button" class="btn btn-primary pallet-btn" data-pallet ${per ? '' : 'disabled'}>
        ${icon.plus}<span>1 Palette<small>${per ? `${fmtN(per)} Satz` : 'Satz/Palette fehlt'}</small></span></button>
      <a class="btn btn-secondary" href="#/eintrag/neu?auftrag=${o.id}">Andere Menge</a>
    </div>
    ${!per && a ? `<p class="hint">Für „1 Palette“ beim Artikel <a href="#/artikel/${a.id}/bearbeiten">Satz pro Palette eintragen</a>.</p>` : ''}
    ${coll.length ? `<a class="today-line" href="${coll.length === 1 ? `#/lieferschein/${coll[0].id}` : '#/lieferscheine'}">
        <span><b>Gesammelt:</b> ${palLabel(collPal)} · ${fmtN(collQty)} Satz</span>
        <span class="today-ls">noch ohne Lieferschein</span>${icon.chevron}</a>` : ''}
    ${todayNotes.map((d) => `<a class="today-line" href="#/lieferschein/${d.id}">
        <span><b>Heute:</b> ${palLabel(store.deliveryPallets(d))} · ${fmtN(store.deliveryQty(d))} Satz</span>
        <span class="today-ls">Lieferschein ${esc(d.no)} · ${STATE_TEXT[shownState(d)]}</span>${icon.chevron}</a>`).join('')}
  </section>`;
}

function bindPalletBox(root, o) {
  $('.pallet-box [data-pallet]', root)?.addEventListener('click', () => {
    const per = store.getArticle(o.articleId)?.perPallet;
    if (!per) return;
    try {
      const { delivery, entry } = store.addEntry(o.id, { qty: per, pallets: 1 });
      navigator.vibrate?.(25);
      const pal = store.collectedOf(o.id).reduce((s, d) => s + store.deliveryPallets(d), 0);
      toast(`Palette erfasst – gesammelt ${palLabel(pal)}`, 'ok', {
        label: 'Rückgängig', run: () => store.removeDeliveryEntry(delivery.id, entry.id),
      });
    } catch (ex) { toast(ex.message, 'error'); }
  });
}

/** Zeile in Lieferschein-Listen. */
function deliveryRow(d, { showDate = false } = {}) {
  const o = store.getOrder(d.orderId);
  const a = store.getArticle(o?.articleId);
  const nr = o?.nr || d.orderNr || '?';
  const sub = [showDate ? fmtDay(d.date) : '', d.no ? `Auftrag ${nr}` : a?.name,
    `${fmtN(store.deliveryQty(d))} Satz`, palLabel(store.deliveryPallets(d))].filter(Boolean).join(' · ');
  return row({
    href: `#/lieferschein/${d.id}`,
    title: d.no ? `Nr. ${esc(d.no)}` : `Auftrag ${esc(nr)}`,
    sub: esc(sub),
    tag: store.invoiceOf(d) ? '<span class="tag tag-ok">abgerechnet</span>' : STATE_TAG[shownState(d)],
  });
}

// ---------- PDF erzeugen & teilen ----------

const pdfCache = new Map();
/** PDF für Lieferscheine (wird gemerkt, damit „Teilen“ beim Tippen sofort bereit ist). */
function pdfFile(list) {
  const notes = list.map(store.noteData).sort((a, b) => String(a.no).localeCompare(String(b.no)));
  const key = JSON.stringify(notes);
  if (!pdfCache.has(key)) {
    const name = notes.length === 1 ? `Lieferschein_${notes[0].no}.pdf`
      : `Lieferscheine_${notes[0].no}-${notes[notes.length - 1].no}.pdf`;
    const p = deliveryPdf(notes).then((blob) => new File([blob], name, { type: 'application/pdf' }));
    p.catch(() => pdfCache.delete(key));
    pdfCache.set(key, p);
    while (pdfCache.size > 8) pdfCache.delete(pdfCache.keys().next().value);
  }
  return pdfCache.get(key);
}

function downloadFile(file) {
  const url = URL.createObjectURL(file);
  const link = Object.assign(document.createElement('a'), { href: url, download: file.name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

// Chrome auf Android teilt nur bestimmte Dateitypen (PDF, Bilder, Text/CSV …) – z. B. kein JSON und kein
// Excel. canShare() meldet trotzdem „ja“, share() lehnt dann mit NotAllowedError („permission denied“) ab.
const isAndroid = /Android/i.test(navigator.userAgent);
const SHAREABLE_ON_ANDROID = /\.(pdf|csv|txt|jpe?g|png|gif|webp|bmp)$/i;

/**
 * Datei am Handy teilen, sonst (Computer, nicht teilbarer Typ, Teilen abgelehnt) herunterladen.
 * Gibt 'shared' oder 'downloaded' zurück; ein Abbruch durch den Nutzer wird als AbortError weitergegeben.
 */
async function shareOrDownload(file, { title = file.name, text } = {}) {
  const allowed = !isAndroid || SHAREABLE_ON_ANDROID.test(file.name);
  if (allowed && matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title, ...(text ? { text } : {}) });
      return 'shared';
    } catch (ex) {
      if (ex.name !== 'NotAllowedError') throw ex;
    }
  }
  downloadFile(file);
  return 'downloaded';
}

async function sharePdf(list) {
  if (!list.length) return;
  try {
    const file = await pdfFile(list);
    await shareOrDownload(file, { title: file.name.replace(/\.pdf$/, '').replace(/_/g, ' ') });
    // Geteilte/gedruckte Fassung archivieren (nur was noch nicht in dieser Fassung verschickt war)
    const fresh = list.filter((d) => ['erstellt', 'geaendert'].includes(store.deliveryState(d)));
    if (fresh.length) store.archiveNotes(await Promise.all(fresh.map(notePdf)), '');
  } catch (ex) {
    if (ex.name === 'AbortError') return;
    console.error(ex);
    toast(`PDF fehlgeschlagen: ${ex.message}`, 'error');
  }
}

// ---------- Versand per Mail + Archiv ----------

const STATE_TEXT = { offen: 'ohne Lieferschein', erstellt: 'nicht verschickt', geaendert: 'geändert', verschickt: 'verschickt', senden: 'wird verschickt …' };
const STATE_TAG = {
  offen: '<span class="tag">ohne Lieferschein</span>',
  erstellt: '<span class="tag">nicht verschickt</span>',
  geaendert: '<span class="tag tag-warn">geändert</span>',
  verschickt: '<span class="tag tag-ok">verschickt</span>',
  senden: '<span class="tag">wird verschickt …</span>',
};
const canAutoSend = () => Boolean(store.mailService() && store.lsMailTo());
const MAX_FILES_PER_MAIL = 5; // so wie im Apps Script (mail/Code.gs)

/** Einzel-PDF eines Lieferscheins (für Mail-Anhang und Archiv). */
async function notePdf(d) {
  const note = store.noteData(d);
  const bytes = new Uint8Array(await (await deliveryPdf([note])).arrayBuffer());
  return { id: d.id, note, pdf: bytes, file: new File([bytes], `Lieferschein_${note.no}.pdf`, { type: 'application/pdf' }) };
}

/**
 * Lieferscheine, die dieses Gerät gerade verschickt. Solange zeigt die App „Wird verschickt …“ statt eines
 * Senden-Knopfs – sonst ließe sich ein Schein, der noch auf seine Mail wartet, ein zweites Mal verschicken.
 */
const sendingIds = new Set();
const SENDING_BTN = (cls) => `<button type="button" class="btn ${cls} btn-block" disabled><span class="spinner small"></span><span>Wird verschickt …</span></button>`;
/** Status für die Anzeige (inkl. „wird verschickt“). */
const shownState = (d) => (sendingIds.has(d.id) ? 'senden' : store.deliveryState(d));

/** Lieferscheine per Mail verschicken (je Lieferschein ein PDF-Anhang) und die Fassung archivieren. */
async function sendNotes(list, btn) {
  const to = store.lsMailTo();
  if (!canAutoSend()) {
    toast('Für den Versand unter ⚙ Mehr den Mailversand und die Empfänger für Lieferscheine eintragen.', 'error');
    return false;
  }
  // Aktueller Stand: nur, was in dieser Fassung noch nicht verschickt ist und nicht schon unterwegs
  list = list.map((d) => store.getDelivery(d.id))
    .filter((d) => d?.no && ['erstellt', 'geaendert'].includes(store.deliveryState(d)));
  const busy = list.some((d) => sendingIds.has(d.id));
  list = list.filter((d) => !sendingIds.has(d.id)).sort((a, b) => String(a.no).localeCompare(String(b.no)));
  if (!list.length) {
    toast(busy ? 'Wird schon verschickt …' : 'Schon verschickt.');
    return false;
  }
  const ids = list.map((d) => d.id);
  for (const id of ids) sendingIds.add(id);
  scheduleRefresh();
  const label = btn?.innerHTML;
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner small"></span><span>Wird verschickt …</span>'; }
  let sent = 0;
  let pending = []; // gesperrt, aber noch nicht verschickt → bei Abbruch Sperre lösen
  let skippedText = '';
  try {
    // Sperre in der Datenbank – schützt auch vor einem zweiten Handy, das gerade dieselben Scheine verschickt
    const { claimed, skipped } = await store.claimForSending(ids);
    pending = claimed;
    skippedText = skipped.map((s) => `${s.no}: ${s.why}`).join(', ');
    if (!claimed.length) {
      toast(`Nicht verschickt – ${skippedText}`, 'error');
      return false;
    }
    const items = [];
    for (const id of claimed) {
      const d = store.getDelivery(id);
      if (d) items.push({ ...await notePdf(d), corrected: store.deliveryState(d) === 'geaendert' });
    }
    const parts = Math.ceil(items.length / MAX_FILES_PER_MAIL);
    for (let i = 0; i < items.length; i += MAX_FILES_PER_MAIL) {
      const chunk = items.slice(i, i + MAX_FILES_PER_MAIL);
      const corrected = chunk.some((x) => x.corrected);
      const first = chunk[0].note.no;
      const last = chunk[chunk.length - 1].note.no;
      const subject = `${chunk.length === 1 ? `Lieferschein ${first}` : `Lieferscheine ${first}–${last}`} BO-WERT`
        + `${corrected ? ' (korrigiert)' : ''}${parts > 1 ? ` (${i / MAX_FILES_PER_MAIL + 1}/${parts})` : ''}`;
      const body = `Hallo zusammen,\n\nim Anhang ${chunk.length === 1 ? 'befindet sich der Lieferschein' : 'befinden sich die Lieferscheine'}`
        + `${corrected ? ' (korrigierte Fassung)' : ''}:\n\n`
        + chunk.map((x) => `Lieferschein ${x.note.no} · Auftrag ${x.note.orderNr} · ${x.note.qty} Stück · ${x.note.pallets} Pal.${x.corrected ? ' · korrigiert' : ''}`).join('\n')
        + '\n\nViele Grüße\ndas BO-WERT Konfektionierungsteam';
      await callMailService({ to, subject, body, files: chunk.map((x) => x.file) });
      store.archiveNotes(chunk, to); // hebt auch die Sperre auf
      pending = pending.filter((id) => !chunk.some((x) => x.id === id));
      sent += chunk.length;
    }
    toast(`${plural(sent, 'Lieferschein', 'Lieferscheine')} verschickt an ${to}${skippedText ? ` · nicht verschickt: ${skippedText}` : ''}`,
      skippedText ? 'error' : 'ok');
    return true;
  } catch (ex) {
    console.error(ex);
    toast(`Versand fehlgeschlagen${sent ? ` nach ${sent} Lieferscheinen` : ''}: ${ex.message}`, 'error');
    return false;
  } finally {
    store.releaseSending(pending);
    for (const id of ids) sendingIds.delete(id);
    scheduleRefresh();
    if (btn?.isConnected) { btn.disabled = false; btn.innerHTML = label; }
  }
}

/** Lieferscheine von vor dem Archiv (v3.0/3.1) einmalig mit ihrem PDF archivieren. */
let legacyArchiving = false;
async function archiveLegacy() {
  if (legacyArchiving || !store.isReady() || !navigator.onLine) return;
  const list = store.legacyToArchive();
  if (!list.length) return;
  legacyArchiving = true;
  try {
    store.archiveNotes(await Promise.all(list.map(notePdf)), '', { legacy: true });
  } catch (ex) {
    console.error('Archivieren alter Lieferscheine:', ex);
    legacyArchiving = false;
  }
}

async function createNotes(ids, btn) {
  if (!ids.length) return;
  const label = btn?.innerHTML;
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner small"></span><span>Wird erstellt …</span>'; }
  let created = [];
  try {
    created = await store.createDeliveryNotes(ids);
    if (!created.length) { toast('Nichts zu erstellen.'); return; }
    const nos = created.map((c) => c.no);
    toast(nos.length === 1 ? `Lieferschein ${nos[0]} erstellt` : `Lieferscheine ${nos[0]}–${nos[nos.length - 1]} erstellt`);
  } catch (ex) {
    console.error(ex);
    toast(ex.code === 'unavailable' ? 'Keine Verbindung – Lieferscheine bitte mit Empfang erstellen.' : ex.message, 'error');
  } finally {
    if (btn?.isConnected) { btn.disabled = false; btn.innerHTML = label; }
  }
  // Automatisch verschicken, wenn Mailversand + Empfänger eingerichtet sind
  if (created.length && canAutoSend()) await sendNotes(created.map((c) => store.getDelivery(c.id)).filter(Boolean), btn);
  return created;
}

// ---------- Tagesübersicht ----------

function viewDeliveries(query) {
  const params = new URLSearchParams(query || '');
  const date = isIsoDate(params.get('datum')) ? params.get('datum') : store.localDate();
  const today = store.localDate();
  return {
    title: 'Lieferscheine',
    tab: 'lieferscheine',
    html: `
      <div class="day-nav">
        <button type="button" class="icon-btn" data-day="-1" aria-label="Vorheriger Tag">${icon.back}</button>
        <label class="day-pick"><span>${date === today ? 'Heute' : esc(dayLabel(date).split(',')[0])}</span>
          <input type="date" id="day" value="${date}" max="${today}" aria-label="Tag wählen"><b>${fmtDay(date)}</b></label>
        <button type="button" class="icon-btn" data-day="1" aria-label="Nächster Tag" ${date >= today ? 'disabled' : ''}>${icon.chevron}</button>
      </div>
      <div id="day-body"></div>`,
    mount(root) {
      const go2 = (d) => replace(`#/lieferscheine${d === today ? '' : `?datum=${d}`}`);
      root.querySelector('.day-nav').addEventListener('click', (e) => {
        const b = e.target.closest('[data-day]');
        if (b && !b.disabled) go2(shiftDay(date, Number(b.dataset.day)));
      });
      $('#day', root).addEventListener('change', (e) => { if (isIsoDate(e.target.value)) go2(e.target.value); });

      const draw = () => {
        const isToday = date === today;
        // Gesammelt (noch ohne Lieferschein) – wird beim Erstellen zu Lieferscheinen mit dem heutigen Datum
        const open = isToday ? store.collected().sort((a, b) => natCmp(a.orderNr || '', b.orderNr || '')
          || (a.date || '').localeCompare(b.date || '')) : [];
        const openOrders = new Set(open.map((d) => d.orderId)).size;
        const done = store.deliveriesOn(date).filter((d) => d.no).sort((a, b) => String(a.no).localeCompare(String(b.no)));
        const sending = done.some((d) => sendingIds.has(d.id));
        const unsent = sending ? [] : done.filter((d) => ['erstellt', 'geaendert'].includes(store.deliveryState(d)));
        const qty = done.reduce((s, d) => s + store.deliveryQty(d), 0);
        const pallets = done.reduce((s, d) => s + store.deliveryPallets(d), 0);
        const openQty = open.reduce((s, d) => s + store.deliveryQty(d), 0);
        const openPal = open.reduce((s, d) => s + store.deliveryPallets(d), 0);
        const add = isToday ? `<a class="btn btn-secondary btn-block" href="#/eintrag/neu">${icon.plus}<span>Palette / Satz eintragen</span></a>` : '';
        $('#day-body', root).innerHTML = !open.length && !done.length
          ? `${emptyBox(isToday ? 'Nichts gesammelt' : 'An diesem Tag keine Lieferscheine',
              isToday ? 'Fertige Paletten meldest du beim Auftrag mit „1 Palette“ – oder hier eintragen. Sie werden gesammelt, bis du die Lieferscheine erstellst.' : 'Mit den Pfeilen zu einem anderen Tag.')}${add}
             <a class="btn btn-secondary btn-block" href="#/lieferscheine/alle">Alle Lieferscheine</a>`
          : `${open.length ? `${sectionTitle('Gesammelt – noch ohne Lieferschein', openOrders)}
              <div class="card day-sum"><b>${palLabel(openPal)}</b><span>${fmtN(openQty)} Satz · ${plural(openOrders, 'Auftrag', 'Aufträge')}</span></div>
              <ul class="card list">${open.map((d) => deliveryRow(d)).join('')}</ul>
              <button type="button" class="btn btn-primary btn-block" id="create-all">${icon.check}<span>${openOrders === 1 ? 'Lieferschein erstellen' : `${openOrders} Lieferscheine erstellen`}${canAutoSend() ? ' & senden' : ''}</span></button>
              <p class="hint center">Datum: heute, ${fmtDay(today)}. Danach wird neu gesammelt.</p>` : ''}
            ${done.length ? `${sectionTitle(isToday ? 'Heute erstellt' : 'Lieferscheine', done.length)}
              <div class="card day-sum"><b>${palLabel(pallets)}</b><span>${fmtN(qty)} Satz · ${plural(done.length, 'Lieferschein', 'Lieferscheine')}</span></div>
              <ul class="card list">${done.map((d) => deliveryRow(d)).join('')}</ul>
              ${sending ? SENDING_BTN(open.length ? 'btn-secondary' : 'btn-primary')
                : unsent.length && canAutoSend() ? `<button type="button" class="btn ${open.length ? 'btn-secondary' : 'btn-primary'} btn-block" id="send-all">${icon.send}<span>${unsent.length === 1 ? 'Lieferschein senden' : `${unsent.length} Lieferscheine senden`}</span></button>` : ''}
              <button type="button" class="btn ${open.length || sending || (unsent.length && canAutoSend()) ? 'btn-secondary' : 'btn-primary'} btn-block" id="share-all">${icon.share}<span>${done.length === 1 ? 'PDF teilen / drucken' : `PDF mit allen ${done.length} teilen / drucken`}</span></button>
              ${canAutoSend() ? `<p class="hint center">Versand an ${esc(store.lsMailTo())}</p>`
                : '<p class="hint center">Automatisch verschicken: unter ⚙ Mehr Mailversand und Empfänger für Lieferscheine eintragen.</p>'}` : ''}
            ${add}
            <a class="btn btn-secondary btn-block" href="#/lieferscheine/alle">Alle Lieferscheine</a>`;
        $('#create-all', root)?.addEventListener('click', (e) => createNotes(open.map((d) => d.id), e.currentTarget));
        $('#share-all', root)?.addEventListener('click', () => sharePdf(done));
        $('#send-all', root)?.addEventListener('click', (e) => sendNotes(unsent, e.currentTarget));
        if (done.length) pdfFile(done).catch(() => {});
      };
      draw();
      return draw;
    },
  };
}

// ---------- Ein Lieferschein ----------

let previewFor = null;

function viewDelivery(id) {
  const d = store.getDelivery(id);
  // Gesammeltes wurde gerade zum Lieferschein → dorthin
  const madeInto = !d && store.createdFrom(id);
  if (madeInto && store.getDelivery(madeInto)) { setTimeout(() => replace(`#/lieferschein/${madeInto}`)); return viewDelivery(madeInto); }
  if (!d) return notFound('Lieferschein');
  const o = store.getOrder(d.orderId);
  const a = store.getArticle(o?.articleId);
  const n = store.noteData(d);
  const entries = store.entriesOf(d);
  const st = store.deliveryState(d);
  const sentV = store.lastSent(d);
  const versions = [...(d.versions || [])].sort((x, y) => y.v - x.v);
  const inv = store.invoiceOf(d);
  const kv = (k, v) => `<div class="kv"><span>${k}</span><span>${v}</span></div>`;
  const view = {
    title: d.no ? 'Lieferschein' : 'Lieferung',
    back: `#/lieferscheine${!d.no || d.date === store.localDate() ? '' : `?datum=${d.date}`}`,
    tab: 'lieferscheine',
    html: `
      <div class="detail-head">
        <span class="eyebrow">${d.no ? 'Lieferschein' : 'Gesammelt – noch ohne Lieferschein'}</span>
        <div class="detail-title">${d.no ? `Nr. ${esc(d.no)}` : nrHtml(n.orderNr.replace(store.ORDER_PREFIX, ''))}</div>
        <div class="detail-sub">${esc(d.no ? dayLabel(d.date) : entries[0]?.at ? `seit ${fmtStamp(entries[0].at)}` : '')}</div>
      </div>
      ${inv ? `<p class="notice notice-ok">Abgerechnet mit ${billing ? `<a href="#/rechnung/${esc(inv.id)}">Rechnung ${esc(store.formatInvoiceNo(inv.no))}</a>` : `Rechnung ${esc(store.formatInvoiceNo(inv.no))}`} – kann nicht mehr geändert werden.</p>` : ''}
      ${st === 'geaendert' && !inv ? `<p class="notice">Nach dem Versand geändert (verschickt: ${fmtN(sentV.qty)} Satz / ${palLabel(sentV.pallets)}) – bitte die korrigierte Fassung senden.</p>` : ''}
      ${st === 'erstellt' ? '<p class="notice notice-soft">Noch nicht verschickt.</p>' : ''}
      <div class="card kvs">
        ${kv('Auftrag', o ? `<a href="#/auftrag/${o.id}">${esc(n.orderNr)}</a>` : esc(n.orderNr))}
        ${kv('Bestellnummer', n.bestellnr ? esc(n.bestellnr)
          : `<span class="warn-text">fehlt</span>${o ? ` · <a href="#/auftrag/${o.id}/bearbeiten">ergänzen</a>` : ''}`)}
        ${kv('Text', esc(n.text) + (a ? ` · <a href="#/artikel/${a.id}/bearbeiten">ändern</a>` : ''))}
        ${kv('Stück (Satz)', `<b>${fmtN(n.qty)}</b>`)}
        ${kv('Paletten', `<b>${fmtN(n.pallets)}</b>`)}
        ${kv('Liefermenge', `${fmtN(n.prev)} + ${fmtN(n.qty)} = <b>${fmtN(n.prev + n.qty)}</b>${n.total ? ` von ${fmtN(n.total)}` : ''}`)}
        ${d.no ? kv('Erstellt', fmtDay(d.createdOn)) : ''}
      </div>
      ${d.no && !inv && canAutoSend() && st !== 'verschickt' ? `${sendingIds.has(d.id) ? SENDING_BTN('btn-primary')
          : `<button type="button" class="btn btn-primary btn-block" id="send">${icon.send}<span>${st === 'geaendert' ? 'Korrigierte Fassung senden' : 'Senden'}</span></button>`}
           <p class="hint center">an ${esc(store.lsMailTo())}</p>` : ''}
      ${d.no ? `<button type="button" class="btn ${canAutoSend() && st !== 'verschickt' ? 'btn-secondary' : 'btn-primary'} btn-block" id="share">${icon.share}<span>PDF teilen / drucken</span></button>`
        : `<button type="button" class="btn btn-primary btn-block" id="create" ${n.qty ? '' : 'disabled'}>${icon.check}<span>Lieferschein erstellen</span></button>
           <p class="hint center">Datum: heute, ${fmtDay(store.localDate())}. Die Nummer (nächste: ${store.nextDeliveryNo()}) wird beim Erstellen vergeben.</p>`}
      <button type="button" class="btn btn-secondary btn-block" id="preview">${previewFor === d.id ? 'Vorschau schließen' : 'Vorschau'}</button>
      <div id="pdf-box" class="file-view is-pdf" ${previewFor === d.id ? '' : 'hidden'}></div>
      ${versions.length ? `${sectionTitle('Verschickt / archiviert', versions.length)}
        <ul class="card list versions">${versions.map((v) => `<li><button type="button" class="row" data-version="${v.v}">
          <span class="row-main"><span class="row-title">Fassung ${v.v} · ${fmtN(v.qty)} Satz · ${palLabel(v.pallets)}</span>
          <span class="row-sub">${esc(new Date(v.at).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }))} · ${esc(v.sentTo ? `an ${v.sentTo}` : v.legacy ? 'nachträglich archiviert' : 'geteilt / gedruckt')}</span></span>
          <span class="tag tag-ok">PDF</span></button></li>`).join('')}</ul>` : ''}
      ${sectionTitle('Einträge', entries.length)}
      ${entries.length ? `<ul class="card list">${entries.map((e) => row({
        href: `#/eintrag/${d.id}/${e.id}`,
        title: `${fmtN(e.qty)} Satz · ${palLabel(Number(e.pallets) || 0)}`,
        sub: esc(e.at ? fmtStamp(e.at) : ''),
      })).join('')}</ul>` : '<p class="hint">Keine Einträge.</p>'}
      ${inv ? '' : `${d.no ? '' : `<a class="btn btn-secondary btn-block" href="#/eintrag/neu?auftrag=${d.orderId}">${icon.plus}<span>Eintrag hinzufügen</span></a>`}
      ${deleteButton(d.no ? 'Lieferschein löschen' : 'Gesammelte Paletten löschen')}`}`,
    mount(root) {
      const box = $('#pdf-box', root);
      const showPreview = async () => {
        box.innerHTML = '<div class="loading"><span class="spinner"></span>PDF wird erstellt …</div>';
        try {
          const file = await pdfFile([d.no ? d : { ...d, no: 'ENTWURF' }]);
          if (currentView !== view) return;
          box.innerHTML = '';
          await renderPdf(file, box, () => currentView === view);
        } catch (ex) {
          console.error(ex);
          box.innerHTML = `<p class="empty-inline pad">${esc(ex.message)}</p>`;
        }
      };
      if (previewFor === d.id) showPreview();
      $('#preview', root).addEventListener('click', (e) => {
        previewFor = previewFor === d.id ? null : d.id;
        box.hidden = previewFor !== d.id;
        e.currentTarget.textContent = previewFor === d.id ? 'Vorschau schließen' : 'Vorschau';
        if (previewFor === d.id) showPreview();
      });
      $('#share', root)?.addEventListener('click', () => sharePdf([d]));
      $('#send', root)?.addEventListener('click', (e) => sendNotes([d], e.currentTarget));
      // Archivierte Fassung genau so anzeigen, wie sie verschickt wurde
      $('.versions', root)?.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-version]');
        if (!b) return;
        previewFor = d.id;
        box.hidden = false;
        $('#preview', root).textContent = 'Vorschau schließen';
        box.innerHTML = '<div class="loading"><span class="spinner"></span>Archiv wird geladen …</div>';
        box.scrollIntoView({ behavior: 'smooth', block: 'start' });
        try {
          const bytes = await store.loadArchivedPdf(d.id, Number(b.dataset.version));
          if (currentView !== view) return;
          box.innerHTML = `<p class="archive-label">Archiv: Fassung ${b.dataset.version}</p>`;
          await renderPdf(new Blob([bytes], { type: 'application/pdf' }), box, () => currentView === view);
        } catch (ex) {
          box.innerHTML = `<p class="empty-inline pad">${esc(ex.message)}</p>`;
        }
      });
      $('#create', root)?.addEventListener('click', (e) => createNotes(store.collectedOf(d.orderId).map((x) => x.id), e.currentTarget));
      if (d.no) pdfFile([d]).catch(() => {});
      $('#del', root)?.addEventListener('click', () => {
        const what = d.no ? `Lieferschein ${d.no}` : 'die gesammelten Paletten';
        const sentNote = d.versions?.length ? '\n\nACHTUNG: Er wurde bereits verschickt – das Archiv wird mit gelöscht.' : '';
        if (!confirm(`${what} mit allen Einträgen löschen?${d.no ? '\n\nDie Nummer wird nicht neu vergeben.' : ''}${sentNote}`)) return;
        try { store.deleteDelivery(d.id); } catch (ex) { toast(ex.message, 'error'); return; }
        toast(d.no ? `Lieferschein ${d.no} gelöscht` : 'Gesammelte Paletten gelöscht');
        back(view.back);
      });
    },
  };
  return view;
}

// ---------- Eintrag (Palette / Satz) anlegen oder ändern ----------

function viewEntryEdit(deliveryId, entryId, query) {
  const params = new URLSearchParams(query || '');
  const d = deliveryId ? store.getDelivery(deliveryId) : null;
  const e = d?.entries?.find((x) => x.id === entryId);
  if (deliveryId && !e) return notFound('Eintrag');
  if (store.invoiceOf(d)) {
    return {
      title: 'Eintrag',
      back: `#/lieferschein/${d.id}`,
      tab: 'lieferscheine',
      html: `<p class="notice">Lieferschein ${esc(d.no)} ist abgerechnet (Rechnung ${esc(store.formatInvoiceNo(store.invoiceOf(d).no))}).
        Einträge können nur nach einem Storno der Rechnung geändert werden.</p>`,
    };
  }
  let order = store.getOrder(d?.orderId || params.get('auftrag') || '');
  const perOf = (o) => store.getArticle(o?.articleId)?.perPallet || 0;
  return {
    title: e ? 'Eintrag ändern' : 'Palette / Satz eintragen',
    back: d ? `#/lieferschein/${d.id}` : order ? `#/auftrag/${order.id}` : '#/lieferscheine',
    tab: order && !d ? 'auftraege' : 'lieferscheine',
    form: true,
    html: `
      <form class="card form" id="f" novalidate>
        ${field({ id: 'ord', label: 'Auftrag', value: order?.nr || '', placeholder: '6 Ziffern, z. B. 231084', suggest: true,
          attrs: `${CODE_ATTRS} inputmode="numeric" enterkeyhint="next" ${e ? 'readonly' : ''}` })}
        <div id="ord-info" class="ord-info"></div>
        <div class="two-col">
          ${field({ id: 'qty', label: 'Satz', value: e?.qty ?? '', placeholder: '0', attrs: 'inputmode="numeric" autocomplete="off" enterkeyhint="next"' })}
          ${field({ id: 'pal', label: 'Paletten', value: e?.pallets ?? '', placeholder: '1', attrs: 'inputmode="numeric" autocomplete="off" enterkeyhint="done"' })}
        </div>
        <p class="hint" id="target-hint" hidden></p>
        <p class="form-error" id="err" role="alert"></p>
        <button class="btn btn-primary btn-block" type="submit">Speichern</button>
      </form>
      ${e ? deleteButton('Eintrag löschen') : ''}`,
    mount(root) {
      const ord = $('#ord', root);
      const qty = $('#qty', root);
      const pal = $('#pal', root);
      let palTouched = Boolean(e);
      const info = () => {
        const per = perOf(order);
        $('#ord-info', root).innerHTML = order
          ? `${esc(store.getArticle(order.articleId)?.name || 'kein Artikel')}${per ? ` · ${fmtN(per)} Satz pro Palette` : ''} · ${esc(progressShort(order) || 'noch nichts fertig')}`
          : '';
        const hint = $('#target-hint', root);
        hint.hidden = !order;
        hint.textContent = d?.no
          ? `Lieferschein ${d.no} wird angepasst und muss neu verschickt werden.`
          : 'Wird gesammelt – der Lieferschein entsteht mit „Lieferscheine erstellen“ (Datum: an dem Tag).';
        if (!palTouched) {
          const q = Number(String(qty.value).replace(/\D/g, '')) || 0;
          pal.value = q ? (per ? Math.max(1, Math.ceil(q / per)) : 1) : '';
        }
      };
      attachSuggest(ord, {
        source: (q) => {
          const m = matcher(q);
          return rank(store.orders(), (x) => (q.trim() ? m(x.nr) : 1), byStatusThenNewest)
            .filter(({ x }) => store.orderStatus(x) !== 'fertig' || q.trim())
            .map(({ x }) => ({ label: x.nr, sub: [orderSummary(x), STATUS_LABEL[store.orderStatus(x)]].filter(Boolean).join(' · '), order: x }));
        },
        onPick: (it) => { order = it.order; ord.value = order.nr; info(); qty.focus(); },
        max: 8,
      });
      ord.addEventListener('input', () => { order = store.findOrderByNr(ord.value); info(); });
      qty.addEventListener('input', info);
      pal.addEventListener('input', () => { palTouched = pal.value !== ''; if (!palTouched) info(); });
      nextOnEnter(ord, qty, pal);
      if (!e && order && !qty.value) {
        qty.value = perOf(order) || '';
      }
      info();

      $('#f', root).addEventListener('submit', (ev) => {
        ev.preventDefault();
        try {
          if (!order) throw new Error('Bitte einen Auftrag wählen.');
          const v = { qty: qty.value, pallets: pal.value };
          const res = e ? store.updateEntry(d.id, e.id, v) : store.addEntry(order.id, v).delivery;
          toast(`${fmtN(Number(String(qty.value).replace(/\D/g, '')))} Satz ${e ? 'geändert' : 'gesammelt'}${res.no ? ` · Lieferschein ${res.no} neu verschicken` : ''}`);
          back(d ? `#/lieferschein/${res.id}` : `#/auftrag/${order.id}`);
        } catch (ex) {
          $('#err', root).textContent = ex.message;
        }
      });
      $('#del', root)?.addEventListener('click', () => {
        if (!confirm('Eintrag löschen?')) return;
        try { store.removeDeliveryEntry(d.id, e.id); } catch (ex) { toast(ex.message, 'error'); return; }
        toast('Eintrag gelöscht');
        back(store.getDelivery(d.id) ? `#/lieferschein/${d.id}` : '#/lieferscheine');
      });
      if (!order) ord.focus();
      else if (!e) { qty.focus(); qty.select(); }
    },
  };
}

// ---------- Liste aller Lieferscheine ----------

function viewDeliveryList(query) {
  const params = new URLSearchParams(query || '');
  const onlyOrder = store.getOrder(params.get('auftrag') || '');
  return {
    title: 'Alle Lieferscheine',
    back: onlyOrder ? `#/auftrag/${onlyOrder.id}` : '#/lieferscheine',
    tab: 'lieferscheine',
    html: `${filterField('Nummer, Auftrag, Bestellnr. …', 'lieferscheine')}
      ${onlyOrder ? filterChip(`Auftrag ${onlyOrder.nr}`, '#/lieferscheine/alle') : ''}
      ${onlyOrder ? `<div class="card pad-card">${progressHtml(onlyOrder)}</div>` : ''}
      <div id="list"></div>
      <button type="button" class="btn btn-secondary btn-block" id="csv">${icon.download}<span>Liste als Tabelle (CSV)</span></button>`,
    mount(root) {
      let shown = [];
      const draw = () => {
        const q = state.filter.lieferscheine || '';
        const m = matcher(q);
        shown = store.deliveries().filter((d) => d.no && (!onlyOrder || d.orderId === onlyOrder.id))
          .filter((d) => {
            if (!q.trim()) return true;
            const o = store.getOrder(d.orderId);
            return m(d.no) || m(o?.nr || d.orderNr) || m(store.fullNr(o?.nr || d.orderNr)) || m(o?.bestellnr || d.bestellnr)
              || m(store.getArticle(o?.articleId)?.name) || m(fmtDay(d.date));
          })
          .sort((a, b) => b.date.localeCompare(a.date) || String(b.no).localeCompare(String(a.no)));
        const sum = shown.reduce((s, d) => s + store.deliveryQty(d), 0);
        $('#list', root).innerHTML = shown.length
          ? `<p class="list-sum">${plural(shown.length, 'Lieferschein', 'Lieferscheine')} · ${fmtN(sum)} Satz</p>
             <ul class="card list">${shown.slice(0, 300).map((d) => deliveryRow(d, { showDate: true })).join('')}</ul>`
          : emptyBox('Keine Lieferscheine', q.trim() ? 'Filter anpassen oder löschen.' : 'Lieferscheine entstehen unter „Lieferscheine“ aus den fertig gemeldeten Paletten.');
        $('#csv', root).hidden = !shown.length;
      };
      bindFilter(root, 'lieferscheine', draw);
      $('#csv', root).addEventListener('click', () => {
        const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const head = ['Lieferscheinnummer', 'Lieferdatum', 'Erstellt am', 'Auftragsnummer', 'Bestellnummer', 'Artikel', 'Text', 'Satz', 'Paletten', 'Bisher geliefert', 'Gesamt nach Lieferung', 'Satz im Auftrag'];
        const rows = [...shown].reverse().map((d) => {
          const n = store.noteData(d);
          const art = store.getArticle(store.getOrder(d.orderId)?.articleId)?.name || '';
          return [n.no, fmtDay(d.date), fmtDay(d.createdOn), n.orderNr, n.bestellnr, art, n.text, n.qty, n.pallets, n.prev, n.prev + n.qty, n.total || ''];
        });
        const csv = `﻿${[head, ...rows].map((r) => r.map(cell).join(';')).join('\r\n')}`;
        const name = `lieferscheine-${store.localDate()}.csv`;
        const file = new File([csv], name, { type: 'text/csv' });
        shareOrDownload(file, { title: 'Lieferscheine' }).catch(() => {});
      });
      draw();
      return draw;
    },
  };
}


// ======================================================================
// Umlagerungsschein (aus der Bestellliste)
// ======================================================================

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
let templateInfo = { key: null, keys: null };

/** Teile-Nummern der Vorlage (zum Anzeigen, was zugeordnet wird). Lädt das ZIP-Modul bei Bedarf. */
async function templateKeys() {
  const st = store.umlagerungSettings();
  const bytes = store.umlagerungTemplate();
  if (!bytes) return null;
  if (templateInfo.key !== st.uploadedAt) {
    const { rows } = readTemplate(await loadFflate(), bytes);
    templateInfo = { key: st.uploadedAt, keys: new Set(rows.map((r) => digits(r.nr)).filter(Boolean)) };
  }
  return templateInfo.keys;
}

const openOrderItems = () => store.orderlist()
  .filter((e) => e.status === 'offen' && store.getMaterial(e.materialId))
  .map((e) => { const m = store.getMaterial(e.materialId); return { entryId: e.id, nr: m.nr, description: m.description || '', qty: e.qty || 1 }; });

function umlagBox() {
  const items = openOrderItems();
  if (!items.length) return '';
  const st = store.umlagerungSettings();
  if (!store.umlagerungTemplate()) {
    return `<div class="card box umlag"><p><b>Umlagerungsschein</b> – die Excel-Vorlage fehlt noch.
      <a href="#/mehr">Unter ⚙ Mehr hochladen</a>.</p></div>`;
  }
  const pallets = items.reduce((s, i) => s + i.qty, 0);
  const direct = Boolean(store.mailService() && st.to);
  return `<div class="card box umlag">
    <div class="umlag-head">${icon.download}<div><b>Umlagerungsschein</b>
      <span>${plural(items.length, 'Position', 'Positionen')} · ${plural(pallets, 'Palette', 'Paletten')} <span class="muted">(Menge = Anzahl Paletten)</span></span></div></div>
    <p class="umlag-missing" id="umlag-missing" hidden></p>
    ${direct ? `<div class="btn-row2">
      <button type="button" class="btn btn-primary" id="umlag-send">${icon.send}<span>Jetzt senden</span></button>
      <button type="button" class="btn btn-secondary" id="umlag-dl">${icon.download}<span>Excel</span></button>
    </div>
    <p class="hint">Geht direkt an ${esc(st.to)} · <button type="button" class="link-btn" id="umlag-mail">über Mail-App</button></p>`
    : `<div class="btn-row2">
      <button type="button" class="btn btn-primary" id="umlag-mail">${icon.share}<span>Per Mail senden</span></button>
      <button type="button" class="btn btn-secondary" id="umlag-dl">${icon.download}<span>Excel</span></button>
    </div>
    ${st.to ? `<p class="hint">Empfänger: ${esc(st.to)}</p>` : ''}
    ${store.mailService() && !st.to ? '<p class="hint">Für „Jetzt senden“ unter ⚙ einen Mail-Empfänger eintragen.</p>' : ''}
    ${isAndroid ? '<p class="hint">Android: Die Excel-Datei wird gespeichert und die Mail-App geöffnet – dort über 📎 aus „Downloads“ anhängen.</p>' : ''}`}
  </div>`;
}

async function bindUmlag(root) {
  const box = $('.umlag', root);
  if (!box || !$('#umlag-dl', box)) return;
  $('#umlag-send', box)?.addEventListener('click', (e) => sendUmlagerungDirect(e.currentTarget));
  $('#umlag-mail', box)?.addEventListener('click', () => sendUmlagerung(true));
  $('#umlag-dl', box).addEventListener('click', () => sendUmlagerung(false));
  prepareUmlagerung().catch((ex) => console.error(ex)); // schon vorab erzeugen → Tippen wirkt sofort
  try {
    const keys = await templateKeys();
    const missing = openOrderItems().filter((i) => !keys?.has(digits(i.nr)));
    const p = $('#umlag-missing', box);
    if (p && missing.length) {
      p.hidden = false;
      p.textContent = `Nicht in der Vorlage, wird unten angehängt: ${missing.map((i) => i.nr).join(', ')}`;
    }
  } catch (ex) { console.error(ex); }
}

// Excel lässt sich auf Android nicht teilen (siehe shareOrDownload) → dort: speichern + Mail-App öffnen.

let umlagReady = null; // { key, promise, value }
const umlagKey = () => JSON.stringify([openOrderItems(), store.umlagerungSettings().uploadedAt, store.localDate()]);

/** Erzeugt die Excel-Datei für die aktuelle Bestellliste (wird gemerkt, solange sich nichts ändert). */
function prepareUmlagerung() {
  const key = umlagKey();
  if (umlagReady?.key !== key) {
    const entry = { key, value: null };
    entry.promise = (async () => {
      const items = openOrderItems();
      const fflate = await loadFflate();
      const { bytes, appended } = fillUmlagerung(fflate, store.umlagerungTemplate(), items, new Date());
      const name = `Umlagerungsschein_${store.localDate()}.xlsx`;
      entry.value = { file: new File([bytes], name, { type: XLSX_TYPE }), items, appended };
      return entry.value;
    })();
    entry.promise.catch(() => { if (umlagReady === entry) umlagReady = null; });
    umlagReady = entry;
  }
  return umlagReady.promise;
}

function mailText(file, items, attachHint) {
  const st = store.umlagerungSettings();
  const day = new Date().toLocaleDateString('de-DE');
  const subject = `Umlagerungsschein BO-WERT ${day}`;
  const body = `Hallo,\n\nanbei der Umlagerungsschein vom ${day} (${plural(items.length, 'Position', 'Positionen')}).\n\nViele Grüße\nBO-WERT Konfektionierung`
    + (attachHint ? `\n\n(Bitte die Datei ${file.name} aus dem Download-Ordner anhängen.)` : '');
  const url = `mailto:${encodeURIComponent(st.to || '').replace(/%40/g, '@')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  return { subject, body, url };
}

/** Mail-Programm öffnen (über einen Link – funktioniert auch dort, wo location.href blockiert ist). */
function openMailto(url) {
  const a = Object.assign(document.createElement('a'), { href: url });
  document.body.append(a);
  a.click();
  a.remove();
}

function offerMarkOrdered(items, message) {
  const ids = items.map((i) => i.entryId);
  toast(message, 'ok', {
    label: 'Als bestellt markieren',
    run: () => { store.markOrdered(ids); toast('Als bestellt markiert'); },
  });
}

async function sendUmlagerung(asMail) {
  try {
    // Normalerweise schon fertig → kein Warten zwischen Tippen und Teilen
    const ready = umlagReady?.key === umlagKey() && umlagReady.value;
    const { file, items } = ready || await prepareUmlagerung();
    const n = plural(items.length, 'Position', 'Positionen');

    if (!asMail) {
      downloadFile(file);
      offerMarkOrdered(items, `Umlagerungsschein gespeichert (${n})`);
      return;
    }
    const canShareFile = !isAndroid && matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] });
    if (canShareFile) {
      const { subject, body } = mailText(file, items, false);
      try {
        await navigator.share({ files: [file], title: subject, text: body });
        offerMarkOrdered(items, `Umlagerungsschein geteilt (${n})`);
        return;
      } catch (ex) {
        if (ex.name === 'AbortError') return;
        if (ex.name !== 'NotAllowedError') throw ex;
        // Gerät lehnt Excel-Dateien beim Teilen ab → speichern + Mail-App über eigenen Tipp öffnen
        downloadFile(file);
        toast('Excel gespeichert – jetzt die Mail öffnen und die Datei anhängen.', 'ok', {
          label: 'Mail öffnen', run: () => { openMailto(mailText(file, items, true).url); offerMarkOrdered(items, `Umlagerungsschein: ${n}`); },
        });
        return;
      }
    }
    // Android / Computer: Datei speichern und Mail-App mit Empfänger + Betreff öffnen
    downloadFile(file);
    const { url } = mailText(file, items, true);
    setTimeout(() => openMailto(url), 400);
    offerMarkOrdered(items, `Excel gespeichert – in der Mail über 📎 aus „Downloads“ anhängen`);
  } catch (ex) {
    console.error(ex);
    toast(`Umlagerungsschein fehlgeschlagen: ${ex.message}`, 'error');
  }
}


// ---------- Direkter Mailversand (Google Apps Script, mail/Code.gs) ----------

async function fileBase64(file) {
  const u = new Uint8Array(await file.arrayBuffer());
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Schickt eine Anfrage an den Mail-Dienst. payload: { to, subject, body, files } oder { test: true }. */
async function callMailService({ files = [], ...payload }) {
  const url = store.mailService();
  if (!url) throw new Error('Kein Mailversand eingerichtet (⚙ Mehr → Mailversand).');
  if (!navigator.onLine) throw new Error('Für den Versand wird eine Internetverbindung gebraucht.');
  const request = {
    ...payload,
    idToken: await store.idToken(),
    attachments: await Promise.all(files.map(async (f) => ({ name: f.name, mimeType: f.type, data: await fileBase64(f) }))),
  };
  let res;
  try {
    // Ohne eigenen Content-Type (= text/plain) → keine CORS-Vorabanfrage, die Apps Script nicht beantwortet
    res = await fetch(url, { method: 'POST', body: JSON.stringify(request) });
  } catch {
    throw new Error('Mail-Dienst nicht erreichbar.');
  }
  let answer;
  try { answer = await res.json(); } catch {
    throw new Error('Unerwartete Antwort vom Mail-Dienst – ist die Web-App für „Jeder“ freigegeben?');
  }
  if (!answer.ok) throw new Error(answer.fehler || 'Versand fehlgeschlagen.');
  return answer;
}

async function sendUmlagerungDirect(btn) {
  const to = store.umlagerungSettings().to;
  try {
    const ready = umlagReady?.key === umlagKey() && umlagReady.value;
    const { file, items } = ready || await prepareUmlagerung();
    const n = plural(items.length, 'Position', 'Positionen');
    if (!confirm(`Umlagerungsschein (${n}) jetzt an ${to} senden?`)) return;
    const label = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner small"></span><span>Wird gesendet …</span>';
    try {
      const { subject, body } = mailText(file, items, false);
      await callMailService({ to, subject, body, files: [file] });
    } finally {
      if (btn.isConnected) { btn.disabled = false; btn.innerHTML = label; }
    }
    offerMarkOrdered(items, `Gesendet an ${to} (${n})`);
  } catch (ex) {
    console.error(ex);
    toast(`Senden fehlgeschlagen: ${ex.message}`, 'error');
  }
}

async function uploadTemplate(file) {
  try {
    if (!/\.xlsx$/i.test(file.name)) throw new Error('Bitte die Excel-Datei (.xlsx) wählen.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const { rows } = readTemplate(await loadFflate(), bytes);
    store.saveUmlagerungTemplate(bytes, file.name);
    toast(`Vorlage gespeichert (${rows.length} Materialzeilen)`);
  } catch (ex) {
    console.error(ex);
    toast(ex.message, 'error');
  }
}

// ======================================================================
// Packhinweise
// ======================================================================

function viewFile(articleId, fileId) {
  const a = store.getArticle(articleId);
  const f = store.getArticleFile(a, fileId);
  if (!f) return notFound('Packhinweis');
  const pdf = isPdf(f);
  const view = {
    title: 'Packhinweis',
    back: `#/artikel/${a.id}`,
    tab: 'artikel',
    action: `<button type="button" class="icon-btn" id="rename" aria-label="Umbenennen" title="Umbenennen">${icon.edit}</button>`,
    html: `
      <div class="detail-head">
        <span class="eyebrow">Packhinweis · <a href="#/artikel/${a.id}">${esc(a.name)}</a></span>
        <div class="detail-title" id="file-title">${esc(f.name)}</div>
        <div class="detail-sub">${pdf ? 'PDF' : 'Foto'} · ${fileSize(f.size)} · ${formatDate(f.createdAt)}</div>
      </div>
      <div class="file-view${pdf ? ' is-pdf' : ''}" id="file-box"><div class="loading"><span class="spinner"></span>Wird geladen …</div></div>
      <p class="hint center" id="zoom-hint" hidden>Mit zwei Fingern vergrößern.</p>
      <button type="button" class="btn btn-secondary btn-block" id="share" hidden>${icon.share}<span>${pdf ? 'In anderer App öffnen / teilen' : 'Teilen / speichern'}</span></button>
      ${deleteButton('Packhinweis löschen')}`,
    mount(root) {
      let url = '';
      let file = null;
      let cleanup = null;
      let deleting = false;
      const alive = () => currentView === view;
      const box = $('#file-box', root);
      const cur = () => store.getArticleFile(store.getArticle(a.id), f.id) || f;

      store.loadFile(f).then(async (blob) => {
        if (!alive()) return;
        const ext = pdf ? 'pdf' : (blob.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg');
        file = new File([blob], `${cur().name.replace(/[\\/:*?"<>|]+/g, '-')}.${ext}`, { type: blob.type });
        url = URL.createObjectURL(blob);
        $('#share', root).hidden = false;
        if (!pdf) {
          box.innerHTML = `<img class="file-img" src="${url}" alt="${esc(f.name)}">`;
          $('#zoom-hint', root).hidden = false;
          return;
        }
        box.innerHTML = '';
        try {
          cleanup = await renderPdf(blob, box, alive);
          if (alive()) $('#zoom-hint', root).hidden = false;
        } catch (ex) {
          console.error(ex);
          box.innerHTML = '<p class="empty-inline pad">PDF kann hier nicht angezeigt werden – über den Knopf unten in einer anderen App öffnen.</p>';
        }
      }).catch((ex) => {
        console.error(ex);
        if (alive()) box.innerHTML = `<p class="empty-inline pad">${esc(ex.message)}</p>`;
      });

      // Beim Verlassen der Ansicht Speicher freigeben
      const leave = () => {
        if (alive()) return;
        window.removeEventListener('hashchange', leave);
        if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
        cleanup?.();
      };
      window.addEventListener('hashchange', leave);

      $('#share', root).addEventListener('click', async () => {
        if (!file) return;
        try {
          await shareOrDownload(file);
        } catch (ex) {
          if (ex.name !== 'AbortError') toast(`Teilen nicht möglich: ${ex.message}`, 'error');
        }
      });
      $('#rename').addEventListener('click', () => {
        const name = prompt('Name des Packhinweises:', cur().name);
        if (name == null || !name.trim()) return;
        store.renameArticleFile(a.id, f.id, name);
        toast('Umbenannt');
      });
      $('#del', root).addEventListener('click', () => {
        if (!confirm(`Packhinweis „${cur().name}“ löschen?`)) return;
        deleting = true;
        store.removeArticleFile(a.id, f.id);
        toast('Packhinweis gelöscht');
        back(`#/artikel/${a.id}`);
      });

      // Datenänderungen (auch von anderen Handys): Datei nicht neu laden, nur den Namen nachziehen.
      return () => {
        if (deleting || !alive()) return;
        if (!store.getArticleFile(store.getArticle(a.id), f.id)) {
          toast('Packhinweis wurde gelöscht');
          replace(`#/artikel/${a.id}`);
          return;
        }
        $('#file-title', root).textContent = cur().name;
      };
    },
  };
  return view;
}

/**
 * Datei-Auswahl für Packhinweise: ein festes, unsichtbares Eingabefeld außerhalb der Ansichten,
 * damit die Auswahl nicht verloren geht, falls die Ansicht währenddessen neu gezeichnet wird.
 */
const uploadInput = Object.assign(document.createElement('input'), {
  type: 'file', accept: ACCEPT, multiple: true, hidden: true, id: 'upload',
});
document.body.append(uploadInput);
let uploadTarget = null;

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-label]');
  if (!b) return;
  e.preventDefault();
  const o = store.getOrder(b.dataset.label);
  if (!o) return;
  const prev = store.labelState(o);
  const st = store.nextLabelState(o);
  store.setOrderLabels(o.id, st);
  navigator.vibrate?.(15);
  toast(`${o.nr}: ${LABEL_TEXT[st]}`, 'ok', { label: 'Rückgängig', run: () => store.setOrderLabels(o.id, prev) });
});

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-upload]');
  if (!b) return;
  uploadTarget = b.dataset.upload;
  uploadInput.click();
});

uploadInput.addEventListener('change', async () => {
  const chosen = [...uploadInput.files];
  uploadInput.value = '';
  const articleId = uploadTarget;
  if (!chosen.length || !store.getArticle(articleId)) return;
  toast(chosen.length > 1 ? `${chosen.length} Dateien werden vorbereitet …` : 'Wird vorbereitet …');
  let ok = 0;
  const errors = [];
  for (const file of chosen) {
    try {
      await store.addArticleFile(articleId, await prepareUpload(file));
      ok += 1;
    } catch (ex) {
      console.error(ex);
      errors.push(ex.message);
    }
  }
  if (errors.length) toast(errors.join(' '), 'error');
  else toast(`${plural(ok, 'Packhinweis', 'Packhinweise')} gespeichert${navigator.onLine ? '' : ' – wird hochgeladen, sobald Empfang da ist'}`);
});

function viewMaterials(query) {
  const onlyOpen = new URLSearchParams(query || '').get('offen') === '1';
  const sorts = [['location', 'Lagerort'], ['description', 'Beschreibung'], ['nr', 'Nummer']];
  return {
    title: 'Material',
    tab: 'artikel',
    html: `${pageSeg('material')}${filterField('Material oder Lagerort filtern …', 'material')}
      ${onlyOpen ? filterChip('Nur Material ohne Lagerort', '#/material') : ''}
      <div class="seg" role="group" aria-label="Sortieren nach">
        ${sorts.map(([k, l]) => `<button type="button" data-sort="${k}">${l}</button>`).join('')}
      </div>
      <div id="list"></div>
      <a class="fab" href="#/material/neu" aria-label="Neues Material">${icon.plus}</a>`,
    mount(root) {
      const seg = $('.seg', root);
      const syncSeg = () => $$('button', seg).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.sort === prefs.materialSort)));
      const draw = () => {
        const q = state.filter.material;
        const m = matcher(q);
        const key = prefs.materialSort;
        let list = store.materials().filter((x) => !onlyOpen || !x.location);
        if (q.trim()) list = list.filter((x) => m(x.nr) || m(x.description) || m(x.location));
        list.sort((x, y) => (key === 'location'
          ? locCmp(x.location, y.location) || natCmp(x.nr, y.nr)
          : natCmp(x[key] || '~', y[key] || '~') || natCmp(x.nr, y.nr)));
        $('#list', root).innerHTML = list.length
          ? `<div class="card"><ul class="mats pad">${list.map((x) => {
            const used = store.articlesWithMaterial(x.id).map((a) => esc(a.name));
            return materialRow(x, { note: used.length ? `für ${used.join(', ')}` : '<span class="warn-text">keinem Artikel zugeordnet</span>' });
          }).join('')}</ul></div>`
          : store.materials().length
            ? emptyBox('Keine Treffer', onlyOpen ? 'Alle Materialien haben einen Lagerort.' : 'Filter anpassen oder löschen.')
            : emptyBox('Noch kein Material', 'Material legst du am einfachsten direkt beim Artikel an – oder tippe auf <b>+</b>.');
      };
      seg.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        prefs.materialSort = b.dataset.sort;
        savePrefs();
        syncSeg();
        draw();
      });
      bindFilter(root, 'material', draw);
      syncSeg();
      draw();
      return draw;
    },
  };
}

/** Material ansehen/bearbeiten (Artikelnummer, Beschreibung, Lagerort) + Entnehmen. */
function viewMaterial(id, query) {
  const m = id ? store.getMaterial(id) : null;
  if (id && !m) return notFound('Material');
  const fromArticle = store.getArticle(new URLSearchParams(query || '').get('artikel') || '');
  const used = m ? store.articlesWithMaterial(m.id) : [];
  const inFromArticle = fromArticle && m && (fromArticle.materialIds || []).includes(m.id);
  return {
    title: m ? 'Material' : 'Neues Material',
    back: fromArticle ? `#/artikel/${fromArticle.id}` : '#/material',
    tab: 'artikel',
    form: true,
    html: `
      ${m ? `<div class="detail-head mat-head">
        ${locBadge(m.location)}
        <div><span class="eyebrow">Artikelnummer</span><div class="detail-title small">${esc(m.nr)}</div>
          ${m.description ? `<div class="detail-sub">${esc(m.description)}</div>` : ''}</div>
      </div>
      <div class="take-big" id="take-box">${takeButton(m)}</div>` : ''}
      <form class="card form" id="f" novalidate>
        ${field({ id: 'nr', label: 'Artikelnummer', value: m?.nr, placeholder: 'z. B. 001240007100', attrs: `${CODE_ATTRS} enterkeyhint="next"` })}
        ${field({ id: 'desc', label: 'Beschreibung', optional: true, value: m?.description, placeholder: 'z. B. Lagerbeutel 70x100', attrs: 'autocomplete="off" enterkeyhint="next"' })}
        ${field({ id: 'loc', label: 'Lagerort', optional: true, value: m?.location, placeholder: 'z. B. R3-F2', attrs: `${CODE_ATTRS} enterkeyhint="done"`, suggest: true,
          hint: used.length > 1 ? `Gilt für alle ${used.length} Artikel, die dieses Material verwenden.` : '' })}
        <p class="form-error" id="err" role="alert"></p>
        <button class="btn btn-primary btn-block" type="submit">Speichern</button>
      </form>
      ${m ? `${sectionTitle('Verwendet in', used.length)}
        ${used.length ? `<ul class="card list">${used.map(articleRow).join('')}</ul>` : '<p class="hint">Keinem Artikel zugeordnet.</p>'}
        ${inFromArticle ? `<button type="button" class="btn btn-secondary btn-block" id="unlink">${icon.close}<span>Aus Artikel „${esc(fromArticle.name)}“ entfernen</span></button>` : ''}
        ${deleteButton('Material ganz löschen')}` : ''}`,
    mount(root) {
      const nr = $('#nr', root);
      const desc = $('#desc', root);
      const loc = $('#loc', root);
      locationSuggest(loc);
      nextOnEnter(nr, desc, loc);
      $('#f', root).addEventListener('submit', (e) => {
        e.preventDefault();
        try {
          store.saveMaterial({ id: m?.id, nr: nr.value, description: desc.value, location: loc.value });
          toast('Material gespeichert');
          back(fromArticle ? `#/artikel/${fromArticle.id}` : '#/material');
        } catch (ex) {
          $('#err', root).textContent = ex.message;
        }
      });
      $('#unlink', root)?.addEventListener('click', () => {
        store.removeMaterialFromArticle(fromArticle.id, m.id);
        toast(`Aus „${fromArticle.name}“ entfernt`);
        back(`#/artikel/${fromArticle.id}`);
      });
      $('#del', root)?.addEventListener('click', () => {
        const extra = used.length ? `\n\nEs wird aus ${plural(used.length, 'Artikel', 'Artikeln')} entfernt.` : '';
        if (!confirm(`Material ${m.nr} ganz löschen?${extra}`)) return;
        store.deleteMaterial(m.id);
        toast('Material gelöscht');
        replace('#/material');
      });
      if (!m) nr.focus();
      // Nur den Entnehmen-Zähler auffrischen, nicht das Formular.
      if (m) return () => { const box = $('#take-box', root); if (box && store.getMaterial(m.id)) box.innerHTML = takeButton(store.getMaterial(m.id)); };
      return null;
    },
  };
}

// ======================================================================
// Bestellliste
// ======================================================================

function viewOrderList() {
  return {
    title: 'Bestellliste',
    tab: 'bestellliste',
    action: `<button type="button" class="icon-btn" id="share" aria-label="Bestellliste teilen" title="Teilen">${icon.share}</button>
      <a class="icon-btn" href="#/mehr" aria-label="Mehr" title="Mehr">${icon.gear}</a>`,
    html: '<div id="list"></div>',
    mount(root) {
      const draw = () => {
        const all = store.orderlist().filter((e) => store.getMaterial(e.materialId));
        const byLoc = (x, y) => locCmp(store.getMaterial(x.materialId).location, store.getMaterial(y.materialId).location);
        const open = all.filter((e) => e.status === 'offen').sort(byLoc);
        const ordered = all.filter((e) => e.status === 'bestellt').sort((x, y) => (y.orderedAt || '').localeCompare(x.orderedAt || ''));
        if (!all.length) {
          $('#list', root).innerHTML = emptyBox('Bestellliste ist leer',
            'Tippe überall, wo ein Lagerort steht, auf <b>Entnehmen</b> – das Material landet dann hier zum Nachbestellen.');
          return;
        }
        $('#list', root).innerHTML = `
          ${sectionTitle('Nachbestellen', open.length, open.length > 1 ? '<button type="button" class="link-btn" id="all-ordered">Alle bestellt</button>' : '')}
          ${open.length ? `<ul class="card ol">${open.map(openEntry).join('')}</ul>` : '<p class="hint">Nichts offen.</p>'}
          ${umlagBox()}
          ${ordered.length ? `${sectionTitle('Bestellt', ordered.length)}<ul class="card ol">${ordered.map(orderedEntry).join('')}</ul>` : ''}`;
      };
      // Am Listen-Element (wird mit der Ansicht neu erzeugt), nicht an #main – sonst doppelte Handler.
      $('#list', root).addEventListener('click', (e) => {
        const b = e.target.closest('[data-act]');
        if (b) {
          const { act, id } = b.dataset;
          if (act === 'plus') store.changeQty(id, 1);
          if (act === 'minus') store.changeQty(id, -1);
          if (act === 'ordered') { store.markOrdered([id]); toast('Als bestellt markiert'); }
          if (act === 'reopen') store.reopenEntry(id);
          if (act === 'done') {
            store.removeEntry(id);
            toast('Erledigt – aus der Liste entfernt');
          }
          return;
        }
        if (e.target.closest('#all-ordered')) {
          const open = store.orderlist().filter((x) => x.status === 'offen').map((x) => x.id);
          if (confirm(`${plural(open.length, 'Position', 'Positionen')} als bestellt markieren?`)) {
            store.markOrdered(open);
            toast('Alle als bestellt markiert');
          }
        }
      });
      $('#share').addEventListener('click', shareOrderList);
      const redraw = () => { draw(); bindUmlag(root); };
      redraw();
      return redraw;
    },
  };
}

function entryMain(e) {
  const m = store.getMaterial(e.materialId);
  return `${locBadge(m.location)}
    <a class="mat-body" href="#/material/${m.id}">
      <span class="mat-name">${esc(materialTitle(m))}</span>
      ${m.description ? `<span class="mat-meta">Nr. ${esc(m.nr)}</span>` : ''}
      <span class="mat-note muted">${e.status === 'bestellt' ? `bestellt ${esc(formatDate(e.orderedAt))}` : `seit ${esc(formatDate(e.createdAt))}`}</span>
    </a>`;
}

function openEntry(e) {
  return `<li class="ol-item">
    <div class="ol-top">${entryMain(e)}</div>
    <div class="ol-actions">
      <div class="stepper" role="group" aria-label="Menge">
        <button type="button" data-act="minus" data-id="${e.id}" aria-label="weniger">${icon.minus}</button>
        <b>${e.qty || 1}</b>
        <button type="button" data-act="plus" data-id="${e.id}" aria-label="mehr">${icon.plus}</button>
      </div>
      <button type="button" class="btn btn-secondary btn-small" data-act="ordered" data-id="${e.id}">${icon.check}<span>Bestellt</span></button>
    </div>
  </li>`;
}

function orderedEntry(e) {
  return `<li class="ol-item is-ordered">
    <div class="ol-top">${entryMain(e)}<b class="ol-qty">${e.qty || 1}×</b></div>
    <div class="ol-actions">
      <button type="button" class="btn btn-ghost btn-small" data-act="reopen" data-id="${e.id}">${icon.undo}<span>Zurück</span></button>
      <button type="button" class="btn btn-secondary btn-small" data-act="done" data-id="${e.id}">${icon.check}<span>Eingetroffen</span></button>
    </div>
  </li>`;
}

async function shareOrderList() {
  const open = store.orderlist().filter((e) => e.status === 'offen' && store.getMaterial(e.materialId));
  if (!open.length) { toast('Nichts zum Nachbestellen'); return; }
  const lines = open.map((e) => {
    const m = store.getMaterial(e.materialId);
    return `• ${e.qty || 1}× ${m.nr}${m.description ? ` – ${m.description}` : ''}${m.location ? ` (${m.location})` : ''}`;
  });
  const text = `Bestellliste Konfektionierung – ${new Date().toLocaleDateString('de-DE')}\n\n${lines.join('\n')}`;
  try {
    if (matchMedia('(pointer: coarse)').matches && navigator.share) {
      await navigator.share({ title: 'Bestellliste', text });
    } else {
      await navigator.clipboard.writeText(text);
      toast('Bestellliste kopiert');
    }
  } catch (ex) {
    if (ex.name !== 'AbortError') toast('Teilen nicht möglich', 'error');
  }
}

// ======================================================================
// Mehr: Datenbestand, Export, App-Installation, Abmelden
// ======================================================================

const isInstalled = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function viewMore() {
  return {
    title: 'Mehr',
    back: HOME,
    html: `
      ${billing ? `${sectionTitle('Abrechnung')}
      <ul class="card list">
        ${row({ href: '#/umsatz', title: 'Umsatz', sub: 'Tage, Monate, je Artikel' })}
        ${row({ href: '#/preise', title: 'Preise pro Satz', sub: 'je Artikel, mit „gültig ab“' })}
        ${row({ href: '#/rechnungen', title: 'Rechnungen', sub: 'erstellen, Archiv, Storno' })}
      </ul>
      ${sectionTitle('Konfektionierung')}
      <ul class="card list">
        ${row({ href: '#/suche', title: 'Suche', sub: 'Auftrag, Artikel, Material' })}
        ${row({ href: '#/material', title: 'Materialien' })}
        ${row({ href: '#/bestellliste', title: 'Bestellliste' })}
      </ul>` : ''}
      ${sectionTitle('Datenbestand')}
      <div class="card stats">
        <a href="#/auftraege"><b>${store.orders().length}</b><span>Aufträge</span></a>
        <a href="#/artikel"><b>${store.articles().length}</b><span>Artikel</span></a>
        <a href="#/material"><b>${store.materials().length}</b><span>Materialien</span></a>
      </div>

      ${sectionTitle('Lieferscheine')}
      <form class="card box" id="ls-form" novalidate>
        <p>Die Nummern werden beim Erstellen fortlaufend vergeben. Im neuen Jahr beginnen sie mit JJJJ0001.</p>
        <div class="field"><label for="next-no">Nächste Lieferscheinnummer</label>
          <div class="input-row"><input id="next-no" class="input" inputmode="numeric" autocomplete="off" value="${store.nextDeliveryNo()}">
          <button class="btn btn-secondary" type="submit">Speichern</button></div></div>
        <p class="form-error" id="ls-err" role="alert"></p>
      </form>
      <form class="card box" id="ls-to-form" novalidate>
        <div class="field" style="margin-top:12px"><label for="ls-to">Automatisch senden an <span class="opt">optional</span></label>
          <div class="input-row"><input id="ls-to" class="input" type="email" inputmode="email" autocomplete="off" value="${esc(store.lsMailTo())}" placeholder="name@firma.de, …">
          <button class="btn btn-secondary" type="submit">Speichern</button></div>
          <p class="hint">Beim Erstellen gehen die Lieferscheine automatisch per Mail an diese Adressen (je Lieferschein ein PDF, über den Mailversand). Mehrere mit Komma trennen. Leer = nicht automatisch.</p></div>
        <p class="form-error" id="ls-to-err" role="alert"></p>
      </form>

      ${sectionTitle('Umlagerungsschein')}
      <form class="card box" id="umlag-form" novalidate>
        <p>${store.umlagerungTemplate()
          ? `Vorlage: <b>${esc(store.umlagerungSettings().name)}</b> (${formatDate(store.umlagerungSettings().uploadedAt)})`
          : '<span class="warn-text">Noch keine Vorlage.</span> Die Excel-Datei (UmlagerungsscheinBOWERT.xlsx) einmal hochladen.'}</p>
        <button type="button" class="btn btn-secondary btn-block" id="tpl-up">${icon.upload}<span>${store.umlagerungTemplate() ? 'Vorlage ersetzen' : 'Vorlage hochladen'}</span></button>
        <input type="file" id="tpl-file" accept=".xlsx,${'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}" hidden>
        <div class="field" style="margin-top:14px"><label for="umlag-to">Mail-Empfänger <span class="opt">optional</span></label>
          <div class="input-row"><input id="umlag-to" class="input" type="email" inputmode="email" autocomplete="off" value="${esc(store.umlagerungSettings().to || '')}" placeholder="name@firma.de">
          <button class="btn btn-secondary" type="submit">Speichern</button></div>
          <p class="hint">Mehrere Adressen mit Komma trennen. Mit eingerichtetem Mailversand geht der Schein mit „Jetzt senden“ direkt dorthin.</p></div>
        <p class="form-error" id="umlag-err" role="alert"></p>
      </form>

      ${sectionTitle('Mailversand')}
      <form class="card box" id="mail-form" novalidate>
        <p>Direkt aus der App verschicken – über das Gmail-Arbeitskonto (Google Apps Script).
          <a href="https://github.com/steffenkastian/bowert-konfektionierung/blob/main/mail/Code.gs" target="_blank" rel="noopener">Skript &amp; Anleitung</a></p>
        <div class="field"><label for="mail-url">Web-App-URL</label>
          <input id="mail-url" class="input" type="url" inputmode="url" autocomplete="off" spellcheck="false" value="${esc(store.mailService())}" placeholder="https://script.google.com/macros/s/…/exec"></div>
        <div class="btn-row2 mail-btns">
          <button class="btn btn-secondary" type="submit">Speichern</button>
          <button class="btn btn-secondary" type="button" id="mail-test" ${store.mailService() ? '' : 'disabled'}>Verbindung testen</button>
        </div>
        <p class="hint" id="mail-status"></p>
        <p class="form-error" id="mail-err" role="alert"></p>
      </form>

      ${sectionTitle('Speicherung')}
      <div class="card box">
        <p>Die Daten liegen <b>online</b> (Firebase, Rechenzentrum Frankfurt). Alle Mitarbeiter sehen dieselben Daten,
          Änderungen erscheinen sofort auf allen Handys.</p>
        <p>Ohne Empfang funktioniert die App weiter – Änderungen werden übertragen, sobald wieder Verbindung besteht.</p>
        <button type="button" class="btn btn-secondary btn-block" id="export">${icon.download}<span>Sicherungskopie herunterladen</span></button>
        <a class="btn btn-secondary btn-block" href="#/altdaten" style="margin-top:10px">Altdaten übernehmen (altes System)</a>
      </div>

      ${isInstalled() ? '' : `${sectionTitle('Als App aufs Handy')}
      <div class="card box">
        <p><b>iPhone (Safari):</b> „Teilen“ ${icon.share} → „Zum Home-Bildschirm“.</p>
        <p><b>Android (Chrome):</b> Menü ⋮ → „App installieren“ oder „Zum Startbildschirm hinzufügen“.</p>
        <p class="hint">Danach einmal mit dem Passwort anmelden.</p>
      </div>`}

      <button type="button" class="btn btn-secondary btn-block" id="logout">${icon.logout}<span>Abmelden</span></button>
      <p class="version">BO-WERT ${APP_NAME} · v${APP_VERSION}</p>`,
    mount(root) {
      $('#export', root).addEventListener('click', exportBackup);
      $('#ls-to-form', root).addEventListener('submit', (e) => {
        e.preventDefault();
        try {
          store.setLsMailTo($('#ls-to', root).value);
          $('#ls-to-err', root).textContent = '';
          toast(store.lsMailTo() ? 'Lieferscheine werden ab jetzt automatisch verschickt' : 'Automatischer Versand ausgeschaltet');
        } catch (ex) { $('#ls-to-err', root).textContent = ex.message; }
      });
      $('#mail-form', root).addEventListener('submit', (e) => {
        e.preventDefault();
        try {
          store.setMailService($('#mail-url', root).value);
          $('#mail-err', root).textContent = '';
          $('#mail-test', root).disabled = !store.mailService();
          toast(store.mailService() ? 'Mailversand gespeichert – jetzt „Verbindung testen“' : 'Mailversand ausgeschaltet');
        } catch (ex) { $('#mail-err', root).textContent = ex.message; }
      });
      $('#mail-test', root).addEventListener('click', async (e) => {
        const b = e.currentTarget;
        const status = $('#mail-status', root);
        b.disabled = true;
        status.textContent = 'Wird geprüft …';
        $('#mail-err', root).textContent = '';
        try {
          const r = await callMailService({ test: true });
          status.textContent = `✓ Verbunden – Absender ${r.absender}${r.restKontingent != null ? `, heute noch ${r.restKontingent} Mails möglich` : ''}.`;
        } catch (ex) {
          status.textContent = '';
          $('#mail-err', root).textContent = ex.message;
        } finally { b.disabled = !store.mailService(); }
      });
      $('#tpl-up', root).addEventListener('click', () => $('#tpl-file', root).click());
      $('#tpl-file', root).addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) uploadTemplate(f); });
      $('#umlag-form', root).addEventListener('submit', (e) => {
        e.preventDefault();
        try {
          store.setUmlagerungMail($('#umlag-to', root).value);
          $('#umlag-err', root).textContent = '';
          toast('Mail-Empfänger gespeichert');
        } catch (ex) { $('#umlag-err', root).textContent = ex.message; }
      });
      $('#ls-form', root).addEventListener('submit', (e) => {
        e.preventDefault();
        try {
          store.setNextDeliveryNo($('#next-no', root).value);
          $('#ls-err', root).textContent = '';
          toast('Nächste Lieferscheinnummer gespeichert');
        } catch (ex) { $('#ls-err', root).textContent = ex.message; }
      });
      $('#logout', root).addEventListener('click', logout);
    },
  };
}

// ======================================================================
// Altdaten übernehmen (einmalig): Aufträge + „vor der App geliefert“ aus dem alten System
// Datei: { app: 'bowert-altdaten', articles: [{ key, name, lsText, perPallet, kuli }],
//          orders: [{ nr, bestellnr, menge, prevQty, articleKey }], skipped: [{ nr, grund }] }
// Nichts wird überschrieben: bestehende Aufträge bekommen nur, was fehlt.
// ======================================================================

let alt = null; // { name, data, map: { articleKey: articleId | 'neu' }, done }
const str = (v) => (v == null ? '' : String(v).trim());

/** Eindeutige Zuordnung eines alten Artikels: gleicher Name oder gleicher Lieferscheintext. */
function altGuess(x) {
  const byName = store.articles().filter((a) => norm(a.name) === norm(x.name));
  if (byName.length === 1) return byName[0].id;
  const byLs = x.lsText ? store.articles().filter((a) => norm(store.lsTextOf(a)) === norm(x.lsText)) : [];
  return byLs.length === 1 ? byLs[0].id : '';
}

/** Artikel nach Ähnlichkeit (gemeinsame Zahlen, Textteile) – für die Auswahlliste. */
function altRanked(x) {
  const nums = (t) => new Set((String(t || '').toLowerCase().replace(/µ/g, 'u').match(/\d+(?:[.,]\d+)?/g) || []).map((n) => n.replace(',', '.')));
  const want = nums(`${x.name} ${x.lsText}`);
  const m = matcher(x.name);
  return store.articles()
    .map((a) => {
      const have = nums(`${a.name} ${store.lsTextOf(a)}`);
      return { a, score: [...want].filter((n) => have.has(n)).length * 2 + m(a.name) + (Boolean(a.kuli) === Boolean(x.kuli) ? 0.5 : 0) };
    })
    .sort((p, q) => q.score - p.score || natCmp(p.a.name, q.a.name));
}

function altNewStatus(y) {
  if (y.prevQty && y.menge && y.prevQty >= y.menge) return 'fertig';
  return y.prevQty ? 'arbeit' : 'neu';
}

/** Was beim Übernehmen passieren würde. */
function altPlan() {
  const { data, map } = alt;
  const art = Object.fromEntries(data.articles.map((x) => [x.key, x]));
  const problems = [];
  for (const x of data.articles) {
    if (!map[x.key]) problems.push(`Artikel „${x.name}“ zuordnen`);
    else if (map[x.key] === 'neu' && store.findArticleByName(x.name)) problems.push(`Artikel „${x.name}“ gibt es schon – bitte ihn wählen statt „neu“`);
  }
  const newOrders = [];
  const updates = [];
  const unchanged = [];
  for (const y of data.orders) {
    const o = store.findOrderByNr(y.nr);
    if (!o) { newOrders.push({ y, x: art[y.articleKey], status: altNewStatus(y) }); continue; }
    const fill = {};
    if (!str(o.bestellnr) && y.bestellnr) fill.bestellnr = y.bestellnr;
    if (o.menge == null && y.menge != null) fill.menge = y.menge;
    if (o.prevQty == null && y.prevQty) fill.prevQty = y.prevQty;
    if (!store.getArticle(o.articleId)) fill.article = art[y.articleKey]?.name;
    (Object.keys(fill).length ? updates : unchanged).push({ y, o, fill });
  }
  const kuliSet = data.articles.filter((x) => x.kuli && map[x.key] && map[x.key] !== 'neu' && !store.getArticle(map[x.key])?.kuli);
  return { problems, newOrders, updates, unchanged, kuliSet, newArticles: data.articles.filter((x) => map[x.key] === 'neu') };
}

function viewAltdaten() {
  const base = { title: 'Altdaten übernehmen', back: '#/mehr', form: true };
  if (!alt) {
    return {
      ...base,
      html: `
        <div class="card box">
          <p>Einmalige Übernahme aus dem alten System (Datei <b>altdaten-2026.json</b>). Erst kommt eine
            <b>Vorschau</b> – geschrieben wird erst mit „Übernehmen“. Vorher wird automatisch eine Sicherungskopie heruntergeladen.</p>
          <label class="btn btn-primary btn-block">${icon.upload}<span>Datei wählen</span>
            <input type="file" id="alt-file" accept=".json,application/json" hidden></label>
          <p class="form-error" id="err" role="alert"></p>
        </div>`,
      mount(root) {
        $('#alt-file', root).addEventListener('change', async (e) => {
          const f = e.target.files[0];
          if (!f) return;
          try {
            const data = JSON.parse(await f.text());
            if (data.app !== 'bowert-altdaten' || !Array.isArray(data.orders) || !Array.isArray(data.articles)) throw new Error('Das ist keine Altdaten-Datei.');
            alt = { name: f.name, data, map: Object.fromEntries(data.articles.map((x) => [x.key, altGuess(x)])), done: null };
            render();
          } catch (ex) { $('#err', root).textContent = ex.message.startsWith('Unexpected') ? 'Die Datei ist kein gültiges JSON.' : ex.message; }
        });
      },
    };
  }
  if (alt.done) {
    const d = alt.done;
    return {
      ...base,
      html: `<p class="notice notice-ok">Übernommen: ${plural(d.newOrders, 'neuer Auftrag', 'neue Aufträge')}, ${plural(d.updates, 'Auftrag', 'Aufträge')} ergänzt,
          ${plural(d.newArticles, 'neuer Artikel', 'neue Artikel')}${d.kuli ? `, ${plural(d.kuli, 'Artikel', 'Artikel')} als Kuli markiert` : ''}.</p>
        <p class="hint">Die Sicherungskopie von vorher liegt im Download-Ordner.</p>
        <a class="btn btn-secondary btn-block" href="#/auftraege">Zu den Aufträgen</a>
        <button type="button" class="btn btn-secondary btn-block" id="alt-close">Fertig</button>`,
      mount(root) { $('#alt-close', root).addEventListener('click', () => { alt = null; replace('#/mehr'); }); },
    };
  }

  const { data, map } = alt;
  const plan = altPlan();
  const count = (key) => data.orders.filter((y) => y.articleKey === key).length;
  const artName = (key) => data.articles.find((x) => x.key === key)?.name || key;
  const target = (key) => (map[key] === 'neu' ? `neu: ${artName(key)}` : store.getArticle(map[key])?.name || '–');
  const n = (v) => (v == null || v === '' ? '–' : fmtN(v));
  const fillText = (f) => [f.bestellnr ? `Bestellnr. ${f.bestellnr}` : '', f.menge != null ? `Menge ${fmtN(f.menge)}` : '',
    f.prevQty ? `vor der App ${fmtN(f.prevQty)}` : '', f.article ? `Artikel ${f.article}` : ''].filter(Boolean).join(' · ');
  return {
    ...base,
    html: `
      <div class="card kvs">
        <div class="kv"><span>Datei</span><span>${esc(alt.name)}</span></div>
        <div class="kv"><span>Inhalt</span><span>${esc(data.quelle || '')}</span></div>
        <div class="kv"><span>Aufträge</span><span><b>${plan.newOrders.length}</b> neu · <b>${plan.updates.length}</b> ergänzen · ${plan.unchanged.length} unverändert</span></div>
      </div>
      ${data.skipped?.length ? `<p class="hint">Ausgelassen: ${esc(data.skipped.map((s) => `${s.nr} (${s.grund})`).join(', '))}</p>` : ''}

      ${sectionTitle('Artikel zuordnen', data.articles.length)}
      <div class="card alt-arts">${data.articles.map((x) => {
        const ranked = altRanked(x);
        const opt = (a) => `<option value="${a.id}"${map[x.key] === a.id ? ' selected' : ''}>${esc(a.name)}${a.kuli ? ' (Kuli)' : ''}</option>`;
        return `<div class="alt-art${map[x.key] ? '' : ' is-open'}">
          <div class="alt-art-main"><b>${esc(x.name)}</b>
            <small>${esc([x.lsText, x.perPallet ? `${fmtN(x.perPallet)} Satz/Pal` : '', x.kuli ? 'Kuli' : '', plural(count(x.key), 'Auftrag', 'Aufträge')].filter(Boolean).join(' · '))}</small></div>
          <select class="input" data-art="${esc(x.key)}" aria-label="Zuordnung für ${esc(x.name)}">
            <option value=""${map[x.key] ? '' : ' selected'} disabled>Bitte wählen …</option>
            <option value="neu"${map[x.key] === 'neu' ? ' selected' : ''}>Neu anlegen: ${esc(x.name)}</option>
            <optgroup label="Ähnlich">${ranked.filter((r) => r.score >= 1).slice(0, 8).map((r) => opt(r.a)).join('')}</optgroup>
            <optgroup label="Alle Artikel">${ranked.slice().sort((p, q) => natCmp(p.a.name, q.a.name)).map((r) => opt(r.a)).join('')}</optgroup>
          </select>
        </div>`;
      }).join('')}</div>

      ${sectionTitle('Neue Aufträge', plan.newOrders.length)}
      ${plan.newOrders.length ? `<div class="card table-card"><table class="tbl">
        <thead><tr><th>Auftrag</th><th class="num">Menge</th><th class="num">vor App</th></tr></thead>
        <tbody>${plan.newOrders.map(({ y, status }) => `<tr><td><b>${esc(y.nr)}</b><small>${esc(target(y.articleKey))} · ${esc(STATUS_LABEL[status])}${y.bestellnr ? ` · ${esc(y.bestellnr)}` : ''}</small></td>
          <td class="num">${n(y.menge)}</td><td class="num">${n(y.prevQty)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="hint">Keine.</p>'}

      ${sectionTitle('Bestehende Aufträge ergänzen', plan.updates.length)}
      ${plan.updates.length ? `<ul class="card list">${plan.updates.map(({ o, fill }) => row({
        href: `#/auftrag/${o.id}`, title: esc(o.nr), sub: esc(fillText(fill)),
      })).join('')}</ul>` : '<p class="hint">Keine.</p>'}
      ${plan.unchanged.length ? `<p class="hint">Schon vollständig in der App (bleiben unverändert): ${esc(plan.unchanged.map(({ o }) => o.nr).join(', '))}</p>` : ''}
      ${plan.kuliSet.length ? `<p class="hint">Werden als <b>Kuli</b> markiert: ${esc(plan.kuliSet.map((x) => store.getArticle(map[x.key])?.name).join(', '))}</p>` : ''}

      ${plan.problems.length ? `<p class="notice">${plan.problems.map(esc).join('<br>')}</p>` : ''}
      <p class="form-error" id="err" role="alert"></p>
      <button type="button" class="btn btn-primary btn-block" id="alt-go" ${plan.problems.length ? 'disabled' : ''}>${icon.check}<span>Übernehmen</span></button>
      <button type="button" class="btn btn-secondary btn-block" id="alt-cancel">Abbrechen</button>`,
    mount(root) {
      const rerender = () => { const y = window.scrollY; render(); window.scrollTo(0, y); };
      // genau ein Handler (root = #main bleibt beim Neuzeichnen bestehen → addEventListener würde sich ansammeln)
      root.onchange = (e) => {
        const key = e.target.dataset?.art;
        if (!key) return;
        alt.map[key] = e.target.value;
        rerender();
      };
      $('#alt-cancel', root).addEventListener('click', () => { alt = null; replace('#/mehr'); });
      $('#alt-go', root).addEventListener('click', () => {
        const p = altPlan();
        if (p.problems.length) return;
        if (!confirm(`${plural(p.newOrders.length, 'Auftrag', 'Aufträge')} anlegen, ${plural(p.updates.length, 'Auftrag', 'Aufträge')} ergänzen, ${plural(p.newArticles.length, 'Artikel', 'Artikel')} neu anlegen?\n\nVorher wird eine Sicherungskopie heruntergeladen.`)) return;
        try {
          // 1. Sicherung des jetzigen Stands
          downloadFile(new File([store.exportJSON()], `sicherung-vor-altdaten-${store.localDate()}.json`, { type: 'application/json' }));
          // 2. Artikel
          const idOf = {};
          for (const x of data.articles) {
            if (map[x.key] === 'neu') {
              idOf[x.key] = store.saveArticle({ name: x.name, perPallet: x.perPallet ?? '', lsText: x.lsText || '', kuli: Boolean(x.kuli) }).id;
            } else {
              idOf[x.key] = map[x.key];
              const a = store.getArticle(map[x.key]);
              if (x.kuli && !a.kuli) store.saveArticle({ id: a.id, name: a.name, artNr: a.artNr || '', perPallet: a.perPallet ?? '', lsText: a.lsText || '', kuli: true });
            }
          }
          // 3. Neue Aufträge
          for (const { y, status } of p.newOrders) {
            store.saveOrder({ nr: y.nr, articleName: store.getArticle(idOf[y.articleKey]).name, bestellnr: y.bestellnr || '',
              menge: y.menge ?? '', prevQty: y.prevQty ?? '', status });
          }
          // 4. Bestehende Aufträge: nur Fehlendes ergänzen
          for (const { y, o } of p.updates) {
            const a = store.getArticle(o.articleId) || store.getArticle(idOf[y.articleKey]);
            store.saveOrder({ id: o.id, nr: o.nr, note: o.note, articleName: a.name, status: store.orderStatus(o), after: o.after || '',
              bestellnr: str(o.bestellnr) || y.bestellnr || '', menge: o.menge ?? y.menge ?? '', prevQty: o.prevQty ?? y.prevQty ?? '' });
          }
          alt.done = { newOrders: p.newOrders.length, updates: p.updates.length, newArticles: p.newArticles.length, kuli: p.kuliSet.length };
          toast('Altdaten übernommen');
          render();
        } catch (ex) {
          console.error(ex);
          $('#err', root).textContent = `Abgebrochen: ${ex.message}`;
        }
      });
    },
  };
}

async function exportBackup() {
  const name = `${IS_BILLING ? 'abrechnung' : 'konfektionierung'}-${new Date().toISOString().slice(0, 10)}.json`;
  const file = new File([store.exportJSON()], name, { type: 'application/json' });
  try {
    const how = await shareOrDownload(file, { title: 'Konfektionierung – Sicherung' });
    if (how === 'downloaded') toast(`Sicherung gespeichert: ${name} (Ordner „Downloads“)`);
  } catch (ex) {
    if (ex.name !== 'AbortError') toast(`Sicherung fehlgeschlagen: ${ex.message}`, 'error');
  }
}

// ======================================================================
// Start
// ======================================================================

if (billing) {
  routes.unshift(...billing.billingRoutes({
    icon, fmtN, fmtDay, dayLabel, isIsoDate, sectionTitle, row, emptyBox, field, notFound,
    replace, notePdf, shareOrDownload, downloadFile, currentView: () => currentView,
    rerender: () => { const y = window.scrollY; render(); window.scrollTo(0, y); },
  }, route, ID, Q));
}

for (const tab of $$('.tab')) tab.insertAdjacentHTML('afterbegin', icon[tab.dataset.icon]);
$('#back').innerHTML = icon.back;

// „Entnehmen“ – funktioniert überall, wo ein Lagerort steht.
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-take]');
  if (!b) return;
  e.preventDefault();
  const m = store.getMaterial(b.dataset.take);
  if (!m) return;
  const qty = store.takeMaterial(m.id);
  navigator.vibrate?.(25);
  for (const btn of $$(`[data-take="${m.id}"]`)) btn.outerHTML = takeButton(m);
  toast(`${materialTitle(m)}: ${qty}× auf der Bestellliste`, 'ok', {
    label: 'Rückgängig',
    run: () => store.changeOpenQty(m.id, -1),
  });
});

// Erneutes Tippen auf den aktiven Tab: Suche fokussieren bzw. nach oben scrollen.
$('.tabbar').addEventListener('click', (e) => {
  const tab = e.target.closest('.tab');
  if (!tab || tab.getAttribute('href') !== currentHash()) return;
  e.preventDefault();
  const q = $('#q');
  if (q) { q.focus(); q.select(); } else window.scrollTo({ top: 0, behavior: 'smooth' });
});

// Beim Tippen am Handy Tab-Leiste ausblenden, damit sie nicht über der Tastatur klebt.
const isTextInput = (el) => el?.matches?.('input:not([type=file]), textarea, select');
document.addEventListener('focusin', (e) => {
  if (isTextInput(e.target)) document.body.classList.add('typing');
});
document.addEventListener('focusout', () => {
  setTimeout(() => {
    if (!isTextInput(document.activeElement)) document.body.classList.remove('typing');
  }, 60);
});

window.addEventListener('online', updateChrome);
window.addEventListener('offline', updateChrome);

history.scrollRestoration = 'manual';
if (!location.hash) history.replaceState(null, '', HOME);
stack = [currentHash()];
window.addEventListener('hashchange', onHashChange);

store.onChange(scheduleRefresh);
store.onChange(() => { archiveLegacy(); });
store.onError((ex) => {
  console.error(ex);
  if (ex.code === 'permission-denied') toast('Keine Berechtigung – bitte neu anmelden.', 'error');
  else toast(`Fehler beim Speichern: ${ex.message}`, 'error');
});

store.watchAuth((user) => {
  if (user && !store.isRightAccount(user)) { store.logout(); return; }
  if (user) {
    store.startSync();
    showScreen('app');
    render();
  } else {
    store.stopSync();
    showLogin();
  }
});

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  const hadController = Boolean(navigator.serviceWorker.controller);
  // Ein Service Worker für beide Apps (liegt im Hauptordner, gilt auch für /abrechnung/).
  navigator.serviceWorker.register(new URL('../sw.js', import.meta.url)).catch((e) => console.warn('Service Worker:', e));
  // Neue Version aktiv → einmal neu laden, damit alle Dateien zusammenpassen.
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) location.reload(); });
}
