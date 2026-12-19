# Budapest Transit Delays alerts for n8n

[Magyar változat](README.hu.md)

An [n8n](https://n8n.io) workflow that watches chosen Budapest transit routes and sends a push notification when they run late. It also forwards BKK service notices about those routes. The data comes from the public API of [Budapest Transit Delays](https://kesesfigyelo.armands.dev), which records the delay of every route minute by minute. Notifications go to [ntfy](https://ntfy.sh): a phone app, a browser tab or your own server.

![The workflow in the n8n editor](docs/workflow.png)

## What it sends

| When | Notification |
|---|---|
| The median delay of a watched route over the last 5 minutes reaches the threshold (default 180 s) | `4: kb. 4 perc késés` (route 4 is about 4 min late) |
| The route is back below two thirds of the threshold | `4: helyreállt` (back to normal) |
| A new BKK notice mentions a watched route | `BKK-közlemény: 4, 6` plus the notice text |

Each event is sent once. A route that stays late does not repeat the alert, and the gap between the "late" and "back to normal" levels stops it from flapping. Texts are Hungarian by default, or English with `"lang": "en"`.

![Notifications in the ntfy web app](docs/ntfy.png)

*Demo screenshot with the threshold lowered to 1 second.*

## Set-up

1. **Import:** in n8n, go to Workflows > Import from File and choose [`workflow/kesesfigyelo-alerts.json`](workflow/kesesfigyelo-alerts.json). It was tested with n8n 3.5.5.
2. **Configure:** open the **Config** node and edit the JSON:

   ```json
   {
     "apiBase": "https://kesesfigyelo.armands.dev",
     "routes": ["4", "6", "M3"],
     "thresholdSec": 180,
     "windowMinutes": 5,
     "lang": "hu",
     "ntfyUrl": "https://ntfy.sh",
     "ntfyTopic": "CHANGE-ME-to-a-long-random-topic"
   }
   ```

   - **`routes`:** short route names as shown on the vehicles (`4`, `M3`, `100E`). If a replacement bus carries the same name, both are watched and the later one counts.
   - **`ntfyTopic`:** on the public ntfy.sh server, anyone who knows the topic name can read the topic, so make it long and random. Subscribe to it in the ntfy app.
3. **Try it:** click **Run now**. With a low threshold you get a notification within seconds.
4. **Publish:** publish the workflow. It then runs every 5 minutes.

**Local trial with a private ntfy:** `docker compose up -d` starts n8n on http://127.0.0.1:5678 and ntfy on http://127.0.0.1:8090. In the Config node, use `"ntfyUrl": "http://ntfy"`. On first visit n8n asks you to create an owner account. Then import the workflow in the editor (⋯ → Import from File → `workflow/kesesfigyelo-alerts.json`) or from the command line: `docker compose exec n8n n8n import:workflow --input=/workflow/kesesfigyelo-alerts.json`.

## How it works

`Schedule (5 min) → Config → Routes → Alerts → Watched lines → Line (one call per route) → Evaluate → Notify`

- **API calls:** the HTTP nodes call `/api/routes` (short name → route id), `/api/alerts` (current BKK notices) and `/api/line/<route id>` (per-minute median delay). The API caches these for up to 5 minutes, so polling more often brings no new data.
- **Evaluate:** this Code node holds the decision logic ([`src/evaluate.js`](src/evaluate.js), embedded by the build). It takes the median of the newest 5 minutes with data. It skips a route whose newest minute is more than 10 minutes old, and keeps that route's previous state, so a pause in the data does not count as recovery.
- **State:** which routes are late and which notices were already sent is kept in the workflow's static data. n8n saves static data only for published workflows started by their trigger, not for manual test runs.
- **First run:** the first run only records the notices that are already out, so publishing the workflow does not resend the whole day's notices.

## Development

```
src/evaluate.js          decision logic (pure function)
scripts/build.mjs        builds workflow/kesesfigyelo-alerts.json from it
scripts/e2e.sh           end-to-end test in Docker
tests/evaluate.test.mjs  unit tests
```

```
node --test tests/evaluate.test.mjs
node scripts/build.mjs        # after changing src/ or the workflow layout
./scripts/e2e.sh              # about 5 minutes; needs Docker and network access
```

- **End-to-end test:** builds the workflow with a 1-minute schedule, a 1-second threshold and the routes that are late at that moment, then starts n8n and ntfy in a separate Compose project. It publishes the workflow, waits for four scheduled runs and checks that every notification arrived exactly once, which also shows that the state is kept between runs.
- **CI:** runs the unit tests and checks that the committed workflow file matches the build.

## Licence

MIT. See [LICENSE](LICENSE).
