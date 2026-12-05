#!/usr/bin/env bash
# Deploys a release published to GHCR (.github/workflows/images.yml) to k3s
# (docs/deploy-k3s.md): .env becomes the relayfiles-env Secret, the Nginx templates and error
# pages become ConfigMaps, then PostgreSQL and Redis → a database backup (k3s/backup.sh, into
# DATA_DIR/backups here) → migrations (a Job with the new tools
# image) → app, worker and Nginx, all on the node labelled relayfiles/storage=true, and the media
# workers on the nodes labelled relayfiles/media=true when K3S_MEDIA_REPLICAS is 1 or more (they
# mount STORAGE_ROOT from the storage node over NFS). Run from a repository checkout (npm ci done)
# with kubectl access to the cluster:
#   deploy/scripts/k3s/deploy.sh [sha-<12 hex> | vX.Y.Z]   (default: this checkout's commit)
# When a rollout does not finish within K3S_ROLLOUT_TIMEOUT (default 10m) or /api/health does not
# say "ok" afterwards, the deployments this run changed are rolled back (kubectl rollout undo) and
# the script fails. Rollback by hand:
#   deploy/scripts/k3s/deploy.sh --rollback <earlier tag>
# checks that the release runs on the current database (no contract migration it does not know, no
# storage volume on a newer layout; ROLLBACK_FORCE=1 goes ahead anyway) and skips the backup and
# the migration Job: an older tools image has nothing to migrate.
set -euo pipefail
# shellcheck source=../lib.sh
source "$(dirname "$0")/../lib.sh"
with_lock deploy

command -v kubectl > /dev/null || { echo "kubectl not found (on a k3s server: export KUBECONFIG=/etc/rancher/k3s/k3s.yaml)." >&2; exit 1; }
ROLLBACK=false
if [ "${1:-}" = --rollback ]; then
  ROLLBACK=true
  shift
  [ -n "${1:-}" ] || { echo "Usage: deploy/scripts/k3s/deploy.sh --rollback <sha-… | vX.Y.Z>" >&2; exit 2; }
fi
TAG="${1:-sha-$(git -C "$ROOT" rev-parse --short=12 HEAD)}"
REPO="$(env_value K3S_IMAGE_REPO)"
[ -n "$REPO" ] || { echo "Set K3S_IMAGE_REPO in .env (e.g. ghcr.io/<owner>/relayfiles)." >&2; exit 1; }
NS="$(env_value K3S_NAMESPACE relayfiles)"
TIMEOUT="${K3S_TIMEOUT:-30m}"
ROLLOUT_TIMEOUT="${K3S_ROLLOUT_TIMEOUT:-10m}"
HEALTH_TRIES="${HEALTH_TRIES:-30}"
# preStop wait of the app and Nginx pods: long enough for the endpoint to leave the Service first.
export K3S_PRESTOP_SEC="${K3S_PRESTOP_SEC:-5}"

NODES="$(kubectl get nodes -l relayfiles/storage=true -o name | wc -l)"
[ "$NODES" = 1 ] || { echo "Label the node with the storage SSD, and only it: kubectl label node <node> relayfiles/storage=true (labelled now: $NODES)." >&2; exit 1; }

# image@sha256:… for a tag, so the cluster runs exactly the image that was checked (a tag can be
# moved). Uses whichever of docker buildx, crane or skopeo is installed; without one, the tag.
pinned() {
  local digest=""
  if docker buildx version > /dev/null 2>&1; then
    digest="$(docker buildx imagetools inspect "$1" --format '{{json .Manifest.Digest}}' 2> /dev/null | tr -d '"')"
  elif command -v crane > /dev/null; then
    digest="$(crane digest "$1" 2> /dev/null)"
  elif command -v skopeo > /dev/null; then
    digest="$(skopeo inspect --format '{{.Digest}}' "docker://$1" 2> /dev/null)"
  fi
  if [[ "$digest" != sha256:* ]]; then
    echo "Warning: could not resolve $1 to a digest (install docker buildx, crane or skopeo); deploying the tag." >&2
    echo "$1"
    return
  fi
  # Signed build provenance from images.yml, checked when the GitHub CLI is installed.
  if command -v gh > /dev/null; then
    gh attestation verify "oci://${1%:*}@$digest" --owner "$(cut -d/ -f2 <<< "$REPO")" > /dev/null \
      || { echo "The build provenance of $1 ($digest) does not verify; not deploying it." >&2; exit 1; }
  fi
  echo "${1%:*}@$digest"
}

