#!/usr/bin/env bash
# Levanta todo Facturama en esta computadora: base de datos, backend, app y landing. Con Ctrl+C se detiene.
# La base de datos queda corriendo en Docker.
#
#   npm run facturama
#
# No corre las migraciones: hay algunas viejas que pisan datos. Para eso está npx migrate-mongo up
set -uo pipefail

api=$(cd "$(dirname "$0")/.." && pwd)
app="$api/../invoicer"
landing="$api/../facturamaLanding"
api_port=5000 # Es el que tiene la app en VITE_SERVER_URL
pids=()

fail() { echo "✗ $1" >&2; exit 1; }

cleanup() {
  trap - EXIT INT TERM
  [ ${#pids[@]} -gt 0 ] && echo && echo "Deteniendo Facturama…"
  for pid in "${pids[@]}"; do
    # En Windows, kill no alcanza a los procesos que abrió cada uno
    winpid=$(cat "/proc/$pid/winpid" 2>/dev/null)
    if [ -n "$winpid" ]; then taskkill //F //T //PID "$winpid" >/dev/null 2>&1
    else kill "$pid" 2>/dev/null; fi
  done
}
trap cleanup EXIT
trap 'exit 130' INT TERM

used_ports=$(netstat -an | grep LISTEN)
is_used() { grep -qE "[:.]$1[[:space:]]" <<<"$used_ports"; }
free_port() { local port=$1; while is_used "$port"; do port=$((port + 1)); done; echo "$port"; }

# start <nombre> <carpeta> <comando...>
start() {
  local name=$1 folder=$2; shift 2
  (cd "$folder" && exec "$@") > >(sed -u "s/^/[$name] /") 2>&1 &
  pids+=($!)
}

wait_for() {
  for _ in $(seq 60); do
    curl -s -o /dev/null --max-time 2 "$1" && return 0
    sleep 1
  done
  return 1
}

[ -d "$app" ] && [ -d "$landing" ] || fail "invoicer y facturamaLanding tienen que estar al lado de expenseTrackerServer"
[ -f "$api/.env" ] || fail "Falta el archivo .env del backend"
grep -qE "^DATABASE_ENV=[\"']?develop\b" "$api/.env" || fail "DATABASE_ENV no es develop en el .env: el backend usaría la base de producción"
is_used $api_port && fail "El puerto $api_port está ocupado. ¿Facturama ya está levantado?"

# La landing necesita un Node más nuevo que el backend
node_landing=$(ls -d "${APPDATA:-}"/nvm/v2[4-9]*/node.exe 2>/dev/null | sort -V | tail -1)
node_landing=${node_landing:-node}

if ! docker info >/dev/null 2>&1; then
  echo "Abriendo Docker…"
  "/c/Program Files/Docker/Docker/Docker Desktop.exe" >/dev/null 2>&1 &
  for _ in $(seq 60); do docker info >/dev/null 2>&1 && break; sleep 2; done
fi
(cd "$api" && docker compose up -d --no-recreate --wait mongo) || fail "No se pudo levantar la base de datos. Revisá que Docker esté abierto"

for folder in "$api" "$app" "$landing"; do
  [ -d "$folder/node_modules" ] || (cd "$folder" && npm install) || fail "No se pudieron instalar las dependencias de $folder"
done

# Si el 3000 está ocupado, siempre el mismo: al cambiar de puerto el navegador pierde la sesión
app_port=3000
is_used 3000 && app_port=$(free_port 3100)
landing_port=$(free_port 4321)

start api "$api" node node_modules/nodemon/bin/nodemon.js --experimental-specifier-resolution=node src/server.js
start app "$app" node node_modules/vite/bin/vite.js --port "$app_port" --strictPort
start landing "$landing" "$node_landing" node_modules/astro/bin/astro.mjs dev --port "$landing_port"

for url in "http://localhost:$api_port" "http://localhost:$app_port" "http://localhost:$landing_port"; do
  wait_for "$url" || echo "✗ $url no respondió. Fijate el error más arriba"
done

echo
echo "Facturama está levantado:"
echo "  App      http://localhost:$app_port"
echo "  Landing  http://localhost:$landing_port"
echo "  Backend  http://localhost:$api_port"
echo "Ctrl+C para detenerlo."
echo

wait -n
echo "Una de las partes se detuvo. Si no fue con Ctrl+C, fijate el error más arriba"
