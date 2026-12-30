"use strict";
const $ = id => document.getElementById(id);
const scroller = $("scroller"), dialog = $("dialog");
const phone = matchMedia("(max-width: 700px), (max-height: 500px)");
let HEAD = 28, TOP = 23, LANE = 20; // same sizes as --head and --top in style.css; setRowHeight() sets --lane
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
let S = null, ghosts = false, rows = new Map(), firstWeek = 0, lastWeek = 0, busy = false, syncError = null, todayShown;

// ---------- small helpers ----------
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("--")) e.style.setProperty(k, v);
    else if (k.includes("-")) e.setAttribute(k, v);
    else e[k] = v;
  }
  e.append(...kids.filter(k => k != null));
  return e;
}
// Days are counted as whole numbers since 1970, which avoids daylight-saving trouble.
const dayOf = d => Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5);
const dateOf = n => new Date(n * 864e5); // read with getUTC*
const parseDay = s => Math.round(Date.parse(s + "T00:00:00Z") / 864e5);
const weekOf = n => Math.floor((n + 3) / 7);
const mondayOf = w => w * 7 - 3;
const isoWeek = w => { const thu = mondayOf(w) + 3, y = dateOf(thu).getUTCFullYear(); return Math.floor((thu - Date.UTC(y, 0, 1) / 864e5) / 7) + 1; };
const today = () => dayOf(new Date());
const longDay = n => dateOf(n).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const clock = d => { const m = d.getMinutes(); return d.getHours() + (m ? ":" + String(m).padStart(2, "0") : ""); };
const fullClock = d => d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

function toast(text, undo) {
  clearTimeout(toast.t);
  $("toast").replaceChildren(text, ...(undo ? [el("button", { textContent: "Undo", onclick: () => { $("toast").replaceChildren(); undo(); } })] : []));
  toast.t = setTimeout(() => $("toast").replaceChildren(), undo ? 8000 : 4500);
}

// ---------- short names and hiding ----------
// The narrowest rule wins: this event, then its series, then every event with the same title.
const titleKey = t => "title:" + t.trim().toLowerCase();
const keysOf = e => [["event", `event:${e.cal}|${e.id}`], ...(e.series ? [["series", `series:${e.cal}|${e.series}`]] : []), ["title", titleKey(e.title)]];
function look(e, field) {
  for (const [scope, key] of keysOf(e)) {
    const v = S.settings.rules[key]?.[field];
    if (v !== undefined) return { v, scope, key };
  }
  return {};
}
const nameOf = e => look(e, "name").v || e.title;
const isHidden = e => look(e, "hidden").v === true;

async function saveRules(patch) {
  const before = Object.fromEntries(Object.keys(patch).map(k => [k, S.settings.rules[k] || null]));
  if (S.demo) {
    for (const [k, r] of Object.entries(patch)) (r && (r.name || r.hidden !== undefined)) ? S.settings.rules[k] = r : delete S.settings.rules[k];
  } else S.settings = { ...Backend.change({ rules: patch }), weeks: S.settings.weeks };
  render();
  return () => saveRules(before).catch(e => toast(e.message));
}
// Set one field at one scope and clear narrower rules that would mask it for this event.
function rulePatch(e, scope, field, value) {
  const patch = {};
  for (const [s, key] of keysOf(e)) {
    const old = S.settings.rules[key];
    if (s === scope) { patch[key] = { ...old, title: e.title, [field]: value }; break; }
    if (old && field in old) { patch[key] = { ...old }; delete patch[key][field]; }
  }
  return patch;
}

