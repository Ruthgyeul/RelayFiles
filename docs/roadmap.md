# 개선 로드맵 v2 (2026-12 전체 리뷰 후속)

## Context

- 이전 로드맵(2026-11 감사 후속)의 Phase 1–5와 후속 정리 A–F는 모두 끝났다. 해당 PR은 #142–#188이고, 내용은 CHANGELOG에 있다.
- 2026-12-03 전체 리뷰([reviews/2026-12-03-full-review.md](reviews/2026-12-03-full-review.md))에서 남은 결함과 개선점을 찾았다. 이 문서는 그 결과를 PR 단위 실행 계획으로 옮긴 것이다.
- 항목 ID(SRV-H1, FE-M2 등)는 리뷰 보고서의 ID다.

### 확정된 결정

| 항목 | 결정 |
|---|---|
| 컬러 테마 | 선택 기능을 없애고 **Slate Sky(`sky`) 하나로 고정** |
| 배포 방식 | **Compose 주력, k3s 유지, systemd 제거** |
| 서비스 범위 | **공개 가입 유지**: 가입 기본값은 OPEN으로 두고 한도·경고를 보강 |
| Pi 미디어 워커 | 보류: 손대지 않음 |
| 범위 | P0 결함 + P1 단기 개선 + P2 구조 정리. P3는 목록만 |
| 추가 요청 | 여러 파일 동시 업로드(3-12) |

## 진행 결과 (2026-12-06)

