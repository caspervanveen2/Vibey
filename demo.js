// Made-up events, so you can look around before connecting Google.
function demoState() {
  const now = new Date(), y = now.getFullYear(), pad = n => String(n).padStart(2, "0");
  const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const events = [];
  let n = 0;
  const add = (cal, color, title, d, time, hours, days = 1, series = null) => {
    const start = new Date(y, now.getMonth(), d, ...(time ? time.split(":").map(Number) : [0]));
    const end = time ? new Date(+start + hours * 36e5) : new Date(start.getFullYear(), start.getMonth(), start.getDate() + days);
    events.push({ id: "demo" + n++, cal, series, title, allDay: !time, start: time ? start.toISOString() : iso(start),
      end: time ? end.toISOString() : iso(end), where: "", notes: "", link: "", color });
  };
  const first = new Date(y, now.getMonth(), 1), monday = 1 - (first.getDay() + 6) % 7;
  for (let w = -12; w < 20; w++) {
    const m = monday + w * 7;
    for (let d = 0; d < 5; d++) add("work", "#7986cb", "Working day – Head office", m + d, "09:00", 8, 1, "office");
    add("work", "#7986cb", "Weekly project status meeting", m, "10:00", 1, 1, "status");
    add("sport", "#4aa3df", "Judo training advanced group", m + 1, "17:00", 1.5, 1, "judo");
    add("sport", "#4aa3df", "Workout", m + 3, "19:30", 1, 1, "gym");
    if (w % 2) add("home", "#e2a93b", "Paper recycling collection", m + 6, null, 0, 1, "paper");
    else add("sport", "#4aa3df", "Obstacle run training", m + 5, "10:30", 2, 1, "run");
  }
  add("home", "#51b886", "Dinner with friends at the harbour restaurant", monday + 11, "19:00", 3);
  add("home", "#d9604c", "Dentist appointment – half-yearly check-up", monday + 9, "11:35", 0.5);
  add("home", "#51b886", "Skiing holiday in Austria", monday + 17, null, 0, 8);
  add("home", "#51b886", "Birthday party", monday + 12, "20:00", 4);
  add("work", "#7986cb", "Team conference", monday + 22, null, 0, 3);
  return { hasClient: false, connected: false, demo: true, years: [y - 1, y + 1], events, synced: null,
    settings: { rules: { "series:work|office": { name: "work", title: "Working day – Head office" }, "series:sport|judo": { name: "judo", title: "Judo training advanced group" } }, calendars: {}, weeks: 6 },
    calendars: [["work", "Work", "#7986cb"], ["sport", "Sport", "#4aa3df"], ["home", "Home", "#51b886"]].map(([id, name, color]) => ({ id, name, color, on: true })) };
}
