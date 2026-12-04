# Deploy

The watches service is standalone. It needs Node 24, a Chromium binary, `npx` able to run
`chrome-devtools-mcp@latest` (pre-cache it on an offline host), a persistent `WATCHES_ROOT`, and
the environment from `.env`.

## Host layout

```
/srv/watches/                 # checkout
/srv/watches/.env             # secrets, gitignored, never committed
/srv/watches/watches-data/    # SQLite + any media, persistent
```

`WATCHES_ROOT` defaults to `watches-data` relative to the working directory.

## Environment

Copy `.env.example` to `/srv/watches/.env` and fill in at least:

```sh
WATCHES_ROOT=/srv/watches/watches-data
WATCHES_HOST=127.0.0.1
WATCHES_PORT=7333
WATCHES_TOKEN=<random bearer token shared with backdash>
WATCH_MODEL=<cheapest verified Responses + JSON-schema model>
ROUTER_BASE_URL=http://<router-host>:3005/v1
GOTIFY_URL=https://gotify.example
GOTIFY_TOKEN=<gotify app token>
CHROME_PATH=/run/current-system/sw/bin/chromium
```

Do not put these values in the repo or in any code path. `.env` is gitignored.

## systemd

Install [`deploy/watches.service`](../deploy/watches.service) and adjust the user, paths, and
`ExecStart` for the host. The unit reads `/srv/watches/.env` and keeps only `watches-data` and
the Chromium cache writable.

```sh
sudo useradd --system --home /srv/watches --shell /usr/sbin/nologin watches
sudo install -d -o watches -g watches /srv/watches/watches-data /srv/watches/.cache
sudo cp deploy/watches.service /etc/systemd/system/watches.service
sudo systemctl daemon-reload
sudo systemctl enable --now watches
curl -s http://127.0.0.1:7333/health
```

## PM2

If the host runs the service under PM2 (including as root), pull and restart with:

```sh
cd /srv/watches
git pull --ff-only
npm ci
pm2 restart watches --update-env
pm2 describe watches
```

or `bash scripts/deploy-pm2.sh`. Chrome refuses to start as root, so the browser config
auto-enables `--no-sandbox` when it detects uid 0; set `WATCHES_NO_SANDBOX=0` to refuse.
Prefer a dedicated non-root service user for production.

## Backdash and dash

- Backdash: set `WATCHES_URL=http://127.0.0.1:7333` and `WATCHES_TOKEN` to the same token.
  The authenticated `/watches` proxy is then live.
- Dash: no extra build variable; it calls backdash at `VITE_BACKDASH_URL`.
- Plugin: defaults to `${KANBAN_URL}/watches`. Override with `WATCHES_PROXY_URL` and
  `WATCHES_PROXY_TOKEN` only when pointing at the service directly.

## Deploy action

Add this to the remote dash-scripts config:

```yaml
actions:
  deploy-watches:
    description: Pull, test, and restart the watches service
    command: bash scripts/deploy.sh
    cwd: /srv/watches
    timeoutMs: 300000
```

Then run `deploy-watches`. The script pulls, runs `npm ci`, runs `npm run check`, and restarts
the unit.
