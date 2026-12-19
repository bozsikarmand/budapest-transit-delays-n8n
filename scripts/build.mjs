// Builds workflow/kesesfigyelo-alerts.json from src/evaluate.js.
// Usage: node scripts/build.mjs [--interval-minutes N] [--out FILE]
import { readFileSync, writeFileSync } from "node:fs";

const arg = process.argv.indexOf("--interval-minutes");
const interval = arg > 0 ? Number(process.argv[arg + 1]) : 5;
const evaluateJs = readFileSync(new URL("../src/evaluate.js", import.meta.url), "utf8");

// Defaults; KFG_CONFIG='{"routes":["7"]}' overrides keys (used by the end-to-end test).
const CONFIG = {
    apiBase: "https://kesesfigyelo.armands.dev",
    routes: ["4", "6", "M3"],
    thresholdSec: 180,
    windowMinutes: 5,
    lang: "hu",
    ntfyUrl: "https://ntfy.sh",
    ntfyTopic: "CHANGE-ME-to-a-long-random-topic",
    ...JSON.parse(process.env.KFG_CONFIG || "{}"),
};

const cfg = (key) => `$('Config').first().json.${key}`;

const watchedLines = `// One item per route_id of each watched route, from /api/routes. A name can have
// several ids: a replacement bus carries the name of the tram it replaces.
const cfg = $('Config').first().json;
const routes = $('Routes').first().json;
const idsOf = {};
for (const [id, r] of Object.entries(routes)) (idsOf[String(r.short).toUpperCase()] ||= []).push(id);
const items = [];
for (const short of cfg.routes) {
  for (const id of idsOf[String(short).toUpperCase()] || []) items.push({ json: { short, route_id: id } });
}
if (!items.length) {
  throw new Error('None of Config.routes is a known route: ' + JSON.stringify(cfg.routes));
}
return items;
`;

const evaluateNode = `${evaluateJs}
// ---- n8n glue ----
const st = $getWorkflowStaticData('global');
const result = evaluate({
  config: $('Config').first().json,
  routes: $('Routes').first().json,
  lines: $input.all().map((i) => i.json),
  alerts: $('Alerts').all().map((i) => i.json),
  state: st.kfg,
  now: new Date(),
});
st.kfg = result.state;  // saved after a successful production run
return result.notifications.map((n) => ({ json: n }));
`;

let x = 0;
const node = (name, type, typeVersion, parameters, extra = {}) => ({
    parameters, id: `00000000-0000-4000-8000-${String((x += 1)).padStart(12, "0")}`,
    name, type, typeVersion, position: [x * 220, 300], ...extra,
});

const nodes = [
    node("Every few minutes", "n8n-nodes-base.scheduleTrigger", 1.2, {
        rule: { interval: [{ field: "minutes", minutesInterval: interval }] },
    }),
    node("Config", "n8n-nodes-base.set", 3.4, {
        mode: "raw", jsonOutput: JSON.stringify(CONFIG, null, 2), options: {},
    }, { notes: "Edit here: routes to watch, threshold, ntfy topic." }),
    node("Routes", "n8n-nodes-base.httpRequest", 4.2, {
        url: `={{ ${cfg("apiBase")} }}/api/routes`, options: {},
    }, { retryOnFail: true, maxTries: 3 }),
    node("Alerts", "n8n-nodes-base.httpRequest", 4.2, {
        url: `={{ ${cfg("apiBase")} }}/api/alerts`, options: {},
    }, { retryOnFail: true, maxTries: 3, alwaysOutputData: true, executeOnce: true }),
    node("Watched lines", "n8n-nodes-base.code", 2, { jsCode: watchedLines }),
    node("Line", "n8n-nodes-base.httpRequest", 4.2, {
        url: `={{ ${cfg("apiBase")} }}/api/line/{{ $json.route_id }}`, options: {},
    }, { retryOnFail: true, maxTries: 3 }),
    node("Evaluate", "n8n-nodes-base.code", 2, { jsCode: evaluateNode }),
    node("Notify (ntfy)", "n8n-nodes-base.httpRequest", 4.2, {
        method: "POST",
        url: `={{ ${cfg("ntfyUrl")} }}`,
        sendBody: true,
        specifyBody: "json",
        jsonBody: `={{ JSON.stringify({ topic: ${cfg("ntfyTopic")}, title: $json.title, message: $json.message || $json.title, tags: $json.tags, priority: $json.priority }) }}`,
        options: {},
    }, { retryOnFail: true, maxTries: 3 }),
];

const connections = {};
for (let i = 0; i < nodes.length - 1; i++) {
    connections[nodes[i].name] = { main: [[{ node: nodes[i + 1].name, type: "main", index: 0 }]] };
}
// Manual start for trying it out (and for `n8n execute`).
nodes.push({ ...node("Run now", "n8n-nodes-base.manualTrigger", 1, {}), position: [220, 500] });
connections["Run now"] = { main: [[{ node: "Config", type: "main", index: 0 }]] };

const workflow = {
    id: "kfgDelayAlerts01",
    name: "Budapest Transit Delays: delay alerts",
    nodes,
    connections,
    settings: { executionOrder: "v1", saveDataSuccessExecution: "none" },
    pinData: {},
    meta: { templateCredsSetupCompleted: true },
    tags: [],
};

const outArg = process.argv.indexOf("--out");
const out = outArg > 0 ? process.argv[outArg + 1] : new URL("../workflow/kesesfigyelo-alerts.json", import.meta.url);
writeFileSync(out, JSON.stringify(workflow, null, 2) + "\n");
console.log(`${outArg > 0 ? process.argv[outArg + 1] : "workflow/kesesfigyelo-alerts.json"} (${nodes.length} nodes, every ${interval} min)`);
