#!/usr/bin/env bash
# Runs on the server: activates a release already copied to ~/backend/releases/<id>.
# If the new release does not start, the previous one is started again.
#
#   bash release.sh <id>
#
# To go back to an older release that is still on the server, run it with that id.
set -euo pipefail

release_id=${1:?usage: release.sh <release id>}
base="$HOME/backend"
release="$base/releases/$release_id"
env_file="$base/shared/.env"
port=5000
keep=3

export PATH="$HOME/.nvm/versions/node/v16.20.2/bin:$PATH"

port_pids() {
  ss -Hltnp "sport = :$port" | grep -oE "pid=[0-9]+" | cut -d= -f2 | sort -u
}

port_is_free() {
  for _ in $(seq 1 "$1"); do
    [ -z "$(ss -Hltn "sport = :$port")" ] && return 0
    sleep 1
  done
  return 1
}

# "My App" is the name used before the deploys were automated.
# The port has to be free at the end: PM2 can leave the node process of "npm run start" running,
# and it would answer the health check in place of the new version
stop_app() {
  pm2 delete facturama-api >/dev/null 2>&1 || true
  pm2 delete "My App" >/dev/null 2>&1 || true
  port_is_free 10 && return 0
  port_pids | xargs -r kill || true
  port_is_free 10 && return 0
  port_pids | xargs -r kill -9 || true
  port_is_free 5 || { echo "Port $port is still in use"; return 1; }
}

start_app() {
  (cd "$1" && pm2 start ecosystem.config.cjs --env production >/dev/null)
}

# It has to answer several times in a row, so a process that restarts in a loop does not pass
is_healthy() {
  local ok=0
  for _ in $(seq 1 30); do
    if curl -fsS --max-time 3 "http://127.0.0.1:$port/" >/dev/null 2>&1; then
      ok=$((ok + 1))
      [ "$ok" -ge 5 ] && return 0
    else
      ok=0
    fi
    sleep 1
  done
  return 1
}

exec 9>"$base/.deploy.lock"
flock -w 120 9 || { echo "Another deploy is running"; exit 1; }

[ -f "$release/package.json" ] || { echo "Release $release_id is not on the server"; exit 1; }
[ -f "$env_file" ] || { echo "Missing $env_file"; exit 1; }
previous=$(readlink -f "$base/current" || true)

ln -sfn "$env_file" "$release/.env"
cd "$release"

# Only names are printed, never values
node --input-type=module -e '
  import dotenv from "dotenv"
  import { readFileSync } from "fs"
  const env = dotenv.parse(readFileSync(".env"))
  const missing = (names) => names.filter((name) => !env[name])
  const required = missing(["DB_USERNAME", "DB_PASSWORD", "DB_NAME", "JWT_SECRET_KEY", "PRICING_BASIC",
    "MERCADOPAGO_ACCESS_TOKEN", "AFIP_ENVIRONMENT", "ARCA_CERTIFICATE", "ARCA_PRIVATE_KEY"])
  const optional = missing(["TIENDANUBE_APP_ID", "TIENDANUBE_APP_SECRET", "TIENDANUBE_USER_AGENT", "TIENDANUBE_WEBHOOK_URL",
    "MERCADOLIBRE_APP_ID", "MERCADOLIBRE_APP_SECRET", "MERCADOLIBRE_REDIRECT_URI",
    "MERCADOPAGO_APP_ID", "MERCADOPAGO_APP_SECRET", "MERCADOPAGO_REDIRECT_URI"])
  if (optional.length) console.log(`Not set, their features stay off: ${optional.join(", ")}`)
  if (required.length) {
    console.error(`Missing in the server .env: ${required.join(", ")}`)
    process.exit(1)
  }
'

# The running version is still up: if a migration fails, nothing was switched
npx --no-install migrate-mongo up

if stop_app && start_app "$release" && is_healthy; then
  ln -sfn "$release" "$base/current"
  pm2 save >/dev/null
  echo "Release $release_id is live"
else
  echo "Release $release_id did not start. Last log lines:"
  pm2 logs facturama-api --nostream --lines 30 || true
  if [ -n "$previous" ] && [ -d "$previous" ] && [ "$previous" != "$release" ]; then
    if stop_app && start_app "$previous" && is_healthy; then
      pm2 save >/dev/null
      echo "Back on $previous"
    else
      echo "The previous version ($previous) could not be started again: check the API now"
    fi
  fi
  exit 1
fi

# Old releases, without touching the live one or the one before it
cd "$base/releases"
ls -1t | tail -n "+$((keep + 1))" | while read -r old; do
  path="$base/releases/$old"
  if [ "$path" != "$release" ] && [ "$path" != "$previous" ]; then rm -rf -- "$path"; fi
done
