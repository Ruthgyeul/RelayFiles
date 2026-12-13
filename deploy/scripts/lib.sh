#!/usr/bin/env bash
# Shared helpers for the deploy scripts. Values are read from .env without sourcing it
# (values such as "Seoul, KR" are not valid shell).
# The variables defined here are used by the scripts that source this file, not by it.
# shellcheck disable=SC2034

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export ENV_FILE="${ENV_FILE:-$ROOT/.env}"
[ -f "$ENV_FILE" ] || { echo "Missing $ENV_FILE (copy .env.example and fill it in)." >&2; exit 1; }

# env_value KEY [DEFAULT] → the last KEY=value in .env, or DEFAULT.
env_value() {
  local value
  value="$(grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2-)"
  echo "${value:-${2:-}}"
}

COMPOSE=(docker compose --env-file "$ENV_FILE" -f "$ROOT/deploy/docker-compose.yml")
# Extra SSD mounts (docs/runbook.md "볼륨 추가·교체").
if [ -f "$ROOT/deploy/docker-compose.volumes.yml" ]; then
  COMPOSE+=(-f "$ROOT/deploy/docker-compose.volumes.yml")
fi
# GPU video encoding (docs/deploy-ubuntu.md "하드웨어 인코딩"): the render device and its group for
# the app and worker, when VIDEO_HWACCEL is not off and the device exists on this host.
VAAPI_DEVICE="$(env_value VAAPI_DEVICE /dev/dri/renderD128)"
if [ "$(env_value VIDEO_HWACCEL auto)" != off ] && [ -c "$VAAPI_DEVICE" ]; then
  RENDER_GID="$(stat -c %g "$VAAPI_DEVICE")"
  export RENDER_GID
  COMPOSE+=(-f "$ROOT/deploy/docker-compose.vaapi.yml")
fi

# with_lock NAME → holds DATA_DIR/locks/NAME.lock (flock) until the script ends; a second run of a
# script that takes the same lock stops at once instead of running alongside (two releases, a
# release during a rollback, two dumps writing at the same time). The folder is owned like
# DATA_DIR when root makes it, so the operator's scripts and root's offsite backup can both make
# their lock files.
# Without DATA_DIR on this machine (k3s deploy.sh run elsewhere) the script runs without a lock.
with_lock() {
  local data dir
  data="$(env_value DATA_DIR /srv/relayfiles)"
  dir="$data/locks"
  if [ ! -d "$data" ]; then
    echo "No $data here: running without the $1 lock." >&2
    return 0
  fi
  if [ ! -d "$dir" ]; then
    # Only root may hand the folder to DATA_DIR's owner and group; the operator (a host set up
    # before the locks folder existed) makes it as itself, which root's scripts can still use.
    if [ "$(id -u)" -eq 0 ]; then
      install -d -m 0700 -o "$(stat -c %u "$data")" -g "$(stat -c %g "$data")" "$dir"
    else
      install -d -m 0700 "$dir"
    fi
  fi
  exec {RELAYFILES_LOCK_FD}> "$dir/$1.lock"
  flock -n "$RELAYFILES_LOCK_FD" || { echo "Another $1 is running (it holds $dir/$1.lock): wait for it to finish, then try again." >&2; exit 1; }
}

# compose_images → every image in docker-compose.yml (all profiles). The per-release tag reads
# RELEASE_PROBE, which tells the images built here (relayfiles-*) apart from the pinned ones.
RELEASE_PROBE="release-probe"
compose_images() { RELEASE_TAG="$RELEASE_PROBE" "${COMPOSE[@]}" --profile "*" config --images | sort -u; }

# dav_container → true when the optional WebDAV container is running (docker compose --profile dav
# up -d dav): releases and rollbacks then recreate it with the app, so it never runs older code
# than the schema it reads.
dav_container() { [ -n "$("${COMPOSE[@]}" --profile dav ps -q dav 2> /dev/null)" ]; }

# status_ok BODY → true only when a /api/health body says the overall status is "ok". A degraded
# app (storage or Redis missing) still answers 200, so the HTTP status alone is not enough. The
# flat "components" object is dropped first: its entries carry their own "status"-like values.
status_ok() {
  # shellcheck disable=SC2001 # a regex, which ${body//…} cannot express
  sed 's/"components":{[^}]*}//' <<< "$1" | grep -q '"status":"ok"'
}