# Values the templates need, with the defaults of src/config/env.ts; images as compose pins them.
# One assignment each: set -e only sees the status of the last substitution on a line.
APP_IMAGE="$(pinned "$REPO-app:$TAG")"
TOOLS_IMAGE="$(pinned "$REPO-tools:$TAG")"
export K3S_NAMESPACE="$NS" APP_IMAGE TOOLS_IMAGE
export RELEASE_ID="${TAG//[^a-zA-Z0-9]/-}"
RELEASE_ID="${RELEASE_ID,,}"
POSTGRES_IMAGE="$(compose_image postgres)" REDIS_IMAGE="$(compose_image redis)" NGINX_IMAGE="$(compose_image nginx)"
export POSTGRES_IMAGE REDIS_IMAGE NGINX_IMAGE
NGINX_RESOLVER="$(kubectl -n kube-system get service kube-dns -o jsonpath='{.spec.clusterIP}')"
export NGINX_RESOLVER
# KEY:default (defaults as in src/config/env.ts; scripts/deploy-defaults.test.ts checks them).
for pair in K3S_APP_REPLICAS:1 APP_PORT:3000 STORAGE_UID:10001 STORAGE_GID:10001 DATA_DIR:/srv/relayfiles LOG_DIR:/var/log/relayfiles \
  APP_MEMORY_MAX:2G APP_CPUS:3 WORKER_MEMORY_MAX:2G WORKER_CPUS:2 NGINX_LISTEN_PORT:80 SERVER_NAME:localhost STORAGE_ACCEL_PREFIX:/_protected/ \
  NGINX_MAX_BODY_MB:100 NGINX_REQUEST_BODY_MB:2 NGINX_CONN_PER_ADDRESS:100 NGINX_MEMORY_MAX:256M NGINX_AUTH_RATE_PER_MIN:20 NGINX_AUTH_BURST:20 NGINX_UPLOAD_RATE_PER_MIN:60 NGINX_UPLOAD_BURST:30 NGINX_TUS_RATE_PER_MIN:600 NGINX_TUS_BURST:120 REDIS_MAXMEMORY_MB:256 \
  NGINX_API_RATE_PER_MIN:120 NGINX_API_BURST:60 NGINX_DAV_RATE_PER_MIN:600 NGINX_DAV_BURST:300 APP_STOP_GRACE_SEC:30 WORKER_STOP_GRACE_SEC:90 DAV_PORT:3002 STORAGE_ROOT: \
  K3S_APP_CPU_REQUEST:0.5 K3S_APP_MEMORY_REQUEST:512M K3S_WORKER_CPU_REQUEST:0.25 K3S_WORKER_MEMORY_REQUEST:512M K3S_POSTGRES_MEMORY_REQUEST:2G \
  POSTGRES_SHARED_BUFFERS:1GB POSTGRES_EFFECTIVE_CACHE_SIZE:4GB POSTGRES_WORK_MEM:16MB POSTGRES_MAINTENANCE_WORK_MEM:256MB POSTGRES_SHM_SIZE:256M POSTGRES_STOP_GRACE_SEC:60; do
  export "${pair%%:*}=$(env_value "${pair%%:*}" "${pair#*:}")"
done
[[ "$STORAGE_ROOT" == /* ]] || { echo "STORAGE_ROOT must be an absolute path on the storage node." >&2; exit 1; }

# Media workers on other nodes (deploy/k3s/media.yaml.template, docs/deploy-k3s.md "미디어 워커 분리").
MEDIA_REPLICAS="$(env_value K3S_MEDIA_REPLICAS 0)"
[[ "$MEDIA_REPLICAS" =~ ^[0-9]+$ ]] || { echo "K3S_MEDIA_REPLICAS must be a whole number (0 = no media workers)." >&2; exit 1; }
STORAGE_NODE_MEDIA="$(env_value K3S_STORAGE_NODE_MEDIA true)"
case "${STORAGE_NODE_MEDIA,,}" in
  false | 0 | no | off | n | disabled) STORAGE_NODE_MEDIA=false ;;
  *) STORAGE_NODE_MEDIA=true ;;
esac
MEDIA_KEYS=()
if [ "$MEDIA_REPLICAS" -gt 0 ]; then
  for pair in K3S_MEDIA_CONCURRENCY:1 K3S_MEDIA_MEMORY_MAX:1G K3S_MEDIA_CPUS:2 K3S_MEDIA_NFS_SERVER: K3S_MEDIA_NFS_PATH:"$STORAGE_ROOT"; do
    export "${pair%%:*}=$(env_value "${pair%%:*}" "${pair#*:}")"
  done
  export K3S_MEDIA_REPLICAS="$MEDIA_REPLICAS"
  # One core reserved, or the whole limit when it is smaller: a request above the limit is refused.
  K3S_MEDIA_CPU_REQUEST="$(awk -v cpus="$K3S_MEDIA_CPUS" 'BEGIN { print (cpus < 1 ? cpus : 1) }')"
  export K3S_MEDIA_CPU_REQUEST
  MEDIA_KEYS=(K3S_MEDIA_REPLICAS K3S_MEDIA_CONCURRENCY K3S_MEDIA_MEMORY_MAX K3S_MEDIA_CPUS K3S_MEDIA_CPU_REQUEST K3S_MEDIA_NFS_SERVER K3S_MEDIA_NFS_PATH)
  [ -n "$K3S_MEDIA_NFS_SERVER" ] || { echo "Set K3S_MEDIA_NFS_SERVER in .env: the storage node's LAN address that exports STORAGE_ROOT over NFS." >&2; exit 1; }
  [[ "$K3S_MEDIA_NFS_PATH" == /* ]] || { echo "K3S_MEDIA_NFS_PATH must be an absolute path (the NFS export; empty = STORAGE_ROOT)." >&2; exit 1; }
  MEDIA_NODES="$(kubectl get nodes -l relayfiles/media=true -o name | wc -l)"
  [ "$MEDIA_NODES" -gt 0 ] || { echo "Label the nodes for the media workers: kubectl label node <node> relayfiles/media=true (labelled now: 0)." >&2; exit 1; }
elif [ "$STORAGE_NODE_MEDIA" = false ]; then
  echo "K3S_STORAGE_NODE_MEDIA=false needs K3S_MEDIA_REPLICAS of 1 or more: nothing would make thumbnails." >&2
  exit 1
fi
# The worker on the storage node: always the cleanup, host samples and notifications.
K3S_STORAGE_WORKER_ROLES="maintenance,notify"
[ "$STORAGE_NODE_MEDIA" = false ] || K3S_STORAGE_WORKER_ROLES="media,$K3S_STORAGE_WORKER_ROLES"
export K3S_STORAGE_WORKER_ROLES
# Kubernetes counts the grace period from the start of preStop.
export APP_TERMINATION_GRACE_SEC="$((APP_STOP_GRACE_SEC + K3S_PRESTOP_SEC))"
KEYS=(K3S_NAMESPACE APP_IMAGE TOOLS_IMAGE RELEASE_ID POSTGRES_IMAGE REDIS_IMAGE NGINX_IMAGE NGINX_RESOLVER K3S_APP_REPLICAS APP_PORT STORAGE_UID STORAGE_GID DATA_DIR LOG_DIR
  APP_MEMORY_MAX APP_CPUS WORKER_MEMORY_MAX WORKER_CPUS NGINX_LISTEN_PORT SERVER_NAME STORAGE_ACCEL_PREFIX NGINX_MAX_BODY_MB NGINX_REQUEST_BODY_MB NGINX_CONN_PER_ADDRESS NGINX_MEMORY_MAX NGINX_AUTH_RATE_PER_MIN NGINX_AUTH_BURST
  NGINX_UPLOAD_RATE_PER_MIN NGINX_UPLOAD_BURST NGINX_TUS_RATE_PER_MIN NGINX_TUS_BURST NGINX_API_RATE_PER_MIN NGINX_API_BURST NGINX_DAV_RATE_PER_MIN NGINX_DAV_BURST WORKER_STOP_GRACE_SEC APP_TERMINATION_GRACE_SEC K3S_PRESTOP_SEC STORAGE_ROOT REDIS_MAXMEMORY_MB DAV_PORT K3S_STORAGE_WORKER_ROLES
  K3S_APP_CPU_REQUEST K3S_APP_MEMORY_REQUEST K3S_WORKER_CPU_REQUEST K3S_WORKER_MEMORY_REQUEST K3S_POSTGRES_MEMORY_REQUEST
  POSTGRES_SHARED_BUFFERS POSTGRES_EFFECTIVE_CACHE_SIZE POSTGRES_WORK_MEM POSTGRES_MAINTENANCE_WORK_MEM POSTGRES_SHM_SIZE POSTGRES_STOP_GRACE_SEC)
# render TEMPLATE [KEY ...] → the template with KEYS and the extra keys filled in.
render() {
  local template="$1"
  shift
  node "$ROOT/scripts/render-template.mjs" "$ROOT/deploy/k3s/$template.yaml.template" "${KEYS[@]}" "$@"
}
apply() { kubectl apply -f - > /dev/null; }

# db_query QUERY → psql -tA output from the cluster's PostgreSQL.
# shellcheck disable=SC2329 # called by rollback_check, by name
db_query() {
  # shellcheck disable=SC2016 # expanded by the pod's shell, from its own environment
  kubectl -n "$NS" exec statefulset/relayfiles-postgres -- sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tA -c "$1"' sh "$1"
}
if [ "$ROLLBACK" = true ]; then
  log "Checking that $TAG runs on the current schema and storage layout"
  rollback_check "$TAG" db_query
fi

log "Release $TAG to namespace $NS"
kubectl create namespace "$NS" --dry-run=client -o yaml | apply
# The Secret holds what the app reads, not the host-only keys (scripts/lib/host-only-env.mjs):
# backup and tunnel credentials stay on the host that runs those scripts.
APP_ENV_FILE="$(mktemp)"
trap 'rm -f "$APP_ENV_FILE"' EXIT
grep -vE '^(RESTIC_REPOSITORY|RESTIC_PASSWORD|OFFSITE_ACCESS_KEY_ID|OFFSITE_SECRET_ACCESS_KEY|CLOUDFLARE_TUNNEL_TOKEN)=' "$ENV_FILE" > "$APP_ENV_FILE" || true
# Nginx reads PROXY_SHARED_SECRET from the Secret; an .env without the line still defines it (empty).
grep -q '^PROXY_SHARED_SECRET=' "$APP_ENV_FILE" || echo 'PROXY_SHARED_SECRET=' >> "$APP_ENV_FILE"
kubectl -n "$NS" create secret generic relayfiles-env --from-env-file="$APP_ENV_FILE" --dry-run=client -o yaml | apply
for map in relayfiles-nginx-templates:deploy/nginx/templates relayfiles-error-pages:deploy/error-pages relayfiles-nginx-volumes:deploy/nginx/volumes; do
  kubectl -n "$NS" create configmap "${map%%:*}" --from-file="$ROOT/${map#*:}" --dry-run=client -o yaml | apply
done

log "PostgreSQL and Redis"
render data | apply
for name in statefulset/relayfiles-postgres statefulset/relayfiles-redis; do kubectl -n "$NS" rollout status "$name" --timeout="$TIMEOUT"; done

# db_initialized → false only when PostgreSQL answers that no migration ever ran (a new, empty
# database); a database copied from another deployment, or an answer that could not be read,
# counts as data to back up.
db_initialized() {
  local answer
  # shellcheck disable=SC2016 # expanded by the pod's shell, from its own environment
  answer="$(kubectl -n "$NS" exec statefulset/relayfiles-postgres -- sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "SELECT EXISTS (SELECT 1 FROM pg_tables WHERE tablename = \$\$_prisma_migrations\$\$)"' 2> /dev/null || true)"
  [ "$answer" != f ]
}

# A dump of the database before the new release migrates it, like the Compose
# releases take (also on a first k3s deploy onto a database moved from Compose). Only a new,
# empty database is not backed up. K3S_SKIP_BACKUP=1 skips it (e.g. a backup was just taken).
if [ "$ROLLBACK" = true ]; then
  log "Rollback: no backup and no migrations (the schema stays as the newer release left it)"
elif [ "${K3S_SKIP_BACKUP:-0}" != 1 ] && db_initialized; then
  log "Backup"
  "$ROOT/deploy/scripts/k3s/backup.sh" || { echo "No backup, so no migration: fix it (or run with K3S_SKIP_BACKUP=1); the running release is unchanged." >&2; exit 1; }
fi

if [ "$ROLLBACK" = false ]; then
  log "Migrations (schema, data, storage layout) with $TOOLS_IMAGE"
  JOB="job/relayfiles-migrate-$RELEASE_ID"
  kubectl -n "$NS" delete "$JOB" --ignore-not-found > /dev/null
  render migrate-job | apply
  if ! kubectl -n "$NS" wait --for=condition=complete "$JOB" --timeout="$TIMEOUT"; then
    kubectl -n "$NS" logs "$JOB" >&2 || true
    echo "Migrations failed; the running release is unchanged." >&2
    exit 1
  fi
fi

# revision DEPLOYMENT → its current rollout revision (empty when it does not exist yet).
revision() { kubectl -n "$NS" get deployment "$1" -o jsonpath='{.metadata.annotations.deployment\.kubernetes\.io/revision}' 2> /dev/null || true; }
DEPLOYMENTS=(relayfiles-app relayfiles-worker relayfiles-nginx)
[ "$MEDIA_REPLICAS" = 0 ] || DEPLOYMENTS+=(relayfiles-media)
declare -A BEFORE
for name in "${DEPLOYMENTS[@]}"; do BEFORE[$name]="$(revision "$name")"; done

# roll_back REASON → undoes every deployment this run moved to a new revision, waits for it, and fails.
# The Secret and ConfigMaps keep this run's values; the database keeps the migrated schema.
roll_back() {
  echo "$1" >&2
  local name before undone=0
  for name in "${DEPLOYMENTS[@]}"; do
    before="${BEFORE[$name]}"
    if [ -n "$before" ] && [ "$(revision "$name")" != "$before" ]; then
      log "Rolling $name back to revision $before"
      kubectl -n "$NS" rollout undo "deployment/$name" --to-revision="$before" || true
      kubectl -n "$NS" rollout status "deployment/$name" --timeout="$ROLLOUT_TIMEOUT" || true
      undone=$((undone + 1))
    fi
  done
  if [ "$undone" -gt 0 ]; then
    echo "Release $TAG was rolled back ($undone deployment(s)); the Secret, ConfigMaps and migrated schema stay." >&2
  else
    echo "Nothing to roll back to (first deploy, or no deployment changed)." >&2
  fi
  echo "Logs: kubectl -n $NS logs deployment/relayfiles-app; probe failures: kubectl -n $NS describe pod -l app.kubernetes.io/name=relayfiles-app" >&2
  [ "$MEDIA_REPLICAS" = 0 ] || echo "Media workers stuck in ContainerCreating: the NFS mount failed, see kubectl -n $NS describe pod -l app.kubernetes.io/name=relayfiles-media" >&2
  exit 1
}

log "App, worker and Nginx"
render relayfiles | apply
if [ "$MEDIA_REPLICAS" -gt 0 ]; then
  log "Media workers ($MEDIA_REPLICAS) on the nodes labelled relayfiles/media=true"
  render media "${MEDIA_KEYS[@]}" | apply
else
  # Turned off (K3S_MEDIA_REPLICAS=0): the storage node's worker runs the media jobs again.
  kubectl -n "$NS" delete deployment relayfiles-media --ignore-not-found > /dev/null
fi
for name in "${DEPLOYMENTS[@]}"; do
  kubectl -n "$NS" rollout status "deployment/$name" --timeout="$ROLLOUT_TIMEOUT" || roll_back "deployment/$name did not finish rolling out within $ROLLOUT_TIMEOUT."
done

# Readiness only needs an answer; a release is live once /api/health says "ok".
log "Health check"
HEALTH=""
for _ in $(seq 1 "$HEALTH_TRIES"); do
  HEALTH="$(kubectl -n "$NS" exec deployment/relayfiles-app -- node -e "fetch('http://127.0.0.1:$APP_PORT/api/health').then((r) => r.text()).then(console.log)" 2> /dev/null || true)"
  if status_ok "$HEALTH"; then
    log "Release $TAG is live."
    exit 0
  fi
  sleep 2
done
roll_back "Health check failed: ${HEALTH:-no answer}"
