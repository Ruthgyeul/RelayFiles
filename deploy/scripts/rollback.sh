#!/usr/bin/env bash
# Puts app and worker (and WebDAV when its container exists) back on an earlier release's images (Docker Compose deployment) and lifts
# maintenance mode once /api/health says "ok":
#   deploy/scripts/rollback.sh          the newest release in DATA_DIR/releases.log that is not running now
#   deploy/scripts/rollback.sh <tag>    a tag from releases.log (autoclean keeps the newest IMAGE_KEEP)
# After a failed release.sh (maintenance stays on) the default is the release that was live before it.
# Only the images change; the schema stays as it is (expand → contract, docs/runbook.md "롤백").
# First it checks that the release can run on the database as it is now: no contract migration it
# does not know about, no storage volume on a newer layout. ROLLBACK_FORCE=1 rolls back anyway (after
# restoring the backup taken before the newer release).
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"
with_lock deploy

FLAG="$ROOT/deploy/maintenance/on"
PORT="$(env_value NGINX_LISTEN_PORT 80)"
RELEASES="$(env_value DATA_DIR /srv/relayfiles)/releases.log"

# The tag the app container runs now (empty when it is not running).
APP_CONTAINER="$("${COMPOSE[@]}" ps -q app 2> /dev/null || true)"
CURRENT=""
if [ -n "$APP_CONTAINER" ]; then
  CURRENT="$(docker inspect --format '{{.Config.Image}}' "$APP_CONTAINER")"
  CURRENT="${CURRENT##*:}"
fi

TARGET="${1:-}"
if [ -z "$TARGET" ] && [ -f "$RELEASES" ]; then
  TARGET="$(awk '{ print $2 }' "$RELEASES" | tac | awk -v current="$CURRENT" '$0 != current { print; exit }')"
fi
[ -n "$TARGET" ] || { echo "No release to roll back to; pass a tag (tail $RELEASES, docker image ls relayfiles-app)." >&2; exit 1; }

SERVICES=(app worker)
PROFILES=()
if dav_container; then
  SERVICES+=(dav)
  PROFILES=(--profile dav)
fi
mapfile -t IMAGES < <(RELEASE_TAG="$TARGET" "${COMPOSE[@]}" "${PROFILES[@]}" config --images "${SERVICES[@]}" | sort -u)
for image in "${IMAGES[@]}"; do
  docker image inspect "$image" > /dev/null 2>&1 || { echo "Image $image is gone (autoclean keeps IMAGE_KEEP releases); pick another tag." >&2; exit 1; }
done

# db_query QUERY → psql -tA output from the compose PostgreSQL.
db_query() {
  # shellcheck disable=SC2016 # expanded by the container's shell, from its own environment
  "${COMPOSE[@]}" exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tA -c "$1"' sh "$1"
}
log "Checking that $TARGET runs on the current schema and storage layout"
rollback_check "$TARGET" db_query

log "Rolling ${SERVICES[*]} back: ${CURRENT:-not running} → $TARGET"
RELEASE_TAG="$TARGET" "${COMPOSE[@]}" "${PROFILES[@]}" up -d --no-build "${SERVICES[@]}"

log "Health check"
if ! wait_healthy "http://127.0.0.1:$PORT/api/health"; then
  echo "$TARGET did not become healthy either; maintenance mode is left as it is." >&2
  echo "Logs: ${COMPOSE[*]} logs --tail 200 ${SERVICES[*]}" >&2
  exit 1
fi
rm -f "$FLAG"
# One-off commands without RELEASE_TAG use :latest, which now names the running release again.
for image in "${IMAGES[@]}"; do docker tag "$image" "${image%:*}:latest"; done
log "$TARGET is live (maintenance mode off)."
