#!/usr/bin/env bash
# End-to-end test: local n8n + ntfy, the workflow published with a 1-minute
# schedule and a 1-second threshold (so some watched route is "late"), then
# checks that each notification arrives exactly once over several runs.
set -euo pipefail
cd "$(dirname "$0")/.."
# Own compose project, so a local n8n started with plain `docker compose` is untouched.
dc() { docker compose -p kfg-e2e "$@"; }
trap 'dc down -v >/dev/null 2>&1; rm -f workflow/.e2e.json' EXIT
TOPIC="kfg-e2e-$(date +%s)"
# The routes that are late right now, so the test also works at night.
ROUTES=$(node -e '
const get = async (p) => (await fetch("https://kesesfigyelo.armands.dev/api/" + p)).json();
(async () => {
  const [routes, o] = await Promise.all([get("routes"), get("overview")]);
  const names = o.top_kesettek.map((t) => routes[t.route]?.short).filter(Boolean);
  if (!names.length) throw new Error("no late route in /api/overview");
  console.log(JSON.stringify([...new Set(names)].slice(0, 5)));
})().catch((e) => { console.error(e.message); process.exit(1); });')
KFG_CONFIG="{\"thresholdSec\":1,\"routes\":${ROUTES},\"ntfyUrl\":\"http://ntfy\",\"ntfyTopic\":\"${TOPIC}\"}" \
  node scripts/build.mjs --interval-minutes 1 --out workflow/.e2e.json

dc up -d --quiet-pull
for i in $(seq 60); do curl -fs http://127.0.0.1:5678/healthz >/dev/null && break; sleep 2; done
# /healthz answers while migrations still run; wait for readiness before touching the database.
for i in $(seq 90); do curl -fs http://127.0.0.1:5678/healthz/readiness >/dev/null && break; sleep 2; done

# Owner account (import needs one); the password only lives in this shell.
PW="E2e-$(head -c 12 /dev/urandom | base64 | tr -dc 'A-Za-z0-9')9a"
# Retry until n8n has finished its first-start migrations.
for i in $(seq 60); do
  curl -fs -o /dev/null -X POST http://127.0.0.1:5678/rest/owner/setup -H 'Content-Type: application/json' \
    -d "{\"email\":\"e2e@example.com\",\"firstName\":\"E2E\",\"lastName\":\"Test\",\"password\":\"${PW}\"}" && break
  sleep 3
done

dc exec -T n8n n8n import:workflow --input=/workflow/.e2e.json
dc exec -T n8n n8n publish:workflow --id=kfgDelayAlerts01
dc restart n8n >/dev/null
for i in $(seq 60); do curl -fs http://127.0.0.1:5678/healthz/readiness >/dev/null && break; sleep 2; done

echo "Waiting for 4 scheduled runs..."
sleep 250
msgs=$(curl -fs "http://127.0.0.1:${NTFY_PORT:-8090}/${TOPIC}/json?poll=1" || true)
n=$(printf '%s\n' "$msgs" | grep -c '"event":"message"' || true)
titles=$(printf '%s\n' "$msgs" | grep -o '"title":"[^"]*"' || true)
dup=$(printf '%s\n' "$titles" | sed '/^$/d' | sort | uniq -d | wc -l)
printf '%s\n' "$titles" | sed 's/^/  /'
echo "notifications: ${n}, duplicated titles: ${dup}"
[[ "$n" -ge 1 && "$dup" -eq 0 ]] && echo "E2E OK" || { echo "E2E FAILED"; dc logs --tail 40 n8n; exit 1; }
