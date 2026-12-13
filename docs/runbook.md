# 운영 절차 (runbook)

배포 방법은 [deploy-ubuntu.md](deploy-ubuntu.md)(Docker Compose) 또는 [deploy-k3s.md](deploy-k3s.md)(k3s). 아래 명령은 저장소 루트에서 실행하며 Docker 기준이다.

```bash
C="docker compose --env-file .env -f deploy/docker-compose.yml"
# SSD를 더 붙였다면(아래 "볼륨 추가·교체") 오버레이도 함께 쓴다. deploy/scripts/*.sh는 자동으로 붙인다
[ -f deploy/docker-compose.volumes.yml ] && C="$C -f deploy/docker-compose.volumes.yml"
```

## 재해 복구 (한 장 요약)

무엇이 망가졌는지에 따라 아래 절로 간다. 각 절이 자세한 명령을 갖고 있다.

**미리 서버 밖에 둘 것**(없으면 아래 절차 대부분이 불가능하다): `.env` 사본, `/etc/relayfiles/ssd.key`(TPM2 자동 해제로 지웠으면 SSD 패스프레이즈와 복구 키), `RESTIC_PASSWORD`(오프사이트 백업을 쓰면), 지금 운영 중인 릴리스 태그(`docker inspect --format '{{.Config.Image}}' $($C ps -q app)`의 `:` 뒤. 롤백한 뒤에는 `releases.log`의 마지막 줄과 다르다). `ssd.key`(또는 패스프레이즈와 복구 키)를 잃으면 SSD의 파일은 되살릴 수 없고 백업에서만 복원된다.

