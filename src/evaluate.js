// Decision logic of the Budapest Transit Delays alert workflow. Pure function: the n8n
// Code node passes in the API responses and the stored state, and gets back
// the notifications to send and the new state. scripts/build.mjs embeds this
// file in the workflow; tests/evaluate.test.mjs tests it directly.

const TEXT = {
    hu: {
        late: (r, sec) => [`${r}: kb. ${sec < 90 ? `${sec} mp` : `${Math.round(sec / 60)} perc`} késés`,
            `A ${r} vonal járatai az elmúlt percekben mediánban ${sec} másodpercet késtek.`],
        ok: (r) => [`${r}: helyreállt`, `A ${r} vonal késése a küszöb alá csökkent.`],
        alert: (rs) => [`BKK-közlemény: ${rs}`, null],
    },
    en: {
        late: (r, sec) => [`${r}: about ${sec < 90 ? `${sec} s` : `${Math.round(sec / 60)} min`} late`,
            `Route ${r} ran a median ${sec} seconds late over the last few minutes.`],
        ok: (r) => [`${r}: back to normal`, `Route ${r} is below the delay threshold again.`],
        alert: (rs) => [`BKK notice: ${rs}`, null],
    },
};

const DEFAULTS = {
    routes: [],            // short names, e.g. ["4", "6", "M3"]
    thresholdSec: 180,     // window median at or above this is "late"
    recoverRatio: 0.66,    // back to normal below threshold * ratio
    windowMinutes: 5,
    minPoints: 3,          // minutes with data needed in the window
    staleMinutes: 10,      // ignore a route whose newest minute is older
    lang: "hu",
    timeZone: "UTC",       // the API's minute keys are UTC
};

function median(xs) {
    const s = [...xs].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

function clockMinutes(hhmm) {
    const [h, m] = hhmm.split(":").map(Number);
    return h * 60 + m;
}

function localClock(now, timeZone) {
    const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(now);
    const get = (t) => Number(parts.find((p) => p.type === t).value);
    return get("hour") * 60 + get("minute");
}

// Minutes from a to b on a 24-hour clock, 0..1439 (the API's minutes carry no date).
function clockDiff(a, b) {
    return (b - a + 1440) % 1440;
}

function windowMedian(minutes, nowMin, cfg) {
    const pts = (minutes || []).filter((x) => x.med !== null && x.med !== undefined)
        .map((x) => ({ age: clockDiff(clockMinutes(x.t), nowMin), med: x.med }))
        .filter((x) => x.age < 720);  // the API's day ends at midnight UTC
    if (!pts.length) return { status: "nodata" };
    const newest = Math.min(...pts.map((p) => p.age));
    if (newest > cfg.staleMinutes) return { status: "stale" };
    const win = pts.filter((p) => p.age < newest + cfg.windowMinutes).map((p) => p.med);
    if (win.length < cfg.minPoints) return { status: "few" };
    return { status: "ok", median: median(win) };
}

function evaluate({ config, routes, lines, alerts, state, now }) {
    const cfg = { ...DEFAULTS, ...config };
    const t = TEXT[cfg.lang] || TEXT.hu;
    const nowMin = localClock(now, cfg.timeZone);
    const prev = state || {};
    const next = { routes: { ...(prev.routes || {}) }, seenAlerts: [...(prev.seenAlerts || [])] };
    const out = [];

    // short name -> route_ids, using the API's route list. A name can have several
    // ids: a replacement bus carries the name of the tram it replaces.
    const idsOf = {};
    for (const [id, r] of Object.entries(routes || {})) (idsOf[String(r.short).toUpperCase()] ||= []).push(id);
    const byId = {};
    for (const l of lines || []) if (l && l.route) byId[l.route] = l;

    for (const short of cfg.routes) {
        const key = String(short).toUpperCase();
        const medians = (idsOf[key] || []).filter((id) => byId[id])
            .map((id) => windowMedian(byId[id].minutes, nowMin, cfg))
            .filter((x) => x.status === "ok").map((x) => x.median);
        if (!medians.length) continue;  // no fresh data: keep the previous state
        const w = { median: Math.max(...medians) };  // the later one counts
        const was = next.routes[key] || { late: false };
        if (!was.late && w.median >= cfg.thresholdSec) {
            const [title, message] = t.late(short, w.median);
            out.push({ kind: "late", route: short, delaySec: w.median, title, message, tags: ["warning"], priority: 4 });
            next.routes[key] = { late: true, since: now.toISOString(), last: w.median };
        } else if (was.late && w.median < cfg.thresholdSec * cfg.recoverRatio) {
            const [title, message] = t.ok(short);
            out.push({ kind: "ok", route: short, delaySec: w.median, title, message, tags: ["white_check_mark"], priority: 3 });
            next.routes[key] = { late: false, since: now.toISOString(), last: w.median };
        } else {
            next.routes[key] = { ...was, last: w.median };
        }
    }

    // BKK notices that touch a watched route, each once. The first run only
    // records the notices already out, so installing the workflow does not
    // replay the whole day's notices.
    const watchedIds = new Set(cfg.routes.flatMap((s) => idsOf[String(s).toUpperCase()] || []));
    const seen = new Set(next.seenAlerts);
    for (const a of alerts || []) {
        if (!a || !a.header) continue;
        const k = `${a.day}|${a.header}`;
        if (seen.has(k)) continue;
        const ids = [...new Set(a.routes || [])].filter((id) => watchedIds.has(id));
        if (!ids.length) continue;
        seen.add(k);
        next.seenAlerts.push(k);
        if (!prev.initialised) continue;
        const names = [...new Set(ids.map((id) => (routes[id] && routes[id].short) || id))].join(", ");
        const [title] = t.alert(names);
        out.push({ kind: "alert", route: names, title, message: a.header, tags: ["information_source"], priority: 3 });
    }
    next.seenAlerts = next.seenAlerts.slice(-300);
    next.initialised = true;
    return { notifications: out, state: next };
}

if (typeof module !== "undefined") module.exports = { evaluate, windowMedian, clockDiff, median };
