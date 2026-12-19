// node --test tests/evaluate.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { evaluate, windowMedian, clockDiff, median } = createRequire(import.meta.url)("../src/evaluate.js");

const ROUTES = { "3040": { short: "4" }, "3060": { short: "6" }, "5300": { short: "M3" } };
// 15:12 UTC, the API's clock
const NOW = new Date("2026-12-09T15:12:30Z");

function line(route, meds, last = "15:12") {
    let m = Number(last.slice(3)) + Number(last.slice(0, 2)) * 60 - meds.length + 1;
    const minutes = meds.map((med) => {
        const t = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
        m += 1;
        return { t, med };
    });
    return { route, minutes };
}

const run = (lines, state, config = {}, alerts = []) =>
    evaluate({ config: { routes: ["4", "6"], ...config }, routes: ROUTES, lines, alerts, state, now: NOW });

test("helpers", () => {
    assert.equal(median([5, 1, 3]), 3);
    assert.equal(median([1, 2, 3, 4]), 3);
    assert.equal(clockDiff(23 * 60 + 58, 2), 4);
});

test("late route is reported once, then recovery", () => {
    const late = [line("3040", [200, 220, 260, 240, 250])];
    const r1 = run(late, undefined);
    assert.equal(r1.notifications.length, 1);
    assert.equal(r1.notifications[0].kind, "late");
    assert.equal(r1.notifications[0].delaySec, 240);
    assert.match(r1.notifications[0].title, /^4: kb\. 4 perc késés$/);

    const r2 = run(late, r1.state);
    assert.equal(r2.notifications.length, 0, "no repeat while still late");

    const between = run([line("3040", [150, 140, 160])], r2.state);
    assert.equal(between.notifications.length, 0, "hysteresis: 150 s is not yet back to normal");

    const ok = run([line("3040", [30, 40, 20, 60])], between.state);
    assert.equal(ok.notifications[0].kind, "ok");
    assert.equal(ok.state.routes["4"].late, false);
});

test("below the threshold nothing happens", () => {
    assert.equal(run([line("3040", [100, 120, 90])], undefined).notifications.length, 0);
});

test("stale or sparse data keeps the previous state", () => {
    const st = run([line("3040", [300, 300, 300])], undefined).state;
    const stale = run([line("3040", [10, 10, 10], "14:40")], st);
    assert.equal(stale.notifications.length, 0);
    assert.equal(stale.state.routes["4"].late, true);
    assert.equal(windowMedian(line("3040", [10, null, null, null, 10]).minutes, 15 * 60 + 12,
        { staleMinutes: 10, windowMinutes: 5, minPoints: 3 }).status, "few");
});

test("unknown or unwatched routes are ignored; names are case-insensitive", () => {
    const r = run([line("5300", [400, 400, 400])], undefined, { routes: ["m3", "99"] });
    assert.equal(r.notifications.length, 1);
    assert.equal(r.notifications[0].route, "m3");
});

test("a replacement bus with the tram's name does not hide the tram", () => {
    const routes = { ...ROUTES, VP06: { short: "6" } };
    const lines = [line("3060", [300, 300, 300]), line("VP06", [null, null, null])];
    const go = (ls, state, alerts = []) =>
        evaluate({ config: { routes: ["6"] }, routes, lines: ls, alerts, state, now: NOW });
    const late = go(lines, undefined);
    assert.deepEqual(late.notifications.map((n) => [n.kind, n.delaySec]), [["late", 300]]);
    // both run: the later one counts, in either order
    const both = [line("VP06", [400, 400, 400]), line("3060", [10, 10, 10])];
    assert.equal(go(both, undefined).notifications[0].delaySec, 400);
    // a notice on both ids names the route once
    const notice = [{ day: "2026-12-09", header: "Works", routes: ["3060", "VP06"] }];
    assert.equal(go(lines, late.state, notice).notifications[0].route, "6");
});

test("short delays are given in seconds", () => {
    const r = run([line("3040", [60, 70, 80])], undefined, { thresholdSec: 60 });
    assert.equal(r.notifications[0].title, "4: kb. 70 mp késés");
});

test("English texts", () => {
    const r = run([line("3060", [600, 600, 600])], undefined, { lang: "en" });
    assert.equal(r.notifications[0].title, "6: about 10 min late");
});

test("notices: first run records them, later runs report new ones once", () => {
    const old = { day: "2026-12-09", header: "Pótlóbusz", routes: ["3040", "3040"] };
    const r1 = run([], undefined, {}, [old]);
    assert.equal(r1.notifications.length, 0, "first run is silent");

    const fresh = { day: "2026-12-09", header: "Terelés", routes: ["3040", "3060", "9999"] };
    const other = { day: "2026-12-09", header: "Más vonal", routes: ["9999"] };
    const r2 = run([], r1.state, {}, [old, fresh, other]);
    assert.equal(r2.notifications.length, 1);
    assert.equal(r2.notifications[0].kind, "alert");
    assert.equal(r2.notifications[0].title, "BKK-közlemény: 4, 6");
    assert.equal(r2.notifications[0].message, "Terelés");

    assert.equal(run([], r2.state, {}, [old, fresh]).notifications.length, 0);
});

test("seen notices are capped", () => {
    let state;
    for (let i = 0; i < 40; i++) {
        const alerts = Array.from({ length: 10 }, (_, j) => ({ day: "d", header: `h${i}-${j}`, routes: ["3040"] }));
        state = run([], state, {}, alerts).state;
    }
    assert.equal(state.seenAlerts.length, 300);
});