- 0-1부터 4-11까지 모든 항목의 PR이 나왔다. 각 항목 제목 옆의 링크가 그 PR이고, 두 번째 링크는 병합 뒤 Codex 리뷰 지적을 고친 후속 PR이다. cross-spawn 보안 패치는 [#195](https://github.com/Ruthgyeul/RelayFiles/pull/195)로 따로 냈다.
- 4-9의 TL-M6(브라우저 전용 패키지를 devDependencies로)은 tools 이미지 크기를 서버에서 잰 뒤 정한다.
- 사용자 결정이 남은 것([#204](https://github.com/Ruthgyeul/RelayFiles/pull/204) 리뷰): 만료 항목 삭제 뒤 tombstone 기록이 원자적이지 않은 점(실패하면 "expired" 대신 404), 스윕 중 Redis가 끊기면 큐에 넣지 못한 미디어가 창 밖으로 밀리는 점(`npm run media:backfill`로 복구).

## 진행 방법

- 위에서 아래 순서로 PR을 하나씩 진행한다.
- 브랜치는 `fix/…`·`feat/…`·`refactor/…`·`chore/…`·`docs/…`·`test/…`·`perf/…`로 `main`에서 만들고, base는 `main`, 병합은 Merge Commit이다.
- 각 항목의 제목을 그대로 커밋·PR 제목으로 쓴다.
- 끝난 항목은 제목 옆에 PR 링크를 적는다.
- 머지 전에 `npm run check`를 통과해야 한다. DB나 스토리지를 건드리면 `npm run test:integration`(CI integration job)도 통과해야 한다.
- 사용자가 보는 변경은 `CHANGELOG.md` Unreleased에 한 줄 적는다.
- 스키마를 바꿀 때는 expand → migrate → contract 순서를 따른다(`npm run check:migrations`).

## Phase 0: 계획 문서 반영

| PR | 내용 |
|---|---|
| 0-1 `docs(roadmap): plan v2 from the december review` — [#194](https://github.com/Ruthgyeul/RelayFiles/pull/194) | 리뷰 보고서(`docs/reviews/2026-12-03-full-review.md`)를 커밋한다. `docs/roadmap.md`를 이 계획(v2)으로 바꾼다. 끝난 이전 로드맵은 Context 한 줄로 줄인다. `docs/README.md`에 리뷰 보고서 링크를 추가한다 |

---

## Phase 1: 데이터·가용성 결함 (P0)

### 1-1 `test(integration): refuse to run against a production environment` (TL-H1) — [#196](https://github.com/Ruthgyeul/RelayFiles/pull/196) · [#234](https://github.com/Ruthgyeul/RelayFiles/pull/234)

- **문제**: 통합 테스트가 앱과 같은 `.env`를 쓴다. 서버 체크아웃에서 실행하면 운영 DB와 SSD를 건드릴 수 있다.
- **변경**: `test/integration-setup.ts`에서 `loadEnvConfig` 직후 다음 중 하나면 throw한다.
  - `NODE_ENV === "production"`
  - `POSTGRES_DB`가 `_test`로 끝나지 않음
  - `STORAGE_ROOT`가 배포 기본값(`/mnt/relayfilesDB`) 아래임
- 판정 함수는 `test/` 아래 순수 함수로 두고 단위 테스트를 붙인다.
- `.env.example`의 개발 기본 DB 이름, `deploy/docker-compose.dev.yml`, CI `integration` job의 env가 이 규칙을 만족하는지 확인하고 함께 맞춘다.
- **검증**: 단위 테스트, CI integration job

### 1-2 `fix(storage): compute disk paths under the folder locks` (SRV-H1) — [#197](https://github.com/Ruthgyeul/RelayFiles/pull/197) · [#235](https://github.com/Ruthgyeul/RelayFiles/pull/235)

- **문제**: 업로드·복사의 디스크 경로를 트랜잭션 밖에서 계산해, 해시나 스테이징 도중 상위 폴더 이름이 바뀌면 DB와 디스크가 어긋난다.
- **재사용**: `lockedLocationOf(tx, accountId, nodeId)` (`src/server/services/node/location.ts:19`)
- **변경**
  - `upload.service.ts` `placeUpload`: 트랜잭션 안의 `lockFolderForNames` 다음에 `lockedLocationOf(tx, owner.id, folder.id)`로 segments를 다시 계산한다. 경로가 없으면(폴더 삭제) 기존 실패 처리를 따른다. `ensureFolders`의 segments는 폴더 생성에만 쓴다.
  - `transfer.service.ts` 복사(`:144-189`)와 `moveNodes`(`:67`)도 같은 방식으로 대상 경로를 다시 계산한다.
  - `node-ops.service.ts` `renameNode`(`:45`)와 `deleteItems`(`:123`)는 원본 경로를 트랜잭션 안에서 다시 계산한다.
- **테스트**: `storage-races.int.test.ts` 방식으로 회귀 통합 테스트를 추가한다. 시나리오는 스테이징 중 상위 폴더 이름 변경, 같은 이름 폴더 생성, 업로드 완료 순서다. 단정은 두 가지다.
  - 파일이 DB 부모의 디스크 경로에 있다.
  - fsck 보고가 0건이다.
- **검증**: `tree-queries.int.test.ts`의 쿼리 수 검사가 깨지면 기대값을 갱신하고 그 이유를 PR 본문에 적는다.

### 1-3 `fix(dav): survive malformed hosts, long uploads and endless bodies` (SEC-M1, SRV-H2, SEC-L2) — [#198](https://github.com/Ruthgyeul/RelayFiles/pull/198) · [#232](https://github.com/Ruthgyeul/RelayFiles/pull/232)

`scripts/dav-server.mts`
- `new Request(new URL(incoming.url ?? "/", "http://dav.invalid"), …)`로 Host와 무관한 URL을 만든다.
- 리스너 본문 전체를 try/catch로 감싸고, 실패하면 400으로 답한다.
- `createServer({ requestTimeout: 0, headersTimeout: … })`로 바꾸고, idle은 `server.timeout`으로 제어한다.
- PROPFIND 본문은 인증 전 읽기를 멈추고 상한을 둔다.
- 종료할 때 `closeQueues()`를 호출한다.

`src/server/dav/respond.ts` `drainBody`
- 상한을 넘으면 413을 보내고 소켓을 닫는다.
- 401 응답에는 `Connection: close`를 붙인다.

정책 값과 Nginx
- 새 정책 값은 `src/config/policy`에 둔다: `DAV.bodyLimitBytes`, `DAV.headersTimeoutMs`, `DAV.idleTimeoutMs`.
- `deploy/nginx/templates/relayfiles-site.inc.template:192`의 `proxy_set_header Host $http_host`를 `$host`로 바꾼다. host 템플릿은 2-1에서 삭제한다.

검증
- 단위 테스트: 리스너에 잘못된 Host를 넣어도 프로세스가 살아 있고 400이 나온다. 상한을 넘는 본문은 413.
- 통합 테스트: `src/server/dav` 기존 테스트 방식으로 확인한다.

### 1-4 `fix(files): drag only the items the selection shows` (FE-H2) — [#199](https://github.com/Ruthgyeul/RelayFiles/pull/199)

- **문제**: 검색으로 숨겨진 선택 항목까지 드래그로 함께 이동한다.
- **변경**
  - `src/shared/hooks/useSelection.ts`: 공개 집합 `ids`를 지금 보이는 항목으로 제한한 `visibleIds`로 바꾼다. 또는 `items`에 없는 id를 정리한다.
  - `src/features/files/useDragMove.tsx:46`이 그 집합을 쓰게 한다.
  - 검색어가 바뀌면 다른 필터처럼 선택을 지울지는 기존 타입 필터의 동작(`FileManager.tsx:164`)에 맞춘다.
- **테스트**: `useSelection` 단위 테스트를 추가한다. e2e `file-ops.spec.ts`에 "선택 → 검색 → 드래그" 시나리오를 추가한다.

### 1-5 `fix(k3s): request resources and keep the database from eviction` (OPS-H1) — [#200](https://github.com/Ruthgyeul/RelayFiles/pull/200) · [#233](https://github.com/Ruthgyeul/RelayFiles/pull/233)

- **문제**: requests가 없어 N95(4코어)에 app과 worker를 함께 올리지 못하고, PostgreSQL이 BestEffort라 가장 먼저 축출된다.
- **변경**
  - `deploy/k3s/relayfiles.yaml.template`, `data.yaml.template`, `media.yaml.template`: 모든 컨테이너에 `requests`를 넣는다. 새 env는 `APP_CPU_REQUEST` 등 최소한으로 두고, 기본값은 `src/config/policy/deploy.ts`에 둔다.
  - app Deployment는 `strategy.rollingUpdate { maxSurge: 0, maxUnavailable: 1 }`로 바꾼다.
  - postgres에 PriorityClass를 준다(템플릿에 포함).
  - nginx에 resources와 `readOnlyRootFilesystem`, liveness probe를 추가한다.
  - 새 env는 `src/config/env/deploy.ts`, `.env.example`, `deploy/scripts/k3s/deploy.sh`의 KEY 목록에 함께 넣는다. `deploy-defaults.test.ts`가 일치를 검사한다.
- **검증**: `scripts/*.test.ts`, render 결과에 대한 `kubectl apply --dry-run=client`(가능하면). 운영에서는 `kubectl describe node`로 확인한다.

### 1-6 `fix(backup): log where the deploy user can write and flag stale dumps` (OPS-H2) — [#201](https://github.com/Ruthgyeul/RelayFiles/pull/201)

- **문제**: 문서의 cron 로그 경로(`/var/log/relayfiles`)에 배포 사용자가 쓸 수 없어 백업 명령 자체가 실행되지 않는다.
- **문서**: cron 예시를 모두 `"$DATA_DIR"/logs/backup.log`로 통일한다. 대상은 `docs/runbook.md:56,90,92,125`, `docs/deploy-k3s.md:84`, `docs/deploy-ubuntu.md:615`이다. 디렉터리를 만드는 명령도 적는다.
- **코드**: `npm run backup:verify`(`src/server/services/backup-check.service.ts`)가 최신 덤프가 정책 값 `BACKUP.maxDumpAgeHours`(예: 36)보다 오래되면 `ok=false`와 사유를 기록하게 한다. 그러면 기존 Status·Prometheus(`relayfiles_backup_check_ok`)에 그대로 드러난다.
- **동시 실행 방지(OPS-M8)**: `deploy/scripts/lib.sh`에 `with_lock`(`flock -n`)을 추가하고 다음 스크립트에서 호출한다: `release.sh`, `rollback.sh`, `backup.sh`, `offsite-backup.sh`, `k3s/deploy.sh`, `k3s/backup.sh`.
- **검증**: 단위 테스트(덤프 나이 판정), shellcheck(CI), `verify-backup` 통합 테스트

---

## Phase 2: 결정된 축소

### 2-1 `chore(deploy)!: remove the systemd deployment` — [#209](https://github.com/Ruthgyeul/RelayFiles/pull/209)

**삭제할 파일**
- `deploy/systemd/` 3개
- `deploy/scripts/systemd/` 6개
- `deploy/nginx/host/` 2개
- `docs/deploy-systemd.md`
- `scripts/nginx-parity.test.ts`. 비교할 두 번째 nginx 템플릿이 없어지므로 목적이 사라진다.

**정리할 코드**
- `scripts/deploy-defaults.test.ts`: systemd `install.sh` 케이스를 삭제한다.
- `scripts/render-template.mjs`: k3s `deploy.sh`가 계속 쓰므로 유지하고, 주석만 고친다.
- `deploy/scripts/lib.sh`: `dav_unit`, `STORAGE_USER`·`STORAGE_HOME`·`APP_BUNDLES` 같은 systemd 전용 헬퍼를 지운다. 다른 스크립트가 쓰는지 grep으로 확인한 뒤 지운다.
- `deploy/scripts/setup-ssd.sh`: `relayfiles` 계정 생성이 systemd 전용인지 확인하고, 전용이면 지운다. compose의 uid 10001 소유권은 유지한다.
- env `BUNDLE_KEEP`: `src/config/env/deploy.ts:43`, `.env.example:226`, `RETENTION.bundles`(`policy/deploy.ts:20`)에서 삭제한다.
- 주석 정리: `APP_MEMORY_MAX`, `DAV_MEMORY_MAX`, `*_STOP_GRACE_SEC`의 systemd 언급을 지운다.

**정리할 CI와 문서**
- `.github/workflows/ci.yml:100`의 shellcheck 대상에서 systemd 경로를 지운다.
- `CLAUDE.md` 명령어·배포 절, `README.md`, `docs/README.md`, `docs/architecture.md:275`, `docs/security.md`(systemd 하드닝 절), `docs/runbook.md`, `docs/deploy-ubuntu.md`(호스트 Nginx 예시와 방법 비교), `docs/upgrade/README.md`의 "8. systemd / k3s" 틀을 "k3s"로 바꾼다.
- `scripts/claude-md.test.ts`가 CLAUDE.md 명령 목록을 검사하므로 함께 맞춘다.

**이번 계획에서 사라지는 리뷰 항목**
- SEC-L4(systemd 쓰기 경로), OPS-M6 후반(체크아웃 시작 스크립트), systemd 유닛 의존성 Low, 포트 6000 예시, `deploy-systemd.md` 문서 불일치

**업그레이드 노트**: 다음 릴리스 노트(`docs/upgrade/v1.6.0.md`)에 systemd에서 Compose로 옮기는 절차를 적는다. 디스크와 `.env`는 그대로 쓰고, 유닛을 끄고, `setup-docker.sh`와 `release.sh`를 실행한다. CHANGELOG에는 "Removed"로 적는다.

### 2-2 `refactor(ui)!: one color theme (slate sky)` (THEME-1, expand 단계) — [#202](https://github.com/Ruthgyeul/RelayFiles/pull/202)

보고서 §3의 표가 변경 목록 원본이다. 요점은 다음과 같다.

- **토큰**: `src/shared/styles/themes.css`는 sky의 22개 변수만 `:root`에 남기고 파일 이름을 `tokens.css`로 바꾼다. import하는 `globals.css`도 고친다.
- **설정**: `src/config/theme.ts`는 `APP_WINDOW`만 남기고 `src/config/app-window.ts`로 이름을 바꾼다. 사용처는 `manifest.ts`, `layout.tsx`, `tokens.test.ts`다.
- **루트 HTML**: `layout.tsx`와 `global-error.tsx`에서 `data-theme`와 `currentTheme()`을 제거한다. 루트 레이아웃의 DB·Redis 의존이 사라진다.
- **서버와 API**: 삭제 대상은 다음과 같다.
  - `server-settings.service.ts`의 `currentTheme`, `setTheme`, `THEME_CACHE_KEY`, `serverSettings().theme`
  - `SETTINGS.themeCacheSec`
  - `contracts/server-settings.ts`의 `theme`과 `themeSchema`
  - `src/app/api/admin/settings/theme/`
  - `ServerConfig.theme`을 읽고 쓰는 repository 코드
- **UI**: 삭제 대상은 다음과 같다.
  - `features/admin/ThemeCard.tsx`와 그 사용처(`ServerPage.tsx`, `settings-api.ts`)
  - `UiCatalog.tsx`의 테마 칩과 `initialTheme`
  - `palette` 아이콘 등록(`shared/ui/icon/registry.ts:269`)
- **env**: `DEFAULT_THEME`를 `env/app.ts`, `.env.example`, `env.test.ts`에서 삭제한다.
- **유지할 것**
  - `domain/audit.ts`의 `"theme.set"` 라벨. 이미 기록된 행을 표시하기 위해서다.
  - `ServerConfig.theme` 컬럼. 아직 지우지 않고 `docs/upgrade/README.md`의 "예정된 contract" 표에 "`ServerConfig.theme` DROP"을 등록한다.
- **에러 페이지**: `scripts/error-pages.ts:18`의 정규식을 `:root`로 바꾼다. `npm run deploy:error-pages`의 결과 diff가 0이어야 한다(색이 같음).
- **테스트**: `tokens.test.ts`는 단일 `:root` 22개 변수와 `APP_WINDOW` 일치를 검사한다. 함께 고칠 곳은 다음과 같다.
  - `settings.int.test.ts`, `admin.int.test.ts:201`의 fixture action
  - e2e `server.spec.ts`(테마 절 삭제), `ui-catalog.spec.ts`, `shell.spec.ts:22`
- **문서**: `docs/design/spec.md`(10 테마 → 1), `docs/api.md:214`, `README.md:22`, `palette.ts`와 `globals.css` 주석, CHANGELOG(Removed).
- **검증**: `check:bundle`(CSS 감소), e2e 전체(색 회귀는 a11y·ui-catalog spec이 확인)

> 다음 릴리스: `ServerConfig.theme` contract 마이그레이션 PR을 낸다(이번 계획 밖의 한 줄 PR. 기존 HealthDaily contract와 같이 묶어도 된다).

---

## Phase 3: 운영·보안 하드닝 (P1)

| PR | 내용 | 대상 |
|---|---|---|
| 3-1 `fix(jobs): re-queue lost scans and media, skip unscanned files` (SRV-M1, M2, M8) — [#204](https://github.com/Ruthgyeul/RelayFiles/pull/204) | 매일 정리에 sweeper 단계를 추가한다: 썸네일 없는 처리 대상, `BACKFILL.pendingScanHours`보다 오래된 `PENDING` 스캔을 다시 큐에 넣는다. `mediaWithoutThumbs`와 `processMedia`에 `scanState NOT IN ('PENDING','FAILED')` 조건을 넣는다. `runMaintenance`와 `runCleanup`의 각 단계를 try로 격리하고 실패를 `recordCleanup`에 남긴다. `retireLinks`는 `deleteItems` 뒤로 옮긴다 | `jobs/maintenance.ts`, `jobs/queue.ts`, `repositories/node-backfill.repo.ts`, `media/process.ts`, `admin.service.ts:108` |
| 3-2 `fix(db): fail fast on write holds, bound queries and tree walks` (SRV-M3, M4) — [#208](https://github.com/Ruthgyeul/RelayFiles/pull/208) | 쓰는 쪽 공유 잠금에 `SET LOCAL lock_timeout`(정책 값)을 걸고, 시간 초과(SQLSTATE 55P03)를 `STORAGE_BUSY` 503으로 매핑한다. 연결 옵션으로 `statement_timeout`과 `idle_in_transaction_session_timeout`을 설정한다(앱과 스크립트 값 분리). 풀 `max`를 env로 노출한다. 재귀 CTE에 `depth < STORAGE.maxFolderDepth + 1` 가드를 넣는다. 원시 SQL의 `now()`는 `now() AT TIME ZONE 'UTC'`로 통일한다 | `server/db/client.ts`, `db/errors.ts`, `repositories/node-tree.repo.ts`, `node.repo.ts:245,360,374`, `volume.service.ts` |
| 3-3 `fix(uploads): count link uploads in the placing transaction` (SRV-M9, M5 일부) — [#205](https://github.com/Ruthgyeul/RelayFiles/pull/205) | `recordRequestUpload`를 `placeUpload` 트랜잭션 안으로 옮긴다. `assertItemRoom`에 `tx`를 넘긴다. `reserveSpace`가 `budgetsOf`를 두 번 부르던 것을 한 번으로 줄인다(배치 단위 캐시) | `upload/tus.ts`, `upload.service.ts`, `space.service.ts` |
| 3-4 `feat(auth): warn on open sign-up without a total quota, limit sign-ups per network` (SEC-L1, L3, L5) — [#207](https://github.com/Ruthgyeul/RelayFiles/pull/207) | 공개 가입은 유지한다. `env:check --production`이 `ANON_TOTAL_QUOTA_GB`가 비어 있으면 경고한다. Server 페이지의 가입 카드에도 "OPEN + 전체 한도 없음" 경고를 띄운다(`SignupCard.tsx`). `allowSignup`에 네트워크 단위(/24, /48) 한도 `SIGNUPS_PER_NETWORK_HOUR`를 추가한다. 공유·업로드 링크 비밀번호 최소 길이(정책 값, 예: 8)를 contracts와 UI 문구에 둔다. `env:secrets`가 `PROXY_SHARED_SECRET`도 출력하고, `setup-docker.sh`는 비어 있으면 생성을 안내한다. `env-check`의 unknown-key 접두사 목록도 보강한다(TL-L3) | `scripts/env-check.mts`, `scripts/env-secrets.mjs`, `login-limiter.ts`, `contracts/nodes.ts:162`, `collections.ts:20`, `file-requests.ts:15` |
| 3-5 `fix(nginx): cap request bodies outside uploads, secure x-accel responses` (OPS-M4, Low) — [#210](https://github.com/Ruthgyeul/RelayFiles/pull/210) | `location /`에 `client_max_body_size 1m`을 두고, 100m은 tus·dav·API v1 업로드 location에만 둔다(필요한 경로를 grep으로 확정). X-Accel 내부 location에 `add_header Content-Security-Policy "default-src 'none'; sandbox"`, `X-Frame-Options`, `Referrer-Policy`를 `always`로 붙인다. compose nginx에 `tmpfs /var/cache/nginx:size=…`, `mem_limit`, `limit_conn`을 추가한다(값은 env와 policy). k3s nginx도 같게 한다 | `deploy/nginx/templates/*`, `deploy/docker-compose.yml`, `deploy/k3s/relayfiles.yaml.template` |
| 3-6 `perf(db): tune postgres for the n95` (OPS-M5) — [#211](https://github.com/Ruthgyeul/RelayFiles/pull/211) | compose와 k3s의 postgres에 `command: -c shared_buffers … effective_cache_size … work_mem … maintenance_work_mem`(env와 기본값), `shm_size`, `stop_grace_period: 60s`를 둔다. Redis 비밀번호는 argv 대신 ACL 파일이나 config로 넘긴다(I-5) | `deploy/docker-compose.yml`, `deploy/k3s/data.yaml.template`, `src/config/env/deploy.ts` |
| 3-7 `fix(deploy): safe rollbacks` (OPS-M2) — [#212](https://github.com/Ruthgyeul/RelayFiles/pull/212) | `rollback.sh`와 `k3s/deploy.sh --rollback`(마이그레이션 Job 생략)에 사전 검사를 넣는다: 대상 릴리스가 모르는 contract 마이그레이션이 `_prisma_migrations`에 있는지, 볼륨 `layoutVersion`이 대상 코드보다 높은지. 검사는 `tools` 이미지의 작은 스크립트(`scripts/rollback-check.mts`)로 한다. 문서 롤백 절차를 `rollback.sh` 하나로 통일한다(`upgrade/v1.5.0.md:264`) | `deploy/scripts/rollback.sh`, `deploy/scripts/k3s/deploy.sh`, `docs/*` |
| 3-8 `fix(deploy): light worker healthcheck, drop smartmontools` (OPS-M6, Low) — [#213](https://github.com/Ruthgyeul/RelayFiles/pull/213) | worker 헬스를 tsx 없는 `.mjs`(Redis heartbeat 키 하나만 읽기)로 바꾼다. 쓰지 않는 `smartmontools`를 Dockerfile에서 제거하고, smartctl 관련 코드와 문서를 정리한다. release 헬스 확인 주소를 `NGINX_LISTEN_HOST`에 맞춘다. 작업 트리가 더러우면 release를 거부한다. 대기 중인 마이그레이션이 없으면 점검 모드를 건너뛴다 | `scripts/worker-health.mts`, `Dockerfile:58`, `deploy/scripts/release.sh`, `lib.sh` |
| 3-9 `fix(ui): toasts that read errors, an error page inside the shell` (FE-M2, M3) — [#206](https://github.com/Ruthgyeul/RelayFiles/pull/206) · [#231](https://github.com/Ruthgyeul/RelayFiles/pull/231) | `NoticePill`에 `tone: "success" \| "error"`를 둔다. error는 `role="alert"`, 긴 표시 시간(정책 값), 닫기 버튼을 갖는다. live region을 상시 마운트하고 320px에서 줄바꿈을 허용한다. `(app)/error.tsx`를 추가하고 `/d/[linkId]/loading.tsx`를 추가한다. `notify(errorMessage(...))` 호출을 error tone으로 바꾼다 | `shared/ui/NoticePill.tsx`, `features/shell/Toasts.tsx`, `useNotice.ts`, `src/app/(app)/error.tsx` |
| 3-10 `perf(files): keep large folders responsive` (FE-H1, M1) — [#214](https://github.com/Ruthgyeul/RelayFiles/pull/214) | 1단계: `now`를 행 props에서 빼고, `useSyncExternalStore` 공용 시계(만료 태그만 구독)를 `src/shared/hooks/useClock.ts`에 둔다. 2단계: 실시간 이벤트에 폴더 id를 싣고 관계없는 화면은 refresh하지 않는다(`useLiveRefresh.ts`). 3단계: `useAllFiles`·`usePhotoTimeline`이 refresh 때 불러온 범위를 다시 읽거나 첫 페이지를 병합한다. 4단계: `large-folder.spec.ts`를 5천 개로 키운다. 폴더 키셋 페이지네이션이나 가상화는 측정 뒤 별도 PR로 판단한다 | `features/files/useListPage.ts`, `NodeRow.tsx`, `FileManager.tsx`, `useAllFiles.ts`, `usePhotoTimeline.ts` |
| 3-11 `fix(ci): promote tested images, smoke test, nginx -t` (OPS-M3, I-10) — [#215](https://github.com/Ruthgyeul/RelayFiles/pull/215) | 태그에서는 `sha-<12>` 이미지를 `imagetools create`로 승격만 한다(다시 빌드하지 않음). docker job에 buildx 캐시(gha)를 쓴다. compose 스모크 테스트(`/api/health`)를 추가한다. 렌더링한 템플릿에 `nginx -t`를 돌린다. `cli/`에도 `npm audit`을 돌린다. publish job의 checkout에 `persist-credentials: false`를 준다. 네이티브 arm 러너 전환은 저장소 공개 여부를 확인한 뒤 결정한다 | `.github/workflows/ci.yml`, `images.yml` |
| 3-12 `feat(uploads): send several files at once` (FE-M12, **사용자 요청 추가**) — [#203](https://github.com/Ruthgyeul/RelayFiles/pull/203) | 아래 "3-12 상세" | `src/features/transfers/upload-runner.ts`, `src/config/policy/files.ts`, `useUploads.ts`, `features/file-requests/RequestUploader.tsx`, `TransfersPanel` |

### 3-12 상세: 여러 파일 동시 업로드 (사용자 요청)

**현재 동작**
- `BatchUploader`(`src/features/transfers/upload-runner.ts`)는 `index`, `current`, `settled` 하나로 파일을 한 개씩 순서대로 보낸다.
- 파일이 끝나면(`onSuccess`·`onError`) `next()`가 다음 파일을 시작한다.

**서버 쪽은 바꿀 것이 없다.** 이미 동시 업로드를 처리한다.
- 배치는 slot 단위로 동작하고 순서에 의존하지 않는다(`src/server/upload/batches.ts` `claimSlot`, metadata `index`).
- 공간 예약은 Lua로 원자적이다(`upload/reservations.ts`).
- 같은 폴더를 동시에 만들거나(`ensureFolders`의 `retryOnUniqueViolation`) 같은 이름이 충돌해도(`lockFolderForNames`) 처리된다.
- 업로드 링크의 파일 수·바이트 한도도 예약 방식이다(`upload/request-uploads.ts`).

**정책 값**
- `UPLOAD.parallelFiles: 3`을 `src/config/policy/files.ts`에 추가한다.
- 클라이언트 상수다. 서버 설정이나 env로 바꿀 필요가 생기면 `useShell().config`로 넘긴다(이번에는 하지 않음).

**러너 변경** (공개 API `start` / `pause` / `resume` / `cancel` / `cancelFile`과 이벤트 시그니처는 유지)
- 상태를 다음으로 바꾼다.
  - `nextIndex`: 다음에 시작할 slot
  - `active: Map<slot, { upload, sent, settled }>`
  - `finishedBytes`
  - `claiming: Set<uploadId>`
- `pump()`: `active.size < parallelFiles`인 동안 건너뛴(`skipped`) slot을 넘기며 새 파일을 시작한다. `active`가 비고 남은 파일이 없으면 `onComplete`를 부른다.
- `onProgress`: `finishedBytes + Σ active.sent`를 보낸다. 파일별 `onFileProgress(slot, sent)`는 그대로다.
- `pause()`: 모든 active를 `abort()`한다.
- `resume()`: 이미 settle된 active를 각각 `start()`하고, 빈 칸은 `pump()`로 채운다.
- `cancel()`: 모든 active를 `abort(true)`한다.
- `cancelFile(slot)`
  - 아직 시작 전: `skipped`에 추가
  - active: 그 업로드만 `abort(true)`하고 `pump()`
  - 끝난 파일: false
- `continueOnError`가 없을 때 한 파일이 실패하면, 나머지 active를 `abort()`(서버 상태 보존)하고 `onError`를 한 번만 보낸다. 이어 올리기 경로가 유지된다.
- **이어 올리기 경합**: 같은 파일 두 개가 동시에 settle하면 같은 이전 업로드 후보를 잡을 수 있다. 후보를 `claiming`에 **await 전에 동기로** 넣고, `resumeCandidates`가 `claimed ∪ claiming`을 제외하게 한다. 서버 `claimSlot`이 최종 방어선이다.
- 0바이트 파일과 큰 파일이 섞여도 동작한다. 0바이트 파일은 POST로 끝난다.

**UI**
- 파일별 상태 목록은 이미 slot 단위다(`FileEvents`). "sending"인 행이 여러 개 생기는 것만 확인한다. 재사용하는 hook과 컴포넌트는 `useUploads.ts`, `TransfersPanel`이다.
- 업로드 링크 방문자(`RequestUploader.tsx`)에도 같은 러너가 적용된다.

**Nginx 한도 확인**
- tus 한도는 `NGINX_TUS_RATE_PER_MIN=600`, `NGINX_TUS_BURST`다.
- 작은 파일을 3개씩 보내면 요청 빈도가 약 3배가 된다. 429는 `Retry-After`로 재시도되지만 체감 속도가 떨어질 수 있다.
- 작은 파일 1,000개를 시험해 보고, 필요하면 기본 rate와 burst를 올린다. 기본값은 `src/config/env/deploy.ts`, `.env.example`, compose, k3s를 함께 바꾸고 `deploy-defaults.test.ts`로 검사한다.

**테스트**
- 새 `upload-runner.test.ts`: `vi.mock("tus-js-client")`로 가짜 Upload를 둔다(TL-L5도 함께 해소). 확인할 것은 다음과 같다.
  - 최대 3개만 동시에 실행
  - 합산 진행률
  - 하나가 끝나면 다음 파일 시작
  - pause와 resume
  - 시작 전·실행 중 파일별 취소
  - `continueOnError`의 있고 없음
  - 같은 파일 두 개의 이어 올리기 후보 중복 방지
- e2e `uploads.spec.ts`: 파일 여러 개를 업로드하는 동안 동시에 "sending" 상태가 2개 이상 보이는지(route 지연으로 재현), 모든 파일이 목록에 나타나는지, 폴더 업로드(`webkitdirectory`) 구조가 유지되는지 확인한다.
- integration: 기존 `uploads.int.test.ts`에 같은 배치의 slot을 역순·동시에 마무리하는 케이스를 추가한다. 서버가 순서와 무관한지 고정하기 위해서다.
- CHANGELOG: "Uploads send up to 3 files at once".

---

## Phase 4: 구조 정리 (P2, 동작 변화 없음)

| PR | 내용 |
|---|---|
| 4-1 `chore(env): keep defaults out of .env.example` (TL-M1) — [#225](https://github.com/Ruthgyeul/RelayFiles/pull/225) | 기본값이 있는 키 약 99개를 `# KEY=default` 주석으로 바꾼다. 섹션은 "필수 5개 / 자주 바꿈 / Compose / k3s / 오프사이트·알림"으로 다시 나눈다. `env.test.ts`의 키 집합 대조는 주석 키까지 포함하게 바꾼다. 업그레이드 노트에 "기존 `.env`의 기본값 줄은 지워도 된다"는 안내와 확인 명령을 넣는다 |
| 4-2 `refactor(contracts): one source for api schemas and enums` (TL-M2, M3) — [#216](https://github.com/Ruthgyeul/RelayFiles/pull/216) | `contracts/api-v1-routes.ts:47,106,146`이 라우트가 실제로 파싱하는 스키마 객체를 참조하게 한다. 응답 스키마 5개를 `api-v1.test.ts` 동등성 검사에 추가한다. domain에 `NODE_KINDS`·`VISIBILITIES`를 `as const`로 두고 contracts의 `z.enum` 3벌을 교체한다. `npm run openapi`의 diff가 0인지 확인한다 |
| 4-3 `refactor(config): move scattered constants into policy` (TL-M4, FE Low) — [#217](https://github.com/Ruthgyeul/RelayFiles/pull/217) | 다음 상수를 `config/policy`로 옮긴다: `HEALTH_POLL_MS`, `ACCOUNT_TOAST_MS`, `NOTICE_MS`, `RETRY_DELAYS_MS`, `PAGE_SIZE` 2곳, `QR_SIZE_PX` 2곳, `RENEWALS_PER_LEASE` 2곳, `STORAGE_WARN_RATIO`(`QUOTA.meterDangerPercent`로 대체), `MS_PER_SECOND`(`MS.second`). `PERCENT = 100` 9곳은 `shared/lib` 상수 하나로 모은다. env 스키마 안의 리터럴 기본값도 policy로 옮긴다 |
| 4-4 `refactor(server): split node repo, break the upload cycle, one write helper` (SRV Low) — [#226](https://github.com/Ruthgyeul/RelayFiles/pull/226) | `node.repo.ts`(377줄)를 `node-search.repo.ts`와 `node-share.repo.ts`로 나눈다. `upload.service ↔ upload/tus` 순환을 끊는다(공용 부분을 `upload/` 쪽 모듈로). `withAccountWrite(owner, driver, fn)` 헬퍼로 14곳을 교체한다. `findVolume` + `STORAGE_OFFLINE` 8곳을 `requireVolume()`으로 교체한다. `services/` 이름 규칙에 맞게 파일 이름을 바꾸거나 `services/node/` 하위 폴더로 옮긴다. `isProcessedKind`를 domain으로 옮긴다. `deleteCollectionsOf`(미사용)와 불필요한 export를 삭제한다. `logger.redact`가 Error의 `code`·`cause`를 보존하게 한다 |
| 4-5 `chore(lint): enforce domain purity, floating promises, server cycles` (TL-L1, L8, SRV Low) — [#221](https://github.com/Ruthgyeul/RelayFiles/pull/221) · [#230](https://github.com/Ruthgyeul/RelayFiles/pull/230) | `src/domain/**`에 `no-restricted-imports`(react, next, @prisma, node:, ioredis 등)를 건다. `@typescript-eslint/no-floating-promises`를 켠다(시험 실행에서 지적 7건, 모두 처리). `check-feature-cycles`가 동적 `import()`를 보고 `src/server` 순환도 검사하게 넓힌다. `src/proxy.ts`가 쓰는 `features/errors/presets`를 `shared`로 옮긴다(TL-L2) |
| 4-6 `chore(dx): fast and full checks` (TL-M7) — [#222](https://github.com/Ruthgyeul/RelayFiles/pull/222) | `check:fast`(typecheck·lint·test·정적 검사)는 `node:child_process`를 쓰는 작은 `scripts/run-parallel.mjs`로 병렬 실행한다(새 의존성 없이). `check`는 `check:full`의 별칭으로 둔다. `check:cli`는 `cli/node_modules`가 없으면 `npm --prefix cli ci`를 먼저 실행한다. CLAUDE.md와 `claude-md.test.ts`도 맞춘다 |
| 4-7 `refactor(files): a shared file-list kit` (FE-M7, Low) — [#227](https://github.com/Ruthgyeul/RelayFiles/pull/227) | `features/file-list/`를 새로 만들어 `FileList`, `ListChrome`, `Toolbar`, `PathBar`, `useListPage`, `usePrefs`, `useListKeyboard`, `ItemButtons`, `SearchBox`를 옮긴다. `ActionMenu`는 `shared/ui`로 옮긴다. `AllFilesPage`의 메뉴 상태를 `useItemMenu`로 통일한다. `routes.ts`에 `fileInFolderHref`·`shareFolderHref`를 추가해 5곳을 교체한다. typedRoutes 우회 캐스트(`as Route`)를 제거한다. `check:cycles`와 boundaries 규칙이 통과해야 한다 |
| 4-8 `perf(ui): lazy dialogs, stable view prefs` (FE-M4, M5, Low) — [#229](https://github.com/Ruthgyeul/RelayFiles/pull/229) | `useFileDialogs`와 `useFolderTools`의 다이얼로그를 `lazy()` + key를 준 조건부 마운트로 통일한다. `usePrefs`를 `useSyncExternalStore` + localStorage로 바꾸고 `queueMicrotask` 우회 3곳을 제거한다. `document.css`를 뷰어로 옮긴다. 스켈레톤에 `motion-reduce`를 적용한다. `useHealth`·`usePing`이 숨겨진 탭에서 멈추게 한다. `bundle-budget.json`의 한도를 측정값에 맞춰 낮춘다 |
| 4-9 `chore(deps): monthly updates and audit` (§11) — [#228](https://github.com/Ruthgyeul/RelayFiles/pull/228) | `npm audit fix`(minimatch, cross-spawn)를 하고, #189에서 빠진 패치·마이너 업데이트를 마저 한다(`npm outdated` 기준). TypeScript 7, Prisma 8, jsdom 31, @types/node 26은 보류한다. CLAUDE.md 스택 표의 버전을 갱신한다. 브라우저 전용 패키지를 devDependencies로 옮기는 것(TL-M6)은 tools 이미지 크기를 측정한 뒤 이 PR에서 결정한다(audit 범위 조정 포함) |
| 4-10 `chore(storage): drop the reserved s3 driver, verify versions on moves` (SRV §4.4, M6) — [#223](https://github.com/Ruthgyeul/RelayFiles/pull/223) · [#230](https://github.com/Ruthgyeul/RelayFiles/pull/230) | `StorageDriver.S3` enum 예약을 삭제한다. enum 값 삭제는 contract에 해당하므로 사용 행이 0건임을 확인하는 마이그레이션을 쓴다. 볼륨 이동에서 `versions`를 asset과 분리하고 SHA를 대조한다 |
| 4-11 `docs: fix drift, add security policy and pr template` (OPS-M7, Low) — [#224](https://github.com/Ruthgyeul/RelayFiles/pull/224) | 문서 불일치를 정리한다: cloudflared 버전, 호스트 nginx 예시, 태그 길이, Ubuntu 버전 표기를 "26.04 LTS 권장, 24.04 지원"으로 통일. `SECURITY.md`와 `.github/PULL_REQUEST_TEMPLATE.md`를 추가한다. `LICENSE`는 사용자 확인 뒤 추가한다. DR 런북 한 장(`docs/runbook.md` 안의 절)을 쓰고 README에 배포 방식 선택 안내를 넣는다 |

---

## 이번 계획에서 제외 (P3, 목록만)

**보안·무결성**
- SRV-M7 해시 스크럽
- SRV-M10 Pi 워커 메모리(Pi 보류 결정)
- 스키마 CHECK·복합 FK 보강
- I-3, I-4, I-6, I-7, I-9 심층 방어
- LUKS TPM2 언락

**프론트 기능**
- FE-M6 URL 상태
- FE-M8 Move 다이얼로그 개선
- FE-M9 목록·모달 a11y
- FE-M10 낙관적 갱신
- FE-M11 reactCompiler

**CLI**
- TL-M5 CLI 견고성

**신규 기능**
- 모바일 제스처, `navigator.share`, 붙여넣기 업로드, 우클릭 메뉴, Photos 개선
- VAAPI 하드웨어 인코딩, RED 지표, 파일 활동 로그

**기타**
- `--t5` 대비 조정(디자인 결정 필요)
- GHCR 이미지를 pull하는 Compose release

---

## 핵심 재사용 지점

| 쓸 곳 | 재사용할 것 |
|---|---|
| 1-2 경로 재계산 | `lockedLocationOf`, `lockAncestorChain` (`src/server/services/node/location.ts`) |
| 스토리지 변경 트랜잭션 | `withStorageTransaction`, `UndoStack` |
| 동시성 회귀 테스트 | `storage-races.int.test.ts` |
| 쿼리 수 고정 | `test/query-counter.ts` |
| route 통합 테스트 | `test/route-call.ts` |
| 백업 덤프 나이 판정 | `backup-check.service.ts`의 `verifyBackup`, `latestBackupCheck`(Status·Prometheus 노출) |
| 셸 스크립트 공통 | `deploy/scripts/lib.sh`의 `env_value`, `keep_count`, `log` |
| UI 상태·포커스 | `useApiQuery`, `useDialogFocus`, `useViewport`(`useSyncExternalStore` 예시) |
| 에러 응답 | `src/server/http/api-error.ts`의 `ApiError("STORAGE_BUSY")` |

## 검증 (계획 전체)

- PR마다 `npm run check`를 통과한다. 스토리지와 DB를 건드리는 PR(1-1, 1-2, 1-3, 1-6, 2-2, 3-1~3-4, 3-12, 4-4, 4-10)은 CI integration job도 통과해야 한다.
- 배포 PR(1-5, 1-6, 2-1, 3-5~3-8, 3-11)은 CI의 `scripts`(actionlint·shellcheck)와 `docker` job을 통과해야 한다.
- Phase 1과 2가 끝나면 N95에서 운영 리허설을 한다.
  - Compose `release.sh` → `rollback.sh`
  - 일부러 잘못된 Host로 DAV 요청을 보내 프로세스가 살아 있는지 확인
  - 2GB 이상 WebDAV PUT
  - 백업 cron 로그가 생기는지, `backup:verify`가 오래된 덤프를 잡는지
  - k3s가 있다면 `kubectl describe node`로 Pending Pod가 없는지
- 2-2 뒤에는 화면 색 회귀가 없어야 한다. ui-catalog e2e 스크린샷을 전후로 비교하고 `deploy/error-pages` diff가 0이어야 한다.
- Phase 4는 동작이 바뀌지 않아야 한다. e2e, 쿼리 수 검사, 커버리지 임계값(`vitest.config.mts`)이 그대로여야 한다.
