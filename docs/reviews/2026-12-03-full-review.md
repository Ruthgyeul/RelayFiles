# RelayFiles 전체 리뷰 보고서 (2026-12-03)

> 목적: 수정 계획서 작성을 위한 근거 자료. 코드는 수정하지 않았다.
> 기준 커밋: `77d597c` (v1.5.0, PR #188 머지 직후) · 대상: 추적 파일 1,133개, `src` 약 64k줄

## 0. 검토 방법

- 영역 5개를 병렬로 정독했다: ① 보안 ② 서버·데이터 ③ 프론트엔드 ④ 도메인·계약·설정·툴링·테스트·CLI ⑤ 배포·CI·문서.
- 실제로 실행한 것:
  - `typecheck`, `lint`, unit 테스트, `check:*` 정적 검사, `npm outdated`, `npm audit`
  - 재현 실험: DAV 크래시, Node `requestTimeout`, proxy matcher와 퍼센트 인코딩 우회
- 실행하지 못한 것:
  - `build`, e2e, integration 테스트(PostgreSQL·Redis 없음)
  - docker와 nginx 실동작(docker 데몬 없음)
  - knip(외부 패키지 실행이 거부됨)
- 이 컨테이너는 Node 22다(프로젝트 요구는 24). 이 차이로 실패한 명령은 없었다.
- 표기
  - **✓**: 리뷰어 보고 후 내가 코드를 직접 다시 확인했다.
  - **(확인 필요)**: 정적 분석만 했고 동작으로 검증하지 않았다.

### 실행 결과 요약

| 명령 | 결과 |
|---|---|
| `npm run typecheck` | 통과 (21s) |
| `npm run lint` | 통과, 경고 0 (30s). 시간의 28%를 `import/no-cycle`이 쓴다 |
| `npm run test` | 통과: 124파일, 765테스트 (20s) |
| `check:emoji` · `cycles` · `migrations` · `changelog` · `openapi` · `ci-images` | 모두 통과 |
| `check:cli` | **실패**: `cli/node_modules` 없음. 클론 직후 `npm run check`가 항상 이 단계에서 실패한다 (TL-M7) |
| cli `node --test` | 18/18 통과 |
| `npm audit` (전체) | 10건: moderate 9(eslint·typescript-eslint의 minimatch, 개발 전용), critical 1(아래) |
| `npm audit --omit=dev` | critical 1: `cross-spawn` 7.0.6 (prisma → @prisma/dev → foreground-child). **Windows 배치 파일에만 해당**해서 Linux 운영에서는 영향 없음. `npm audit fix`로 해결 |

---

## 1. 총평

188개 PR과 두 번의 감사·로드맵(`docs/roadmap.md`)을 거친 코드베이스라 기본기가 매우 좋다. 기존 로드맵 Phase 1~5와 후속 A~F는 모두 끝났다.

- 레이어 규칙을 lint로 강제한다. 기능 사이 순환이 없고, 쿼리는 repository에만 있다.
- 서버 파일은 모두 `server-only`로 시작한다.
- 테스트는 단위 191개, 통합 62개다.
- 보안 설계는 문서와 일치하며, 홈랩 수준을 크게 넘는다.

남은 비용은 다음 세 곳에서 나온다.

1. **동시성·경계 조건의 실제 결함 몇 개**
   - 업로드·복사 경로를 트랜잭션 밖에서 계산한다.
   - WebDAV 프로세스가 크래시하거나 타임아웃으로 끊긴다.
   - 드래그 선택이 화면과 어긋난다.
2. **운영 기본값의 빈틈**
   - k3s 리소스 requests가 없다.
   - 백업 cron의 로그 권한이 맞지 않는다.
   - 통합 테스트에 운영 DB 차단 장치가 없다.
3. **"한 가지를 여러 벌" 유지하는 구조**
   - 배포 방식 3종, nginx 2벌, env 기본값 3벌, `.env.example`이 기본값을 고정한다.
   - 테마가 10종이다. 사용자 결정으로 1종만 남긴다.

### 관점별 평가

| 관점 | 평가 | 근거 |
|---|---|---|
| 지속 가능성 | 상 | 문서와 코드가 맞고, 정적 검사가 많고, expand/contract 마이그레이션 규율이 있다. 감점: 배포 3종 중복, `.env.example`의 기본값 고정(99개 키) |
| 확장성 | 중상 | 미디어 작업, 프로브, 액션 레지스트리는 확장이 쉽다. S3 백엔드와 OIDC 인증은 사실상 재설계가 필요하다(§4.4) |
| 가독성 | 상 | 컴포넌트가 200줄을 넘는 곳이 1개(`FileManager.tsx` 211줄)다. 감점: 줄 수를 맞추려고 한 줄을 길게 쓴 곳이 있다(`NodeRow.tsx` 최대 344자) |
| 파일 구조 | 중상 | `src/app`·`features`·`shared`·`domain`·`server`가 명확하다. 감점: `features/files`(57파일)가 사실상 공용 목록 키트가 됐다. `services/` 이름 규칙에서 벗어난 파일이 있다 |
| 보안 | 상 | Critical·High 없음. Medium 1건(DAV DoS), 나머지는 기본값 하드닝과 심층 방어 |

---

## 2. 우선순위 요약 (수정 계획서용)

ID 접두사는 다음 영역을 뜻한다. `THEME` 사용자 결정 / `SEC` 보안 / `SRV` 서버·데이터 / `FE` 프론트 / `TL` 도메인·툴링·테스트·CLI / `OPS` 배포·CI·문서

### P0: 바로 고칠 결함 (데이터·가용성)

| ID | 제목 | 근거 |
|---|---|---|
| SRV-H1 ✓ | 업로드·복사 대상 경로를 트랜잭션 밖에서 계산함 → DB와 디스크 불일치, 큰 업로드 유실 | `src/server/services/upload.service.ts:136-138, 200-221`, `transfer.service.ts:144-189` |
| SEC-M1 ✓ | 비정상 `Host` 헤더 하나로 WebDAV 프로세스가 종료됨(인증 불필요 DoS) | `scripts/dav-server.mts:31` |
| SRV-H2 | WebDAV `requestTimeout` 기본값 300초 → 5분 넘는 PUT이 끊김 | `scripts/dav-server.mts:22` |
| FE-H2 ✓ | 검색 중 숨겨진 선택 항목까지 드래그로 이동함 | `src/features/files/useDragMove.tsx:46`, `src/shared/hooks/useSelection.ts:37` |
| TL-H1 ✓ | 통합 테스트에 운영 DB·SSD 차단 장치가 없음 | `test/integration-setup.ts:1-4` |
| OPS-H2 | 문서의 백업 cron이 로그 디렉터리 권한 때문에 실행되지 않음 | `docs/runbook.md:56,90`, `docs/deploy-k3s.md:84` |
| OPS-H1 ✓ | k3s에 requests가 없어 N95(4코어)에 배포되지 않을 수 있음. PostgreSQL이 BestEffort라 가장 먼저 축출됨 | `deploy/k3s/relayfiles.yaml.template:100-101,166-167`, `data.yaml.template` |

### P1: 사용자 결정 사항 + 단기 개선

| ID | 제목 |
|---|---|
| THEME-1 | **컬러 테마 선택 기능 제거, Slate Sky(`sky`) 단일 고정** (§3) |
| SRV-M1, M2 | 스캔·미디어 큐 재등록 sweeper, backfill의 `scanState` 필터 |
| SRV-M3, M4 | advisory lock 대기 fail-fast, `statement_timeout`, 재귀 CTE 깊이 가드 |
| SRV-M8 | 매일 정리 작업의 단계별 격리 |
| SEC-L1, L2 | 열린 가입 + 익명 한도 없음 경고, DAV 인증 전 본문 상한 |
| FE-H1 | 큰 폴더: 행 props에서 `now`를 빼고 페이지네이션이나 가상화 |
| FE-M1, M2, M3 | 갱신과 페이지 병합, 토스트 UX·a11y, `(app)/error.tsx` |
| OPS-M4, M5 | nginx 본문 버퍼(tmpfs) 제한, PostgreSQL 튜닝 |
| OPS-M2 | 롤백 사전 검사와 k3s `--rollback` |

### P2: 구조 정리 (동작 변화 없음)

| ID | 제목 |
|---|---|
| OPS-M1 | 배포 방식 축소(Compose를 주력, systemd는 동결 또는 제거, k3s는 조건부) **← 사용자 결정 필요** |
| TL-M1 | `.env.example`에서 기본값 키를 주석으로 바꾸고 섹션 재구성 |
| TL-M2, M3 | OpenAPI 스키마 단일 원천, contracts와 domain의 enum 중복 제거 |
| TL-M4, FE-Low | 흩어진 정책 상수를 `config/policy`로 이동 |
| TL-M7 | `check:fast`(병렬)와 `check:full` 분리 |
| FE-M7 | `features/file-list` 분리 |
| SRV-Low | `node.repo.ts` 분할, `server` 순환 제거, `withAccountWrite` 헬퍼, 이름 규칙 정리 |
| TL-L1, L8 | domain `no-restricted-imports`, `no-floating-promises` |

### P3: 기능 추가와 장기 과제

§10 추가 기능 후보, §9 제거 후보, SRV-M7(해시 스크럽), 관측성(RED 지표) 등

---

## 3. 사용자 결정: 컬러 테마 제거, Slate Sky 고정 (THEME-1)

**결정**: 관리자 Server 페이지의 테마 선택(10종)을 없애고 현재 기본값 **Slate Sky (`sky`)** 하나만 남긴다. 운영 서버도 `sky`를 쓰고 있다(사용자 확인). 앞으로 색상을 바꿀 계획은 없다.

**현재 구조**
- 관리자가 고른 값이 `ServerConfig.theme`(DB)에 저장된다.
- 루트 레이아웃이 **요청마다** `currentTheme()`을 호출한다(Redis 60초 캐시, 실패하면 env `DEFAULT_THEME`). 그 값을 `<html data-theme>`에 쓴다.
- `themes.css`는 `:root`가 Midnight Blue이고, 나머지 9종은 `[data-theme=…]`로 덮어쓴다.

**제거 효과**
- 루트 레이아웃이 매 요청 하던 DB·Redis 조회가 없어진다. 모든 페이지 렌더링이 그 의존성에서 벗어난다.
- CSS 약 240줄, API 1개, env 1개, 컴포넌트 1개, 정책 값 1개가 줄어든다.
- 테스트와 문서가 단순해진다.

### 변경 대상 (전수 조사 결과)

| 영역 | 파일 | 작업 |
|---|---|---|
| 토큰 | `src/shared/styles/themes.css` (264줄) | sky의 22개 변수만 `:root`에 남기고 나머지 10블록을 삭제한다(현재 `:root`는 blue). 파일 이름을 `tokens.css`로 바꾸거나 `globals.css`로 합치는 것도 검토한다 |
| 설정 | `src/config/theme.ts` | `THEMES`, `ThemeKey`, `THEME_KEYS`, `DEFAULT_THEME`, `isThemeKey`를 삭제하고 `APP_WINDOW`만 남긴다. 파일 이름을 `app-window.ts` 등으로 바꾸는 것도 검토한다 |
| 루트 HTML | `src/app/layout.tsx:9,27-31`, `src/app/global-error.tsx:5,16` | `data-theme` 속성과 `currentTheme()` 호출을 제거한다 |
| 서버 | `src/server/services/server-settings.service.ts:18-40,46,75-79` | `currentTheme`, `setTheme`, `THEME_CACHE_KEY`, `serverSettings().theme`를 삭제한다 |
| 정책 | `src/config/policy/accounts.ts:80` | `SETTINGS.themeCacheSec`를 삭제한다 |
| 계약 | `src/contracts/server-settings.ts:3,41-42,52` | `theme` 필드와 `themeSchema`를 삭제한다 |
| API | `src/app/api/admin/settings/theme/route.ts` | 라우트를 삭제한다. 상위 `settings/route.ts` 주석도 정리한다 |
| UI | `src/features/admin/ThemeCard.tsx`, `ServerPage.tsx:15,89-95`, `settings-api.ts:1,11` | 카드와 API 클라이언트를 삭제한다. 그러면 `palette` 아이콘(`shared/ui/icon/registry.ts:269`)을 쓰는 곳이 없어지므로 함께 삭제한다 |
| 개발 카탈로그 | `src/features/ui-catalog/UiCatalog.tsx:4,15-30`, `src/app/dev/ui/page.tsx:13` | 테마 전환 칩과 `initialTheme` prop을 제거한다 |
| env | `src/config/env/app.ts:4,15`, `.env.example:29-30`, `src/config/env.test.ts:28,44-46` | `DEFAULT_THEME`를 삭제한다. 기존 운영 `.env`에 남은 `DEFAULT_THEME`를 `env:check`가 "unknown key"로 경고하는지 확인하고, 업그레이드 노트에 "삭제해도 됨"을 적는다 |
| DB | `prisma/schema.prisma:337` `ServerConfig.theme` | **expand/contract 규칙을 따른다.** 이번 릴리스에서는 읽기와 쓰기만 끊고 컬럼은 남긴다. 다음 릴리스에서 `-- relayfiles: contract theme selection removed` 주석과 함께 `DROP COLUMN`. 이 예정을 `docs/upgrade/README.md`의 contract 표에 등록한다 |
| 감사 로그 | `src/domain/audit.ts:18,35,56` | **`"theme.set"` 라벨은 남긴다.** 이미 기록된 감사 행이 "Changed theme"로 보이도록 하기 위해서다. 필요하면 "더 이상 생성되지 않음" 주석을 단다. `admin.int.test.ts:201`의 fixture는 다른 action으로 바꾸는 편이 낫다 |
| 에러 페이지 | `scripts/error-pages.ts:18` | `:root[data-theme="sky"]` 정규식을 `:root`로 바꾼다. 그 뒤 `npm run deploy:error-pages`를 다시 실행하고 `deploy/error-pages/*.html`의 diff가 0인지 확인한다(색이 같아야 함) |
| 테스트 | `src/shared/styles/tokens.test.ts`, `src/app/api/admin/settings/settings.int.test.ts:16,113`, `e2e/server.spec.ts:73-75`, `e2e/ui-catalog.spec.ts:19,90`, `e2e/shell.spec.ts:22` | 단일 `:root` 22개 변수 검사로 바꾸고 `APP_WINDOW`와 `:root` 일치 검사는 유지한다. 테마 전환 e2e는 삭제하고, `data-theme` 단정은 지우거나 "없음"으로 바꾼다 |
| 문서 | `docs/design/spec.md:9,18`, `docs/api.md:214`, `README.md:22`, `src/shared/styles/palette.ts:8`, `globals.css:7` 주석, `CHANGELOG.md` Unreleased | "10 테마"와 `data-theme` 서술을 단일 테마로 고친다. CHANGELOG에 "Removed: server color theme picker (Slate Sky only)"를 적는다 |

**주의**
- 프론트엔드 리뷰어가 제안한 "라이트 테마·사용자별 테마"는 이 결정과 충돌하므로 **보고서에서 제외했다**.
- 색 토큰 체계(`--accent` 등 CSS 변수와 `palette.ts`)는 그대로 둔다. 컴포넌트는 바꾸지 않고, 정의만 하나로 줄이는 작업이다.

---

## 4. 서버·데이터 (`src/server`, Prisma, 워커·스크립트)

### High

**SRV-H1 ✓ 업로드·복사의 디스크 경로를 잠금 밖에서 계산함**
- 업로드 흐름은 다음과 같다.
  1. `ensureFolders`가 `ancestorChain(db(), baseId)`로 `segments`를 트랜잭션 **밖에서** 계산한다(`upload.service.ts:136-138`).
  2. SHA-256 전체 해시를 한다(`:204`). 큰 파일이면 수십 초가 걸린다.
  3. 트랜잭션 안에서는 `lockFolderForNames(tx, folder.id)`로 대상 폴더 행만 잠그고, 낡은 `folder.segments`로 `location`을 만들어 `moveIntoPlace`한다(`:214-221`).
- 복사(`transfer.service.ts:144-189`)도 같은 구조다.
- 문제 시나리오 1: 해시하는 동안 상위 폴더 `X`를 `Y`로 이름 바꾸고 새 `X`를 만들면, DB에는 `parentId=Y`로 들어가고 디스크에서는 새 `X` 아래로 rename이 성공한다. 조용한 불일치다.
- 문제 시나리오 2: 새 폴더를 만들지 않아도, 이름 변경 하나로 ENOENT 롤백이 일어나 받은 바이트가 삭제된다. 대용량이면 처음부터 다시 올려야 한다.
- 같은 유형이지만 창이 짧은 곳: `renameNode`(`node-ops.service.ts:45`), `deleteItems`(`:123`), `moveNodes`(`transfer.service.ts:67`).
- **수정**: 이미 있는 `lockedLocationOf(tx, …)`(`services/node-location.ts:19`)를 모든 스토리지 트랜잭션 첫 부분에서 쓴다. 중복 제거 twin에는 이미 쓰고 있다. 회귀 통합 테스트로 "스테이징 중 이름 변경 + 같은 이름 폴더 생성"을 추가한다.

**SRV-H2 WebDAV 서버의 Node 기본 `requestTimeout`(300초)**
- `scripts/dav-server.mts:22`의 `createServer`는 이 값을 설정하지 않는다.
- Nginx `/dav/`는 `proxy_request_buffering off`라 본문이 그대로 흘러간다. 그래서 5분 넘는 PUT은 408/ECONNRESET으로 끊긴다(50 Mbps 기준 약 2GB). 재현으로 확인했다.
- **수정**: `requestTimeout: 0`(또는 정책 값)으로 두고, idle은 `server.timeout`으로 제어한다. 값은 `config/policy`에 둔다.

### Medium

| ID | 내용 | 위치 | 권장 |
|---|---|---|---|
| SRV-M1 | `enqueueMedia`·`enqueueScan`은 실패해도 호출자를 실패시키지 않는다. Redis 장애 때 스캔 대상은 `PENDING`에 영구히 남는다. 미디어 큐는 `removeOnFail: true`라 흔적이 없다. `media:backfill`은 스캔을 다시 넣지 않는다 | `jobs/queue.ts`, `repositories/node-backfill.repo.ts:8-15` | 매일 정리에 sweeper 추가: 썸네일 없는 처리 대상, N시간 넘은 `PENDING` 스캔을 다시 큐에 넣는다 |
| SRV-M2 | backfill이 미검사·검사 실패(`FAILED`) 파일도 sharp·ffmpeg로 디코딩한다. `queueMediaFor` 정책과 어긋난다 | `node-backfill.repo.ts:10`, `media/process.ts` | `scanState NOT IN ('PENDING','FAILED')` 조건 추가 |
| SRV-M3 | 계정·볼륨 배타 잠금이 최대 600초를 기다리는 동안 새 공유 잠금 요청이 모두 줄을 서서 커넥션 풀(기본 10)이 고갈된다. 결과는 503이 아니라 500 | `services/volume.service.ts`, `db/client.ts` | 쓰는 쪽은 `pg_try_advisory_xact_lock_shared` 또는 짧은 `lock_timeout` 뒤 `STORAGE_BUSY`. 배타 쪽은 플래그를 먼저 켠 뒤 drain. 풀 크기를 env로 |
| SRV-M4 | `statement_timeout`과 `idle_in_transaction_session_timeout`이 없다. 재귀 CTE에 깊이·순환 가드가 없다 | `node-tree.repo.ts:14-60, 244-266` | 연결 옵션으로 timeout 설정. CTE에 `depth < maxFolderDepth+1` |
| SRV-M5 | 업로드 시작마다 용량 SUM을 2회, 익명 전체 SUM과 `COUNT(*)`를 반복한다. 파일 1만 개 폴더 업로드면 집계가 수만 번 | `services/space.service.ts`, `node-usage.repo.ts` | 배치 단위 1회 검사, 또는 `Account.usedBytes` 카운터 |
| SRV-M6 | 볼륨 이동에서 `versions`(재생성할 수 없는 사용자 데이터)를 해시로 검증하지 않는다. asset으로 분류되어 있다 | `storage-migration.service.ts:122,136`, `layout.ts:40` | `versions`를 asset에서 분리하고 SHA를 대조 |
| SRV-M7 | 저장된 SHA-256이 있는데 bit-rot 스크럽이 없다. 하드 링크 중복 제거라 블록 하나가 손상되면 모든 사본이 손상된다 | `services/fsck.service.ts:83` | `storage:fsck -- --verify-hashes`, 또는 속도 제한한 일일 스크럽과 결과 표시 |
| SRV-M8 | 매일 정리에서 한 단계가 실패하면 뒤 단계(휴지통·버전·감사 정리)가 매일 건너뛰어진다. `retireLinks`가 `deleteItems`보다 먼저 실행된다 | `jobs/maintenance.ts`, `admin.service.ts:108` | 단계별 try와 `recordCleanup` 기록 |
| SRV-M9 | 업로드 링크 카운터를 배치 커밋 뒤에 따로 갱신한다. 실패하면 재시도가 `name (2)` 중복을 만든다 | `upload/tus.ts` `onUploadFinish` | `addReceived`를 `placeUpload` 트랜잭션 안으로 |
| SRV-M10 | Pi 미디어 워커가 `strippedCopy`에서 최대 200MB를 `readFile`로 통째로 읽는다. sharp 캐시를 끄지 않았다 | `media/process.ts`, `policy/media.ts:35` | 스트림 기반 쓰기, `sharp.cache(false)`, 노드별 상한 env |

### Low (유지보수·정확성·스키마)

**유지보수**
- 300줄 넘는 서버 파일은 `repositories/node.repo.ts`(377줄) 하나다. 검색·필터·공유 후보·만료가 섞여 있어 `node-search.repo.ts`와 `node-share.repo.ts`로 나누기 좋다.

**죽은 코드**
- `collection.repo.ts:82`의 `deleteCollectionsOf`는 아무도 쓰지 않는다.
- `share/share-link.ts:126,133`은 파일 안에서만 쓰는데 export되어 있다.

**import 순환**
- `services/upload.service.ts` → `upload/resume.ts` → `upload/tus.ts` → `services/upload.service.ts`.
- `check:cycles`는 `src/features`만 검사하므로 `src/server`로 범위를 넓힌다.

**이름 규칙**
- `services/`에 `node-access.ts`, `node-dto.ts`, `node-location.ts`, `folder-rename.ts`가 있다(`.service.ts` 아님).
- 반대로 `share/`에 `*.service.ts`가 있다.
- `jobs/queue.ts`가 `services/node-dto`를 import한다(역방향). `isProcessedKind`를 domain으로 옮긴다.

**반복 패턴**
- `withStorageTransaction` + `lockAccountForWrite`가 14번 반복된다. `withAccountWrite(owner, driver, fn)` 헬퍼로 잠금 누락을 구조적으로 막는다.
- `findVolume` + `STORAGE_OFFLINE` 예외가 8번 반복된다.

**정확성**
- 원시 SQL의 `"updatedAt" = now()`가 `timestamp without time zone`에 세션 TimeZone 기준으로 들어간다(`node.repo.ts:245,360,374`, `node-tree.repo.ts:179`). 호스트 Postgres가 KST면 9시간 어긋날 수 있다(확인 필요). `now() AT TIME ZONE 'UTC'`로 통일한다.
- `purgeExpiredVersions`가 쓰기 잠금 없이 파일을 먼저 지운다(`file-version.service.ts:203`).
- 가입(`provisionAccount`)이 볼륨 공유 잠금을 잡지 않는다.
- `assertItemRoom`이 트랜잭션 안에서 `db()`로 센다.
- FK 위반과 ENOENT가 409가 아니라 500으로 나간다. 현재 `isUniqueViolation`만 매핑된다.
- `logger.redact()`가 Error의 `code`·`cause`를 버린다(디버깅 정보 손실).
- dav-server가 종료할 때 `closeQueues`를 하지 않는다.

**스키마**
- 계정당 루트 하나를 DB가 강제하지 않는다. `CREATE UNIQUE INDEX … ("accountId") WHERE "parentId" IS NULL`을 추가한다.
- 부모와 자식의 `accountId` 일관성 제약이 없다(복합 FK 검토).
- CHECK 제약이 없다: `size >= 0`, `downloads >= 0`, `ServerConfig.id = 1`.
- 표시 문자열 `expiryLabel "Never"`가 DB에 들어 있다(`expAt`과 중복).
- 대기 중인 contract가 있다: `HealthDaily.level`, `HealthHourly.p95Ms`(expand `20261114211501`). 다음 릴리스에 drop을 잊지 않는다. THEME-1의 `ServerConfig.theme`도 함께 등록한다.
- `check-migrations.mjs`가 잡지 못하는 위험 패턴: `SET NOT NULL`, 기본값 없는 `ADD COLUMN NOT NULL`, `DROP CONSTRAINT`, 기존 데이터에 대한 `CREATE UNIQUE INDEX`. squawk 도입이나 규칙 보강을 검토한다.

### 4.4 확장성 평가

| 항목 | 평가 |
|---|---|
| 멀티 볼륨 | 좋음. 레지스트리, 이동·드레인, 레이아웃 마이그레이션, 마커 파일 검사가 있다 |
| 새 미디어 작업 | 쉬움. `MEDIA_TASKS`에 추가하면 된다 |
| 새 큐·워커 역할 | 보통. 모듈, `scripts/worker.mts`, `WORKER_ROLES` 3곳을 함께 바꿔야 한다 |
| S3 백엔드 | **사실상 재작성.** `StorageDriver` 계약이 로컬 경로, 하드 링크, O(1) rename, X-Accel, tus FileStore에 묶여 있다. 로드맵 5-7을 진행하지 않기로 했으므로 **`StorageDriver.S3` enum 예약을 삭제하거나 "미지원"으로 명시**한다(`prisma/schema.prisma:19-23,37`) |
| OIDC·다른 인증 | 어려움. 계정이 익명 토큰 하나에 묶여 있고 identity 테이블이 없다 |

---

## 5. 보안

Critical·High 없음. 인가(계정 스코프, 다른 계정은 404), 경로 처리, 공유 링크, 업로드, 쿠키·CSRF, 로그 마스킹, 배포 하드닝이 모두 `docs/security.md`대로 구현되어 있다. 퍼센트 인코딩으로 proxy 검사를 우회할 수 없음도 Next 16.4.6에서 확인했다.

### Medium

**SEC-M1 ✓ WebDAV 프로세스 크래시 (인증 불필요 DoS)**
- `scripts/dav-server.mts:31`은 다음 코드를 리스너 안에서 **동기로** 실행한다.
  `new Request(\`http://${incoming.headers.host ?? "localhost"}${incoming.url}\`, …)`
- `Host: relay.example.com:abc`처럼 주소로 파싱되지 않는 값이 오면 TypeError가 나고, 이 예외는 `davHandler().catch`보다 앞에서 난다. `uncaughtException` 처리기도 없어서 프로세스가 exit 1로 끝난다. 재현으로 확인했다.
- Nginx가 `proxy_set_header Host $http_host`로 원문을 그대로 넘긴다(`relayfiles-site.inc.template:192`, `host/relayfiles.conf.template:125`). 실제 nginx를 거친 도달 여부는 확인 필요다.
- **수정**
  1. URL을 고정 origin으로 만든다: `new URL(incoming.url ?? "/", "http://dav.invalid")`
  2. 리스너 본문을 try/catch로 감싸 400으로 답한다.
  3. Nginx에서 `Host $host`를 쓴다.

### Low

| ID | 내용 | 위치 | 권장 |
|---|---|---|---|
| SEC-L1 | 기본값이 가입 OPEN, 계정당 5GB, 익명 전체 한도 없음이다. IP 하나로 시간당 약 50GB를 예약해 SSD를 채울 수 있다 | `schema.prisma:336`, `.env.example:124-135` | 운영에서 OPEN이고 `ANON_TOTAL_QUOTA_GB`가 비어 있으면 `env:check`가 경고. 기본 가입 모드를 Invite로 바꾸는 것도 검토 |
| SEC-L2 | PROPFIND 본문을 인증 **전에** 끝없이 읽는다(`incoming.resume()`). LOCK·PROPPATCH의 `drainBody`에도 상한이 없다 | `dav-server.mts:30`, `dav/respond.ts:57` | 본문 상한 64KB. 401 응답 때 `Connection: close` + `destroy()` |
| SEC-L3 | 공유 링크·업로드 링크 비밀번호에 최소 길이가 없다 | `contracts/nodes.ts:162`, `collections.ts:20`, `file-requests.ts:15` | 최소 8자, 또는 UI 경고 |
| SEC-L4 | systemd 앱 서비스가 릴리스 번들 전체(`.app`)에 쓸 수 있다. RCE를 당하면 다음 재시작에도 남는 백도어를 심을 수 있다 | `relayfiles-app.service.template:42` | `ReadWritePaths`를 `.next/cache`로 좁히거나 번들 소유자를 분리 |
| SEC-L5 | `PROXY_SHARED_SECRET`의 기본값이 비어 있다. 그러면 앱 포트에 닿는 모든 프로세스의 `CF-Connecting-IP`를 믿어서, 관리자 대역·로그인 잠금을 위조 주소로 피할 수 있다 | `.env.example:42`, `domain/network.ts:143-147` | `env:secrets`나 설치 스크립트가 자동 생성. 운영에서 비어 있으면 기동 실패 |

### Info

- **I-1** proxy matcher가 확장자로 끝나는 경로(`/admin/x.png`)를 건너뛴다. 지금은 영향이 없지만, 앞으로 동적 페이지가 생기면 CSP가 빠진다. `public/`의 정확한 경로만 제외하는 편이 안전하다(`src/proxy.ts:125`).
- **I-3** 서명 쿠키의 purpose 구분자가 없다(`signed-cookie.ts:11`). 악용은 불가능하지만 `purpose + "\0"`을 넣어 두면 깔끔하다.
- **I-4** 계정 토큰 AES-GCM에 AAD(계정 id)가 없다(`token-crypto.ts:35-51`). DB를 장악한 공격자가 암호문을 행 사이에 바꿔 넣는 경우에만 의미가 있다.
- **I-5** Redis 비밀번호가 argv에 있어 `docker inspect`에 노출된다(`docker-compose.yml:119`). ACL 파일 방식을 권장한다.
- **I-6** API 토큰 argon2 검증이 토큰 id별 실패 제한보다 먼저 돈다. CPU를 소모시킬 수 있다.
- **I-7** 업로드 링크 id가 12자이고 헛걸음 제한이 없다. 공유 링크와 같은 16자로 맞추는 것을 검토한다.
- **I-9** DOCX 미리보기가 DOMPurify 결과를 한 번 더 파싱한다(`DocxView.tsx:16-23`). `RETURN_DOM_FRAGMENT`로 이론상 mXSS 표면을 없앤다.
- **I-10** CI `actions/checkout`에 `persist-credentials: false`가 없다. publish job에서는 명시를 권장한다.
- **Low(OPS)** X-Accel로 보내는 파일 응답에서 CSP, X-Frame-Options, Referrer-Policy 헤더가 빠진다. 해당 location에 `add_header Content-Security-Policy "default-src 'none'; sandbox" always;`를 추가한다(`relayfiles-site.inc.template:44`).
- **Low(OPS)** LUKS 키 파일이 시스템 디스크에 있어 서버를 통째로 도난당하면 보호가 안 된다. N95 fTPM으로 `systemd-cryptenroll --tpm2-device`를 검토한다(`setup-ssd.sh:154,167`).
- **의존성** `cross-spawn` critical은 Windows 전용이라 운영 영향이 없다. `npm audit fix`로 정리한다.

---

## 6. 프론트엔드 (`src/app`, `src/features`, `src/shared`)

죽은 코드는 거의 없다. 외부에서 쓰지 않는 export는 테스트용뿐이고, Dialog·Menu·Toast 구현은 각각 하나씩이다. 무거운 라이브러리(pdfjs, hls, highlight, mammoth 등)는 모두 지연 로드하고 `check:bundle`로 강제한다.

### High

**FE-H1 큰 폴더 성능**
- 폴더 자식 전체를 RSC props로 보내고(`node.service.ts:60-83`), 가상화 없이 렌더링한다(`FileList.tsx:63-74`). 계정 한도는 10만 개다.
- 실시간 이벤트마다 `router.refresh()`로 폴더 전체를 다시 받는다(`useLiveRefresh.ts:29`).
- 30초 시계 `now`가 모든 행의 prop이라 30초마다 `memo`가 전부 깨진다(`useListPage.ts:34`, `FileManager.tsx:96`).
- e2e는 120개 규모만 검증한다.
- **수정 순서**
  1. `now`를 행 props에서 빼고, 만료 태그만 `useSyncExternalStore` 시계를 구독한다.
  2. 키셋 페이지네이션(All Files 방식)이나 가상화.
  3. 이벤트에 폴더 id를 실어 관계없는 화면은 갱신하지 않는다.
  4. e2e를 5천~1만 개로 키운다.

**FE-H2 ✓ 숨겨진 선택 항목까지 드래그 이동**
- 검색어를 입력해도 선택이 지워지지 않는다(`ListChrome.tsx:30`). `useSelection.items`는 보이는 항목만 돌려주지만, 드래그는 원본 `ids`를 쓴다(`useDragMove.tsx:46`).
- 재현: A와 B를 선택하고 "B"로 검색한 뒤 B를 드래그하면 A도 이동한다. 툴바는 "1 selected"로 표시하고, Delete는 보이는 항목만 지운다. 같은 선택에 대해 동작이 서로 다르다.
- **수정**: 드래그도 `selection.items`를 쓰거나, `useSelection`이 보이지 않는 id를 정리하게 한다.

### Medium

| ID | 내용 | 위치 | 권장 |
|---|---|---|---|
| FE-M1 | 갱신과 페이지네이션이 충돌한다. All Files는 refresh가 오면 Load more로 불러온 페이지를 버리고, Photos는 refresh를 반영하지 않는다 | `useAllFiles.ts:33-44`, `usePhotoTimeline.ts:15` | 불러온 커서 범위만큼 다시 읽거나 첫 페이지를 병합 |
| FE-M2 | 토스트 문제: 에러에도 성공 아이콘이 붙고, 1.8초는 짧고, 320px에서 잘리고, live region이 내용과 함께 마운트되어 스크린리더가 읽지 않는 경우가 많다 | `NoticePill.tsx:12`, `useNotice.ts:6`, `Toasts.tsx:14` | `tone: success/error`, error는 `role=alert`·긴 시간·닫기 버튼, 상시 live region, 줄바꿈 허용 |
| FE-M3 | `(app)/error.tsx`가 없다. 에러가 나면 셸과 업로드 패널까지 교체된다. `/d/[linkId]`에 loading이 없다 | `src/app/` | `(app)/error.tsx` 추가, 라우트별 loading |
| FE-M4 | 보기 설정(grid·정렬)이 폴더를 옮길 때마다 기본값에서 저장값으로 깜빡인다. `queueMicrotask(setState)`로 lint를 우회한다 | `files/usePrefs.ts:24-28`, `AppShell.tsx:48`, `TagsDialog.tsx:36` | `useSyncExternalStore` + localStorage, 또는 쿠키 |
| FE-M5 | File Manager 첫 로드 JS가 365kB(한도 380kB)다. 다이얼로그 약 15개가 정적 import된다 | `useFileDialogs.tsx:12-19`, `useFolderTools.tsx:9-15` | `lazy()` + 조건부 마운트 |
| FE-M6 | 뷰어·검색·필터 상태가 URL에 없다. 모바일에서 뒤로가기가 뷰어를 닫지 않고 폴더를 떠난다 | `useFileMedia.tsx:36`, `useFileSearch.ts` | 뷰어는 `pushState`/`popstate`, 검색은 `?q=`/`?type=` 동기화 |
| FE-M7 | `features/files`(57파일)를 다른 6개 기능이 공용 키트로 쓴다. 페이지 조립과 메뉴 상태 처리 방식이 세 곳에서 다르다 | `FileManager.tsx`, `AllFilesPage.tsx:52`, `FavoritesPage.tsx` | `features/file-list` 분리, `ActionMenu`는 `shared/ui`로, `files` 안에 하위 폴더 |
| FE-M8 | Move 다이얼로그가 전체 폴더 트리를 펼쳐 그린다. 접기·검색·방향키가 없고 O(n²)이다 | `MoveDialog.tsx:32,53,93` | 접기·지연 로드, 필터, roving tabindex |
| FE-M9 | 목록 a11y: list·grid 시맨틱이 없고 행마다 탭 정지가 약 5개다. 모달이 배경을 `inert`로 만들지 않고 스크롤도 잠그지 않는다. `FOCUSABLE`에 `video[controls]` 등이 빠졌다 | `NodeRow.tsx:93-150`, `Modal.tsx`, `useDialogFocus.ts:165` | roving tabindex, `role=list`, `<dialog>.showModal()` 검토 |
| FE-M10 | 약 30곳의 변경이 `router.refresh()`로 끝나는데 진행 표시가 없다 | 여러 곳 | `startTransition`의 `isPending`, 단순 변경에는 `useOptimistic` |
| FE-M11 | `useStableRowProps`가 렌더 중에 저장소를 변경한다(React 순수성 위반, 비자명한 100줄) | `useStableRowProps.ts:169-173` | `reactCompiler: true`로 측정해 효과가 같으면 삭제 |
| FE-M12 | 업로드가 한 번에 파일 하나씩 순차로 진행된다. 작은 사진 수천 장이면 느리다 | `upload-runner.ts:167` | 동시 2~3개(정책 값) |

### Low

**타입·코드 위생**
- `typedRoutes` 우회: 정적 경로에 `as Route` 캐스트가 있다(`AccountList.tsx:47,54`, `AppFooter.tsx:25`, `ProfilePage.tsx:76`).
- href 중복: `${folderHref}?view=${id}`가 5곳에 있다. `routes.ts`에 `fileInFolderHref`와 `shareFolderHref`를 추가한다.
- 정책 상수가 흩어져 있다(TL-M4와 함께 처리): `HEALTH_POLL_MS`, `ACCOUNT_TOAST_MS`, `NOTICE_MS`, `RETRY_DELAYS_MS`, `PAGE_SIZE = 50` 2곳, `PERCENT = 100` 9~10곳, `QR_SIZE_PX` 2곳, `DESKTOP_QUERY` 중복.
- 다이얼로그 마운트 방식이 두 가지(상시 + request prop / key 조건부)다. 조건부로 통일한다.
- `ShellProvider`의 context 값이 내비게이션마다 바뀌어 모든 소비자가 다시 렌더된다(`ShellProvider.tsx:131`).

**스타일**
- `document.css`(hljs·markdown 187줄)를 전역에서 import한다. 뷰어로 옮긴다.
- `prefers-reduced-motion` 대응이 1곳뿐이다. 스켈레톤에 `motion-reduce:animate-none`을 추가한다.

**대비**
- `--t5`(`#677683`)는 card 위에서 3.52:1, btn 위에서 2.99:1이라 WCAG AA 미달이다. placeholder, 12px 문구, 체크박스에 쓰인다.
- THEME-1로 sky만 남으므로 **이 한 벌만 조정하면 된다.** 다만 시안 값이라 디자인 결정이 필요하다.
- axe는 color-contrast를 주석으로만 둔다(`e2e/a11y.spec.ts:10-16`).

**기타**
- 폴링: `useHealth`(60초)와 `usePing`(2.5초)이 숨겨진 탭에서도 돈다. `visibilitychange`로 멈춘다.
- 문서 제목: 폴더 페이지에 `generateMetadata`가 없어 탭 제목이 모두 "RelayFiles"다.
- i18n 전략이 없다(영문 하드코딩, `lang="en"`). 하지 않을 거라면 그 결정을 문서에 남긴다.
- PWA: SW는 아무것도 캐시하지 않아 안전하다. 다만 빈 `fetch` 리스너가 모든 요청 앞에서 SW를 깨운다. `navigationPreload`, 정적 오프라인 페이지, manifest `shortcuts`를 검토한다.
- 줄 수 경계에 있는 파일: `FileManager.tsx` 211줄, `useFileDialogs.tsx`·`FavoritesPage.tsx` 199줄, `ShellProvider.tsx` 195줄.
- API 모듈 이름이 기능마다 다르다(`api.ts`, `photos-api.ts`, `settings-api.ts`, `files/file-requests-api.ts` 대 `file-requests/api.ts`).

---

## 7. 도메인·계약·설정·툴링·테스트·CLI

### High

**TL-H1 ✓ 통합 테스트가 앱과 같은 `.env`를 쓰고, 운영 환경 차단 장치가 없다**
- `test/integration-setup.ts`는 `loadEnvConfig(process.cwd())`만 한다.
- systemd 배포에서는 체크아웃의 `.env`가 곧 운영 설정이다. 그래서 서버 체크아웃에서 `npm run test:integration`을 실행하면 운영 PostgreSQL과 SSD에 테스트 계정·볼륨·파일이 생기고 지워진다. 실제로 어디까지 피해가 갈지는 확인 필요다.
- **수정**: 다음 경우 즉시 실패시키거나 `.env.test`를 강제한다.
  - `NODE_ENV=production`
  - `POSTGRES_DB`가 `_test`로 끝나지 않음
  - `STORAGE_ROOT`가 운영 경로 아래임

### Medium

| ID | 내용 | 권장 |
|---|---|---|
| TL-M1 | `.env.example` 134개 키 중 **99개가 스키마 기본값을 그대로 명시**한다. 복사하면 그 값이 `.env`에 고정되어 이후 기본값을 바꿔도 운영에 반영되지 않는다. 파일 머리의 "빈 값 = 기본값" 규칙과도 모순이다. 필수 키는 5개뿐이다(`POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `TOKEN_ENC_KEY`, `TOKEN_HMAC_KEY`, `COOKIE_SECRET`). 아무도 읽지 않는 키는 없다 | 기본값 키를 `# KEY=default` 주석으로 바꾸고, 섹션을 "필수 / 자주 바꿈 / 배포 방식별"로 나눈다. `env.test.ts`는 주석 키까지 포함해 대조한다. 길게는 zod `.describe()`에서 `docs/env.md`를 생성한다 |
| TL-M2 | OpenAPI 레지스트리의 query 스키마가 라우트 스키마를 손으로 베낀 사본이다(`contracts/api-v1-routes.ts:47,106,146`). 응답 스키마 5개(`sharedView`, `preparedUpload`, `collection`, `fileVersion`, `deletedCount`)가 타입 동등성 검사에서 빠졌다. 현재는 일치한다 | 라우트와 레지스트리가 같은 스키마 객체를 쓰게 한다. 검사 목록에 5개를 추가하거나 `z.infer`를 단일 원천으로 |
| TL-M3 | `NodeKind`·`Visibility`가 domain과 contracts에 이중으로 정의돼 있다. `z.enum(["inherit","private","public"])`가 3번 반복된다 | domain에 `as const` 배열을 두고 `z.enum(VISIBILITIES)` |
| TL-M4 | 정책 성격의 파일 로컬 상수: `STORAGE_WARN_RATIO 0.9`(`QUOTA.meterDangerPercent`와 중복), `RENEWALS_PER_LEASE` 2곳, `MS_PER_SECOND`(`MS.second`와 중복), env 스키마 안의 리터럴 기본값(`CLAMAV_PORT`, `DISK_DEVICE`, `SERVER_LOCATION "Seoul, KR"`) | `config/policy`로 통합 |
| TL-M5 | CLI 견고성: 429·423에서 재시도하지 않고 `Retry-After`를 무시한다(`cli/src/tus.ts:68`). `upload-offset` 헤더가 없으면 오프셋이 0이 된다(`:72`). fetch에 타임아웃이 없다(`client.ts:37`). 서브패스 URL을 버린다(`client.ts:28`). http 서버에 토큰을 보내도 경고가 없다 | 웹 업로더와 같은 재시도 정책, `AbortSignal.timeout`, 상대 URL 처리 |
| TL-M6 | 브라우저 전용 패키지 약 240MB가 `dependencies`에 있어 tools 이미지에 들어간다(pdfjs-dist, hls.js, @phosphor-icons/react, pretendard, highlight.js, mammoth, read-excel-file, tus-js-client, dompurify, react-markdown, remark-gfm) | devDependencies로 옮기는 것을 검토한다. 그러면 `npm audit --omit=dev` 범위가 줄어드니 CI audit 범위도 함께 조정한다. `tsx`, `prisma`, `@next/env`가 dependencies에 있는 것은 의도된 배치다 |
| TL-M7 | `npm run check`가 12단계를 순차로 실행해 3~6분이 걸린다(추정). `next build`가 타입 검사를 한 번 더 한다. `check:cli`는 `cli/node_modules`가 없으면 실패한다 | `check:fast`(병렬, 약 30초)와 `check:full` 분리. `check:cli`는 의존성이 없으면 자동 설치하거나 건너뛴다 |
| TL-M8 | `"use client"`인 `AppFooter`가 `package.json` 전체를 import한다(`config/version.ts:1`). 의존성 목록이 클라이언트 번들에 들어가는지 확인 필요다 | `NEXT_PUBLIC_APP_VERSION` env나 서버 prop으로 |

### Low

- **TL-L1** domain 순수성(React·Next·Prisma·`node:*` 금지)을 lint가 강제하지 않는다. 지금은 깨끗하다. `src/domain/**`에 `no-restricted-imports`를 추가한다.
- **TL-L2** `src/proxy.ts`가 `@/features/errors/presets`(UI 계층)를 import한다. presets를 `shared`나 `contracts`로 옮긴다. 주석의 "128 random bits"는 UUIDv4 기준 122비트가 맞다.
- **TL-L3** check 스크립트의 사각지대
  - `check-migrations`는 파일에 contract 주석이 하나만 있으면 그 파일 전체를 면제한다.
  - `check-feature-cycles`는 동적 `import()`를 보지 않는다.
  - `env-check`의 unknown-key 접두사 목록에 `DAV_`, `WORKER_`, `DOCKER_`, `CLAMAV_`, `SHARE_` 등이 빠져 있다.
- **TL-L4** 통합 테스트 7곳이 고정 sleep으로 기다린다. `vi.waitFor`나 `expect.poll`로 바꾼다(N95에서 flaky 위험).
- **TL-L5** features는 소스 232개에 unit 테스트가 15개다. `upload-runner.ts`의 재시도·상태 전이, `download-runner.ts`에 단위 테스트를 둔다.
- **TL-L6** domain 함수 중 직접 테스트가 없는 것: `globalTags`, `ids.ts`의 얇은 래퍼 4개.
- **TL-L7** 배포 스크립트가 `env:check`를 자동으로 호출하지 않는다. release 첫 단계에 넣는다.
- **TL-L8** 타입 인지 lint(`no-floating-promises`)를 켠다. 시험 실행에서 실제 버그는 0건이었고 비용은 약 25초다. `.mjs` 스크립트 7개는 타입 검사 밖에 있다.
- **TL-L9** `globalThis as unknown as {...}` 싱글턴 패턴이 10곳이다. `globalSingleton()` 헬퍼로 묶는다.

### 툴링 개수에 대한 평가

스크립트는 각 25~55줄이고 테스트가 있어 **유지 비용이 낮다.** 실제 비용은 "배포 3종 때문에 생긴 parity 검사"(`nginx-parity.test.ts`, `deploy-defaults.test.ts`)와 약 50개의 npm 스크립트 진입점이다.

- 배포 방식을 줄이면(OPS-M1) parity 검사도 함께 줄어든다.
- `check-feature-cycles`와 `import/no-cycle`(lint 시간의 28%)은 dependency-cruiser 하나로 합칠 수 있다(선택).

### TS·ESLint 엄격도

- 요구한 옵션이 모두 켜져 있다: `strict`, `noUncheckedIndexedAccess`, `noImplicitReturns`, `noUnused*`.
- 위반 사례가 없다: `any` 0건, `@ts-ignore` 0건, `eslint-disable` 6건(모두 사유 기재).
- 추가 후보: `noImplicitOverride`, `verbatimModuleSyntax`(cli는 이미 사용).

---

## 8. 배포·운영·CI·문서

### High

**OPS-H1 ✓ k3s에 requests가 없다**
- `relayfiles.yaml.template:100-101,166-167`에 limits만 있다. Kubernetes는 request가 없으면 limit 값을 request로 쓴다.
- 기본값이 app 3 CPU, worker 2 CPU라 합이 5인데, 저장소 노드 N95는 4코어다. 둘 중 하나가 Pending에 머문다.
- RollingUpdate는 surge(3 CPU 추가)가 필요해 롤아웃이 멈추고 자동 롤백으로 끝난다.
- PostgreSQL·Redis·Nginx에는 resources가 없어 BestEffort QoS다. 메모리가 부족하면 **PostgreSQL이 가장 먼저 축출**된다.
- **수정**
  - 모든 컨테이너에 requests를 명시한다. 예: app 500m/768Mi, postgres 250m/1Gi.
  - app은 `maxSurge: 0`, `maxUnavailable: 1`로 둔다.
  - postgres에 `priorityClassName`을 준다.
  - nginx에 resources와 `readOnlyRootFilesystem`을 준다.

**OPS-H2 문서의 백업 cron이 실행되지 않는다**
- `docs/runbook.md:56,90,125`와 `deploy-k3s.md:84`는 사용자 crontab에서 `>> /var/log/relayfiles/backup.log`로 출력한다.
- 그런데 `LOG_DIR`은 `10001:10001 0750`으로 만들어진다(`setup-docker.sh:94-95`, `systemd/install.sh:35`). 배포 사용자가 쓸 수 없으니 리다이렉트가 실패하고 **명령 자체가 실행되지 않는다.**
- 문서마다 로그 경로도 다르다(`deploy-ubuntu.md:615`, `deploy-systemd.md:376`).
- **수정**
  - 로그 경로를 `DATA_DIR`로 통일하거나, systemd timer(`relayfiles-backup.timer`, journal)로 바꾼다.
  - "마지막 덤프 시각" 경보를 추가한다.
  - **운영 서버에서 최근 덤프가 실제로 있는지 즉시 확인한다.**

### Medium

| ID | 내용 | 권장 |
|---|---|---|
| OPS-M1 | **배포 방식 3종의 중복.** Compose 약 1,710줄, systemd 약 1,290줄, k3s 약 930줄(코드와 문서 합계). nginx 템플릿 2벌, verify-backup 2벌, release·rollback 2~3벌, env 기본값 3벌, 이를 맞추기 위한 parity 테스트가 있다. parity 테스트는 http 레벨 map·zone·log_format은 검사하지 않는다 | **결정 필요.** 권장안: Compose를 주력으로 하고 GHCR 이미지를 pull한다(서버에서 빌드하지 않음). systemd는 동결 또는 제거한다(X-Accel이 없어 N95에 불리하고, 중복이 가장 크다). k3s는 Pi 미디어 분산을 실제로 쓸 때만 유지한다 |
| OPS-M2 | 롤백이 이미지만 바꾼다. 대상 릴리스와 DB contract 마이그레이션, 볼륨 `layoutVersion`이 호환되는지 미리 검사하지 않는다. k3s를 `deploy.sh <이전 태그>`로 롤백하면 옛 tools 이미지로 마이그레이션 Job을 다시 돌리다가 `storage:migrate`에서 실패한다. 롤백 메시지도 문서끼리 다르다 | `deploy.sh --rollback`(마이그레이션 생략), 롤백 사전 검사 추가 |
| OPS-M3 | CI와 이미지: `v*` 태그에서 이미지를 **다시 빌드**한다(테스트한 `sha-` 이미지를 승격하지 않음). arm64를 QEMU로 빌드해 최대 90분이 걸린다. docker build에 캐시가 없다. 이미지 스모크 테스트와 `nginx -t`가 없다. `cli/`에 audit이 돌지 않는다. e2e가 매번 ffmpeg를 apt로 설치한다 | 태그에서는 `imagetools create`로 승격만 한다. 네이티브 arm 러너, 빌드 캐시, compose 스모크(`/api/health`), 렌더링한 템플릿에 `nginx -t` |
| OPS-M4 | Nginx `client_max_body_size 100m`이 server 전체에 걸리고 `location /`는 요청 본문을 버퍼링한다. 그런데 `/var/cache/nginx`가 크기 제한 없는 tmpfs이고 nginx에 `mem_limit`도 없다. 인증 없는 대용량 POST 여러 개로 호스트 RAM을 소모시킬 수 있다 | `location /`는 1m, tus·dav만 100m. tmpfs `size=256m`, nginx `mem_limit`, `limit_conn` |
| OPS-M5 | PostgreSQL을 튜닝하지 않았다: `shared_buffers` 128MB, `/dev/shm` 64MB, `stop_grace_period` 10초 | N95(16GB) 예: `shared_buffers=1GB`, `effective_cache_size=6GB`, `work_mem=16MB`, `shm_size: 512m`, `stop_grace_period: 60s` |
| OPS-M6 | worker 헬스체크가 60초마다 `node --import tsx …`로 TS 변환, env 검증, Redis 접속을 한다. Pi에서 부담이 크다. systemd app 유닛은 번들이 아니라 **체크아웃의** `start-server.mjs`와 `node_modules`를 쓴다. 그래서 `npm ci` 중 재시작하면 실패하고, 롤백한 번들도 최신 시작 스크립트로 돈다 | 작은 `.mjs` 헬스 스크립트. 시작 스크립트를 번들에 포함 |
| OPS-M7 | 문서와 코드의 불일치: `deploy-systemd.md:75,453` 대 `:420`(워커가 어디서 도는지), `upgrade/v1.5.0.md:264` 롤백 절차가 `rollback.sh`를 쓰지 않음, `:312` 대 `:112` 숫자 불일치, cloudflared 버전(`deploy-ubuntu.md:67` 대 compose), 호스트 nginx 예시의 `X-Forwarded-Proto` 검증 누락(`deploy-ubuntu.md:414-420`), 릴리스 태그 길이(7자 대 12자) | 일괄 정리. env 참조표를 스키마에서 생성 |
| OPS-M8 | release, rollback, offsite-backup, k3s deploy에 동시 실행 잠금(`flock`)이 없다 | `lib.sh`에 `with_lock` 헬퍼 |
| OPS-M9 | DB 덤프(03:15)와 파일 restic(03:45)이 같은 시점이 아니다. DR(서버 전체 소실) 절차가 여러 곳에 흩어져 있다. 방법 B에서는 `DATA_DIR`(DB·덤프)이 LUKS가 아닌 디스크에 놓일 수 있다 | 한 스크립트에서 순서대로 실행(필요하면 `startMaintenanceHold`를 READONLY 창으로 재사용). DR 문서 한 장. `DATA_DIR` 암호화 검사 |

### Low

**배포·운영 설정**
- 쓰이지 않는 `smartmontools`: app 이미지에 들어 있고(`Dockerfile:58`), systemd에서는 이것 때문에 `PrivateDevices`를 끈다. 컨테이너와 비root에서는 쓸 수 없으니 제거한다.
- systemd 유닛에 `RequiresMountsFor=${STORAGE_ROOT}`와 `Wants=`가 없다.
- k3s nginx에 liveness probe가, media Pod에 프로브가 없다.
- `lib.sh:14` `env_value`가 따옴표를 벗기지 않는다(compose와 다름).
- release·rollback이 `127.0.0.1`로 헬스를 확인해, `NGINX_LISTEN_HOST`를 LAN IP로 두면 실패한다.
- release가 작업 트리가 더러워도 진행한다.
- 마이그레이션이 없어도 매 릴리스마다 점검 모드(503)를 켠다.

**이미지와 의존성 갱신**
- k3s가 쓰는 postgres·redis digest가 멀티 아키텍처 index인지 확인 필요.
- Dependabot이 `ARG NODE_IMAGE=…@sha256`를 실제로 갱신하는지 확인 필요.
- Dockerfile이 `npm ci`를 두 번 한다. tools 이미지 크기는 측정하지 못했다.

**문서**
- Ubuntu 버전 표기를 통일한다(24.04와 26.04가 섞여 있고, CI도 다르다). 권장 문구: "26.04 LTS 권장(systemd에서 HEIC 처리), 24.04 지원".
- `deploy-systemd.md` 예시 포트 6000은 X11용이라 브라우저가 막는 포트다. 3000으로 바꾼다.
- 저장소에 없는 파일: `LICENSE`, `SECURITY.md`, `CONTRIBUTING.md`, `.github/PULL_REQUEST_TEMPLATE.md`. PR 템플릿이 있으면 `## Changes / How to Test / Related Issues` 형식을 강제할 수 있다.
- README에서 "어떤 배포 방식을 고를지" 한 줄로 안내한다.
- `docs/roadmap.md` 후속 E의 상태가 "이 PR"로 남아 있다. #188로 고친다.
- Phase 1~5가 끝났으니 로드맵을 CHANGELOG 요약으로 정리하고, 이 보고서를 바탕으로 새 계획 문서를 만든다.

---

## 9. 제거·축소 후보 (불필요한 파일·패키지·기능)

| 대상 | 근거 | 권장 |
|---|---|---|
| **테마 9종과 테마 선택 기능** | 사용자 결정 | 제거 (§3) |
| `StorageDriver.S3` enum 예약 | 로드맵 5-7을 진행하지 않기로 했고, 계약이 POSIX 전제라 구현하려면 재설계가 필요하다 | 제거 또는 "미지원" 명시 |
| systemd 배포 방식 | 중복이 가장 크고 X-Accel이 없다 | 동결 또는 제거 **(결정 필요)** |
| k3s 앱 복제본(`K3S_APP_REPLICAS` 최대 4) | hostPath 때문에 모두 N95에서 돌고, HLS 세션이 메모리에 있어 변환이 중복된다(문서도 인정) | 1로 고정, 관련 설명 축소 |
| Pi 미디어 워커(NFS) | ARM에서 libx264. N95 iGPU(QSV/VAAPI) 하드웨어 인코딩이 더 효과적일 가능성이 크다. NFS 평문 | 실제 사용 여부를 확인한 뒤 결정. 대안은 VAAPI |
| `smartmontools` (app 이미지) | 컨테이너에서 쓸 수 없다 | 제거, systemd `PrivateDevices=true` |
| `deleteCollectionsOf`, 불필요한 export 2개 | 미사용 | 제거 |
| `autoclean.sh`의 git 히스토리 기반 이미지 정리, SLSA provenance 검증 | 홈랩 기준 과설계(틀린 것은 아님) | 유지해도 되지만 단순화 후보 |
| 공개 서비스용 기능 묶음(익명 전체 한도, 초대, Incident·Status 롤업, CSP report 수집 등) | 1인·지인용이면 유지 비용이 크다 | **사용 범위를 정한 뒤** 판단 (결정 필요) |
| `useStableRowProps.ts` | `reactCompiler`로 대체할 수 있다 | 측정 후 제거 |
| `.env.example`의 기본값 99개 줄 | 설정 drift의 원인 | 주석으로 전환 |

패키지: **미사용 의존성 0개**(grep으로 전수 확인). 위치만 문제다(TL-M6).

---

## 10. 추가 기능 후보 (제품에 맞는 것만)

**사용자 기능**
1. **모바일 뷰어 제스처**: 스와이프로 이전·다음, 핀치 줌, 아래로 밀어 닫기. 지금은 터치 제스처가 없다.
2. **`navigator.share()`** 공유 시트(모바일). 지금은 복사만 된다.
3. **붙여넣기 업로드**(Ctrl/⌘+V)와 **데스크톱 우클릭 메뉴**(기존 `ActionMenu` 재사용).
4. **Photos**: 무한 스크롤, 뷰어가 끝에 닿으면 다음 페이지, 다중 선택과 일괄 작업, 연·월 스크러버.
5. **Move 다이얼로그** 폴더 검색과 "새 폴더".
6. **동시 업로드**(FE-M12)와 **정적 오프라인 안내 페이지**(PWA).

**운영 기능**

7. **N95 하드웨어 트랜스코딩**(VAAPI/QSV). 지금은 `media/transcode.ts:37`에 `libx264`가 고정되어 있다.
8. **데이터 무결성 스크럽**(SRV-M7)과 **큐 sweeper**(SRV-M1).

**관측성**

9. HTTP RED 지표(라우트별 요청 수·오류율·지연), 잡 지속시간·실패, DB 풀 지표를 `/metrics`에 추가한다.
10. **파일 단위 활동 로그**(누가 무엇을 지웠나). 지금은 관리자 작업만 감사한다.

**문서**

11. `SECURITY.md`, `LICENSE`, PR 템플릿, DR 런북 한 장.

제외한 제안: 라이트 테마·사용자별 테마(THEME-1과 충돌), 관리자 패스키와 S3 드라이버(이전에 사용자가 진행하지 않기로 결정).

---

## 11. 패키지 업데이트

### 패치·마이너 (월간 일괄 대상, 호환성 문제 없음으로 예상)

| 패키지 | 현재 → 최신 | 비고 |
|---|---|---|
| bullmq | 6.4.1 → 6.7.10 | 마이너 3단계. 변경 로그 확인 권장 |
| pdfjs-dist | 6.4.299 → 6.5.438 | 뷰어. 보안 수정이 잦은 패키지 |
| dompurify | 3.4.17 → 3.5.0 | 보안 민감. 우선 적용 |
| eslint | 10.13.0 → 10.16.0 | minimatch moderate 9건 해소 |
| vitest, @vitest/coverage-v8 | 5.0.5 → 5.1.2 | |
| @playwright/test | 1.64.1 → 1.65.1 | CLAUDE.md의 "Playwright 1.64" 표기도 갱신 |
| @tus/server, @tus/file-store | 2.4.6 → 2.4.7, 2.1.1 → 2.1.2 | |
| file-type, ioredis, tar-stream, systeminformation, read-excel-file, tailwindcss(@tailwindcss/postcss), tailwind-merge, eslint-plugin-boundaries, @axe-core/playwright, @types/react, @types/node(24.x) | 패치·마이너 | |

### 메이저·보류

| 패키지 | 상태 | 권장 |
|---|---|---|
| typescript 7.0.2 | `~6.0.3`으로 의도적 고정(typescript-eslint 지원 대기) | 유지. typescript-eslint가 지원하면 별도 브랜치에서 진행 |
| prisma 8.0.0-rc | RC | 정식 출시 후 별도 검토 |
| jsdom 31 | 테스트 전용 | 별도 PR |
| @types/node 26 | 런타임이 Node 24라 맞지 않음 | **24.x 유지** |

### 보안

- `npm audit fix`: minimatch(개발용), cross-spawn(Windows 전용 critical).
- CI audit이 `cli/`도 검사하게 한다.

---

## 12. 파일 구조 평가

```
src/app        라우팅 전용, API route 112개(최대 60줄)       양호
src/features   기능 단위, DAG 의존                          files(57) 비대 → file-list 분리 (FE-M7)
src/shared     공용 UI·훅                                    양호, ActionMenu 이동 대상
src/domain     순수 함수 70개 파일, 모두 테스트 있음           양호, lint 강제 추가 (TL-L1)
src/contracts  zod 79개 + interface 117개 혼재                단일 원천화 (TL-M2·M3)
src/config     env 그룹, policy 영역별                         흩어진 상수 흡수 (TL-M4)
src/server     server-only 100%, 최대 377줄                   services/ 이름 규칙, upload↔services 순환
scripts        npm 진입점 약 50개                              check:fast·full 분리
deploy         3방식 × (nginx·backup·release·rollback)        배포 방식 축소 결정 (OPS-M1)
docs           약 3,500줄                                       env 표 생성, DR 한 장, 로드맵 정리
```

---

## 13. 강점 (유지할 것)

- **레이어와 경계**
  - `eslint-plugin-boundaries`와 `check:cycles`가 레이어를 강제한다.
  - Prisma 모델 목록을 스키마에서 읽어 repository 밖의 쿼리를 막는다.
  - domain에는 Node·React import가 0건이다.
- **스토리지 트랜잭션**
  - `withStorageTransaction`과 `UndoStack`이 DB와 디스크를 보상 트랜잭션으로 묶는다.
  - advisory lock 순서, `FOR UPDATE`/`FOR SHARE`, Redis Lua 예약, 원자적 조건부 UPDATE가 문서와 정확히 일치한다.
  - 쿼리 수가 선택 개수와 무관하게 일정하고, `tree-queries.int.test.ts`가 회귀를 감시한다.
- **보안**
  - 계정 스코프 404, 경로 정규화·`O_NOFOLLOW`·`renameNoReplace`.
  - HTML·SVG는 첨부로만 보내고, 공개 미디어는 EXIF 제거본만 내보낸다. ClamAV 게이트가 있다.
  - nonce CSP, Origin 기반 CSRF, 비밀번호 추측 예산 3단계, 로그 redact.
- **배포**
  - digest와 SHA 고정, `cap_drop`·`read_only`·internal 네트워크.
  - systemd 샌드박스가 거의 완전하다.
  - 백업을 실제로 복원해 검증하고, restic 암호화와 Object Lock 안내가 있다.
- **프론트**
  - 무거운 라이브러리를 지연 로드하고 번들 예산을 CI가 검사한다.
  - `useApiQuery`(Abort, 디바운스), `useDialogFocus`, 키보드 탐색, 견고한 tus 업로더.
  - 아무것도 캐시하지 않는 안전한 SW.
- **테스트**
  - 커버리지 임계값이 있고, `vi.mock`은 7곳뿐이다.
  - e2e는 3개 뷰포트에 axe 접근성 검사, 320px 가로 넘침 검사를 한다.

---

## 14. 수정 계획 전에 정할 것과 확인할 것

### 사용자 결정 필요

1. **배포 방식**: Compose 단일 주력으로 할지, systemd를 동결할지 제거할지, k3s를 유지할지 (OPS-M1)
2. **서비스 범위**: 1인·지인용인지 공개 가입용인지. 이에 따라 가입 기본값(SEC-L1)과 공개 서비스용 기능 묶음(§9)을 축소할지가 정해진다.
3. **Pi 미디어 워커**를 실제로 쓰는지. 쓰지 않으면 VAAPI 하드웨어 인코딩으로 대체한다.
4. **`--t5` 대비**를 시안 값과 다르게 조정해도 되는지 (sky 한 벌만 조정하면 됨)
5. **브라우저 전용 패키지를 devDependencies로 옮길지** (tools 이미지 약 240MB 절감, audit 범위 변화)

### 운영 서버에서 바로 확인할 것

- **최근 DB 덤프 파일이 실제로 있는지** (OPS-H2)
- 운영 체크아웃에서 `npm run test:integration`을 실행한 적이 있는지 (TL-H1)
- k3s를 쓰고 있다면 `kubectl describe node`로 Pending Pod가 있는지 (OPS-H1)
- 호스트 PostgreSQL TimeZone (SRV-Low `now()` 문제)

### 정적 분석만 한 항목 (계획 단계에서 재현할 것)

- SEC-M1이 실제 nginx를 거쳐 도달하는지
- TL-M8(`package.json`이 클라이언트 번들에 들어가는지)
- TL-M7 전체 소요 시간
- 이미지 크기, multi-arch digest, Dependabot ARG 갱신 여부