// ---------- drawing the calendar ----------
function prepare(e) {
  if (e.from !== undefined) return;
  if (e.allDay) { e.from = parseDay(e.start); e.to = Math.max(e.from, parseDay(e.end) - 1); }
  else {
    e.s = new Date(e.start); e.e = new Date(e.end);
    e.from = dayOf(e.s);
    // A late evening that ends after midnight stays on its own day; 24 hours or more spans.
    e.to = e.e - e.s >= 864e5 ? dayOf(new Date(e.e - 1)) : e.from;
  }
}
function chip(e, cls = "chip") {
  const name = nameOf(e), hid = isHidden(e);
  const b = el("button", { className: cls + (hid ? " ghost" : ""), "--c": e.color, title: (e.allDay ? "" : fullClock(e.s) + " ") + e.title + (hid ? " (hidden)" : "") });
  if (!e.allDay) b.append(el("time", { textContent: clock(e.s) }));
  b.append(name);
  b.ev = e;
  return b;
}
const shown = () => S.events.filter(e => { prepare(e); return S.calendars.find(c => c.id === e.cal)?.on !== false && (ghosts || !isHidden(e)); });
const eventsOn = d => shown().filter(e => e.from <= d && e.to >= d).sort(order);
const order = (a, b) => (b.allDay - a.allDay) || (a.allDay ? 0 : a.s - b.s) || a.title.localeCompare(b.title);