# health_curl → curl arguments (one per line) for /api/health through Nginx where compose publishes
# it: NGINX_LISTEN_HOST, or loopback when that is 0.0.0.0 (every address). The request names the
# host 127.0.0.1, which Nginx serves whatever SERVER_NAME is, while it connects to that address.
health_curl() {
  local host port
  host="$(env_value NGINX_LISTEN_HOST 0.0.0.0)"
  port="$(env_value NGINX_LISTEN_PORT 80)"
  [ "$host" != 0.0.0.0 ] || host=127.0.0.1
  printf '%s\n' --connect-to "127.0.0.1:$port:$host:$port" "http://127.0.0.1:$port/api/health"
}

# health_ok → status_ok for /api/health (health_curl).
health_ok() {
  local body args
  mapfile -t args < <(health_curl)
  body="$(curl -fsS "${args[@]}")" || return 1
  status_ok "$body"
}

# wait_healthy → health_ok every 2 s until it passes (true) or HEALTH_TRIES (default 30) run out.
wait_healthy() {
  local _
  for _ in $(seq 1 "${HEALTH_TRIES:-30}"); do
    if health_ok; then return 0; fi
    sleep 2
  done
  return 1
}

log() { printf '\033[1m==> %s\033[0m\n' "$*"; }

# newest_first PATH... → the PATHs that exist, newest modification time first, one per line.
newest_first() {
  local path
  for path in "$@"; do
    if [ -e "$path" ]; then printf '%s\t%s\n' "$(stat -c %Y -- "$path")" "$path"; fi
  done | sort -rn | cut -f2-
}

# keep_count KEY DEFAULT → how many of something to keep: KEY from the environment, else from .env,
# else DEFAULT. Anything but a whole number of at least 1 stops the script, so a typo such as
# BACKUP_KEEP=0 never prunes every backup.
keep_count() {
  local value="${!1:-$(env_value "$1" "$2")}"
  if ! [[ "$value" =~ ^[1-9][0-9]*$ ]]; then
    echo "$1 must be a whole number of at least 1 (got \"$value\")" >&2
    exit 1
  fi
  echo "$value"
}

# keep_newest COUNT PATH... → removes all but the newest COUNT of PATHs (pass an unquoted glob).
keep_newest() {
  local count="$1" path old
  shift
  mapfile -t old < <(newest_first "$@" | tail -n +"$((count + 1))")
  for path in "${old[@]}"; do rm -rf -- "$path"; done
}

# backup_database CMD... → runs CMD (a pg_dump -Fc that writes to stdout) into
# BACKUP_DIR (default DATA_DIR/backups)/relayfiles-<UTC time>.dump, then keeps the newest
# BACKUP_KEEP (the environment, else .env, default 14) dumps. The dump is written to a .partial
# file and renamed only when CMD succeeds, so a failed run never leaves a cut-off dump for
# verify-backup.sh to pick.
backup_database() {
  local keep dir file
  keep="$(keep_count BACKUP_KEEP 14)"
  dir="${BACKUP_DIR:-$(env_value DATA_DIR /srv/relayfiles)/backups}"
  mkdir -p "$dir"
  chmod 700 "$dir"
  file="$dir/relayfiles-$(date -u +%Y%m%d-%H%M%S).dump"
  log "Backing up the database to $file"
  if ! "$@" > "$file.partial"; then
    rm -f "$file.partial"
    echo "The database backup failed; no dump was kept." >&2
    return 1
  fi
  mv "$file.partial" "$file"
  chmod 600 "$file"
  keep_newest "$keep" "$dir"/relayfiles-*.dump
  log "Backup done ($(du -h "$file" | cut -f1))."
}

# offsite_env → exports the restic settings of .env (docs/runbook.md "오프사이트 백업"); false when
# RESTIC_REPOSITORY is empty, i.e. no offsite backup is set up.
offsite_env() {
  RESTIC_REPOSITORY="$(env_value RESTIC_REPOSITORY)"
  [ -n "$RESTIC_REPOSITORY" ] || return 1
  RESTIC_PASSWORD="$(env_value RESTIC_PASSWORD)"
  AWS_ACCESS_KEY_ID="$(env_value OFFSITE_ACCESS_KEY_ID)"
  AWS_SECRET_ACCESS_KEY="$(env_value OFFSITE_SECRET_ACCESS_KEY)"
  export RESTIC_REPOSITORY RESTIC_PASSWORD AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY
}