| 상황 | 먼저 확인 | 절차 | 잃는 것 |
|---|---|---|---|
| 새 릴리스 뒤 오류 | `$C ps`, `$C logs --tail 100 app worker`, `/api/health` | ["롤백"](#롤백) | 없음 |
| 앱·워커가 계속 재시작 | 위와 같음, Status 페이지 | 원인을 고치거나 ["롤백"](#롤백). 워커만이면 ["워커 감시"](#워커-감시) | 없음 |
| SSD가 안 보임(Storage offline) | `lsblk`, `sudo cryptsetup status relayfilesDB` | ["SSD가 빠졌을 때"](#ssd가-빠졌을-때) | 없음 |
| DB 손상·실수로 지운 데이터 | 최근 덤프(`ls -t /srv/relayfiles/backups \| head`) | ["DB 복구"](#db-복구) → ["DB와 디스크 대조"](#db와-디스크-대조-storagefsck) | 마지막 덤프 뒤의 목록 변경 |
| 파일 손상(DAMAGED, "Integrity check" failing) | `smartctl -a`, `dmesg`의 I/O 오류 | ["손상된 파일"](#손상된-파일) | 좋은 사본이 백업에 없는 파일 |
| SSD 고장 | 백업 디스크 또는 오프사이트 스냅숏이 있는지. `DATA_DIR`(DB·덤프)도 그 디스크에 있었는지(deploy-ubuntu.md 방법 A) | 새 SSD를 ["SSD 추가"](#ssd-추가)처럼 준비 → 백업 디스크에서 `rsync -aHAX` 또는 ["오프사이트 백업"](#오프사이트-백업)의 복원 → `DATA_DIR`도 잃었으면 ["DB 복구"](#db-복구)(덤프는 오프사이트나 백업 디스크의 것) → `storage:fsck` → `npm run media:backfill` | 마지막 파일 백업 뒤의 파일(DB도 잃었으면 마지막 덤프 뒤의 목록 변경) |
| 서버 고장(SSD는 멀쩡) | — | ["서버 이전"](#서버-이전-n95--새-서버) (SSD와 `ssd.key`를 옮긴다. TPM2 해제면 복구 키로 연다) | 마지막 덤프 뒤의 목록 변경(옛 서버 DB를 못 꺼내면) |
| 서버·SSD 모두 잃음(화재·도난) | 오프사이트 저장소에 접근되는지(`restic snapshots`) | 새 서버를 [deploy-ubuntu.md](deploy-ubuntu.md)로 준비(`.env` 사본 사용) → ["오프사이트 백업"](#오프사이트-백업)의 복원 → ["DB 복구"](#db-복구) → `storage:fsck` → `media:backfill` | 마지막 오프사이트 백업 뒤의 모든 변경 |
| 침입이 의심됨 | 감사 로그(["감사 로그 보기"](#감사-로그-보기)), 낯선 API 토큰 | 서버를 네트워크에서 떼고, 깨끗한 서버에 침입 전 스냅숏으로 복원 → ["비밀값 교체"](#비밀값-교체) 전부 → 계정 토큰 재발급 | 침입 전 스냅숏 뒤의 변경 |

복원한 뒤에는 항상 `/api/health`, `npm run volume:list`, 파일 하나 내려받아 해시 비교, 공유 링크 하나 열기로 확인한다.

## 상태 확인

```bash
$C ps                                  # 서비스 상태 (app은 healthy여야 한다)
curl -fsS http://127.0.0.1:${NGINX_LISTEN_PORT:-80}/api/health
$C logs -f --tail 100 app worker nginx
sudo tail -f /var/log/relayfiles/app-error.log      # 워커: worker-error.log, npm 스크립트: tools-error.log
```

앱 로그(`LOG_DIR`)와 Nginx 접근 로그에는 토큰, 비밀번호, 클라이언트 IP가 남지 않는다. Nginx 에러 로그(`client: …`)에는 주소가 남으므로 공유하지 않는다. 문제를 찾을 때는 에러 화면의 요청 ID로 `combined.log`를 검색한다.

로그 파일은 크기로 순환한다. `LOG_DIR`의 프로세스별 `<app|worker|tools|dav>-error.log`·`-combined.log`(`LOG_SERVICE`)는 각각 20MB × 5개(`src/config/policy.ts`의 `LOGS`), 컨테이너 로그는 `DOCKER_LOG_MAX_SIZE` × `DOCKER_LOG_MAX_FILE`(기본 10MB × 5)까지만 남는다.

### 좀비 프로세스 점검

app·tools 이미지는 tini를 PID 1로 실행한다(Dockerfile `ENTRYPOINT`). tini는 고아가 된 자식 프로세스(ffmpeg, 헬스체크)를 회수한다. 이미지를 다시 빌드한 뒤 확인한다.

```bash
docker top relayfiles-app-1 | head -3          # 첫 프로세스가 /usr/bin/tini
docker top relayfiles-worker-1 | head -3
ps -eo stat | grep -c '^Z'                     # 10분 뒤에도 0
```

## 점검 모드

```bash
touch deploy/maintenance/on    # 모든 요청에 503 "Under maintenance" 정적 페이지
rm deploy/maintenance/on       # 해제
```

`release.sh`는 마이그레이션 동안 자동으로 켜고, 새 버전의 `/api/health`가 `ok`일 때만 끈다. 마이그레이션이나 헬스 체크가 실패하면 점검 모드를 켠 채로 끝나고 다음에 할 일을 출력한다(고쳐서 다시 `release.sh`, 또는 아래 "롤백"). `rollback.sh`는 되돌린 버전이 `ok`가 되면 끈다. Server 페이지의 공지(Maintenance)는 앱이 켜져 있을 때 미리 알리는 용도다.

## 백업

| 대상 | 방법 | 주기 |
|---|---|---|
| PostgreSQL | `deploy/scripts/backup.sh` → `DATA_DIR/backups/relayfiles-*.dump` (최근 `BACKUP_KEEP`=14개) | 매일 (cron) + 릴리스마다 |
| 파일 (SSD) | `rsync -aHAX --delete /mnt/relayfilesDB/ <백업 디스크>/relayfilesDB/` | 매일 또는 매주 |
| DB 덤프 + 원본 파일 (서버 밖) | `deploy/scripts/offsite-backup.sh` → restic 저장소(R2·B2, 암호화·중복 제거, 아래 "오프사이트 백업") | 매일 (cron, DB 백업 뒤) |
| `.env`, `/etc/relayfiles/ssd.key` | 서버 밖 안전한 곳 (비밀번호 관리자 등) | 바뀔 때마다 |
| Redis | 백업하지 않는다 (캐시, 세션, 큐. 다시 만들어진다) | — |

매일 새벽 DB 백업 (배포 사용자의 crontab -e, `<checkout>`은 저장소를 받은 경로). 로그는 배포 사용자가 쓸 수 있는 `DATA_DIR/logs`(기본 `/srv/relayfiles/logs`, `setup-docker.sh`가 만든다)에 남긴다. `/var/log/relayfiles`는 컨테이너 계정(uid 10001) 소유라 배포 사용자가 쓸 수 없고, 그 경로로 리다이렉트하면 셸이 파일을 열지 못해 백업 명령 자체가 실행되지 않는다. 이전 설치에 폴더가 없으면 한 번 만든다: `install -d -m 0700 /srv/relayfiles/logs`.

```cron
15 3 * * * cd <checkout> && deploy/scripts/backup.sh >> /srv/relayfiles/logs/backup.log 2>&1
```

배포 스크립트는 같은 일을 두 번 동시에 하지 않는다. `release.sh`·`rollback.sh`·`k3s/deploy.sh`는 `deploy`, `backup.sh`·`k3s/backup.sh`는 `backup`, `offsite-backup.sh`는 `offsite` 잠금(`DATA_DIR/locks/<이름>.lock`, flock)을 잡고, 이미 잡혀 있으면 "Another … is running"을 출력하고 1로 끝난다. 릴리스가 매일 백업 시각(03:15)과 겹치면 릴리스의 백업 단계가 이렇게 멈추니 끝난 뒤 다시 실행한다.

백업 디스크로 파일을 복사할 때 앱을 멈출 필요는 없다(파일은 원본 그대로 저장되고 업로드는 임시 폴더에서 완성된 뒤 옮겨진다). 단, DB 백업과 시점을 맞추려면 DB 백업 직후에 실행한다.

## 오프사이트 백업

같은 서버나 같은 집의 백업 디스크는 화재·도난·랜섬웨어에 함께 잃는다. `offsite-backup.sh`가 [restic](https://restic.net)으로 DB 덤프(`DATA_DIR/backups`)와 원본 파일(`STORAGE_ROOT/users`, 추가 볼륨은 `OFFSITE_EXTRA_PATHS`)을 서버 밖 저장소에 보낸다. 호스트에서 실행하는 스크립트다(호스트의 `restic`을 쓴다).

- restic이 보내기 전에 암호화하므로(`RESTIC_PASSWORD`) 저장소 운영자도 내용을 볼 수 없다. 같은 내용은 한 번만 저장되고(중복 제거) 매일 바뀐 부분만 올라간다.
- 썸네일·미리보기·휴지통·업로드 조각(`system/`)은 보내지 않는다. 복원한 뒤 `npm run media:backfill`로 다시 만든다.
- 보관: 실행마다 `restic forget --prune`이 날마다 `OFFSITE_KEEP_DAILY`(7)·주마다 `OFFSITE_KEEP_WEEKLY`(4)·달마다 `OFFSITE_KEEP_MONTHLY`(6)개 스냅숏만 남긴다.
- **키는 호스트에만 있다**: `RESTIC_*`·`OFFSITE_*`(와 `CLOUDFLARE_TUNNEL_TOKEN`)는 호스트의 스크립트만 쓴다. 앱과 워커는 `.env`를 읽은 직후 이 값을 지우고(`scripts/lib/host-only-env.mjs`), Docker는 컨테이너에 빈 값을 넘기며, k3s Secret에는 아예 넣지 않는다. 앱이 뚫려도 그 키로 백업을 지울 수 없게 하려는 것이다.
- **지울 수 없는 저장소를 권장한다**: 그래도 서버가 통째로 넘어가면 같은 키로 `restic forget --prune`을 돌려 백업을 지울 수 있다. 버킷에 Object Lock(보관 기간 잠금, R2·B2 지원)을 켜거나, 서버에는 쓰기만 되는(append-only) 키를 두고 `forget --prune`은 서버 밖에서 따로 돌리는 것이 랜섬웨어에 대한 마지막 방어선이다.
- 주간 [백업 검증](#백업-검증)이 저장소 데이터의 `OFFSITE_CHECK_PERCENT`(5%)를 내려받아 확인한다(`restic check --read-data-subset`). 실패하면 Backup check 행이 failing이 된다.

설정:

1. `sudo apt install restic`
2. 저장소를 만든다. Cloudflare R2: 버킷을 만들고, 그 버킷에만 Object Read & Write 권한이 있는 API 토큰을 발급한다(Backblaze B2도 S3 API로 같다).
3. `.env`에 넣는다. `RESTIC_PASSWORD`는 `npm run env:secrets`가 만든 값을 쓰고 **서버 밖(비밀번호 관리자)에도 보관**한다. 잃으면 백업을 열 수 없다.

   ```dotenv
   RESTIC_REPOSITORY=s3:https://<계정 id>.r2.cloudflarestorage.com/<버킷>/relayfiles
   RESTIC_PASSWORD=…
   OFFSITE_ACCESS_KEY_ID=…
   OFFSITE_SECRET_ACCESS_KEY=…
   ```

4. 처음 한 번 직접 실행한다(저장소가 없으면 만든다): `sudo deploy/scripts/offsite-backup.sh`
5. root crontab(`sudo crontab -e`)에 DB 백업(03:15) 뒤로 건다. 모든 계정의 파일을 읽어야 하므로 root로 실행한다.

   ```cron
   45 3 * * * cd <checkout> && deploy/scripts/offsite-backup.sh >> /srv/relayfiles/logs/offsite-backup.log 2>&1
   ```

복원(새 서버나 디스크 교체 뒤): `.env`의 restic 값 네 개를 셸에 내보낸 뒤(`export RESTIC_REPOSITORY=… RESTIC_PASSWORD=… AWS_ACCESS_KEY_ID=… AWS_SECRET_ACCESS_KEY=…`)

```bash
restic snapshots --host relayfiles                                   # 스냅숏 목록
restic restore latest --host relayfiles --target /tmp/rf-restore       # 원래 절대경로 아래로 풀린다
sudo rsync -aHAX /tmp/rf-restore/<STORAGE_ROOT>/users/ <STORAGE_ROOT>/users/
```

그다음 덤프를 ["DB 복구"](#db-복구)로 되살리고, `storage:fsck`로 대조한 뒤 `npm run media:backfill`로 썸네일을 다시 만든다.

## 백업 검증

백업은 복원해 봐야 쓸 수 있는지 안다. 매주 `verify-backup.sh`가 최신 덤프를 운영 DB와 분리된 곳에 복원하고(`npm run backup:verify`) 다음을 확인한다.

| 검사 | 실패 조건 (`src/config/policy.ts`의 `BACKUP`) |
|---|---|
| 덤프 시각 | `verifyMaxDumpAgeHours`(26시간)보다 오래됨 |
| 스키마 | 복원본의 마지막 마이그레이션(`_prisma_migrations`)이 코드의 최신 마이그레이션과 다름 |
| 행 수 | 계정·항목·공개 링크가 운영에 있는데 복원본에 0개, 또는 운영보다 `verifyMaxDriftPct`(20%) 넘게 적음 |
| 디스크 | `storage:fsck`(보고만, `--fix` 없음)가 찾은 차이(디스크에만 있는 항목, 없어진 파일, 크기 다른 파일)가 1개 이상 |
| 오프사이트 | `RESTIC_REPOSITORY`가 있으면 `restic check --read-data-subset=OFFSITE_CHECK_PERCENT%`가 실패 |

- 복원할 곳: 운영과 같은 `postgres` 이미지의 임시 컨테이너(데이터 볼륨 없음, 끝나면 지움).
- 결과는 `DATA_DIR/backup-verify.log`에 한 줄 JSON으로 쌓이고, DB(`BackupCheck`, 최근 52개)에 저장돼 Server 페이지 Services의 **Backup check** 행에 보인다. 실패하면 `tools-error.log`에 `backup check failed`가 남고 스크립트가 1로 끝난다(cron 메일로 받을 수 있다).
- fsck 차이는 백업이 아니라 운영 디스크의 문제일 수 있다. ["DB와 디스크 대조"](#db와-디스크-대조-storagefsck)로 확인한다.

매주 일요일 05:15, 그날 DB 백업과 rsync가 끝난 뒤 (crontab -e):

```cron
15 5 * * 0 cd <checkout> && deploy/scripts/verify-backup.sh >> /srv/relayfiles/logs/backup-verify.log 2>&1
```

## 알림 설정

`NOTIFY_WEBHOOK_URL`을 설정하면 워커가 다음 일을 웹훅으로 알린다(비우면 끈다). 앱·프로브·스크립트는 `notify` 큐에 넣기만 하고 HTTP 호출은 워커가 한다.

| 알림 | 언제 | 반복 제한 (`src/config/policy.ts`의 `NOTIFY`) |
|---|---|---|
| File received / Files received | 업로드 링크(`/r/<id>`)로 파일이 들어옴. 첫 파일부터 `fileRequestGroupSec`(60초) 안에 들어온 파일을 한 번에(이름은 `fileRequestListMax`(10)개까지, 나머지는 개수) | 링크마다 60초에 한 번 |
| Storage volume low | ACTIVE 볼륨의 여유 공간이 업로드 검사의 예비 공간(`STORAGE_RESERVE_PERCENT`, 볼륨별 `reservePct`) 아래 → 그 볼륨 업로드가 거절됨 | 볼륨마다 `volumeLowRepeatHours`(12시간) |
| Storage volume not writable | 표시 파일은 읽히는데 쓰기가 안 됨(오류 후 읽기 전용으로 다시 마운트된 ext4 등) | 볼륨마다 `volumeReadOnlyRepeatHours`(6시간) |
| Storage volume offline / back online | 볼륨 확인이 `OFFLINE`으로 바꾸거나 `ACTIVE`로 되돌림(["SSD가 빠졌을 때"](#ssd가-빠졌을-때)) | 볼륨·종류마다 `volumeStatusRepeatMinutes`(30분) |
| Backup check failed | `npm run backup:verify`가 실패 기록(["백업 검증"](#백업-검증)) | 실행마다 한 번 |
| Share link opened | 공유 링크의 맨 위(`/d/<id>`)를 소유자 아닌 방문자가 열었다. 프로필 Preferences의 "Notify me about my share links"를 켠 계정만. 항목 이름과 Cloudflare 국가만 담고 링크·주소는 넣지 않는다 | 링크마다 `linkOpenRememberDays`(30일)에 한 번(링크를 재발급하면 새 링크로 다시) |
| Download limit reached / Downloaded once, deleting | 방문자 다운로드(단일 파일·zip 모두)가 항목의 다운로드 한도를 채웠거나, 첫 다운로드 후 삭제 항목을 받았다. 같은 설정을 켠 계정만 | 항목·다운로드 수마다 한 번(한도를 늘려 다시 채우면 다시) |
| Background worker stopped / running again | 워커 heartbeat가 끊겼다가 다시 들어옴(["워커 감시"](#워커-감시)). 워커가 멈추면 큐도 멈추므로 **앱이 직접** 보낸다 | 멈출 때 한 번, 돌아올 때 한 번 |

볼륨 공간·쓰기 확인은 알림이 켜져 있을 때만 볼륨 확인(`VOLUME_WATCH_INTERVAL_SEC`, 30초)마다 한다. 반복 제한은 Redis 키(`notify:throttle:*`)라 Redis를 비우면 다시 한 번 온다.

계정의 공유 링크 알림은 서버 전체 웹훅(`NOTIFY_WEBHOOK_URL`) 하나로 간다. 웹훅이 설정되어 있을 때만 프로필에 그 설정이 보인다.

`.env`:

```bash
# ntfy (휴대폰 앱): 길고 추측하기 어려운 토픽 이름. 자체 호스팅 ntfy는 LAN 주소의 http도 된다
NOTIFY_WEBHOOK_URL=https://ntfy.sh/relayfiles-<무작위 문자열>
NOTIFY_WEBHOOK_FORMAT=ntfy
NOTIFY_WEBHOOK_TOKEN=            # ntfy 접근 토큰(tk_...)을 쓰면 Authorization: Bearer로 보낸다

# Discord: 채널 설정 → 연동 → 웹후크 URL
NOTIFY_WEBHOOK_FORMAT=discord
# Telegram: @BotFather로 만든 봇. URL에 봇 토큰이 들어간다
NOTIFY_WEBHOOK_URL=https://api.telegram.org/bot<봇 토큰>/sendMessage
NOTIFY_WEBHOOK_FORMAT=telegram
NOTIFY_TELEGRAM_CHAT_ID=<채팅 id>
# 그 밖: json(기본) → {"event","title","message","urgent","at","site","data"}를 POST
```

- URL은 https, 또는 LAN 호스트(127.x, 10.x, 172.16–31.x, 192.168.x, 100.64–127.x(Tailscale), 점 없는 이름, `*.local`·`*.lan`·`*.internal`·`*.home.arpa`)로 가는 http만 받는다. URL에 `user:password@`를 넣지 않는다(토큰은 `NOTIFY_WEBHOOK_TOKEN`). 값이 틀리면 워커가 시작하지 않는다(`npm run env:check`로 미리 확인).
- 바꾼 뒤 앱과 워커를 재시작한다(둘 다 같은 `.env`를 읽는다. 앱은 업로드 링크 알림을 큐에 넣고 워커가 보낸다).
- 호출은 `NOTIFY.requestTimeoutMs`(10초)에서 끊고, 리디렉트는 따라가지 않는다(3xx = 설정 오류, 최종 주소를 넣는다). 실패하면 `NOTIFY.jobAttempts`(6)번까지 1분부터 지수 backoff로 다시 시도한다(약 30분). 4xx(408·429 제외)는 다시 시도하지 않는다(URL·토큰이 틀림).
- 실패는 `worker-error.log`에 `notification failed`(작업 이름, 시도 횟수, `webhook answered 401` 같은 이유)로 남는다. URL, 토큰, 응답 본문은 로그에 남지 않는다.
- 확인: 업로드 링크를 하나 만들어 파일을 올리면 1분 안에 "File received"가 온다. 큐: `$C exec redis redis-cli -n <REDIS_DB> --scan --pattern '*q:notify:*' | head`.

## 워커 감시

워커(maintenance 역할)는 `METRICS_SAMPLE_INTERVAL_SEC`(60초)마다 표본을 남기며 Redis heartbeat(`jobs:heartbeat`)를 갱신한다. 표본을 `METRICS.heartbeatMisses`(3)번 놓치면 heartbeat가 사라진다.

- `/api/health`의 `components.worker`가 `ok`·`down`을 보여 준다. 전체 `status`에는 넣지 않는다(릴리스가 앱과 워커를 함께 재시작하므로 첫 heartbeat 전에 `release.sh`의 헬스 체크가 실패하지 않게).
- 앱 서버(`src/instrumentation.ts` → `src/server/jobs/worker-watch.ts`)가 시작 후 heartbeat 수명만큼 기다린 뒤 `METRICS_SAMPLE_INTERVAL_SEC`마다 heartbeat를 본다. 끊기면 `worker stopped sending heartbeats` 에러 로그와 "Background worker stopped" 알림, 돌아오면 "running again"을 **한 번씩** 보낸다(상태는 Redis `watch:worker`, 앱이 여럿이어도 한 번).
- 컨테이너: Docker Compose worker에 `healthcheck`(`npm run worker:health`)가 있다. Compose는 unhealthy 컨테이너를 다시 시작하지 않으므로 `$C ps`로 보고 `$C restart worker`. k3s worker는 같은 검사를 `livenessProbe`로 써서 3번 실패하면 다시 시작한다. 미디어 전용 워커(maintenance 역할 없음)는 검사를 건너뛴다.
- 멈췄을 때: `$C logs --tail 200 worker`, Redis 연결(`$C exec redis redis-cli ping`), 메모리 상한(`WORKER_MEMORY_MAX`)에 걸려 재시작을 반복하는지(`docker inspect` `OOMKilled`)를 본다.

## Prometheus·Grafana

`/metrics`가 서버 지표를 Prometheus 형식으로 내보낸다. 관리자 계정으로 My Profile → **API tokens**에서 `Server metrics (admins)` 범위만 있는 토큰을 만들고, Prometheus가 `ADMIN_ALLOWED_CIDRS` 안(예: LAN)에서 긁게 한다.

```yaml
scrape_configs:
  - job_name: relayfiles
    scheme: https            # LAN http면 http
    metrics_path: /metrics
    scrape_interval: 30s     # 토큰당 분당 120회 제한보다 충분히 느리게
    authorization:
      credentials_file: /etc/prometheus/relayfiles-token   # rfp_… 한 줄, chmod 600
    static_configs:
      - targets: ["files.example.com"]
```

| 지표 | 뜻 |
|---|---|
| `relayfiles_cpu_usage_percent`, `relayfiles_load1`, `relayfiles_memory_used_bytes` | 호스트 CPU·부하·메모리 |
| `relayfiles_network_transmit_bytes_per_second`, `_receive_` | 지금 송수신 속도 |
| `relayfiles_storage_used_bytes`, `relayfiles_storage_total_bytes` | 스토리지 볼륨 합계 |
| `relayfiles_disk_read_bytes_per_second{disk}`, `_write_` | 워커의 최신 디스크 I/O 표본 |
| `relayfiles_active_streams`, `relayfiles_active_uploads`, `relayfiles_accounts` | 최근 1분 재생·업로드, 계정 수 |
| `relayfiles_served_bytes_today` | 오늘(UTC) 내보낸 파일 바이트(계정 합계) |
| `relayfiles_transcodes_running`, `relayfiles_transcodes_started_total` | 실시간 영상 변환 수 |
| `relayfiles_media_queue_jobs{state}` | 썸네일·미리보기 작업 큐(waiting·active·delayed) |
| `relayfiles_health_up{component}` | Status 페이지 구성 요소의 최신 헬스 프로브 |
| `relayfiles_service_up{service}` | Server 페이지 Services 행(1 = running·scheduled·healthy) |
| `relayfiles_backup_check_ok`, `relayfiles_backup_check_timestamp_seconds` | 마지막 백업 검증 결과와 시각 |
| `relayfiles_scrape_errors`, `relayfiles_up` | 읽지 못한 지표 묶음 수(예: Redis 장애), 앱 응답 |

알림 예: `relayfiles_backup_check_ok == 0`, `time() - relayfiles_backup_check_timestamp_seconds > 8 * 86400`, `min(relayfiles_health_up) == 0`, `relayfiles_storage_used_bytes / relayfiles_storage_total_bytes > 0.9`.

## DB 복구

```bash
touch deploy/maintenance/on
$C stop app worker
$C exec -T postgres pg_restore -U relayfiles -d relayfiles --clean --if-exists < /srv/relayfiles/backups/relayfiles-YYYYMMDD-HHMMSS.dump
$C up -d app worker
rm deploy/maintenance/on
```

복구한 DB가 SSD의 파일보다 오래됐으면, 그 사이에 올린 파일은 디스크에만 있고 목록에는 없다. 반대로 지운 파일은 목록에 남고, 열거나 내려받으면 실패한다(Nginx 404). 복구한 뒤에는 아래 ["DB와 디스크 대조"](#db와-디스크-대조-storagefsck)로 차이를 보고(`storage:fsck`), 필요하면 `--fix`로 정리한다.

## 롤백

릴리스마다 이미지가 git 커밋 태그(커밋 해시 12자, GHCR의 `sha-<12자>`와 같은 길이)로 남는다(`DATA_DIR/releases.log`에 기록). `autoclean.sh`가 최근 `IMAGE_KEEP`(기본 3)개 릴리스만 남기므로 그 안에서 되돌린다.

```bash
tail -5 /srv/relayfiles/releases.log           # 이전 태그 확인
deploy/scripts/rollback.sh                     # 지금 돌고 있지 않은 가장 최근 릴리스로
deploy/scripts/rollback.sh <이전 태그>          # 특정 릴리스로
```

`rollback.sh`는 먼저 그 릴리스가 지금 DB에서 돌 수 있는지 확인한다(아래 사전 검사). 통과하면 `RELEASE_TAG=<태그> $C up -d --no-build app worker`로 다시 띄우고, `/api/health`가 `ok`가 되면 점검 모드를 끄고 `latest` 태그를 그 릴리스로 옮긴다(`RELEASE_TAG` 없이 실행하는 `$C run --rm tools …`가 그 이미지를 쓴다). 헬스 체크를 통과하지 못하면 점검 모드는 그대로 둔다.

k3s는 `deploy/scripts/k3s/deploy.sh --rollback <이전 태그>`다. 같은 사전 검사를 하고, 백업과 마이그레이션 Job은 건너뛴다(옛 tools 이미지로 할 마이그레이션이 없다). 롤아웃이나 헬스 체크가 실패하면 스크립트가 직접 `kubectl rollout undo`를 한다.

이전 버전으로 되돌릴 때 DB 스키마는 그대로 둔다. 스키마 변경은 expand → migrate → contract 순서로 나눠서 넣기 때문에(CLAUDE.md), 바로 이전 릴리스는 새 스키마에서도 동작한다.

**사전 검사** (`deploy/scripts/lib.sh`의 `rollback_check`): 체크아웃의 git 기록에서 대상 릴리스 커밋을 찾아(`sha-` 접두사는 뗀다) 지금 DB와 비교한다. 다음 중 하나면 아무것도 바꾸지 않고 멈춘다.

| 막는 경우 | 이유 |
|---|---|
| 대상 릴리스에 없는 마이그레이션 중 `-- relayfiles: contract`가 적힌 것이 적용돼 있다 | 그 릴리스가 읽는 컬럼·테이블을 지웠거나 바꿨다 |
| 적용된 마이그레이션이 체크아웃에 없다 | 체크아웃이 DB보다 오래됐다. `git pull` 뒤 다시 |
| 볼륨의 `layoutVersion`이 대상 릴리스의 `STORAGE.layoutVersion`보다 높다 | `storage:migrate`가 디렉터리 배치를 바꿨다 |
| 체크아웃에 그 태그의 커밋이 없다 | `git fetch origin --tags` 뒤 다시 |

막혔을 때는 그 새 릴리스 직전의 DB 백업을 복구한 뒤(위 "DB 복구") `ROLLBACK_FORCE=1 deploy/scripts/rollback.sh <태그>`로 검사를 건너뛴다. 레이아웃이 원인이면 백업 복구로는 풀리지 않는다. 디스크 배치를 되돌리는 명령은 없으므로 새 릴리스를 고쳐서 다시 올린다.

## 디스크 정리 (autoclean)

`release.sh`가 헬스 체크를 통과한 뒤 자동으로 실행한다. 따로 실행할 때는 `--dry-run`으로 먼저 지울 목록을 본다.

```bash
deploy/scripts/autoclean.sh --dry-run
deploy/scripts/autoclean.sh
IMAGE_KEEP=5 BUILD_CACHE_MAX_AGE=6h deploy/scripts/autoclean.sh
```

| 대상 | 기준 |
|---|---|
| 이 프로젝트의 멈춘 컨테이너 | compose 프로젝트 라벨이 같은 것 (`--rm` 없이 실행한 `run` 등) |
| `relayfiles-app`·`relayfiles-tools` 옛 태그 | `releases.log`의 최근 `IMAGE_KEEP`개, `latest`, 컨테이너가 쓰는 태그는 남긴다. `releases.log`가 없으면 건드리지 않는다 |
| 예전에 고정했던 외부 이미지 | `docker-compose.yml`의 git 기록에 있었지만 지금은 없는 것(예: nginx 1.29). 다른 프로젝트 이미지는 건드리지 않는다 |
| 이름 없는(dangling) 이미지 | 태그도 컨테이너도 없는 것 |
| 빌드 캐시 | `BUILD_CACHE_MAX_AGE`(기본 `24h`) 동안 쓰지 않은 것. `docker buildx ls`의 실행 중인 빌더마다 `buildx prune`을 실행하고(`docker builder prune`은 기본 빌더만 비운다) 전후 크기(`buildx du`)를 출력한다. 멈춘 빌더는 깨우지 않고 건너뛴다. 최근 캐시는 남겨 다음 빌드를 빠르게 한다 |

볼륨, 네트워크, `DATA_DIR`(DB, 백업), SSD는 건드리지 않는다. DB 백업은 `backup.sh`가 최근 `BACKUP_KEEP`개만 남기고, 컨테이너 로그는 `DOCKER_LOG_MAX_SIZE`·`DOCKER_LOG_MAX_FILE`로 회전한다. 마지막에 `docker system df`로 남은 사용량을 보여 준다.

## SSD가 빠졌을 때

증상: Status 페이지 Storage 실패, 업로드·다운로드가 "Storage offline"(503).

```bash
lsblk; sudo cryptsetup status relayfilesDB
sudo cryptsetup open --key-file /etc/relayfiles/ssd.key /dev/sdX relayfilesDB   # 해제가 안 돼 있으면 (키 파일 방식)
sudo systemctl restart systemd-cryptsetup@relayfilesDB                           # TPM2 방식: TPM으로 다시 열기
sudo mount /mnt/relayfilesDB
$C restart app worker nginx
```

컨테이너를 재시작하면 앱이 SSD의 `.relayfiles-volume` 표시 파일을 다시 확인하고(Status 페이지 Storage가 정상으로 돌아온다) 정상으로 동작한다. 빈 마운트 지점(내장 디스크)에는 쓰지 않는다.

워커는 `VOLUME_WATCH_INTERVAL_SEC`(기본 30초)마다 ACTIVE 볼륨의 표시 파일을 확인한다(`probes` 큐: 매일 정리가 도는 중에도 멈추지 않는다). 없거나 다른 볼륨이면 그 볼륨을 `OFFLINE`으로 바꾸고 `storage volume went offline` 에러 로그를 남긴다. 다시 마운트되면 다음 확인에서 `ACTIVE`로 돌아온다(`READONLY`·`DRAINING`은 건드리지 않는다). 알림을 켜 두었으면(["알림 설정"](#알림-설정)) 두 경우 모두 웹훅으로 알린다.

### TPM이 SSD를 열지 않을 때

증상: 부팅 뒤 SSD가 마운트되지 않고, `journalctl -b -u systemd-cryptsetup@relayfilesDB`에 TPM2 토큰 실패가 보인다. 펌웨어(BIOS) 업데이트, Secure Boot 키 변경, BIOS 초기화 뒤에 생긴다. 파일은 그대로다.

```bash
sudo cryptsetup open /dev/disk/by-uuid/<LUKS UUID> relayfilesDB   # 패스프레이즈 또는 복구 키 입력
sudo mount /mnt/relayfilesDB
$C restart app worker nginx
sudo deploy/scripts/ssd-tpm2.sh reenroll                          # 지금 PCR로 다시 등록
```

UUID는 `/etc/crypttab`의 `relayfilesDB` 줄에 있다. 펌웨어를 올릴 계획이면 미리 패스프레이즈나 복구 키를 손에 두고, 업데이트 뒤 위 순서로 열고 `reenroll`한다.

## DB와 디스크 대조 (storage:fsck)

```bash
$C run --rm tools npm run storage:fsck                 # 보고만(종료 코드 1 = 차이 있음)
$C run --rm tools npm run storage:fsck -- --fix        # 디스크에만 있는 항목 → 휴지통, 없어진 파일 → missing 표시
$C run --rm tools npm run storage:fsck -- --account <id>
```

DB 행은 지우지 않는다. 휴지통은 `TRASH_RETENTION_HOURS`(기본 24시간) 뒤 비워지므로 그 전에는 되살릴 수 있다. 심볼릭 링크는 옮기지 않고 "not moved"로 보고하니 직접 지운다.

`--fix`는 앱이 켜져 있어도 된다. 볼륨마다 진행 중인 쓰기(업로드·복사 등의 스토리지 트랜잭션)가 끝나기를 기다린 뒤(최대 `STORAGE.writeDrainTimeoutSec` 600초) 그 볼륨을 `READONLY`로 잡고 고치며, 끝나면(실패해도) 원래 상태로 되돌린다. 그동안 그 볼륨의 변경은 503 `STORAGE_BUSY`, 탐색·다운로드는 계속된다. 커밋되기 전인 업로드의 파일을 "디스크에만 있음"으로 휴지통에 넣지 않기 위해서다. 보고만 하는 실행은 볼륨을 바꾸지 않는다(진행 중인 업로드가 잠깐 차이로 보일 수 있다).

- `Changes to volume … were still running after 600 s, so nothing was changed. Try again.`: 긴 순번 정리 등이 끝나지 않았다. 잠시 뒤 다시 실행한다.
- `Volume … is held READONLY by another maintenance run …`: `storage:migrate`나 다른 `--fix`가 실행 중이다(`StorageVolume.resumeStatus`가 비어 있지 않음). 끝난 뒤 다시 실행한다. 그런 실행이 없는데 남아 있으면(프로세스가 강제 종료됨) `npm run storage:migrate`가 레이아웃이 최신일 때 잡아 둔 상태를 풀어 준다. `storage:migrate`와 `--fix`를 동시에 돌리지 않는다.

## 손상된 파일

워커(maintenance 역할)는 `SCRUB_CRON`(기본 매일 02:00, `JOBS_TIMEZONE`)마다 저장된 파일을 다시 읽어 업로드 때 기록한 SHA-256과 비교한다(`services/scrub.service.ts`). 파일마다 `SCRUB.recheckAfterDays`(30일)에 한 번, 가장 오래전에 확인한 파일부터 한 번에 `SCRUB.bytesPerRun`(200 GB) 또는 `SCRUB.maxRunMinutes`(120분)까지 읽고 다음 실행이 이어 간다. 중복 제거로 하드링크된 파일은 한 번만 읽는다. 매일 정리와 같은 큐에서 하나씩 돌아 서로 겹치지 않는다. `SCRUB_CRON=off`로 끌 수 있다.

바이트가 기록과 다르면 그 파일에 `corruptAt`을 표시한다. **기록된 해시와 원본은 바꾸지 않는다.** 파일 목록에 `DAMAGED` 표시가 붙고, Server 페이지 Services 카드의 "Integrity check"가 failing이 되며, `/metrics`의 `relayfiles_scrub_corrupt_files`가 0보다 커진다. 알림을 켜 두었으면 새로 찾은 파일을 웹훅으로 알린다(`file-corrupt`).

```bash
$C run --rm tools npm run storage:scrub                    # 한 번 실행(실행당 한도 안에서). 종료 코드 1 = 손상 파일 있음
$C run --rm tools npm run storage:scrub -- --account <id>  # 한 계정
$C run --rm tools npm run storage:scrub -- --all           # 한도 없이 확인할 차례인 파일 전부
```

손상을 찾았을 때:

1. 디스크 상태를 먼저 본다(`sudo smartctl -a /dev/<ssd>`, `dmesg`의 I/O 오류). 여러 파일이 한꺼번에 손상됐으면 SSD 교체를 준비한다(["재해 복구"](#재해-복구-한-장-요약)의 "SSD 고장").
2. 백업(백업 디스크 또는 ["오프사이트 백업"](#오프사이트-백업))에서 같은 경로의 파일을 꺼내 `sha256sum`이 DB의 `sha256`과 같은지 확인한다.
3. 같으면 그 파일을 볼륨의 같은 경로에 덮어쓰고(소유자·권한 유지) `npm run storage:scrub -- --account <id>`를 다시 실행한다(손상 표시된 파일은 매 실행 다시 확인한다). 일치하면 표시가 지워진다.
4. 백업에도 좋은 사본이 없으면 소유자에게 알리고, 소유자가 파일을 지우거나 다시 올리게 한다.

## 관리자 토큰을 잃었을 때

```bash
$C run --rm tools npm run admin:create   # 새 관리자 계정. 이전 관리자 계정은 Accounts에서 정리한다
```

관리자 세션은 로그인 후 7일이 지나면 끝나고, 토큰 보기·계정 관리·가입 모드 변경 전에는 토큰을 다시 묻는다("Confirm it's you"). 토큰을 잃었다면 위처럼 새 관리자를 만든다.

## 감사 로그 보기

관리자 작업(역할·삭제일·용량 변경, 계정 삭제, 가입 모드, 정리 실행, 초대, 관리자 토큰 보기·재발급, 공지, 장애)과 개인 API 토큰 만들기·폐기는 `AuditEvent`에 1년간 남는다.

관리자 화면 **Server → Audit log** 카드에서 최신순으로 본다. 50건씩 "Load more"로 더 불러오고, 작업 그룹(Accounts · Sign-up · Tokens · Server)과 계정 ID(그 계정이 한 작업 또는 그 계정이 대상인 작업)로 거른다. 행의 관리자 이름을 누르면 그 계정으로 걸러진다. 시간은 브라우저 시간대로, 주소는 저장된 마스킹 값 그대로 보인다.

화면에 들어갈 수 없을 때(관리자 네트워크 밖, 앱 장애)는 DB에서 직접 본다.

```bash
$C exec postgres psql -U relayfiles -c 'SELECT at, "actorName", action, "targetId", detail FROM "AuditEvent" ORDER BY at DESC LIMIT 50;'
```

## 마이그레이션

### DB 스키마 (Prisma)

- 개발: `npx prisma migrate dev --name <설명>` → `prisma/migrations/` 커밋. 운영: `release.sh`가 `prisma migrate deploy`를 실행한다. `db push`는 쓰지 않는다.
- **expand → migrate → contract**: 열 이름 변경이나 삭제처럼 데이터를 잃는 변경은 한 릴리스에 넣지 않는다.
  1. expand: 새 열·테이블을 추가한다(옛 코드도 계속 동작).
  2. migrate: 앱이 새 열을 쓰게 하고, 기존 값은 데이터 마이그레이션(아래)으로 채운다.
  3. contract: 다음 릴리스에서 옛 열을 지운다. 이 마이그레이션 SQL 맨 위에 `-- relayfiles: contract <이유>`를 적는다.
- `npm run check:migrations`(CI 포함)는 `DROP`, 타입 변경, `RENAME`, `DELETE FROM`, `TRUNCATE`가 있는데 contract 표시가 없는 마이그레이션을 막는다.
- CI는 모든 마이그레이션을 빈 DB에 적용하고, 결과가 `schema.prisma`와 같은지(`prisma migrate diff`) 확인한다.
- 확장: 이름 검색 trigram 인덱스(`Node_name_idx`)가 `pg_trgm`을 쓰고, 그 마이그레이션이 `CREATE EXTENSION IF NOT EXISTS pg_trgm`으로 만든다. Docker·k3s의 `postgres:16` 이미지와 Ubuntu `postgresql-16` 패키지에 들어 있다. 다른 PostgreSQL을 쓰면 contrib 패키지가 필요하다.
- 공유 링크(`linkId`)와 계정 토큰은 어떤 마이그레이션에서도 바꾸지 않는다.

### 데이터 마이그레이션 (백필, 값 변환)

`release.sh`가 스키마 마이그레이션 다음에 `npm run data:migrate`를 실행한다.

1. `src/server/migrations/<날짜>-<이름>.ts`에 `DataMigrationStep`을 만든다. `id`는 바꾸지 않는다.
2. `run({ db, cursor, save })`는 `MIGRATION.batchSize`(1,000)행씩 처리하고 배치마다 `save(cursor)`를 부른다. 다시 실행해도 결과가 같아야 한다.
3. `src/server/migrations/registry.ts`의 `DATA_MIGRATIONS` 끝에 추가한다.

등록된 데이터 마이그레이션:

| id | 하는 일 | 시간 |
|---|---|---|
| `20261101-backfill-modified-at` | 수정 시각(`modifiedAt`)이 없는 파일에 디스크 mtime을 채운다(파일이 없으면 생성 시각). OFFLINE 볼륨의 파일은 건너뛰고 경고 로그 | 파일 1만 개당 수 초(행마다 경로 조회 + `stat`) |
| `20261101-queue-date-taken` | 촬영일이 없는 사진·영상마다 워커 작업(`task: "taken"`)을 큐에 넣는다. 실제 읽기는 릴리스 뒤 워커가 백그라운드로 하며, 큐에 넣는 동안만 Redis가 필요하다(Redis가 안 되면 실패하고 다음 실행에서 이어 간다) | 큐 등록만: 파일 1만 개당 1초 안팎. 워커 처리는 사진 수 ms, 영상 수십 ms씩 |
| `20261101-backfill-sha256` | SHA-256이 없는 파일을 해시한다. 업로드는 처음부터 해시를 기록했으므로 보통 대상이 0개다. 없거나 크기가 다른 파일은 비워 두고 경고 로그(`storage:fsck`로 확인) | 대상 파일 크기만큼 읽는다(SSD 기준 수백 MB/s) |

진행 상황은 `DataMigration` 테이블에 남는다. 중간에 멈추면 다음 실행이 저장된 커서 다음부터 이어 간다. 끝난 마이그레이션은 다시 실행하지 않는다.

한 번에 하나만 실행된다. 실행은 PostgreSQL advisory lock을 쥔 트랜잭션 하나를 끝까지 열어 두고(연결 하나, `MIGRATION.runLockHours` 24시간까지), 동시에 시작한 두 번째 실행(k3s Job과 수동 실행 등)은 "Another data:migrate run is in progress; waiting for it to finish."를 출력하고 기다렸다가 끝난 단계를 건너뛴다. 24시간을 넘는 실행은 끝에서 실패로 끝나며, 다음 실행이 커서부터 이어 간다.

```bash
$C run --rm tools npm run data:migrate      # 수동 실행
$C exec postgres psql -U relayfiles -c 'SELECT * FROM "DataMigration" ORDER BY "startedAt";'
```

### 스토리지 레이아웃 (`storage:migrate`)

SSD 안의 디렉터리 구조(`users/`, `system/…`)는 `.relayfiles-volume`의 `layoutVersion`으로 관리한다. 코드가 기대하는 값(`STORAGE.layoutVersion`)과 다르면 앱은 그 볼륨에 쓰지 않고 Status 페이지 Storage를 실패로 표시한다.

구조를 바꾸는 릴리스는 `src/server/storage/layout-migrations.ts`의 `LAYOUT_MIGRATIONS`에 단계(`from → to`, `up(root)`)를 추가한다. 단계는 같은 파일시스템 안의 `rename` 위주로 쓰고, 다시 실행해도 안전해야 한다(옮기기 전에 이미 옮겨졌는지 확인).

`release.sh`가 데이터 마이그레이션 다음에 자동으로 실행한다(바꿀 것이 없으면 `layout N is up to date.`만 출력). 수동 실행:

```bash
$C run --rm tools npm run storage:migrate
```

1. 그 볼륨에서 진행 중인 쓰기(스토리지 트랜잭션)가 끝나기를 기다린 뒤(최대 600초, 넘으면 아무것도 바꾸지 않고 실패) 볼륨을 `READONLY`로 바꾸고 원래 상태를 `StorageVolume.resumeStatus`에 적는다. 업로드·이름 변경·이동·삭제는 "Your files are being moved…"(503 `STORAGE_BUSY`)로 잠시 막히고, 탐색과 다운로드는 계속된다.
2. 단계마다 `system/migration.journal`에 시작·완료를 남기고, 끝난 단계는 표시 파일의 `layoutVersion`에 바로 기록한다.
3. 모든 단계가 끝나면 볼륨을 첫 실행 전 상태(`resumeStatus`)로 되돌린다. `ACTIVE`는 `ACTIVE`, `DRAINING`은 `DRAINING`, 관리자가 `READONLY`로 둔 볼륨은 `READONLY`로 남는다.

중간에 실패하면 볼륨은 `READONLY`로 남는다(`resumeStatus`는 그대로). 원인을 고친 뒤 같은 명령을 다시 실행하면 기록된 버전 다음 단계부터 이어 가고, 끝나면 첫 실행 전 상태로 돌아간다. 이 기능 전 릴리스에서 실패해 `READONLY`로 남은 볼륨은 `resumeStatus`가 비어 있어 `READONLY`로 남으니, 확인 뒤 `UPDATE "StorageVolume" SET status = 'ACTIVE' WHERE id = '<volumeId>';`로 되돌린다. 되돌려야 하면 `migration.journal`의 마지막 `started` 단계를 보고 그 단계의 `rename`을 거꾸로 실행한 뒤 표시 파일의 `layoutVersion`을 이전 값으로 고친다.

## 업로드 링크 바이러스 검사 (ClamAV)

업로드 전용 링크로 받은 파일은 `CLAMAV_HOST`가 있을 때 clamd로 검사한다([security.md "업로드 링크 검사"](security.md#업로드-링크-검사-clamav)).

- **Compose**: `.env`에 `CLAMAV_HOST=clamav`를 넣는다. `sudo install -d -m 0755 $DATA_DIR/clamav`로 폴더를 만들고(`setup-docker.sh`가 만든다), `docker compose --profile clamav up -d`로 띄운다.
  - 첫 시작은 서명을 받느라 몇 분 걸린다(healthcheck `start_period` 300초). 메모리는 약 1.5GB를 쓴다(`CLAMAV_MEMORY_MAX`, N95 16GB 기준 여유 있음).
  - 이미지는 x86-64 전용이다.
- **Pi**: `sudo apt install clamav-daemon clamav-freshclam`으로 설치하고, `/etc/clamav/clamd.conf`에 `TCPSocket 3310`, `TCPAddr 127.0.0.1`, `StreamMaxLength 2000M`, `MaxFileSize 2000M`, `MaxScanSize 2000M`을 넣는다. 그 뒤 `CLAMAV_HOST=127.0.0.1`로 둔다.
- **확인**
  - `curl -s localhost:<APP_PORT>/api/health | jq .data.components.scanner`가 `"ok"`인지 본다.
  - EICAR 테스트 문자열을 업로드 링크로 보내면 Recently deleted에 "Malware found"로 들어가고 알림이 와야 한다.
- **clamd가 내려갔을 때**: 받은 파일은 `PENDING`(방문자 503)으로 남는다. 워커가 약 5분 동안 다시 시도한 뒤 `FAILED`로 둔다. clamd를 되살린 뒤 파일 메뉴의 "Scan again"으로 다시 검사한다.

## WebDAV 점검 (litmus)

dav 서비스를 바꾼 뒤에는 [litmus](https://github.com/notroj/litmus)로 RFC 4918 동작을 한 번 확인한다. 테스트 전용 계정과 `files:read` + `files:write` 토큰을 쓴다. litmus는 그 계정에 `litmus/` 폴더를 만들고 지운다.

```bash
sudo apt install litmus
litmus https://<도메인>/dav/ relayfiles rfp_...
```

- `basic`, `copymove`는 모두 통과해야 한다.
- `props`의 사용자 속성 저장, `locks`의 잠금 충돌 검사는 실패로 나온다. PROPPATCH는 속성을 저장하지 않고, LOCK은 권고용이기 때문이다(docs/security.md "WebDAV").
- Finder(이동 > 서버에 연결)와 Windows 탐색기(네트워크 위치 추가)에서 폴더 만들기, 파일 복사, 이름 바꾸기, 삭제를 한 번씩 해 본다. 같은 파일을 다시 저장하면 웹의 "Version history"에 이전 내용이 남아야 한다.

## 썸네일·미리보기 다시 만들기

```bash
$C run --rm tools npm run media:backfill               # 썸네일이 없는 이미지·영상 (오래된 파일까지; 최근 2일 것은 매일 정리가 다시 넣는다)
$C run --rm tools npm run media:backfill -- --previews # 뷰어 미리보기 도입 전에 올린 큰 이미지 (한 번)
$C run --rm tools npm run media:backfill -- --derived  # 공유 제거본이 SHARE_METADATA_STRIP와 다른 사진·영상 (업그레이드 뒤, 모드를 바꾼 뒤)
```

큐에 넣기만 하고, 워커(`$C ps worker`)가 처리한다.

SSD가 빠졌거나 디스크 I/O 오류가 난 동안 처리하던 사진·영상은 실패로 기록되지 않고 약 5분 동안 다시 시도된다(`MEDIA.jobAttempts`, 로그 `media step failed; retrying later`). 그 뒤에도 실패한 파일은 썸네일이 없는 채로 남고 공개 링크에서 503 "not ready"이므로, 볼륨을 다시 붙인 뒤 `media:backfill`을 한 번 실행한다. 파일 자체가 깨진 사진만 `stripFailed`(공개 링크 415)가 된다.

### 작업 큐 기록 (Redis)

`maintenance`(매일 정리), `probes`(표본·헬스 프로브·볼륨 확인), `notify`(알림) 큐는 끝난 작업을 최근 100개, 실패한 작업을 최근 1,000개만 남긴다(`JOBS.keepCompleted`·`keepFailed`). 이 한도가 생기기 전 릴리스는 모든 작업을 남겨 Redis에 하루 5,700개쯤 쌓였다. 업데이트한 뒤 첫 워커 시작에서 하루 넘은 기록을 1,000개씩 지우므로(`old finished jobs removed` 로그) 시작이 몇 초 늦을 수 있다. 확인:

```bash
$C exec redis redis-cli -n <REDIS_DB> --scan --pattern '*q:*' | wc -l   # 큐 키 수: 작업마다 키가 하나 이상, 수백 개 안팎이 정상
```

## 볼륨 추가·교체

볼륨 하나 = SSD 하나(`STORAGE_ROOT`가 첫 번째). 계정은 볼륨 하나에 속하고, 새 계정은 여유 공간이 가장 큰 `ACTIVE` 볼륨에 배정된다.

```bash
$C run --rm tools npm run volume:list      # id, 경로, 상태, layout, 마운트 여부, 계정 수, 여유 공간
```

### SSD 추가

1. 새 SSD를 암호화·포맷·마운트한다. `setup-ssd.sh`는 `STORAGE_ROOT`에 마운트하므로, 두 번째 SSD는 `.env`를 바꾸지 말고 [deploy-ubuntu.md](deploy-ubuntu.md) §2의 명령을 경로만 바꿔(예: `/mnt/relayfilesDB2`, 매퍼 이름 `relayfilesDB2`) 실행한다. 소유자는 `relayfiles`, 권한은 `0700`.
2. 컨테이너에 마운트한다.
   ```bash
   cp deploy/docker-compose.volumes.example.yml deploy/docker-compose.volumes.yml   # 경로 수정
   C="$C -f deploy/docker-compose.volumes.yml"
   ```
3. 볼륨을 등록한다. 표시 파일을 만들고 DB에 등록한 뒤 Nginx `location`(`deploy/nginx/volumes/<volumeId>.conf`)을 쓴다. 컨테이너가 저장소 폴더에 쓸 수 없으면 블록을 출력하므로 그 파일 이름으로 저장한다.
   ```bash
   $C run --rm tools npm run volume:init -- /mnt/relayfilesDB2
   $C up -d app worker nginx
   ```
4. `volume:list`에서 `ACTIVE … online`을 확인한다. 이후 새 계정은 여유 공간이 큰 쪽에 생긴다.

이전 릴리스에서 만든 `deploy/nginx/volumes/*.conf`에 `add_header Cache-Control` 줄이 있으면 지우고(또는 `volume:init -- <경로>`를 다시 실행해 새로 쓴다) `$C up -d nginx`. 앱이 보내는 `Cache-Control`이 X-Accel로 그대로 전달되어야 브라우저의 재생 캐시가 동작한다.

### 계정 하나 옮기기

```bash
$C run --rm tools npm run volume:migrate -- --account <accountId> --to <volumeId>
```

1. 그 계정에서 진행 중인 쓰기(복사·업로드의 스토리지 트랜잭션)가 끝나기를 기다린 뒤(최대 600초) 계정을 `migrating`으로 표시하고 원본의 해시를 계산한다. 그 계정의 변경은 503 `STORAGE_BUSY`로 잠시 막히고(업로드 시작과, 표시 전에 시작해 아직 커밋하지 않은 복사·업로드 포함), 탐색·다운로드·공유 링크는 계속된다.
2. 사용자 폴더를 새 볼륨에 복사하고(권한 유지), 모든 파일의 SHA-256을 원본과 비교한다(빠진 파일, 다른 파일, 남는 파일). 전환 직전에 원본이 해시한 그대로인지, DB의 모든 항목이 복사본에 있는지 다시 본다. 하나라도 다르면 복사본을 지우고 멈춘다(계정은 원래 볼륨에 그대로, `The copy does not match the account now …`). 디스크에 없는데 `missing` 표시가 없는 파일이 원래 있었다면 `storage:fsck -- --fix --account <id>`로 표시한 뒤 다시 실행한다.
3. 한 번의 DB 업데이트로 `volumeId`를 바꾸고 표시를 푼다. `linkId`, 노드 id, 토큰은 바뀌지 않는다. 그 뒤 원래 볼륨에 쓰려던 작업은 503으로 거절된다.
4. 원본은 원래 볼륨의 `system/trash/`로 옮겨져 `TRASH_RETENTION_HOURS`(기본 24시간) 뒤 정리된다. 그 전에는 되돌릴 수 있다(같은 명령으로 원래 볼륨을 지정).

이미 대상 볼륨에 있으면 아무것도 하지 않는다("The account is already on that volume.").

자동 테스트(`src/app/api/files/volume-move.int.test.ts`)가 이 경로를 매번 확인한다: 이동 후 내용·권한·`linkId` 유지와 휴지통 보관, 이동 중 변경 503(`STORAGE_BUSY`)과 읽기 유지, 레이아웃 마이그레이션 중단 후 저널로 재개와 원래 상태 복원, 파일 없는 DB 행이 있으면 전환하지 않음. `src/app/api/nodes/storage-races.int.test.ts`는 이동·마이그레이션·`fsck --fix`가 진행 중인 쓰기를 기다리는지와 그 뒤의 쓰기가 거절되는지를 확인한다.

### SSD 교체 (볼륨 비우기)

```bash
$C run --rm tools npm run volume:migrate -- --volume <옛 volumeId> --to <새 volumeId>   # --to를 빼면 여유 공간이 큰 볼륨으로
$C run --rm tools npm run volume:list       # 옛 볼륨: DRAINING, 0 accounts
# TRASH_RETENTION_HOURS(기본 24시간) 뒤(매일 정리 작업이 DRAINING 볼륨의 휴지통도 비운다) 또는 옛 SSD의 system/trash를 확인한 뒤
$C run --rm tools npm run volume:remove -- <옛 volumeId>
rm deploy/nginx/volumes/<옛 volumeId>.conf   # 있으면. 오버레이에서 마운트도 지운다
$C up -d app worker nginx
```

옛 볼륨은 `DRAINING`이 되어 새 계정을 받지 않고, 계정이 하나씩 옮겨진다. 중간에 멈추면 같은 명령을 다시 실행한다(옮겨진 계정은 건너뛴다). `volume:remove`는 `DRAINING`이고 계정이 없는 볼륨만 지우며 디스크의 파일은 건드리지 않는다.

`STORAGE_ROOT`의 SSD를 바꿀 때는 새 SSD를 다른 경로에 붙여 위처럼 비운 다음, 새 SSD를 `STORAGE_ROOT`에 다시 마운트하고 `volume:init`(인자 없이)을 실행한다. 표시 파일의 volumeId로 같은 볼륨임을 알아보고 경로만 갱신한다. 이때 `deploy/nginx/volumes/`의 그 볼륨 파일은 지운다(기본 location이 처리한다).

## 서버에 있는 파일 가져오기

서버 디스크에 이미 있는 파일(예: `/mnt/RuthVault2T/.private/Movies`)을 한 계정에 넣는다. 심볼릭 링크는 쓸 수 없으므로(경로 검사가 링크를 거부하고, DB에 기록되지 않으며, 계정이 지워질 때 원본까지 지워질 수 있다) 파일을 **복사**한다. 원본 폴더는 컨테이너에 마운트하지 않는다. 원본 소유자 권한으로 `tar`를 만들고 stdin으로 넘긴다.

```bash
tar -C /mnt/RuthVault2T/.private/Movies -cf - . | \
  $C run --rm -T tools npm run -s storage:import -- --account <accountId> [--to "Movies/2026"] [--ignore-quota]
```

- **계정 id**: 관리자 화면 Accounts → 계정 Manage 창의 이름 아래 줄, 또는 `sudo ls <STORAGE_ROOT>/users/`, 또는 `$C exec postgres psql -U relayfiles -c 'SELECT id, name FROM "Account";'`.
- `--to`: 계정 루트 아래의 대상 폴더. 없으면 만든다. 생략하면 루트에 바로 넣는다.
- `--ignore-quota`: 계정 용량 제한을 무시한다. 볼륨의 예비 공간(`reservePct`)은 항상 지킨다.
- 업로드와 같은 방식으로 기록한다. MIME 판별, SHA-256, 폴더 생성, DB 노드를 만들고 파일 권한은 `0600`이다. 이미지·영상 썸네일은 worker가 나중에 만든다(`$C ps worker` 확인).
- **이어하기**: 중간에 멈추면(에러, Ctrl-C) 같은 명령을 다시 실행한다. 같은 경로에 같은 크기의 파일이 있으면 건너뛴다. 이름은 같은데 크기가 다르면 `name (2).ext`로 옆에 둔다. 그래서 내용을 바꾼 파일을 다시 가져오면 사본이 하나 더 생긴다.
- 원본은 읽기만 하고 바꾸지 않는다. 일반 파일과 폴더만 가져오고, 링크·장치 파일은 `ignored`로 출력한 뒤 건너뛴다.
- **멤버 계정**은 만료(TTL)되면 계정과 함께 파일도 지워진다. 명령이 시작할 때 만료일을 경고한다. 오래 둘 파일은 관리자 계정이나 만료 없는 계정에 넣는다.
- 끝에 `Done: N imported (크기), N already there, N ignored.`를 출력한다. 실패하면 종료 코드 1이고, 그때까지 가져온 파일은 남아 있다.

### 계정 내보내기를 다시 가져오기

My Profile → Export account의 "Download everything"이 만든 `.tar`는 그대로 가져올 수 있다. 끝의 `.relayfiles/manifest.json`은 파일로 가져오지 않는다.

```bash
$C run --rm -T tools npm run -s storage:import -- --account <accountId> --to "Restored" --with-metadata < relayfiles-<계정>-<날짜>.tar
```

- `--with-metadata`: 파일을 다 넣은 뒤 manifest의 태그·메모를 같은 경로의 항목에 적용하고, 즐겨찾기와 정리용 폴더를 만든다(이미 있으면 그대로 쓴다). 공유 설정은 적용하지 않는다.
- 끝에 `Metadata: N items with tags or notes, N favorites, N not found.`를 출력한다. `not found`는 가져오지 않았거나 이름이 겹쳐 `name (2)`로 들어간 항목이다. 내보낼 때 읽지 못한 파일은 `not in the export:`로 출력한다.

## 서버 이전 (N95 → 새 서버)

모든 주소·경로·포트는 `.env`에 있으므로 코드는 바뀌지 않는다. 앱 서버와 DB 서버를 나눌 때도 `POSTGRES_HOST`·`REDIS_HOST`만 바꾼다.

1. **새 서버 준비**: [deploy-ubuntu.md](deploy-ubuntu.md) §1, §3, §4를 진행한다. `.env`는 옛 서버의 것을 복사한다(비밀값이 같아야 토큰과 쿠키가 그대로 동작한다). 이미지를 빌드해 두고 `$C up -d postgres redis`까지만 실행한다.
2. **옛 서버 점검 모드**: `touch deploy/maintenance/on`, `$C stop app worker`.
3. **DB 이전**:
   ```bash
   # 옛 서버
   $C exec -T postgres pg_dump -Fc -U relayfiles relayfiles > relayfiles.dump
   scp relayfiles.dump <새 서버>:~/RelayFiles/
   # 새 서버
   $C exec -T postgres pg_restore --no-owner -U relayfiles -d relayfiles < relayfiles.dump
   $C run --rm tools npm run db:deploy && $C run --rm tools npm run data:migrate
   ```
   중단 없이 옮겨야 하면 PostgreSQL logical replication(publication/subscription)으로 맞춘 뒤 전환한다.
4. **Redis**: 옮기지 않는다. 캐시·잠금 카운터·큐는 다시 만들어지고, 기기 쿠키는 DB 세션으로 다시 인증된다. 반복 작업은 워커가 시작할 때 다시 등록한다.
5. **SSD**: 옛 서버에서 `sudo umount /mnt/relayfilesDB && sudo cryptsetup close relayfilesDB` → SSD와 키 파일(`/etc/relayfiles/ssd.key`)을 옮기고 `crypttab`·`fstab` 줄을 그대로 추가 → `sudo mount /mnt/relayfilesDB`. TPM2 자동 해제를 쓰면 새 서버의 TPM은 키를 모르므로 `crypttab`·`fstab` 줄을 추가한 뒤 패스프레이즈나 복구 키로 열고(`sudo cryptsetup open /dev/disk/by-uuid/<UUID> relayfilesDB`) `sudo deploy/scripts/ssd-tpm2.sh reenroll`을 실행한다. 경로가 같으면 다시 등록할 필요가 없다. 경로가 다르면 `.env`의 `STORAGE_ROOT`를 바꾸고 `volume:init`을 실행한다(같은 volumeId로 경로만 갱신). 네트워크로 복사해야 하면 새 서버에 빈 SSD를 볼륨으로 추가한 뒤 위 "SSD 교체"로 옮기거나, `rsync -aHAX --numeric-ids`로 복사하고 `sha256sum`을 대조한다.
6. **시작·확인**: `$C up -d app worker nginx`, `/api/health`, `volume:list`, 아무 파일이나 다운로드해 해시 비교.
7. **전환**: Cloudflare Tunnel은 새 서버에서 같은 토큰으로 `cloudflared`를 올리고 옛 서버의 `cloudflared`를 멈춘다. LAN 주소를 쓰면 DNS·공유기 설정을 바꾼다. `PUBLIC_URL`이 같으면 공유 링크는 그대로다.
8. **롤백 대비**: 옛 서버는 점검 모드인 채로 1주일 둔다. 되돌릴 때는 새 서버를 멈추고 SSD를 다시 옮긴 뒤(또는 그대로) 옛 서버에서 `rm deploy/maintenance/on`, `$C start app worker`. 새 서버에서 생긴 변경은 새 서버의 덤프로 다시 옮긴다.

## 비밀값 교체

### 토큰 키 (`TOKEN_ENC_KEY`, `TOKEN_HMAC_KEY`)

토큰 값은 바뀌지 않는다. 저장된 암호문과 조회용 해시만 새 키로 다시 만든다.

1. `.env`에서 지금 값을 `TOKEN_ENC_KEY_PREVIOUS`, `TOKEN_HMAC_KEY_PREVIOUS`로 옮기고, 새 값(`env:secrets`)을 넣는다.
2. `$C up -d app worker` (두 키를 모두 읽을 수 있는 상태가 된다. 로그인할 때 새 키로 다시 저장된다)
3. `$C run --rm tools npm run keys:rotate` (모든 계정을 배치로 다시 암호화한다. 다시 실행해도 안전하다)
4. "Remove the *_PREVIOUS keys"가 나오면 `.env`에서 `*_PREVIOUS`를 지우고 `$C up -d app worker`.

어떤 키로도 풀리지 않는 계정이 있으면 3단계가 그 계정 id를 출력하고 실패한다. 이때는 `*_PREVIOUS`를 지우지 않는다.

### 쿠키 서명 키 (`COOKIE_SECRET`)

지금 값을 `COOKIE_SECRET_PREVIOUS`로 옮기고 새 값을 넣은 뒤 재시작한다. 옛 키로 서명된 기기 쿠키도 계속 받아들이고, 쿠키를 다시 저장할 때(로그인, 계정 추가·전환·로그아웃) 새 키로 서명한다. 한 달쯤 뒤에 `COOKIE_SECRET_PREVIOUS`를 지운다. 그때까지 쿠키가 다시 저장되지 않은 기기는 토큰으로 다시 로그인해야 한다.

### DB 비밀번호 (`POSTGRES_PASSWORD`)

DB 안의 비밀번호도 같이 바꾼다.

```bash
$C exec postgres psql -U relayfiles -c "ALTER USER relayfiles PASSWORD '<새 비밀번호>';"
# .env의 POSTGRES_PASSWORD를 바꾼 뒤
$C up -d app worker
```

## CSP 강제 적용

`CSP_MODE`의 기본값은 `enforce`다(정책이 허용하지 않는 스크립트·스타일을 막는다). `report-only`는 아무것도 막지 않고 위반만 로그에 남긴다. 운영에서 `report-only`면 `npm run env:check -- --production`이 경고한다. 예전 `.env.example`을 복사한 `.env`에는 `CSP_MODE=report-only`가 그대로 남아 있을 수 있다. 그 경우 아래 절차로 위반 로그를 확인한 뒤 `enforce`로 바꾼다(줄을 지워도 기본값 `enforce`가 된다). 정책 내용은 [security.md "응답 헤더·자원 제한"](security.md#응답-헤더자원-제한).

1. report-only로 배포한 뒤 며칠(최소 한 번의 일상적인 사용 주기) 동안 주요 화면을 실제로 쓴다: 로그인·계정 전환, 파일 목록, 사진·영상·PDF·문서·SVG 미리보기, 업로드, 공유 링크(비밀번호 포함), 업로드 전용 링크, Server·관리자 페이지.
2. 위반 로그를 본다. 같은 위반은 1시간에 한 번만 남는다.

   ```bash
   grep '"csp violation"' /var/log/relayfiles/app-combined.log | tail -50    # LOG_DIR이 다르면 그 경로
   grep '"csp violation"' /var/log/relayfiles/app-combined.log | grep -o '"directive":"[^"]*","blocked":"[^"]*"' | sort | uniq -c | sort -rn
   ```

3. 판단한다. `blocked`가 `chrome-extension`, `moz-extension`, `safari-web-extension`이거나 페이지와 관계없는 외부 주소(광고 차단기·번역기가 넣은 스크립트)면 무시한다. RelayFiles 자신의 주소(`page`가 우리 화면이고 `blocked`가 `self`, `inline`, `eval`, `blob`, `data`)인 위반이 있으면 강제하면 그 기능이 깨진다. 이슈로 남기고 고친 릴리스가 나올 때까지 report-only로 둔다.
4. 바꾼다. `.env`에 `CSP_MODE=enforce`를 쓰고 앱을 다시 만든다.

   ```bash
   $C up -d app                                         # Docker (env_file이 바뀌면 컨테이너를 다시 만든다)
   deploy/scripts/k3s/deploy.sh <지금 태그> && kubectl -n relayfiles rollout restart deployment/relayfiles-app   # k3s
   ```

5. 확인한다. `curl -sI http://127.0.0.1:${NGINX_LISTEN_PORT:-80}/ | grep -i '^content-security-policy'`가 `content-security-policy:`(뒤에 `-report-only` 없음)를 보여 주고, 브라우저 개발자 도구 콘솔에 `Refused to …` 오류 없이 1번의 화면이 동작한다. 며칠 동안 `csp violation` 로그를 계속 본다(enforce에서도 막은 것을 보고한다).
6. 문제가 생기면 `CSP_MODE=report-only`로 되돌리고 4번처럼 다시 시작한다. 데이터에는 영향이 없다.

## 릴리스 만들기

브랜치는 `main` 하나다. 기능·수정 PR이 `main`으로 들어가고, 릴리스는 버전을 올리는 PR을 병합한 커밋에 태그를 붙여 만든다(CLAUDE.md "Git"). 버전은 Semantic Versioning이다: 운영자가 직접 손을 써야 하거나 호환이 깨지면 major, 기능 추가는 minor, 수정·문서는 patch.

1. `main`에서 만든 브랜치(`chore/release-vX.Y.Z`)에서 `package.json`의 `version`을 올리고 `npm install --package-lock-only`로 `package-lock.json`을 맞춘다. 앱 버전은 화면 아래와 `docs/openapi.json`에 들어가므로 `npm run openapi`도 다시 실행한다.
2. `CHANGELOG.md`의 "Unreleased" 항목을 `## [X.Y.Z] - YYYY-MM-DD` 아래로 옮긴다. `npm run check:changelog`(`npm run check`·CI 포함)가 이 절이 없으면 실패한다.
3. DB·스토리지·`.env`·Nginx가 바뀌거나 운영자가 따로 할 일이 있는 릴리스면 `docs/upgrade/vX.Y.Z.md`를 쓰고 [upgrade/README.md](upgrade/README.md) 목록에 올린다.
4. 그 PR을 `main`에 Merge Commit으로 병합한다(제목 `release: vX.Y.Z`).
5. 병합된 `main` 커밋의 CI가 끝나 `sha-<커밋 12자>` 이미지가 GHCR에 올라간 뒤 그 커밋에 태그를 붙여 올린다.

   ```bash
   git checkout main && git pull
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

6. `Images` 워크플로가 태그가 `package.json` 버전과 같은지 확인한 뒤, CI가 그 커밋으로 빌드·테스트·서명한 `sha-<커밋 12자>` 이미지에 `vX.Y.Z`와 `latest`를 붙인다(다시 빌드하지 않으므로 digest와 provenance가 그대로다). 태그와 버전이 다르면 실패한다. 그 커밋의 이미지가 아직 없으면(CI가 끝나지 않았거나 실패) 실패하므로, CI가 통과한 뒤 그 job을 다시 실행한다.
7. 서버에서 평소대로 올린다: `git pull && deploy/scripts/release.sh`(Docker), `deploy/scripts/k3s/deploy.sh vX.Y.Z`(k3s).

## 의존성 업데이트

Dependabot(`.github/dependabot.yml`)이 보안 수정은 바로, 나머지는 매주 월요일에 PR로 올린다. 일반 업데이트는 나온 지 7일이 지난 릴리스만 올린다(`cooldown`, 탈취된 패키지 릴리스는 대개 그 안에 발견되어 내려간다). npm은 minor·patch를 한 PR로 묶고, 메이저 버전은 따로 올린다. 대상은 npm, GitHub Actions(커밋 SHA로 고정), Dockerfile 베이스 이미지, `deploy/docker-compose.yml` 이미지다. 이미지는 태그와 digest(`name:tag@sha256:…`)로 고정한다. 같은 태그가 다른 이미지로 바뀌어도 서버에 들어오지 않고, Dependabot이 새 digest를 PR로 올린다. CI `Security` 잡은 런타임 의존성의 high 이상 advisory(`npm audit --omit=dev --audit-level=high`)와 커밋에 들어간 비밀값(gitleaks)을 막고, `docker` 잡은 이미지의 수정판이 있는 critical CVE(grype)를 막고, tools 이미지에 `.dockerignore` 허용 목록 밖의 파일·테스트·devDependencies가 없는지 본다. `Workflows · shell scripts` 잡은 워크플로(actionlint, 체크섬으로 고정한 릴리스)와 배포 셸 스크립트(`shellcheck -x`, 설정은 `.shellcheckrc`)를 검사한다. `Images` 워크플로(`.github/workflows/images.yml`)는 PR에서 Pi 클러스터용 linux/arm64 빌드를 QEMU로 확인하고, `main` push에서는 CI가 통과한 커밋의 amd64·arm64 이미지를 GHCR에 올리고, `v*` 태그는 그 이미지에 버전 태그를 붙이기만 한다(`docker buildx imagetools create`). CI `docker` 잡은 빌드한 이미지로 compose 스택을 띄워 `nginx -t`와 `/api/health`를 확인한다(`.github/scripts/compose-smoke.sh`). 올린 이미지에는 BuildKit의 SLSA provenance(`mode=max`)와 SBOM이 붙고, `actions/attest-build-provenance`가 워크플로의 OIDC 신원으로 서명한 provenance를 함께 저장한다(`gh attestation verify oci://<이미지>@<digest> --owner <owner>`로 확인). CI가 쓰는 PostgreSQL·Redis 이미지는 compose와 같은 digest여야 한다(`npm run check:ci-images`, compose를 올리는 Dependabot PR은 CI 쪽도 같이 바꿔야 통과한다). CodeQL은 저장소의 기본 코드 스캐닝 설정으로 돈다.