function render() {
  // Remember the (fractional) week at the top, so redrawing keeps your place.
  const topWeek = aim && Date.now() < aim.until ? aim.week : rows.size ? firstWeek + (scroller.scrollTop - rows.get(firstWeek).offsetTop + HEAD) / rowHeight() : null;
  firstWeek = weekOf(Date.UTC(S.years[0], 0, 1) / 864e5);
  lastWeek = weekOf(Date.UTC(S.years[1], 11, 31) / 864e5);
  todayShown = today();
  const single = new Map(), multi = new Map();
  const push = (m, k, v) => m.has(k) ? m.get(k).push(v) : m.set(k, [v]);
  for (const e of shown()) {
    if (e.from === e.to) push(single, e.from, e);
    else for (let w = Math.max(firstWeek, weekOf(e.from)); w <= Math.min(lastWeek, weekOf(e.to)); w++) push(multi, w, e);
  }
  setRowHeight();
  const maxLanes = Math.max(1, Math.floor((rowHeight() - TOP) / LANE));
  const frag = document.createDocumentFragment();
  frag.append(el("div", { className: "head" }, el("span", { textContent: "Wk" }), ...["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(t => el("span", { textContent: t }))));
  if (!S.demo) frag.append(el("div", {}, el("button", { className: "extend", textContent: `Load ${S.years[0] - 1}`, onclick: () => sync(S.years[0] - 1) })));
  rows.clear();
  for (let w = firstWeek; w <= lastWeek; w++) {
    const mon = mondayOf(w), row = el("div", { className: "week" }, el("div", { className: "wk", textContent: isoWeek(w), title: "Week " + isoWeek(w) }));
    // Multi-day events: first free lane, longest first.
    const lanes = [], used = Array(7).fill(0), lost = Array(7).fill(0), bars = el("div", { className: "bars" });
    for (const e of (multi.get(w) || []).sort((a, b) => a.from - b.from || b.to - a.to)) {
      const a = Math.max(0, e.from - mon), b = Math.min(6, e.to - mon);
      let l = 0;
      while (lanes[l]?.some(([x, y]) => x <= b && y >= a)) l++;
      if (l >= maxLanes) { for (let i = a; i <= b; i++) lost[i]++; continue; }
      (lanes[l] ||= []).push([a, b]);
      for (let i = a; i <= b; i++) used[i] = Math.max(used[i], l + 1);
      const bar = chip(e, "chip bar" + (e.from < mon ? " from" : "") + (e.to > mon + 6 ? " to" : ""));
      bar.style.gridArea = `${l + 1} / ${a + 2} / auto / ${b + 3}`;
      bars.append(bar);
    }
    for (let i = 0; i < 7; i++) {
      const n = mon + i, d = dateOf(n), dd = d.getUTCDate(), mm = d.getUTCMonth();
      const cell = el("div", { className: "day" + (i > 4 ? " weekend" : "") + (dd <= 7 ? " edge-top" : "") + (dd === 1 && i ? " edge-left" : "") + (n === todayShown ? " today" : ""), "--tint": `var(--m${mm + 1})` });
      const label = dd === 1 ? `1 ${phone.matches ? MONTHS[mm].slice(0, 3) : MONTHS[mm]}` : String(dd);
      cell.append(
        el("div", { className: "top" }, el("button", { className: "date" + (dd === 1 ? " first" : ""), textContent: label, "aria-label": longDay(n), onclick: () => dayDialog(n) })),
        el("div", { className: "flow", "--lanes": used[i] }, ...(single.get(n) || []).sort(order).map(e => chip(e))));
      cell.day = n; cell.lost = lost[i];
      row.append(cell);
    }
    if (bars.childElementCount) row.append(bars);
    rows.set(w, row);
    frag.append(row);
  }
  if (!S.demo) frag.append(el("button", { className: "extend", textContent: `Load ${S.years[1] + 1}`, onclick: () => sync(S.years[1] + 1) }));
  scroller.replaceChildren(frag);
  measure();
  if (topWeek !== null) {
    const top = rows.get(firstWeek).offsetTop - HEAD;
    scroller.scrollTop = top + (topWeek - firstWeek) * rowHeight();
  }
  chrome();
}
function rowHeight() { return parseFloat(scroller.style.getPropertyValue("--row")) || 120; }
let drawnSize = "";
const sizeNow = () => scroller.clientWidth + "x" + scroller.clientHeight;
function setRowHeight() {
  drawnSize = sizeNow(); [HEAD, TOP] = phone.matches ? [22, 19] : [28, 23];
  const row = Math.max(62, Math.floor((scroller.clientHeight - HEAD) / S.settings.weeks));
  // Shrink the lines (and their text, see .chip) when that is needed to fit five events in a day.
  LANE = Math.max(phone.matches ? 13 : 14, Math.min(phone.matches ? 15 : 20, Math.floor((row - TOP) / 5)));
  scroller.style.setProperty("--row", row + "px"); scroller.style.setProperty("--lane", LANE + "px");
}

// Hide names that don't fit and count them in the corner. Read everything first, then write.
function measure() {
  const jobs = [];
  for (const row of rows.values()) for (const cell of row.querySelectorAll(".day")) {
    const flow = cell.lastChild, limit = flow.offsetTop + flow.clientHeight;
    const clipped = [...flow.children].filter(c => c.offsetTop + c.offsetHeight > limit + 1);
    if (clipped.length || cell.lost) jobs.push([cell, clipped]);
  }
  for (const [cell, clipped] of jobs) {
    clipped.forEach(c => c.classList.add("clip"));
    const n = clipped.length + cell.lost;
    cell.firstChild.append(el("button", { className: "over", textContent: phone.matches ? "+" + n : `+${n} more`, title: `${n} more`, "aria-label": `${n} more on ${longDay(cell.day)}`, onclick: () => dayDialog(cell.day) }));
  }
}

// ---------- moving around ----------
const topRow = () => {
  const start = rows.get(firstWeek).offsetTop - HEAD;
  return Math.max(firstWeek, Math.min(lastWeek, firstWeek + Math.round((scroller.scrollTop - start) / rowHeight())));
};
const calm = matchMedia("(prefers-reduced-motion: reduce)");
let aim = null; // where a scroll is heading, so a redraw halfway doesn't cancel it
for (const type of ["wheel", "touchstart"]) scroller.addEventListener(type, () => { aim = null; }, { passive: true });
function goWeek(w, smooth = true) {
  aim = { week: Math.max(firstWeek, Math.min(lastWeek, w)), until: Date.now() + 1500 };
  const row = rows.get(Math.max(firstWeek, Math.min(lastWeek, w)));
  scroller.scrollTo({ top: row.offsetTop - HEAD, behavior: smooth && !calm.matches ? "smooth" : "instant" });
}
// The month in view is the month of the Sunday in the top row.
const viewed = () => { const d = dateOf(mondayOf(topRow()) + 6); return [d.getUTCFullYear(), d.getUTCMonth()]; };
async function goMonth(y, m) {
  y += Math.floor(m / 12); m = (m + 12) % 12;
  if (y < S.years[0] || y > S.years[1]) {
    if (S.demo) return;
    await sync(y);
    if (y < S.years[0] || y > S.years[1]) return;
  }
  goWeek(weekOf(Date.UTC(y, m, 1) / 864e5));
}
const goToday = () => goMonth(new Date().getFullYear(), new Date().getMonth());

let shownMonth = "";
function heading() {
  if (!rows.size) return;
  const [y, m] = viewed(), key = y + "-" + m;
  if (key === shownMonth) return;
  shownMonth = key;
  $("heading").textContent = `${MONTHS[m]} ${y}`;
  $("months").replaceChildren(
    el("button", { className: "year", textContent: `‹ ${y - 1}`, onclick: () => goMonth(y - 1, m) }),
    ...MONTHS.map((name, i) => { const b = el("button", { textContent: name.slice(0, 3), title: name, onclick: () => goMonth(y, i) }); b.style.background = `var(--m${i + 1})`; if (i === m) b.setAttribute("aria-current", "true"); return b; }),
    el("button", { className: "year", textContent: `${y + 1} ›`, onclick: () => goMonth(y + 1, m) }));
  const strip = $("months"), now = strip.querySelector("[aria-current]");
  strip.scrollLeft = now.offsetLeft - (strip.clientWidth - now.offsetWidth) / 2;
}
function chrome() {
  heading();
  $("weeks").textContent = S.settings.weeks + " weeks";
  $("fewer").disabled = S.settings.weeks <= 3; $("more").disabled = S.settings.weeks >= 16;
  $("ghosts").textContent = ghosts ? "Hide hidden" : "Show hidden";
  $("ghosts").setAttribute("aria-pressed", ghosts);
  const s = $("sync");
  s.disabled = busy;
  s.textContent = S.demo ? "Connect" : busy ? "Syncing…" : "Sync";
  s.title = S.synced ? "Last synced " + new Date(S.synced).toLocaleString("en-GB") : "";
  const n = $("notice");
  n.hidden = !syncError;
  n.classList.toggle("calm", !!syncError?.signIn);
  if (syncError) n.replaceChildren(el("span", { textContent: syncError.message + (S.synced ? ` Showing the calendar as of ${new Date(S.synced).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}.` : "") }), ...(syncError.signIn ? [el("button", { textContent: "Reconnect", onclick: Backend.signIn })] : []));
}

// ---------- syncing ----------
async function sync(year) {
  if (S.demo || (busy && !year)) return;
  while (busy) await new Promise(r => setTimeout(r, 200)); // loading a year waits its turn
  busy = true; chrome();
  try {
    const next = await Backend.sync(year);
    next.settings.weeks = S.settings.weeks;
    const same = JSON.stringify([next.years, next.calendars, next.settings]) === JSON.stringify([S.years, S.calendars, S.settings]) && fingerprint(next.events) === S.print;
    syncError = null;
    if (same) S.synced = next.synced; else { adopt(next); render(); }
  } catch (e) { syncError = e; }
  busy = false; chrome();
}
const fingerprint = events => JSON.stringify(events);
function adopt(state) { state.print = fingerprint(state.events); S = state; }

async function setCalendar(id, on) {
  S.calendars.find(c => c.id === id).on = on;
  render();
  if (S.demo) return;
  S.settings = { ...Backend.change({ calendars: { [id]: on } }), weeks: S.settings.weeks };
  await sync(S.years[1]); // passing a loaded year makes it wait for a running sync
}
function setWeeks(n) {
  S.settings.weeks = Math.max(3, Math.min(16, n));
  if (!S.demo) Backend.setWeeks(S.settings.weeks); // per device: a phone and a PC want different zoom
  render(); goWeek(topRow(), false);
}

// ---------- dialogs ----------
function openDialog(content, { near, wide } = {}) {
  dialog.className = wide ? "wide" : "";
  dialog.replaceChildren(el("div", { className: "dlg" }, el("button", { className: "close", textContent: "×", "aria-label": "Close", onclick: () => dialog.close() }), ...content));
  dialog.style.margin = "auto"; dialog.style.left = dialog.style.top = "";
  if (!dialog.open) dialog.showModal();
  if (near && !phone.matches) {
    const w = dialog.offsetWidth, h = dialog.offsetHeight;
    let left = near.right + 8;
    if (left + w > innerWidth - 12) left = near.left - w - 8;
    dialog.style.margin = "0";
    dialog.style.left = Math.max(12, Math.min(left, innerWidth - w - 12)) + "px";
    dialog.style.top = Math.max(12, Math.min(near.top - 20, innerHeight - h - 12)) + "px";
  }
}
dialog.addEventListener("click", e => { if (e.target === dialog) dialog.close(); });
// The iPhone keyboard pushes the whole page up and doesn't always put it back. Wait a
// moment, so the page never moves under a tap that is still being handled.
function settle() {
  setTimeout(() => {
    if (phone.matches && !document.activeElement?.matches("input[type=text]") && (scrollY || visualViewport?.offsetTop)) scrollTo(0, 0);
  }, 350);
}
dialog.addEventListener("focusout", settle);
dialog.addEventListener("close", settle);

function when(e) {
  if (e.allDay) return longDay(e.from) + (e.to > e.from ? " to " + longDay(e.to) : "");
  return e.to > e.from ? `${longDay(e.from)}, ${fullClock(e.s)} to ${longDay(e.to)}, ${fullClock(e.e)}` : `${longDay(e.from)}, ${fullClock(e.s)}–${fullClock(e.e)}`;
}
// Google notes may contain HTML. Parse it in an inert document and keep only the text.
function plain(html) {
  const doc = new DOMParser().parseFromString(html.replace(/<br\s*\/?>|<\/(p|div|li)>/gi, "\n"), "text/html");
  return doc.body.textContent.trim();
}
function eventDialog(e, near) {
  const named = look(e, "name"), hid = look(e, "hidden"), hidden = hid.v === true;
  const same = S.events.filter(x => titleKey(x.title) === titleKey(e.title)).length;
  const inSeries = e.series ? S.events.filter(x => x.series === e.series && x.cal === e.cal).length : 0;
  const start = named.scope || (e.series ? "series" : same > 1 ? "title" : "event");
  const input = el("input", { type: "text", value: named.v || "", placeholder: e.title, maxLength: 200, autocomplete: "off" });
  const option = (value, text) => el("label", {}, el("input", { type: "radio", name: "scope", value, checked: value === start }), el("span", { textContent: text }));
  const scopes = el("fieldset", {}, el("legend", { textContent: "Apply to" }), option("event", "Only this event"),
    e.series ? option("series", `The whole series (${inSeries} loaded)`) : null,
    option("title", `Every event called “${e.title}” (${same} loaded)`));
  const scope = () => scopes.querySelector(":checked").value;
  const run = async (patch, message) => {
    try { const undo = await saveRules(patch); dialog.close(); toast(message, undo); } catch (err) { toast(err.message); }
  };
  const save = () => {
    const v = input.value.trim();
    if (!v && !named.key) return dialog.close();
    if (v) return run(rulePatch(e, scope(), "name", v), `Now shown as “${v}”.`);
    const old = { ...S.settings.rules[named.key] }; delete old.name;
    run({ [named.key]: old }, "Original name restored.");
  };
  const form = el("form", { onsubmit: ev => { ev.preventDefault(); save(); } },
    el("label", { className: "field" }, "Short name", input), scopes,
    el("div", { className: "row" },
      el("button", { className: "primary", type: "submit", textContent: "Save name" }),
      hidden
        ? el("button", { type: "button", textContent: "Show again", onclick: () => { const old = { ...S.settings.rules[hid.key] }; delete old.hidden; run({ [hid.key]: old }, `“${nameOf(e)}” is visible again.`); } })
        : el("button", { type: "button", textContent: "Hide from view", onclick: () => run(rulePatch(e, scope(), "hidden", true), `“${nameOf(e)}” is hidden here. It’s still in Google Calendar.`) }),
      /^https:\/\//.test(e.link) ? el("a", { className: "push", href: e.link, target: "_blank", rel: "noreferrer", textContent: "Open in Google" }) : null));
  const cal = S.calendars.find(c => c.id === e.cal), notes = e.notes && plain(e.notes);
  openDialog([el("h2", { textContent: e.title }), el("p", { textContent: when(e) }),
    e.where ? el("p", { textContent: e.where }) : null,
    cal ? el("p", { className: "cal hint", "--c": cal.color }, el("i"), cal.name) : null,
    notes ? el("p", { className: "notes", textContent: notes }) : null, form].filter(Boolean), { near });
  if (!phone.matches) input.focus(); // on a phone this would pop up the keyboard
}
function dayDialog(n) {
  const list = eventsOn(n);
  openDialog([el("h2", { textContent: longDay(n) }), list.length ? el("div", { className: "daylist" }, ...list.map(e => chip(e))) : el("p", { className: "hint", textContent: "Nothing planned." })]);
}
function settingsDialog() {
  const rules = Object.entries(S.settings.rules);
  const scopeText = k => ({ event: "one event", series: "whole series", title: "every event with this title" })[k.split(":")[0]];
  const list = (field, text, button, empty) => {
    const hits = rules.filter(([, r]) => field === "name" ? r.name : r.hidden === true);
    if (!hits.length) return el("p", { className: "hint", textContent: empty });
    return el("ul", { className: "list" }, ...hits.map(([k, r]) => el("li", {}, el("span", {}, text(r), " ", el("small", { textContent: scopeText(k) })),
      el("button", { textContent: button, onclick: async () => { const next = { ...r }; delete next[field]; try { await saveRules({ [k]: next }); settingsDialog(); } catch (e) { toast(e.message); } } }))));
  };
  const view = () => el("div", { className: "row" },
    el("button", { textContent: "−", "aria-label": "Show fewer weeks", onclick: ev => { setWeeks(S.settings.weeks - 1); ev.target.parentNode.replaceWith(view()); } }),
    el("span", { textContent: S.settings.weeks + " weeks on screen" }),
    el("button", { textContent: "+", "aria-label": "Show more weeks", onclick: ev => { setWeeks(S.settings.weeks + 1); ev.target.parentNode.replaceWith(view()); } }),
    el("button", { textContent: ghosts ? "Hide hidden" : "Show hidden", "aria-pressed": ghosts, onclick: ev => { ghosts = !ghosts; render(); ev.target.parentNode.replaceWith(view()); } }));
  const importer = el("input", { type: "file", accept: ".json,application/json", hidden: true, onchange: async ev => {
    try {
      const file = JSON.parse(await ev.target.files[0].text());
      if (!file || typeof file.rules !== "object" || !file.rules) throw 0;
      await saveRules(file.rules); settingsDialog(); toast("Short names and hidden items imported.");
    } catch { toast("That is not a Vibey Calendar settings file."); }
  } });
  openDialog([el("h2", { textContent: "Settings" }),
    phone.matches ? el("h3", { textContent: "View" }) : null, phone.matches ? view() : null,
    el("h3", { textContent: "Calendars" }),
    ...S.calendars.map(c => el("label", { className: "cal", "--c": c.color }, el("input", { type: "checkbox", checked: c.on, onchange: ev => setCalendar(c.id, ev.target.checked) }), el("i"), c.name)),
    el("h3", { textContent: "Hidden items" }), list("hidden", r => r.title, "Show again", "Nothing is hidden. Open an event to hide it."),
    el("h3", { textContent: "Short names" }), list("name", r => `${r.title} → ${r.name}`, "Remove", "No short names yet. Open an event to give it one."),
    el("h3", { textContent: "App" }),
    S.demo ? el("p", { className: "hint", textContent: "You are looking at sample data. Changes here are not saved." }) : null,
    el("div", { className: "row" },
      S.demo ? null : importer,
      S.demo ? null : el("button", { textContent: "Import from the Windows app", onclick: () => importer.click() }),
      S.demo ? null : el("button", { textContent: "Sign out on this device", onclick: async () => {
        const lost = Backend.unsaved() ? " Your latest short names or hidden items have not synced yet and will be lost. Tap Cancel, then Sync, to keep them." : " Your short names and hidden items stay in your Google Drive.";
        if (confirm("Sign out on this device?" + lost)) { await Backend.signOut(); location.replace(Backend.base); }
      } })),
    S.demo ? null : el("p", { className: "hint", textContent: "To import, choose data/settings.json from the Vibey Calendar folder on your PC." })
  ].filter(Boolean), { wide: true });
}

// ---------- first-time setup ----------
function showSetup(error) {
  $("setup").hidden = false; $("bar").hidden = true; scroller.hidden = true;
  const ready = Backend.configured();
  $("welcome").hidden = !ready; $("unconfigured").hidden = ready;
  $("homescreen").hidden = navigator.standalone !== false; // only defined on iPhone and iPad
  $("origin").textContent = location.origin; $("redirect").textContent = Backend.base;
  if (error) { $("notice").hidden = false; $("notice").textContent = error; }
  $("signin").onclick = Backend.signIn;
  for (const b of document.querySelectorAll(".demo")) b.onclick = () => { $("notice").hidden = true; begin(demoState()); };
}
function begin(state) {
  $("setup").hidden = true; $("bar").hidden = false; scroller.hidden = false;
  adopt(state); render();
  goWeek(weekOf(Date.UTC(new Date().getFullYear(), new Date().getMonth(), 1) / 864e5), false);
  heading(); scroller.focus({ preventScroll: true });
}

// ---------- wiring ----------
scroller.addEventListener("scroll", () => requestAnimationFrame(() => S && heading()), { passive: true });
document.addEventListener("click", e => {
  if (!phone.matches || dialog.contains(e.target) || !e.target.closest(".week") || e.target.closest(".top button")) return;
  // Names are too small to tap on a phone, so anywhere in a day opens that day's list.
  const cell = document.elementsFromPoint(e.clientX, e.clientY).find(x => x.classList.contains("day"));
  e.stopImmediatePropagation();
  if (cell) dayDialog(cell.day);
});
document.addEventListener("click", e => { const c = e.target.closest(".chip"); if (c?.ev) eventDialog(c.ev, c.getBoundingClientRect()); });
$("today").onclick = () => goToday();
$("fewer").onclick = () => setWeeks(S.settings.weeks - 1);
$("more").onclick = () => setWeeks(S.settings.weeks + 1);
$("ghosts").onclick = () => { ghosts = !ghosts; render(); };
$("sync").onclick = () => S.demo ? location.replace(Backend.base) : Backend.signedIn() ? sync() : Backend.signIn();
$("settings").onclick = settingsDialog;
document.addEventListener("keydown", e => {
  if (!S || dialog.open || e.ctrlKey || e.metaKey || e.altKey || !rows.size || scroller.hidden) return;
  const [y, m] = viewed();
  const act = { ArrowDown: () => goWeek(topRow() + 1), ArrowUp: () => goWeek(topRow() - 1), PageDown: () => goMonth(y, m + 1), PageUp: () => goMonth(y, m - 1), t: () => goToday(), T: () => goToday() }[e.key];
  if (act) { e.preventDefault(); act(); }
});
// Also fires when the toolbar wraps or a notice appears, not only when the window resizes.
let resizeTimer;
new ResizeObserver(() => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (S && !scroller.hidden && drawnSize !== sizeNow()) render(); }, 80);
}).observe(scroller);
const stale = () => S && !S.demo && !document.hidden && (!S.synced || Date.now() - Date.parse(S.synced) > 6e4);
document.addEventListener("visibilitychange", () => { if (stale()) sync(); });
setInterval(() => { if (!S) return; if (today() !== todayShown) render(); if (stale() && Date.now() - Date.parse(S.synced || 0) > 3e5) sync(); }, 6e4);

(async () => {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {}); // only needed offline
  if (location.hash === "#demo") return begin(demoState());
  const error = Backend.finishSignIn(), state = await Backend.load();
  if (!state) return showSetup(error);
  begin(state);
  if (error) { syncError = new Error(error); chrome(); if (!Backend.signedIn()) return; }
  sync();
})();