# offsite_check → downloads and verifies OFFSITE_CHECK_PERCENT of the offsite repository (restic's
# own output goes to stderr). Prints why it failed; prints nothing when it passed or none is set up.
offsite_check() {
  offsite_env || return 0
  if ! command -v restic > /dev/null; then
    echo "restic is not installed (sudo apt install restic)"
    return 0
  fi
  log "Checking $(env_value OFFSITE_CHECK_PERCENT 5)% of the offsite repository" >&2
  restic check --read-data-subset="$(env_value OFFSITE_CHECK_PERCENT 5)%" >&2 || echo "restic check failed (see backup-verify.log)"
}

# compose_image SERVICE → the pinned image of a service in docker-compose.yml, so the k3s
# manifests run exactly what compose runs (one place to bump PostgreSQL, Redis and Nginx).
compose_image() {
  awk -v service="  $1:" '
    $0 == service { found = 1; next }
    found && /^  [a-z]/ { exit }
    found && $1 == "image:" { print $2; exit }
  ' "$ROOT/deploy/docker-compose.yml"
}

# Queries for rollback_check (a command that runs `psql -tA -c QUERY` against the database).
ROLLBACK_APPLIED_SQL='SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY 1'
ROLLBACK_LAYOUT_SQL='SELECT COALESCE(MAX("layoutVersion"), 0) FROM "StorageVolume"'

# release_rev TAG → the git commit of a release tag: a compose tag is a short commit, a k3s tag
# sha-<12 hex> or vX.Y.Z. Empty when this checkout does not have it (git fetch --tags).
release_rev() {
  git -C "$ROOT" rev-parse --verify --quiet "${1#sha-}^{commit}" || true
}

# rollback_blockers REV APPLIED DB_LAYOUT → one line per reason the code at git REV cannot run on
# this database, nothing when it can. APPLIED lists the applied migrations (one per line), DB_LAYOUT
# is the highest storage layout version of the volumes. Expand migrations newer than REV are fine
# (the older code ignores what they add); a contract one dropped or retyped what it still reads.
rollback_blockers() {
  local rev="$1" applied="$2" db_layout="$3" known name sql target_layout
  known="$(git -C "$ROOT" ls-tree --name-only "$rev" prisma/migrations/ | sed 's#^prisma/migrations/##')"
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    grep -qxF "$name" <<< "$known" && continue
    sql="$ROOT/prisma/migrations/$name/migration.sql"
    if [ ! -f "$sql" ]; then
      echo "migration $name is applied but not in this checkout (git pull, then run this again)"
    elif grep -qE '^--[[:space:]]*relayfiles:[[:space:]]*contract' "$sql"; then
      echo "migration $name is a contract step: it dropped or changed data the release at ${rev:0:12} still reads"
    fi
  done <<< "$applied"
  # The release's STORAGE.layoutVersion; code from before layout versions knew layout 1 only.
  target_layout="$(git -C "$ROOT" grep -hoE 'layoutVersion: [0-9]+' "$rev" -- src/config | head -n 1 | grep -oE '[0-9]+$' || true)"
  target_layout="${target_layout:-1}"
  if [ "$db_layout" -gt "$target_layout" ]; then
    echo "a storage volume is on layout $db_layout, the release at ${rev:0:12} knows layout $target_layout (npm run storage:migrate moved it)"
  fi
}

# rollback_check TAG QUERY_FN → fails, printing the reasons, when the release TAG cannot run on
# the current database; QUERY_FN QUERY prints psql -tA output. ROLLBACK_FORCE=1 only warns (after
# restoring the backup taken before the newer release, for example).
rollback_check() {
  local tag="$1" query="$2" rev applied db_layout blockers line
  rev="$(release_rev "$tag")"
  if [ -z "$rev" ]; then
    blockers="this checkout has no commit for $tag (git fetch origin --tags), so its schema cannot be compared"
  else
    applied="$("$query" "$ROLLBACK_APPLIED_SQL")" || { echo "Could not read the applied migrations from PostgreSQL." >&2; return 1; }
    db_layout="$("$query" "$ROLLBACK_LAYOUT_SQL")" || { echo "Could not read the storage layout from PostgreSQL." >&2; return 1; }
    blockers="$(rollback_blockers "$rev" "$applied" "${db_layout:-0}")"
  fi
  [ -n "$blockers" ] || return 0
  echo "$tag cannot safely run on this database:" >&2
  while IFS= read -r line; do echo "  - $line" >&2; done <<< "$blockers"
  if [ "${ROLLBACK_FORCE:-0}" = 1 ]; then
    echo "ROLLBACK_FORCE=1: rolling back anyway." >&2
    return 0
  fi
  echo "Restore the backup taken before the newer release first (docs/runbook.md \"DB 복구\"), then run this again with ROLLBACK_FORCE=1." >&2
  return 1
}
