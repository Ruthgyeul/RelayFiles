#!/usr/bin/env bash
# CI smoke test of the production compose stack: the images the docker job just built
# (RELEASE_TAG, default "ci") start the way docs/deploy-ubuntu.md §3 starts them. Then the
# rendered Nginx configuration passes `nginx -t` and /api/health says "ok" through Nginx.
# Everything lives under a scratch folder and is removed at the end.
set -euo pipefail

WORK="${RUNNER_TEMP:-/tmp}/relayfiles-smoke"
export RELEASE_TAG="${RELEASE_TAG:-ci}"
export ENV_FILE="$WORK/.env"
PORT="${SMOKE_PORT:-8088}"
UID_=10001
HEALTH_TRIES=60
NGINX_TRIES=30

mkdir -p "$WORK"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cp "$ROOT/.env.example" "$ENV_FILE"

# set_env KEY VALUE → replaces KEY's line in the scratch .env (values here have no "|").
set_env() {
  if grep -q "^$1=" "$ENV_FILE"; then sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE"; else echo "$1=$2" >> "$ENV_FILE"; fi
}
set_env STORAGE_ROOT "$WORK/storage"
set_env DATA_DIR "$WORK/data"
set_env LOG_DIR "$WORK/log"
set_env PUBLIC_URL "http://localhost:$PORT"
set_env NGINX_LISTEN_HOST 127.0.0.1
set_env NGINX_LISTEN_PORT "$PORT"
# The runner may have fewer cores than the server the defaults are sized for.
set_env APP_CPUS "$(nproc)"
set_env WORKER_CPUS "$(nproc)"
# Fresh secrets for this run only (the same generator an operator uses).
# (Split by hand: `read` with IFS== drops a base64 value's single trailing "=".)
while IFS= read -r line; do set_env "${line%%=*}" "${line#*=}"; done < <(node "$ROOT/scripts/env-secrets.mjs" | grep -E '^[A-Z_]+=')

# shellcheck source=../../deploy/scripts/lib.sh
source "$ROOT/deploy/scripts/lib.sh"

# The directories compose never creates (deploy/scripts/setup-docker.sh makes them on a server).
sudo install -d -m 0700 -o "$UID_" -g "$UID_" "$WORK/storage"
sudo install -d -m 0750 -o "$UID_" -g "$UID_" "$WORK/log"
sudo install -d -m 0700 "$WORK/data/pg" "$WORK/data/redis"

# shellcheck disable=SC2329 # run by the EXIT trap
cleanup() {
  local status=$?
  if [ "$status" -ne 0 ]; then
    "${COMPOSE[@]}" ps -a || true
    "${COMPOSE[@]}" logs --no-color --tail 80 || true
  fi
  "${COMPOSE[@]}" --profile tools down --volumes --timeout 5 > /dev/null 2>&1 || true
  sudo rm -rf "$WORK"
  exit "$status"
}
trap cleanup EXIT

log "Databases"
"${COMPOSE[@]}" up -d --no-build --wait postgres redis
log "Migrations and the storage volume"
"${COMPOSE[@]}" run --rm tools npm run db:deploy
"${COMPOSE[@]}" run --rm tools npm run volume:init
log "App, worker and Nginx"
"${COMPOSE[@]}" up -d --no-build app worker nginx

log "nginx -t on the rendered templates"
"${COMPOSE[@]}" exec -T nginx nginx -t

log "Nginx's own health (the k3s probes' path)"
# Nginx was started a moment ago: until it listens, the published port resets connections.
curl -fsS --retry "$NGINX_TRIES" --retry-delay 1 --retry-all-errors \
  -H "Host: 127.0.0.1" "http://127.0.0.1:$PORT/_nginx/health"

log "Health through Nginx"
url="http://127.0.0.1:$PORT/api/health"
for _ in $(seq 1 "$HEALTH_TRIES"); do
  body="$(curl -fsS -H "Host: localhost" "$url" 2> /dev/null || true)"
  if [ -n "$body" ] && status_ok "$body"; then
    echo "$body"
    exit 0
  fi
  sleep 2
done
echo "No healthy answer from $url after $HEALTH_TRIES tries. Last body: ${body:-<none>}" >&2
exit 1
