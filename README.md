# watches

Standalone recurring page monitor. A watch records **how to read a page** and **when to tell
you**: a model reads the rendered page on a schedule, a deterministic trigger decides whether
anything meaningful changed, and Gotify delivers the alert.

Built for "tell me when this is back in stock / on sale / on sale for tickets" without
re-running a full research campaign.

## Design

- A watch is `url + instruction + state schema + trigger + schedule + notify + budget`.
- Each check renders the page headless, builds compact evidence (JSON-LD, title, main text),
  and hashes the normalized evidence. An unchanged hash reuses the last state and skips the
  model call.
- Otherwise a schema-constrained model call returns a small state: `available`, `price`,
  `originalPrice`, `currency`, `status`, `title`, `note`, `confidence`, optional `variants`.
- The model only extracts facts. The trigger is plain deterministic code (edge + re-arm,
  cooldown, baseline) and decides whether to alert. The model never decides to notify.
- Alerts are written to an outbox before delivery and retried, so a Gotify outage loses
  nothing. Unknown states never fire; after N consecutive unknowns one throttled message is
  sent instead.
- One SQLite database (`watches.db`) holds watches, checks, alerts, and spec versions. The
  in-daemon scheduler persists `next_check_at`, applies jitter, and backs off on failure.

Decisions live in [`docs/adr/`](docs/adr/README.md). Work is tracked on the **Watches** board.

## Commands

```sh
npm install
npm run check      # typecheck + tests
npm test
npm run typecheck
npm run dev        # start the service
```

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `WATCHES_ROOT` | `watches-data` | Persistent data directory (SQLite, media) |
| `WATCHES_HOST` | `127.0.0.1` | Bind host |
| `WATCHES_PORT` | `7333` | Bind port |
| `WATCHES_TOKEN` | unset | Bearer token; unauthenticated when unset (warns) |
| `WATCHES_CONCURRENCY` | `2` | Concurrent checks |
| `WATCHES_HEADLESS` | `1` | Set `0` for a visible browser while debugging |
| `WATCHES_NO_SANDBOX` | auto | Auto-enabled when running as root; set `0` to refuse |
| `WATCHES_CHROME_ARGS` | unset | Comma-separated extra Chrome args |
| `WATCH_MODEL` | `opencode-go-gpt-5.6-luna` | Responses-API model used per check |
| `WATCH_MIN_CONFIDENCE` | `0.5` | Below this the check is `unknown` |
| `WATCH_INPUT_COST_PER_1K` | `0` | Optional $/1k input tokens for cost capture |
| `WATCH_OUTPUT_COST_PER_1K` | `0` | Optional $/1k output tokens for cost capture |
| `WATCHES_SCHEDULER_TICK_MS` | `15000` | Scheduler poll interval |
| `WATCHES_OUTBOX_TICK_MS` | `30000` | Alert outbox retry interval |
| `WATCHES_OUTBOX_MAX_ATTEMPTS` | `5` | Delivery attempts before leaving an alert failed |
| `WATCHES_MAX_JSONLD_CHARS` | `6000` | JSON-LD evidence cap |
| `WATCHES_MAX_TEXT_CHARS` | `8000` | Visible-text evidence cap |
| `WATCHES_HOST_MIN_GAP_MS` | `5000` | Minimum gap between requests to one host |
| `ROUTER_BASE_URL` | `http://127.0.0.1:3005/v1` | LLM router base URL |
| `ROUTER_API_KEY` | unset | Bearer token sent to the router |
| `GOTIFY_URL` | unset | Gotify base URL |
| `GOTIFY_TOKEN` | unset | Gotify app token |
| `CHROME_PATH` | auto-detect | Chromium executable for chrome-devtools MCP |

The default model is a known-working Responses model; set `WATCH_MODEL` to the cheapest
verified Responses + JSON-schema model once confirmed. Unchanged pages skip the call entirely.

## Safety

- Every target URL goes through the SSRF guard; only public http/https hosts are allowed.
- The browser is isolated, and page content is delimited and treated as untrusted in the prompt.
- No Node eval: the model returns data, the trigger is deterministic, and the browser runs no
  stored script.
- Per-host request spacing, jitter, and exponential backoff; no CAPTCHA bypass and no logged-in
  sites in v1.
- Running the service as root auto-enables Chrome `--no-sandbox` (Chrome refuses root otherwise);
  prefer a dedicated non-root service user.
- Gotify credentials come from the environment, are redacted from errors, and `.env` is
  gitignored.
- Residual risk: a malicious page can try to influence the model's extraction. Alerts link to
  the target so the state can be verified before acting.

## Status

Implemented: store, evidence + hash short-circuit, model extractor, deterministic triggers,
check runner, scheduler, Gotify outbox, HTTP API, backdash proxy, plugin tools, and dash pages.
Deploy and the live IKEA run are tracked on the Watches board.
