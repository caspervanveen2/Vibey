"use strict";
// Talks to Google straight from the browser. The calendar is only ever read. The only
// thing written is one private settings file in the app's own hidden folder in Google
// Drive (short names, hidden items, chosen calendars), which keeps devices in step.
const Backend = (() => {
  const CAL_SCOPE = "https://www.googleapis.com/auth/calendar.readonly";
  const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.appdata";
  const AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
  const CAL = "https://www.googleapis.com/calendar/v3/";
  const DRIVE = "https://www.googleapis.com/drive/v3/files";
  const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files/";
  const FIELDS = "nextPageToken,items(id,recurringEventId,summary,description,location,htmlLink,colorId,start,end,status,attendees(self,responseStatus))";
  const base = location.origin + location.pathname.replace(/[^/]*$/, "");
  const get = (k, fallback) => { try { return JSON.parse(localStorage.getItem("vibey." + k)) ?? fallback; } catch { return fallback; } };
  const set = (k, v) => localStorage.setItem("vibey." + k, JSON.stringify(v));
  const drop = k => localStorage.removeItem("vibey." + k);
  const fail = (message, signIn = false) => Object.assign(new Error(message), { signIn });
  let state = null; // years, calendars, events, synced

  // The last synced calendar, kept on this device. Safari can drop the simpler Cache storage.
  function saved(mode, act) {
    return new Promise((ok, no) => {
      const open = indexedDB.open("vibey", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("calendar");
      open.onerror = () => no(open.error);
      open.onsuccess = () => {
        const db = open.result, t = db.transaction("calendar", mode), q = act(t.objectStore("calendar"));
        t.oncomplete = () => { db.close(); ok(q.result); };
        t.onabort = () => { db.close(); no(t.error); };
      };
    });
  }

  // ---------- sign-in: a full-page trip to Google and back ----------
  const signedIn = () => get("token", { until: 0 }).until > Date.now();
  function signIn() {
    const check = [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, "0")).join("");
    set("check", check);
    const q = { client_id: window.VIBEY_CLIENT_ID, redirect_uri: base, response_type: "token", scope: `${CAL_SCOPE} ${DRIVE_SCOPE}`, state: check };
    const me = state?.calendars.find(c => c.primary);
    if (me) q.login_hint = me.id; // the main calendar's ID is the account's address
    location.assign(AUTH + "?" + new URLSearchParams(q));
  }
  // Returns an error message, or null.
  function finishSignIn() {
    const q = new URLSearchParams(location.hash.slice(1));
    if (!q.has("access_token") && !q.has("error")) return null;
    history.replaceState(null, "", base); // take the token out of the address bar at once
    const check = get("check"); drop("check");
    if (!check || q.get("state") !== check) return "The sign-in was started somewhere else. Try again from this screen.";
    if (q.has("error")) return q.get("error") === "access_denied" ? "Google sign-in was cancelled." : `Google refused the sign-in (${q.get("error")}).`;
    const granted = (q.get("scope") || "").split(" ");
    if (!granted.includes(CAL_SCOPE) || !granted.includes(DRIVE_SCOPE)) return "Vibey Calendar needs both permissions. Sign in again and tick both boxes.";
    set("token", { value: q.get("access_token"), until: Date.now() + (Number(q.get("expires_in")) || 3600) * 1000 - 6e4 });
    return null;
  }

  async function call(url, options = {}) {
    for (let attempt = 0; ; attempt++) {
      if (!signedIn()) throw fail("Reconnect to Google to update.", true);
      let r;
      try { r = await fetch(url, { ...options, headers: { ...options.headers, Authorization: "Bearer " + get("token").value } }); }
      catch { throw fail("No connection to Google."); }
      if (r.ok) return r;
      if (r.status === 401) { drop("token"); throw fail("Reconnect to Google to update.", true); }
      const err = (await r.json().catch(() => ({}))).error || {}, why = err.errors?.[0]?.reason || err.status || r.status;
      if (([429, 500, 502, 503].includes(r.status) || /ratelimit/i.test(why)) && attempt < 3) { await new Promise(ok => setTimeout(ok, 1000 * 2 ** attempt)); continue; }
      if (why === "accessNotConfigured" || why === "SERVICE_DISABLED") throw fail(`Turn on the ${url.includes("/drive/") ? "Google Drive" : "Google Calendar"} API in your Google Cloud project, then sync again.`);
      throw fail(`Google returned an error (${why}).`);
    }
  }
  const json = async (url, params) => (await call(url + "?" + new URLSearchParams(params))).json();

  // ---------- short names, hidden items, chosen calendars ----------
  // Changes apply on this device at once and wait in "pending" until Drive has them.
  // Merging per item means two devices don't overwrite each other's changes.
  const settings = () => { const s = get("settings", {}); return { rules: s.rules || {}, calendars: s.calendars || {} }; };
  const pending = () => { const p = get("pending", {}); return { rules: p.rules || {}, calendars: p.calendars || {} }; };
  const unsaved = () => { const p = pending(); return !!(Object.keys(p.rules).length + Object.keys(p.calendars).length); };
  function tidy(rule) {
    const r = {};
    if (typeof rule?.name === "string" && rule.name.trim()) r.name = rule.name.trim().slice(0, 200);
    if (typeof rule?.hidden === "boolean") r.hidden = rule.hidden;
    return "name" in r || "hidden" in r ? { ...r, title: String(rule.title ?? "").slice(0, 500) } : null;
  }
  function merge(into, patch) {
    const rules = { ...into.rules }, calendars = { ...into.calendars, ...patch.calendars };
    for (const [k, rule] of Object.entries(patch.rules || {})) { const r = tidy(rule); if (r) rules[k] = r; else delete rules[k]; }
    return { rules, calendars };
  }
  function change(patch) {
    const p = pending();
    set("pending", { rules: { ...p.rules, ...patch.rules }, calendars: { ...p.calendars, ...patch.calendars } });
    set("settings", merge(settings(), patch));
    if (signedIn()) syncSettings().catch(() => {}); // stays pending; the next sync retries and reports
    return settings();
  }
  let queue = Promise.resolve();
  function syncSettings() { const job = queue.then(exchange); queue = job.catch(() => {}); return job; }
  async function exchange() {
    const found = (await json(DRIVE, { spaces: "appDataFolder", q: "name = 'settings.json' and trashed = false", orderBy: "createdTime", fields: "files(id)" })).files;
    let id = found[0]?.id, remote = {};
    if (id) {
      const text = await (await call(`${DRIVE}/${id}?alt=media`)).text();
      // Never overwrite a file we can't read. An empty one is a creation that got interrupted.
      if (text.trim()) try { remote = JSON.parse(text); } catch { throw fail("The settings file in Google Drive is damaged."); }
    }
    const sent = pending(), merged = merge({ rules: remote.rules || {}, calendars: remote.calendars || {} }, sent);
    if (unsaved()) {
      id ||= (await (await call(DRIVE + "?fields=id", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "settings.json", parents: ["appDataFolder"] }) })).json()).id;
      await call(`${UPLOAD}${id}?uploadType=media`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(merged) });
    }
    // Keep anything that changed while we were talking to Google.
    const left = pending();
    for (const part of ["rules", "calendars"]) for (const k of Object.keys(left[part])) if (JSON.stringify(left[part][k]) === JSON.stringify(sent[part][k])) delete left[part][k];
    set("pending", left);
    set("settings", merge(merged, left));
  }

  // ---------- calendar (read only) ----------
  async function pages(url, params) {
    const items = [];
    for (let page = {}; ;) {
      page = await json(url, { ...params, ...(page.nextPageToken && { pageToken: page.nextPageToken }) });
      items.push(...(page.items || []));
      if (!page.nextPageToken) return items;
    }
  }
  function toEvent(i, cal, palette) {
    if (i.status === "cancelled" || !i.start || !i.end || i.attendees?.some(a => a.self && a.responseStatus === "declined")) return null;
    return { id: i.id, cal: cal.id, series: i.recurringEventId || null, title: (i.summary || "").trim() || "(No title)", allDay: "date" in i.start,
      start: i.start.date || i.start.dateTime, end: i.end.date || i.end.dateTime, where: i.location || "", notes: (i.description || "").slice(0, 4000),
      link: i.htmlLink || "", color: palette[i.colorId]?.background || cal.color };
  }
  async function sync(year) {
    await syncSettings();
    const years = year ? [Math.min(state.years[0], year), Math.max(state.years[1], year)] : state.years;
    const [colors, list] = await Promise.all([json(CAL + "colors", {}), pages(CAL + "users/me/calendarList", { maxResults: 250 })]);
    const chosen = settings().calendars;
    const calendars = list.map(c => ({ id: c.id, name: c.summaryOverride || c.summary || c.id, color: c.backgroundColor || "#7986cb", primary: !!c.primary, on: chosen[c.id] ?? !!(c.selected || c.primary) }))
      .sort((a, b) => b.primary - a.primary || a.name.localeCompare(b.name));
    const events = (await Promise.all(calendars.filter(c => c.on).map(async c =>
      (await pages(`${CAL}calendars/${encodeURIComponent(c.id)}/events`, { singleEvents: true, maxResults: 2500, fields: FIELDS, timeMin: `${years[0] - 1}-12-24T00:00:00Z`, timeMax: `${years[1] + 1}-01-09T00:00:00Z` }))
        .map(i => toEvent(i, c, colors.event || {})).filter(Boolean)))).flat();
    state = { years, calendars, events, synced: new Date().toISOString() };
    // Being offline next time is a nuisance, not a reason to fail this sync.
    try { await saved("readwrite", s => s.put(state, "last")); } catch { /* storage full or blocked */ }
    return view();
  }
  const view = () => ({ ...state, settings: { ...settings(), weeks: get("weeks", 6) } });

  // The saved calendar, an empty one right after the first sign-in, or null before that.
  async function load() {
    const y = new Date().getFullYear();
    try { state = await saved("readonly", s => s.get("last")); } catch { /* fetched again below */ }
    if (!state) {
      if (!signedIn()) return null;
      state = { years: [y - 1, y + 1], calendars: [], events: [], synced: null };
    }
    state.years = [Math.min(state.years[0], y - 1), Math.max(state.years[1], y + 1)];
    return view();
  }
  async function signOut() {
    for (const k of ["token", "settings", "pending", "check", "weeks"]) drop(k);
    await saved("readwrite", s => s.clear());
  }
  return { base, configured: () => /\.apps\.googleusercontent\.com$/.test(window.VIBEY_CLIENT_ID || ""), signedIn, signIn, finishSignIn, load, sync, change, unsaved, signOut, setWeeks: n => set("weeks", n) };
})();
