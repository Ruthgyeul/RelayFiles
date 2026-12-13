# 아키텍처

코드를 쓸 때 지켜야 하는 구조 규칙을 정리한다. 보안 모델은 [security.md](security.md), API 계약은 [api.md](api.md), 디자인 수치는 [design/spec.md](design/spec.md), 운영 절차는 [runbook.md](runbook.md)를 본다.

## 레이어

```
src/app ──────────► features ─► shared ─┐
   │                    │          │    ├─► domain ─► config
   │                    └──────────┴────┤
   └──► server ─────────────────────────┤
                                         └─► contracts ─► domain, config
```

| 레이어 | 경로 | 역할 | import 가능 |
|---|---|---|---|
| app | `src/app` | 라우팅, 레이아웃, route handler(얇게) | 모든 레이어 |
| feature | `src/features/<name>` | 기능 단위 UI, 훅, 클라이언트 API, UI 상태 | feature, shared, domain, contracts, config |
| shared | `src/shared` | 공용 UI 프리미티브, 훅, 유틸, 스타일 | shared, domain, contracts, config |
| server | `src/server` | DB, Redis, 스토리지, 인증, 서비스, 리포지토리 (`server-only`) | server, domain, contracts, config |
| contracts | `src/contracts` | API 요청/응답 zod 스키마, 에러 코드 | contracts, domain, config |
| domain | `src/domain` | 순수 업무 규칙(이름 검증, 가시성, 혼잡도, 포맷) | domain, config |
| config | `src/config` | env 검증, 정책 상수, 앱 창 색 | config |

- 위 표는 `eslint.config.mjs`의 `boundaries/dependencies` 정책과 같다. 위반하면 `npm run lint`가 실패한다.
- 기능 사이 import는 순환하지 않는다. `scripts/check-feature-cycles.mjs`(`npm run check:cycles`)가 기능 단위로(동적 `import()` 포함), `import/no-cycle`이 파일 단위로(`src/server` 포함) 검사한다.
- 파일 목록의 공용 조각(툴바, 정렬 버튼, 검색 상자, 경로 표시줄, 보기 설정 `usePrefs`, 목록 키보드, 메뉴 상태 `useItemMenu`, 드래그 이동)은 `features/file-list`에 둔다. 이 기능은 다른 기능을 import하지 않으므로(`features/transfers` 제외) 파일 관리자, All Files, Favorites, 공유 페이지가 서로를 거치지 않고 함께 쓴다. 범용 메뉴 `ActionMenu`는 `shared/ui`에 있다.
- `src/domain`은 react·next·Prisma·Redis·Node 내장 모듈을 import하지 않는다(ESLint `no-restricted-imports`). `src`와 `scripts`의 promise는 await, return, `.catch()` 중 하나로 처리하거나 `void`로 표시한다(`@typescript-eslint/no-floating-promises`, 타입 정보로 검사). 여러 기능이 쓰는 노드 종류 아이콘(`shared/ui/node-kind.ts`), 경로(`shared/lib/routes.ts`), 파일 API(`shared/lib/files-api.ts`)는 `src/shared`에 있고, 셸·전송 패널 조립은 `src/app/(app)/layout.tsx`가 한다.
- npm 패키지와 Node 내장 모듈은 레이어 규칙 대상이 아니다. 대신 `src/server` 밖에서 서버 전용 패키지(Prisma, ioredis, fs)를 쓰지 않는다.

## 서버 요청 흐름

```
route handler (src/app/api/**/route.ts): 인증(apiHandler({ auth: "active" | "admin" }) → active), zod 파싱
  → apiHandler로 감싼다: request id, 에러 마스킹(ApiError·ZodError → 표준 응답, 에러 응답은 no-store)
    → service (src/server/services): 업무 규칙, 권한, 트랜잭션
      → repository (src/server/repositories): Prisma 접근만
      → storage (src/server/storage): StorageDriver → /mnt/relayfilesDB
      → cache (src/server/cache): Redis, 파생 데이터만
```

- 공유 링크(`/d/<linkId>`)의 규칙과 응답은 `src/server/share/`에 모여 있다(`share-link.ts` 링크 해석과 경로의 설정, `share-view.ts` 공유 페이지, `share-access.ts` 파일·폴더 접근 판정, `share-unlock.ts` 비밀번호, `share-files.service.ts` 파일 응답, `share-zip.service.ts` "Download all", 쿠키·다운로드 허가·이벤트). 링크는 항목 하나의 것(`NodeLink`)이거나 컬렉션의 것(`CollectionLink`, `ShareCollection` + `ShareCollectionItem`)이다. 둘의 차이는 `share-link.ts`의 `linkTrail`(파일이 링크 안에 있는지), `linkWayAbove`(Stream only), `collectionIdOf`(함께 셀 컬렉션)에 모여 있고 나머지 판정은 같은 코드를 쓴다. 컬렉션 항목을 지우면 Recently deleted 스냅샷이 컬렉션 자리를 기억해 복원할 때 다시 넣는다. 파일 바이트를 보내는 HTTP 도구(`send-file.ts`, `send-thumb.ts`, `throttle.ts`)는 `src/server/http/`에 있다.
  - 공유 페이지는 보고 있는 폴더만 읽는다: 링크 해석(`findByLinkId`, 링크의 `sharedChain`, 소유자) 뒤 폴더의 `sharedChain`(경로 표시, 위 폴더 설정, 링크 안인지·사이에 닫힌 항목이 없는지 `trailInLink`), 방문자가 볼 수 있는 자식(`publicChildren`), 자식마다의 크기·항목 수(`publicChildStats`, 폴더 아래를 한 번 걷는 재귀 CTE를 맨 위 자식별로 묶음)까지 쿼리 6개다. 링크 아래 트리 크기와 관계없다(개발 환경 측정: 하위 폴더 2,000개·약 18,000항목 링크의 하위 폴더 보기 3.2초 → 9ms). 비공개·자기 비밀번호·만료 항목은 예전 `publicTree`처럼 그 아래까지 빠진다(같은 조건 `openBelowLink`).
  - "Download all"만 폴더 아래 전체(`publicTree`, 그 폴더부터)를 읽고, 항목이 `SHARE.zipMaxItems`(100,000, 멤버 계정이 가질 수 있는 수와 같다)를 넘으면 소유자에게도 413 `PAYLOAD_TOO_LARGE`로 거절한다. 그 이상은 읽지 않는다(`LIMIT`). HEAD 확인은 행을 읽지 않고 같은 한도까지 센다(`publicTreeSize`).
- File Manager 폴더 보기(`getFolderView`)는 쿼리 4개다: 폴더, `ancestorChain`, 자식(`listChildren`), 자식마다의 바이트·파일 수·바로 아래 항목 수(`childStats`, 폴더 아래를 한 번 걷는 재귀 CTE를 맨 위 자식별로 `GROUP BY`). 폴더 자신의 크기·파일 수는 자식 값의 합이라 트리를 두 번 걷지 않는다(예전: 폴더 한 번 + 자식 폴더들 한 번, 쿼리 7개). 응답 모양은 같고 자식은 여전히 한 번에 모두 보낸다. 클라이언트에 페이지 나누기가 없고 긴 목록은 렌더링만 미룬다(`FILES.lazyRenderAfter`, `content-visibility`). 검색 결과·Properties처럼 계정 곳곳의 항목은 예전처럼 `folderSizes`·`childCounts`(id 목록 하나로 쿼리 하나씩)를 쓴다.
- 여러 항목 작업(삭제·이동·복사·zip)은 고른 항목 수와 관계없이 쿼리 수가 같다. `topLevel`이 행(`findNodes`)과 모든 항목의 조상 체인(`ancestorChains`, 재귀 CTE 한 번)을 읽어 `{ row, chain }`을 돌려주고, 위치(`topLocation`)·원래 경로는 그 체인에서 계산한다(항목마다 `locationOf`를 부르지 않는다). 하위 트리는 `subtreeRowsOf`(CTE 한 번 + 행 읽기 한 번)로 한꺼번에 읽는다. 트랜잭션 안의 쓰기도 한 문장씩이다: 이동 `moveIntoFolder`(`unnest` UPDATE, 바뀐 행 수가 모자라면 409), 복사 `insertNodes` 한 번, 삭제 기록 `addTrashedBytesEach`·`createDeletedItems`(`createMany`). 디스크 작업(rename, 휴지통, 복사 준비)만 항목마다다. 하위 트리를 디스크·zip 경로로 펼치는 일은 `domain/subtree.ts` `subtreePaths`(깊이 우선, 부모가 먼저) 하나가 한다(소유자 zip, 공유 "Download all", 복사 준비). 개발 환경 측정(1,000개 선택, 10개일 때와 같은 쿼리 수): `topLevel` 1,003 → 2, zip 4,004 → 7, 복사 5,020 → 24, 이동 5,012 → 14(6.9초 → 0.46초), 삭제 4,013 → 16(4.0초 → 1.4초). `src/server/services/tree-queries.int.test.ts`가 쿼리 수가 늘지 않는지 검사한다(`test/query-counter.ts`).

- 쿼리는 repository에만 쓴다. 서비스·잡·스크립트에서 `db()`는 repository 함수에 넘기거나 트랜잭션(`$transaction`)을 열 때만 쓴다(`no-restricted-syntax`). 넘겨받은 `DbClient`·트랜잭션으로 모델을 직접 부르는 것(`tx.node.update`)도 막는다. 모델 목록은 `prisma/schema.prisma`에서 읽는다. `src/app`은 `@/server/db`·`@/server/repositories`를 import하지 않고 서비스를 부른다(`no-restricted-imports`).
- 예외: tus 업로드 라우트(`src/app/api/uploads/tus`)는 `apiHandler`를 거치지 않는다. tus가 자체 평문 프로토콜로 응답하기 때문이며, 같은 방식으로 try-catch와 에러 마스킹을 직접 한다. 볼륨 조회는 `upload.service.tusVolume()`이 한다.

## 백그라운드 워커

웹 앱과 별도 프로세스(`npm run worker`)가 BullMQ 큐를 처리한다. 큐 키는 `REDIS_KEY_PREFIX + "q"` 아래에 있다.

`WORKER_ROLES`(쉼표로 구분, 기본 전부)가 한 프로세스가 맡을 일을 고른다: `media`(`media` 큐), `maintenance`(`maintenance`·`probes` 큐), `notify`(`notify` 큐). `media`는 여러 프로세스·여러 기기에서 함께 돌아도 된다(BullMQ가 작업을 하나씩 나눠 준다). `maintenance`는 저장소 호스트에서 정확히 한 프로세스만 돈다(표본이 그 호스트의 네트워크·디스크를 읽는다). k3s에서는 미디어 워커를 Pi 노드로 나눌 수 있다([deploy-k3s.md §6](deploy-k3s.md#6-미디어-워커-분리-pi-노드)).

| 큐 | 작업 | 넣는 곳 |
|---|---|---|
| `maintenance` | 매일 `CLEANUP_CRON`(`JOBS_TIMEZONE`): 삭제일이 지난 계정과 만료 항목 삭제, 볼륨 휴지통에서 `TRASH_RETENTION_HOURS`(기본 24시간, 1–720)가 지난 항목과 `UPLOAD_TMP_TTL_HOURS`가 지난 미완료 업로드 영구 삭제(`ACTIVE`·`DRAINING` 볼륨), 비운 볼륨의 휴지통 바이트 기록과 "Recently deleted" 항목 정리, `FILE_VERSIONS_DAYS`가 지난 이전 파일 버전 삭제. 잃어버린 작업도 다시 넣는다(`jobs/sweep.ts`): `JOBS.sweepScanAfterHours`가 지나도 `PENDING`인 바이러스 검사, 바뀐 지 `JOBS.sweepMediaAfterHours`가 지났는데 썸네일이 없는 사진·영상 전부(기간 제한 없음, 한 번에 `JOBS.sweepMax`개까지 `JOBS.sweepBatch`개씩, 지난 실행이 멈춘 곳(Redis `sweep:media:after`)에서 이어 끝까지 간 뒤 처음부터 그 지점까지. 검사 대기·감염 파일 제외, 디코딩이 안 되는 파일은 `Node.thumbFailedAt`으로 표시해 다시 넣지 않으며 `npm run media:backfill`만 다시 시도). 단계마다 따로 실행해(`jobs/step-log.ts`) 한 단계가 실패해도 뒤 단계가 돌고, 실패한 단계 이름은 Server 페이지 Services 카드의 "Cleanup job"에 남는다(상태 failing). 아래 무결성 검사와 같은 큐에서 하나씩 돈다(동시 1개) | 워커 시작 시 스케줄 등록, 관리자 "Run cleanup now"는 계정·항목 정리만 즉시 실행 |
| `maintenance` | `SCRUB_CRON`(기본 매일 02:00, `off`로 끔): 무결성 검사(`services/scrub.service.ts`). 저장된 파일을 다시 읽어 업로드 때의 SHA-256과 비교한다. 파일마다 `SCRUB.recheckAfterDays`에 한 번(손상 표시된 파일은 매 실행), 오래전에 확인한 파일부터 실행당 `SCRUB.bytesPerRun`·`SCRUB.maxRunMinutes`까지, 하드링크는 inode당 한 번. 다르면 `Node.corruptAt`만 표시하고(해시·원본은 그대로) 알림(`file-corrupt`), 실행 기록은 `ScrubRun`(Server 페이지 "Integrity check", `/metrics`) | 워커 시작 시 스케줄 등록, `npm run storage:scrub` |
| `probes` | `METRICS_SAMPLE_INTERVAL_SEC`마다 대역폭·디스크 표본(워커 heartbeat 겸), `HEALTH_PROBE_INTERVAL_SEC`마다 Status 페이지 프로브, `VOLUME_WATCH_INTERVAL_SEC`마다 볼륨 확인. 별도 큐·워커(`JOBS.probeConcurrency` = 종류마다 1개)라 매일 정리가 오래 걸려도 SSD 분리를 제때 알아챈다 | 워커 시작 시 스케줄 등록(예전 릴리스가 `maintenance` 큐에 둔 스케줄은 지운다) |
| `notify` | 소유자 알림(`NOTIFY_WEBHOOK_URL`, [runbook.md "알림 설정"](runbook.md#알림-설정)): 업로드 링크로 들어온 파일(링크마다 `NOTIFY.fileRequestGroupSec` 동안 Redis에 모았다가 지연 작업 하나로), 예비 공간 아래로 내려간·쓰기를 거부하는·`OFFLINE`이 되거나 돌아온 볼륨, 실패한 백업 검증. 형식(`domain/notify.ts`: json, ntfy, Discord, Telegram)으로 바꿔 `server/http/webhook.ts`가 POST한다(`NOTIFY.requestTimeoutMs`, 리디렉트 따라가지 않음, 응답 본문 읽지 않음). 동시 1개, `NOTIFY.jobAttempts`번 지수 backoff, 4xx(408·429 제외)·3xx는 `UnrecoverableError`로 끝낸다. 반복 경보는 `notify:throttle:<종류>:<볼륨>` 키(`SET NX PX`)로 기간마다 한 번만 큐에 넣고, 작업 id(`<종류>-<대상>-<시각>`, 업로드 링크는 `file-request-<요청 id>-<시각>`, 백업은 `backup-failed-<시각>`)로 같은 알림을 두 번 넣지 않는다. 모은 업로드는 첫 시도에서 작업 데이터에 옮겨 적어 재시도가 같은 내용을 보낸다 | tus 업로드 완료(업로드 링크), 볼륨 확인(`probes` 큐), `backup:verify` 스크립트. 알림이 꺼져 있으면 아무것도 넣지 않는다 |
| `media` | 썸네일(이미지: sharp, 영상: ffmpeg 1초 프레임 → WebP 576px), 공개 링크용 메타데이터 제거본(JPEG·PNG·WebP는 픽셀을 다시 인코딩하지 않고 메타데이터 구간만 제거, 방향 정보는 유지. GIF·AVIF·TIFF는 같은 형식으로 다시 쓰기. HEIC·HEIF는 ffmpeg 7.1 이상이 PNG로 한 번 풀고 그 그림으로 썸네일, 크기와 상관없는 뷰어 미리보기, 메타데이터 없는 JPEG 사본(`derivedMode` ALL, 공개 링크는 `.jpg` 이름으로 보냄)을 만든다. ffmpeg가 낮으면 건너뛰고 Server 페이지 "Media tools"에 표시. `server/media/heic.ts`), 뷰어 미리보기(512KB 이상 JPEG·PNG·WebP·AVIF·TIFF → 2560px WebP q92, 원본보다 작을 때만 저장), 자주 재생되는 영상의 저장된 변환본(`task: "transcode"`, 아래 "미리보기 전송"), 촬영일(`takenAt`, 아래 "순번 정리". 처리할 때마다 함께 읽고, `task: "taken"`은 촬영일만), 업로드 링크로 받은 파일의 바이러스 검사(`task: "scan"`, clamd, 깨끗하면 나머지 작업을 큐에 넣는다. security.md "업로드 링크 검사") | 업로드 완료, 복사, 실시간 변환 재생 횟수, 릴리스 데이터 마이그레이션(`taken`) |

- 생성 파일은 `system/thumbs/`, `system/derived/`, `system/previews/`, `system/transcoded/` 아래 `<accountId>/<nodeId>`에 두고(`ASSET_DIRS`), 원본은 건드리지 않는다. 항목을 지우거나 계정을 다른 볼륨으로 옮기면 함께 지우거나 옮긴다.
- **파일 버전**: 업로드로 파일을 덮어쓰면(`dup: replace`) 옛 바이트를 휴지통 대신 `system/versions/<accountId>/<versionId>`로 옮기고(같은 볼륨 안의 rename이라 inode·하드 링크가 그대로다) `FileVersion` 행을 만든다.
  - 버전 id는 16자라 12자 node id와 같은 폴더를 써도 겹치지 않는다.
  - `FILE_VERSIONS_DAYS`(기본 7, 0이면 예전처럼 휴지통) 동안 보관하고, 계정 용량에 포함한다(`space.service` `heldBytes`). 매일 정리 작업이 기한이 지난 버전의 바이트와 행을 지운다.
  - `nodeId`는 외래 키가 아니다. 파일을 지워도 버전은 기한까지 남고, "Recently deleted"에서 복원하면 같은 id라 다시 붙는다. 파일이 새 내용으로 바뀔 때마다(덮어쓰기·버전 복원) 새 node id로 옮겨 간다(`handOver`).
  - 볼륨 이동은 `ASSET_DIRS`처럼 함께 복사하고, 계정 삭제는 함께 지운다. 레이아웃 디렉터리는 필요할 때 만들어지므로 레이아웃 버전은 그대로다.
- ffmpeg은 `runCommand`(`src/server/process/run-command.ts`)로 실행한다. 셸 없이, 시간 초과나 중단(`signal`) 시 SIGTERM 후 SIGKILL, 출력은 메모리 상한까지, 끝나면 항상 회수한다. 실시간 변환(`?transcode=1`)과 HLS 변환(`/hls/`)만 직접 `spawn`한다(응답 스트림이나 세션이 끝나면 SIGKILL).
- 작업 기록: `maintenance`·`probes`·`notify` 큐는 끝난 작업을 최근 `JOBS.keepCompleted`(100)개, 실패한 작업을 `keepFailed`(1,000)개만 Redis에 남긴다(프로브만 하루 5,700개쯤 끝난다). 워커가 시작할 때 이 한도 전에 쌓인 하루 넘은 작업을 `JOBS.trimBatch`개씩 지운다(한 번에 지우면 Redis가 멈춘다). `media` 큐는 끝나거나 실패한 작업을 바로 지운다. 작업 id가 노드 id라 남겨 두면 같은 파일을 다시 큐에 넣을 수 없기 때문이다.
- 미디어 작업 실패: 파일 자체를 디코딩·정리할 수 없으면(sharp·ffmpeg 오류, 원본과 볼륨은 정상) 그 단계만 건너뛰고 기록한다(제거본이 없으면 `stripFailed`, 공개 링크 415). 저장소·시스템 문제(`server/media/failure.ts`: EIO·ENOSPC·EROFS·ENOENT 같은 errno, `STORAGE_OFFLINE`·`STORAGE_BUSY`, 명령 시간 초과·중단·실행 실패, 또는 디코더 오류인데 원본을 읽을 수 없거나 볼륨 표시 파일이 없을 때)는 예외를 던져 작업 전체를 BullMQ가 `MEDIA.jobAttempts`(6)번까지 지수 backoff(10초부터, 약 5분)로 다시 시도한다. 그동안 아무것도 영구 기록하지 않으므로 공개 링크는 503 `MEDIA_NOT_READY`이고, 끝내 실패하면 `npm run media:backfill`로 다시 넣는다.
- 종료: `npm run worker`는 SIGTERM/SIGINT에 새 작업을 받지 않고 실행 중인 작업이 끝나기를 기다린다. 저장 변환(`task: "transcode"`)만 BullMQ 중단 신호로 ffmpeg를 멈추고(작업은 실패로 남아 재시작 뒤 다시 시도), 나머지는 짧다(ffmpeg `MEDIA.ffmpegTimeoutSec`).
- 웹 앱은 큐에 넣기만 하고 실패해도 요청을 막지 않는다(Redis 장애 시 썸네일만 늦어짐). 빠진 썸네일은 `npm run media:backfill`로 다시 큐에 넣는다. 미리보기가 생기기 전에 올린 이미지는 `npm run media:backfill -- --previews`로 한 번 다시 처리한다.

### 미리보기 전송

뷰어는 원본을 보려고 내려받지 않는다.

- 이미지: 목록에서 이미 받은 썸네일을 흐리게 바로 보여 주고, 워커가 만든 미리보기(`/api/files/<id>/preview`, 공유 링크도 같은 경로)가 오면 바꾼다. 미리보기가 없으면(작은 파일, GIF, 처리 전) 같은 URL이 원본을 보낸다. 앞뒤 이미지는 미리 받아 둔다(공유 링크에서는 `x-relayfiles-prefetch` 헤더로 조회 수에서 뺀다).
- 캐시: 파일의 바이트는 URL(node id)이 같으면 바뀌지 않는다(교체하면 새 id. 공유 링크(`linkId`)·공유 설정·태그·다운로드 수·링크 기록은 새 행으로 넘어가 이미 보낸 링크가 그대로 동작한다). 그래서 재생(`stream`), 썸네일, 미리보기, 변환 영상은 `private, max-age=1년, immutable`이다. 이미 본 구간으로 되감거나, 다른 영상을 보다가 돌아와도 브라우저 디스크 캐시에서 바로 읽고 서버에는 요청이 가지 않는다. 다운로드(`download`, zip)는 다운로드 제한·횟수 때문에 캐시하지 않고, 에러 응답은 `no-store`다. Nginx의 X-Accel 위치에는 `Cache-Control`을 붙이지 않는다(앱 값이 그대로 전달된다. 둘이 되면 `no-cache`가 이겨 캐시가 꺼진다). 공유 링크 미리보기는 앞뒤 이미지 미리 받기만 조회에서 빠지고, 캐시에서 다시 보는 것은 조회로 다시 세지 않는다.
- 영상: 썸네일을 포스터로 바로 보여 주고 원본을 Range 요청으로 재생한다(Nginx X-Accel로 전송). 브라우저가 못 여는 컨테이너(AVI, WMV, MPEG-TS 등, `videoNeedsTranscode`)와 재생 오류가 난 MKV·MOV는 `?transcode=1`로 바꾼다. 앱이 ffmpeg로 720p H.264/AAC fragmented MP4를 만들면서 바로 흘려보낸다. 인코더는 프로세스마다 한 번 정한다(`server/media/hwaccel.ts`): `VIDEO_HWACCEL`이 `off`가 아니고 `VAAPI_DEVICE`가 있으면 한 프레임을 시험 인코딩해 VAAPI(`h264_vaapi`), 그다음 저전력 경로(`-low_power 1`), 둘 다 안 되면 libx264. GPU 변환이 첫 출력 전에 실패하면 같은 슬롯으로 CPU에서 다시 하고 그 프로세스는 CPU로 내린다(실시간·HLS·저장 변환 모두, 인자는 `domain/video-encoder.ts`). 동시에 `VIDEO_TRANSCODE_MAX`개까지, 시청자가 떠나면 즉시 종료(SIGKILL)하고 출력은 4GB로 제한한다.
  - **HLS**(`server/media/hls-session.ts`, `hls-response.ts`, `domain/hls.ts`): 실시간 변환은 처음부터만 재생된다. 뷰어는 저장된 변환본이 없으면(`HEAD ?transcode=1`의 `x-relayfiles-transcode: stored|live`) `<base>/hls/index.m3u8`을 연다. Safari·최신 Chrome은 네이티브로, 그 밖의 브라우저는 MSE가 있으면 hls.js(light, `enableWorker: false`라 CSP `worker-src`를 넓히지 않는다, 처음 쓸 때만 내려받는다)로 재생하고, 둘 다 안 되거나 HLS가 실패하면 `?transcode=1`로 돌아간다.
    - 재생 목록은 영상 전체를 `TRANSCODE.hlsSegmentSec`(4초) 세그먼트로 미리 적은 VOD 목록이다. 길이는 ffmpeg가 컨테이너에서 읽고(`-t 0`, 디코딩 없음) Redis에 내용 해시로 7일 둔다. 세그먼트 이름에 `?v=<해시>`를 붙여 `immutable` 캐시가 교체 뒤에도 틀리지 않는다.
    - 세션은 (영상, 버전, 요청자)마다 하나, 앱 프로세스 메모리에 있고 세그먼트는 볼륨 업로드 영역의 폴더(`asset-<uuid>`)에 쓴다. ffmpeg는 세션마다 한 개만 돌고, 요청한 세그먼트에서 `-ss`로 시작해 경계마다 키프레임을 강제하고(`-force_key_frames`) 전체 영상의 타임스탬프(`-output_ts_offset`, `-start_number`)를 쓰므로 어디서 시작한 세그먼트든 처음부터 만든 것과 맞물린다(차이 0.1초 미만). 세그먼트는 임시 이름으로 쓰고 다 쓰면 바꾼다(`-hls_flags temp_file`).
    - 없는 세그먼트: 돌고 있는 변환이 곧 닿을 곳(`hlsAheadSegments`(3) 안)이면 `hlsSegmentWaitMs`(20초)까지 기다리고(넘으면 503 `VIDEO_CONVERTING`, 플레이어가 다시 묻는다), 멀면 그 자리에서 다시 시작한다(탐색). 변환은 플레이어보다 `hlsMaxAheadSegments`(45) 앞서면 멈추고 다음 요청이 다시 시작한다. 플레이어보다 `hlsKeepBehindSegments`(30) 뒤의 세그먼트는 지운다. `hlsIdleMs`(1분) 동안 요청이 없으면 세션을 끝내고(ffmpeg SIGKILL, 폴더 삭제), 앱 종료 때도 ffmpeg를 멈춘다. 크래시로 남은 폴더는 업로드 영역 매일 정리가 지운다.
    - 슬롯은 실시간 변환과 같다(`acquireConversion`: `VIDEO_TRANSCODE_MAX`와 요청자별 `maxPerRequester`, 없으면 429). 돌고 있는 동안만 쥐고, 슬롯을 잃으면 ffmpeg를 멈춘다. 보낸 세그먼트는 트래픽으로 센다. 재생 목록을 열 때 재생 횟수(`notePlay`)를 세므로 자주 보는 영상은 계속 저장 변환본이 된다.
    - k3s에서 앱 복제본이 둘 이상이면 같은 시청자의 요청이 다른 복제본으로 갈 수 있다. 그 복제본도 그 자리부터 자기 변환을 돌려 결과는 맞지만 CPU를 더 쓴다(deploy-k3s.md).
  - **저장된 변환본**(`server/media/transcode-cache.ts`): 같은 영상이 `TRANSCODE.cacheWindowSec`(7일) 안에 `cacheAfterPlays`(3)번 실시간 변환되면 워커가 한 번 변환해 `system/transcoded/<accountId>/<nodeId>`에 MP4(`+faststart`, 메타데이터 없음)로 저장한다. 그 뒤 `?transcode=1`은 이 파일을 일반 파일처럼 Range 요청(206)으로 보내므로 되감기가 되고 CPU를 쓰지 않는다. 워커도 같은 `VIDEO_TRANSCODE_MAX` 슬롯을 쓰고(모두 사용 중이면 작업을 나중에 다시 시도), 볼륨 예비 공간을 넘길 것 같으면 만들지 않는다. ffmpeg는 `runCommand`로 돌고 `TRANSCODE.storeTimeoutSec`(6시간, 720p는 N95에서 실시간보다 빠르다)이 지나면 멈춘다. 시간 초과는 다시 시도하지 않는다(또 시간 초과가 날 뿐이다. 실시간 변환은 그대로 되고, 다음 기간에 다시 자주 재생되면 큐에 다시 들어간다). 워커 종료와 슬롯을 잃은 경우(아래)는 실패로 처리해 나중에 다시 시도한다.
  - 변환 슬롯(`redis-semaphore.ts`): 쥔 쪽이 임대의 1/3마다 갱신하고, 갱신은 항목의 만료 시각과 키의 만료를 함께 늘린다. 갱신할 때 항목이 없으면(임대가 지나 다른 프로세스가 지웠거나 Redis가 키를 잃음) 빈 슬롯이 있을 때만 같은 Lua 스크립트 안에서 다시 잡는다. 빈 슬롯이 없으면 갱신을 멈추고 `slot.signal`을 중단시킨다. 이때 실시간 변환은 ffmpeg를 SIGKILL로 끝내고(시청자에게는 스트림이 끊긴다), 저장 변환은 ffmpeg를 멈추고 작업을 다시 시도한다. 그래서 `VIDEO_TRANSCODE_MAX`를 넘겨 돌지 않는다. Redis에 닿지 않아 갱신하지 못한 것은 로그만 남긴다(임대는 아직 유효할 수 있다).
  - 변환본은 계정 용량에 넣지 않는다(썸네일·미리보기처럼 서버가 만든 파일이다). 만든 지 `TRANSCODE.cacheKeepDays`(30일)가 지나면 매일 정리에서 지우고, 여전히 자주 보는 영상이면 다시 만든다. 원본을 지우면 함께 지운다.
- 디코딩할 수 없는 파일은 경고 로그만 남기고 다시 시도하지 않는다. 저장소 오류는 다시 시도한다(위 "미디어 작업 실패").
- 문서(미디어가 아닌 파일): 형식은 이름으로 정한다(`src/domain/file-format.ts`, 목록 아이콘도 여기서 나온다). 뷰어는 같은 `stream` URL을 `fetch`로 읽어 브라우저 안에서 그린다. 서버는 이 파일들을 여전히 `attachment`·`nosniff`로만 보내므로(HTML·SVG가 앱 출처에서 실행되지 않음) 서버 쪽 변경이 없다.
  - 텍스트·코드·Markdown·CSV/TSV: Range 요청 하나로 앞 1MB만 받는다(`DOCUMENT_PREVIEW.textMaxBytes`). NUL 바이트가 있으면 바이너리로 보고 "No preview"를 보여 준다. UTF-8이 아니면 UTF-16(BOM), EUC-KR 순으로 해석한다. 코드는 highlight.js(필요한 언어만 지연 로드, Solidity는 `solidity.ts`), Markdown은 react-markdown + GFM으로 그리며 원시 HTML은 글자로 보이고 외부 이미지는 불러오지 않는다. 확장자가 없거나 모르는 파일은 앞 8KB를 먼저 보고 텍스트일 때만 이어 받는다.
  - PDF: pdf.js legacy 빌드(구형 브라우저용 폴리필 포함)를 Web Worker에서 돌리고, 화면 근처 페이지만 canvas에 그렸다가 멀어지면 비운다. Range 요청으로 필요한 부분만 받는다.
  - SVG는 blob URL의 `<img>`(스크립트·네트워크 없음), 글꼴(TTF/OTF/WOFF/WOFF2)은 `FontFace`로 불러 예문을 보여 준다.
  - Word(.docx)는 mammoth로 HTML(제목, 목록, 표, 링크, 내장 그림)로 바꾸고 DOMPurify로 정제한 DOM 조각을 그대로 넣는다(문자열로 되돌리지 않음). 페이지 레이아웃(글꼴, 단, 머리글·바닥글)은 없다. Excel(.xlsx, .xlsm)은 read-excel-file로 시트마다 표를 만들고 시트 탭으로 바꾼다. 수식은 저장된 결과값을 보여 준다.
  - SVG·글꼴·docx·xlsx는 파일 전체가 필요해서 20MB(`DOCUMENT_PREVIEW.assetMaxBytes`)까지만 미리 본다. 표는 1,000행·100열까지.
  - 압축 파일, 옛 Office 형식(.doc, .xls, .ppt)과 .pptx, .hwp, 디스크 이미지, 패키지 등은 형식 아이콘과 "No preview"만 보인다.
  - 공유 링크에서 문서를 여는 것은 `VIEW`로 기록된다(영상·오디오만 `PLAY`).
- 자막: 영상을 열면 같은 폴더 목록에서 이름이 같은 `.vtt`·`.srt`(`movie.vtt`, `movie.mp4.srt`, 언어 태그 `movie.en.srt` → "English")를 찾는다(`domain/subtitles.ts` `subtitlesFor`, 뷰어 `withSubtitles`). 파일은 텍스트 미리보기와 같은 `stream` URL을 Range 요청 하나(`VIEWER.subtitleMaxBytes` = 텍스트 미리보기 한도 1MB, 공유 링크의 `streamReach` 텍스트 한도 안)로 읽고, `.srt`는 브라우저에서 WebVTT로 바꿔(`srtToVtt`: 시간의 `,`→`.`, `<font>` 제거, `&`·`<` 이스케이프) `blob:` URL의 `<track kind="subtitles">`로 붙인다. CSP는 `media-src 'self' blob:`이라 다른 출처는 여전히 막힌다. 한도를 넘거나 바이너리인 파일은 건너뛴다. 뷰어는 자막을 읽을 때 `?subtitle=1`(`SUBTITLE_PARAM`)을 붙인다. 공유 링크는 이 표시가 있고 이름이 자막 파일이면 그 읽기를 `VIEW`로 기록하지 않는다. 다운로드 한도가 걸린 자막 파일은 표시가 있어도 재생처럼 센다(표시만으로 한도를 피할 수 없다).
- 슬라이드쇼: 그림을 보고 있고 그림이 둘 이상이면 머리글에 재생 버튼이 생긴다(Space도 같다). `VIEWER.slideshowIntervalMs`(4초)마다 목록 순서로 다음 그림을 열고(`domain/slideshow.ts`, 그림이 아닌 파일은 건너뜀), 마지막 그림에서 멈춘다. 사용자가 앞뒤로 넘기거나(버튼·화살표·N/P) 뷰어를 닫으면 멈춘다. 그림은 페이드인하지만 `prefers-reduced-motion: reduce`이면 전환 효과가 없다(`motion-safe:`). 공유 페이지의 폴더 뷰어도 같은 뷰어라 그대로 쓴다.

### 실시간 갱신 (다른 곳에서 바꾼 파일)

다른 기기, WebDAV, CLI, `storage:import`, 워커(썸네일·바이러스 검사 결과)가 계정의 파일을 바꾸면 열려 있는 페이지가 새로고침 없이 따라온다.

- 알림(`server/events/account-events.ts`): 바꾼 프로세스가 Redis 채널 `<REDIS_KEY_PREFIX>events:account:<계정 id>`에 `changed`만 보낸다(ioredis의 `keyPrefix`는 채널에 붙지 않아 `channelName()`이 붙인다). 내용은 싣지 않는다: 받은 페이지는 평소의 권한 검사를 거치는 요청으로 다시 읽는다.
- 보내는 곳: 로그인한 요청 중 GET·HEAD·OPTIONS가 아니고 성공한 것(`apiHandler`·`apiV1Handler`의 `noteAccountWrite`), WebDAV 쓰기, tus 업로드 완료(업로드 전용 링크로 받은 파일 포함), `storage:import`, 워커의 미디어·찍은 날짜·바이러스 검사 작업. 서비스 함수마다 넣지 않고 이 입구에서 보낸다.
- 받는 곳(`GET /api/events`, `server/http/sse.ts`): 앱 프로세스마다 구독 연결 하나를 모든 스트림이 나눠 쓴다. 변경이 몰려 오면 `LIVE.coalesceMs`마다 하나로 보낸다. Server 페이지 지표 스트림과 같은 제한(계정당 개수, 세션 재확인, 최대 수명)을 `sseResponse()` 하나로 쓴다.
- 브라우저(`features/shell/useLiveRefresh.ts`): 셸이 탭마다 `EventSource` 하나를 열고, 이벤트가 그친 뒤 `LIVE.clientDebounceMs`가 지나면 `router.refresh()`한다. 숨겨진 탭은 다시 보일 때 한 번 새로 읽는다. 서버가 거절한 스트림(로그아웃, 탭이 너무 많음)은 `LIVE.clientRetryMs` 뒤에 다시 연다. 목록을 자기 상태로 들고 있는 페이지(Recently deleted)는 새로 받은 목록으로 바꾼다.
- Nginx: `location /`가 이미 `proxy_read_timeout 1h`이고 앱이 `X-Accel-Buffering: no`를 보내 스트림이 버퍼링되지 않는다. CSP `connect-src 'self'`가 같은 출처의 EventSource를 허용한다.

### 전송 패널 (파일별 진행률·취소)

- 2개 이상인 배치(`TRANSFERS.fileListMin`)는 카드의 "Show files"로 파일 목록을 연다. 파일마다 진행 막대(`Meter`), 받은/보낸 바이트, 속도 스파크라인(`LineChart`, 1초 간격 최근 30개), 취소 버튼.
- 상태는 `features/transfers/transfer-items.ts`의 순수 함수로 바꾼다. 바이트 수는 `TRANSFERS.progressFlushMs`마다 모아서 반영하고(파일 1만 개 배치에서도 렌더가 밀리지 않게), 시작·완료·실패·취소는 바로 반영한다. 행은 `memo`라 바뀐 파일만 다시 그린다.
- 업로드(`BatchUploader`): 배치의 파일을 slot 순서로 `UPLOAD.parallelFiles`(3)개까지 동시에 보낸다. 하나가 끝나면 다음 대기 파일이 시작되고, 전체 진행률은 끝난 파일 바이트 + 보내는 중인 파일들의 바이트다. 서버는 slot마다 따로 배치하므로(`claimSlot`, 공간 예약은 Lua로 원자적) 끝나는 순서와 무관하다. 일시 정지는 보내는 중인 파일을 모두 `abort()`하고, 이어 보내기는 서버 오프셋에서 각각 다시 시작한다. 대기 중인 파일을 취소하면 건너뛰고, 보내는 중인 파일은 `abort(true)`(tus DELETE → 서버가 예약을 풀고 조각을 지움) 후 다음 대기 파일이 그 자리를 채운다. 다 올라간 파일은 취소 대상이 아니다(지우기로 지운다). 웹 앱 배치는 파일 하나가 실패해도 멈추지 않고 나머지를 보낸 뒤 "N of M files failed"로 끝난다(`continueOnError`). 업로드 링크 페이지(`/r/<id>`)는 예전처럼 첫 실패에서 멈추고, 함께 보내던 파일은 `abort()`로 서버 상태를 남긴 채 멈춘다. 웹 앱 배치는 tus 지문(`tus-js-client` 기본 지문 + 계정 id, localStorage)을 저장해 두고, 새로고침 뒤 같은 파일을 다시 고르면 파일마다 `findPreviousUploads()`에서 크기·엔드포인트가 같은 최근 업로드(`UPLOAD.resumeCandidates`개까지)를 `POST /api/uploads/resume`으로 넘겨받은 뒤 `resumeFromPreviousUpload()`로 이어 보낸다. 같은 파일 둘이 동시에 후보를 고를 때는 묻기 전에 후보를 `claiming`에 넣어 다른 파일이 같은 업로드를 요청하지 않게 한다(서버 `claimSlot`이 마지막 방어선). 서버가 거절한 저장 항목은 지운다. 업로드가 보내는 중이거나 일시 정지인 동안에만 `beforeunload`로 페이지를 떠나기 전에 확인한다(`shared/hooks/useLeaveGuard`, 업로드 링크 페이지도 같다).
- 다운로드: 단일 파일·zip은 예전처럼 브라우저 다운로드에 맡긴다(진행률을 볼 수 없어 "saving in your browser"). 여러 항목을 선택해 Download를 누르면 File System Access API가 있는 브라우저(Chromium, https 또는 localhost)에서는 저장할 폴더를 고르게 하고(`FolderDownloader`), 파일마다 `fetch` 응답을 `createWritable()`로 바로 흘려 쓴다(메모리에 쌓지 않음). 폴더는 `<이름>.zip`으로 받고 크기는 추정치다. 같은 이름이 있으면 덮어쓰지 않고 `name (2).ext`로 저장한다. 취소·실패한 파일의 부분 파일은 지운다. Safari·Firefox는 예전 방식.

### 설치 앱과 공유 대상 (PWA, Web Share Target)

- **매니페스트**: `src/app/manifest.ts` → `/manifest.webmanifest`(빌드 때 한 번 만드는 정적 파일, 모든 페이지에 `<link rel="manifest">`). `display: standalone`, 창 색은 Slate Sky의 `--bg`·`--header`(`config/app-window.ts` `APP_WINDOW`, `tokens.test.ts`가 `tokens.css`와 대조). 아이콘은 `src/app/icon.svg`를 `scripts/pwa-icons.mts`(sharp)로 그린 PNG를 커밋한다: `public/icons/icon-192.png`·`icon-512.png`(any), `maskable-512.png`(모서리 없음, 화살표는 이미 안전 영역 안), `src/app/apple-icon.png`(180px, iOS). 아이콘을 바꾸면 `npx tsx scripts/pwa-icons.mts`를 다시 실행한다.
- **공유 대상**: 매니페스트의 `share_target`은 모든 형식의 파일(`*/*`)을 `POST /share-target/receive`(multipart, 필드 `files`)로 받는다. 세션 쿠키가 `SameSite=Lax`라 다른 앱(OS 공유 시트)이나 다른 사이트가 시작한 POST 이동에는 쿠키가 붙지 않으므로, 서버는 이 요청으로 누구의 Home인지 알 수 없다. 그래서 서비스 워커가 받는다.
  1. `public/sw.js`(`(app)` 레이아웃의 `RegisterServiceWorker`가 등록, scope `/`, `updateViaCache: "none"`, 응답 `Cache-Control: no-cache`)가 같은 출처의 그 POST만 가로채 `formData()`의 `files`를 메모리 `Map`에 두고 303으로 `/share-target?share=<uuid>`를 연다. 다른 요청은 건드리지 않고(가로채지 않음) 아무것도 캐시하지 않는다.
  2. 페이지(`features/pwa/ShareTargetPage.tsx`, `domain/share-target.ts`)가 `MessageChannel`로 그 id의 파일을 한 번 받는다(`share-handoff.ts`, 워커는 건넨 뒤 지운다. 아무도 가져가지 않으면 `SHARE_TARGET.holdMs`(3분) 뒤 지운다). 같은 효과가 다시 돌아도(Strict Mode, 로그인 뒤 새로고침) 첫 답을 다시 쓴다.
  3. 파일 이름·크기 목록과 "Upload to Home" 버튼을 보여 준다. 로그인한 계정이 없으면 "Sign in"(셸의 로그인 대화상자)을 띄우고 파일은 페이지에 그대로 둔다. 누르면 Home 카드와 같은 업로드(`HOME_TARGET`, `POST /api/uploads` → tus)를 시작한다. 크기·쿼터·항목 수 제한은 일반 업로드와 같고, 거절되면 토스트로 알리고 파일은 페이지에 남는다. 서버가 새 폴더를 만들면(`onStart`) 파일 관리자의 그 폴더로 `router.replace`하고 업로드는 전송 패널에서 이어진다.
  - 버튼을 눌러야만 올리는 이유: 서비스 워커는 다른 사이트의 폼이 보낸 POST도 똑같이 가로챈다(요청만으로는 공유 시트와 구별할 수 없다). 자동으로 올리면 남의 파일이 로그인한 사람의 Home에 들어간다.
  - 서비스 워커가 받지 않은 POST(설치 직후 워커가 아직 없음, http LAN 접속처럼 보안 컨텍스트가 아님)는 `src/app/(app)/share-target/receive/route.ts`가 본문을 읽지 않고 303으로 `/share-target?error=unavailable`("Sharing isn't ready yet")에 보낸다. 아무것도 저장하지 않는다. 프록시는 이 경로를 건너뛴다(본문을 버퍼링하지 않게).
- Nginx는 `/manifest.webmanifest`, `/sw.js`, `/icons/*`, `/share-target*`을 다른 페이지처럼 `location /`으로 앱에 넘긴다(따로 막는 규칙 없음). 점검 모드에서는 503이라 브라우저가 기존 워커를 그대로 쓴다.

## 교체 가능한 인터페이스

| 인터페이스 | 현재 구현 | 확장 |
|---|---|---|
| `StorageDriver` | `LocalVolumeDriver` (외장 SSD, 볼륨 여러 개) | 객체 저장소(S3·R2)는 지원하지 않는다. 계약이 로컬 경로, 하드 링크, O(1) rename, X-Accel, tus FileStore를 전제로 해서 재설계가 필요하다. 예약해 두었던 DB enum 값 `S3`는 v1.6.0에서 삭제했다 |

`LocalVolumeDriver`(`storage/local-volume.ts`)는 볼륨 레이아웃을 묶는 조립만 한다. 실제 작업은 `storage/local/`에 영역별로 있다: `locations.ts`(계정 트리 안의 경로 확인·읽기·이름 변경·복사), `staging.ts`(업로드 영역에서 준비한 바이트를 제자리로, 복사 준비), `trash.ts`(휴지통), `assets.ts`(썸네일·제거본·미리보기·변환본), `maintenance.ts`(매일 정리, 쓰기 확인, 여유 공간), `listing.ts`(fsck용 디스크 목록), 공용 `copy.ts`(하드 링크·reflink·복사)와 `fs-errors.ts`. 메서드는 클래스 프로토타입에 남아 있어 테스트가 그대로 바꿔 끼울 수 있다.

지표(`systeminformation`), 위치(Cloudflare 헤더)는 인터페이스 없이 직접 쓴다. 시각은 함수의 `now` 인자로 받아 테스트에서 고정한다.

## 데이터 저장소

| 저장소 | 담는 것 | 원천 여부 |
|---|---|---|
| PostgreSQL 16 | 계정, 세션, 노드 인덱스(트리, 설정, 태그, 링크), 이벤트 로그, 집계, 서버 설정 | 원천 |
| 스토리지 볼륨 (외장 SSD) | 사용자 원본 파일, 썸네일·제거본·미리보기, 업로드 임시 조각, 휴지통 | 원천 (파일 바이트) |
| Redis 7 | 로그인·가입·비밀번호 시도 카운터, 다운로드 혼잡도·이어받기 허가, 업로드 배치·소유자·예약, 캐시, BullMQ 큐 | 짧게 사는 상태 (TTL) |

- 앱을 여러 프로세스(복제본)로 띄워도 같이 지켜야 하는 상태는 Redis에 둔다: tus 업로드 잠금(`upload/redis-locker.ts`, 임대 `UPLOAD.lockLeaseMs`를 쥔 쪽이 갱신, 기다리는 요청은 해제 요청을 publish), 영상 변환 슬롯(`redis-semaphore.ts`), 업로드 예약, 로그인 잠금, 다운로드 허가. 서버 지표의 직전 값(속도 계산용)만 프로세스마다 따로다.
- Redis에는 잃어도 원천 데이터가 손상되지 않는 값만 둔다. 다만 비우면 영향이 있다: 캐시·카운터는 다시 만들어지지만, 진행 중인 업로드(배치·tus 소유자)는 처음부터 다시 올려야 하고, 공유 링크 다운로드의 이어받기 허가가 사라져 다시 시작하면 한 번 더 센다. 그래서 운영 중에는 비우지 않고 백업도 하지 않는다(AOF로 재시작에는 살아남는다).
- 캐시는 `server/cache/`의 `cached(key, ttl, loader)`로만 읽고, TTL과 변경 시 무효화를 함께 쓴다.
- PostgreSQL 연결(`server/db/client.ts`)은 프로세스마다 풀 하나다(최대 `POSTGRES_POOL_MAX`, 기본 10). 세션 시간대는 UTC로 고정한다(Prisma가 DateTime을 UTC로 저장하므로 원시 SQL의 `now()`도 맞춘다). 앱과 WebDAV 서버는 문장 하나를 `DB_CONNECTION.appStatementTimeoutSec`(30초)까지만 실행한다. 폭주한 쿼리나 손상된 부모 링크를 따라 끝없이 도는 재귀 walk는 연결을 붙잡는 대신 오류로 끝난다. 깊이로 walk를 자르지 않는 이유는, 그러면 손상된 데이터에서 일부만 조용히 처리(권한 판정, 삭제)되기 때문이다. 워커와 npm 스크립트(`runScript`)는 긴 문장을 일부러 실행하므로(백필, 볼륨 이동의 쓰기 대기, fsck) 제한이 없다. 문장 없이 열려 있는 트랜잭션은 모든 프로세스에서 `DB_CONNECTION.idleInTransactionSec`(120초) 뒤 PostgreSQL이 끝낸다.
- 데이터 모델은 `prisma/schema.prisma`가 기준이다.

## 스토리지

볼륨 하나 = 마운트된 디스크 하나. 디렉터리 구조는 `server/storage/layout.ts`가 기준이다.

```
<볼륨 루트>/
├─ .relayfiles-volume          볼륨 표시 파일 {volumeId, layoutVersion}
├─ users/<accountId>/…         계정의 루트 폴더. 앱의 폴더 트리와 1:1, 원본 바이트 그대로
└─ system/                     사용자 영역과 분리 (tmp/uploads, thumbs, derived, previews, trash)
```

- 디렉터리 이름은 바뀌지 않는 accountId다. 물리 경로는 볼륨 루트 + `users/<accountId>` + 조상 노드 이름으로 서버가 계산한다. 경로 문자열을 클라이언트에서 받지 않는다.
- PostgreSQL은 인덱스, 디스크는 파일의 원천이다. 이름 변경·이동은 같은 파일시스템 안의 `rename` 한 번이다. DB와 디스크를 함께 바꾸는 작업은 `withStorageTransaction`으로 감싸고, DB가 실패하면 파일 작업을 역순으로 되돌린다.
- 볼륨 표시 파일이 없거나 `layoutVersion`이 코드와 다르면 그 볼륨에 쓰지 않는다(빈 마운트 지점에 쓰는 사고 방지). 워커가 `VOLUME_WATCH_INTERVAL_SEC`마다 확인해 `ACTIVE` ↔ `OFFLINE`을 바꾼다.
- 계정은 볼륨 하나에 속하고, 새 계정은 여유 공간이 가장 큰 `ACTIVE` 볼륨에 배정된다. `StorageVolume.mountPath`에 마운트 경로를 저장하므로 경로를 바꾸면 `volume:init`으로 갱신한다.
- 원본 파일은 수정하지 않는다. 공개 링크용 메타데이터 제거본과 미리보기는 `system/` 아래 별도 파일이다.
- **중복 제거**(`STORAGE_DEDUPE`, 기본 켬): 원본을 수정하지 않으므로 같은 내용의 파일은 바이트를 공유해도 된다. 복사(`copyNodes`, 폴더 안의 파일까지, 처음 읽은 DB 행마다 하나씩 `system/tmp/uploads/copy-<id>/item`에 준비)는 하드 링크로, 재업로드는 같은 계정에 SHA-256과 크기가 같은 파일이 있으면 그 파일의 하드 링크로 둔다(받은 바이트는 버린다). 하드 링크를 못 만드는 곳(다른 파일시스템, 링크 수 한도)에서는 reflink 또는 일반 복사로 돌아간다.
  - 삭제·휴지통은 링크 하나만 옮기므로 다른 사본은 그대로다. 디스크 공간은 마지막 링크가 지워질 때 돌아온다.
  - 계정 용량·휴지통 용량은 사본마다 논리 크기로 센다(사용자가 보는 크기와 같다). 볼륨 여유 공간 검사만 실제 사용량을 본다.
  - 다른 계정의 파일과는 공유하지 않는다(계정 사이에 어떤 연결도 만들지 않는다).
  - `volume:migrate`는 파일마다 복사하므로 새 볼륨에서는 링크가 풀린다(내용은 SHA-256으로 대조). 백업 `rsync`에는 `-H`를 넣어 링크를 유지한다(runbook의 예시는 `-aHAX`).
- **수정 시각**(`Node.modifiedAt`): 파일 내용이 마지막으로 바뀐 시각. 업로드는 브라우저의 `File.lastModified`(tus 메타데이터 `lastModified`), `storage:import`는 tar 항목의 mtime, 값이 없으면 업로드 시각을 쓴다. 복사본은 원본 값을 그대로 가진다. `updatedAt`은 이름·태그·설정 변경에도 바뀌므로 "수정일"로 쓰지 않는다. 이 컬럼이 생기기 전 파일은 데이터 마이그레이션 `20261101-backfill-modified-at`이 디스크 mtime으로 채운다(이름 변경·하드 링크는 mtime을 바꾸지 않는다).

### 쓰기 잠금

쓰기 허용 여부(`driverForAccount(…, "write")`)는 작업을 시작할 때 확인하지만, 복사 준비(`stageCopy`)나 업로드 해시처럼 오래 걸리는 일은 그 뒤에 쓴다. 그 사이 `volume:migrate`가 해시·복사·전환을 끝내면 새 파일이 떠나는 볼륨에만 남고 휴지통과 함께 지워진다. 그래서 PostgreSQL advisory lock(트랜잭션 단위, `repositories/advisory-lock.repo.ts`)으로 순서를 정한다.

- **쓰는 쪽**: 파일을 바꾸는 모든 스토리지 트랜잭션은 `withAccountWrite(owner, driver, fn)`(`services/volume.service.ts`)으로 연다. 이 헬퍼가 `withStorageTransaction` 안에서 첫 문장으로 `lockAccountForWrite(tx, accountId, driver.volumeId)`를 부른다. 볼륨 → 계정 순으로 쓰기 잠금을 **공유**로 잡고(쓰기끼리는 막지 않는다) 계정의 `migrating`, 볼륨 상태(`READONLY`·`OFFLINE`), 계정이 아직 그 볼륨에 있는지를 다시 읽는다. 아니면 503 `STORAGE_BUSY`(또는 `STORAGE_OFFLINE`)로 롤백한다. 공유 잠금은 `STORAGE.writeHoldWaitSec`(5초)까지만 기다린다. 이동이나 점검이 배타 잠금을 기다리는 동안에는 새 공유 요청도 그 뒤에 줄을 서기 때문에, 제한이 없으면 요청이 이동의 대기 시간(최대 10분) 내내 멈춘다. 넘으면 `STORAGE_BUSY`다. 이름 변경, 이동, 복사, 삭제, 폴더 만들기, 순번 정리, 계정 삭제가 이렇게 한다. 업로드(tus, 업로드 링크, API v1 `POST /files`, `storage:import`)는 모두 `upload.service.ts`의 `ensureFolders`·`placeUpload` 트랜잭션을 거친다.
- **이동**(`volume:migrate`): 계정 잠금을 **배타**로 잡은 트랜잭션에서 `migrating`을 켠다(`startAccountMove`). 진행 중인 쓰기 트랜잭션이 끝날 때까지 기다리고(최대 `STORAGE.writeDrainTimeoutSec`, 넘으면 아무것도 바꾸지 않고 실패), 그 뒤의 쓰기는 잠금을 잡은 다음 표시를 보고 거절된다. 전환 직전에 원본이 해시한 그대로인지(추가·삭제·크기 변화 없음), DB의 모든 항목(`missing` 표시 파일 제외)이 복사본에 있는지 다시 확인하고, 같은 배타 잠금 아래에서 `volumeId`를 바꾼다(`finishAccountMove`).
- **레이아웃 마이그레이션·`storage:fsck --fix`**: 볼륨 잠금을 배타로 잡은 트랜잭션에서 볼륨을 `READONLY`로 바꾸고 돌아갈 상태를 `StorageVolume.resumeStatus`에 적는다(`startMaintenanceHold`). 끝나면 그 상태로 되돌린다(`endMaintenanceHold`, `setVolumeLayout`). 관리자가 `READONLY`로 둔 볼륨은 `READONLY`로 남고, 중단 뒤 다시 실행해도 첫 실행 전 상태(`DRAINING` 등)를 안다.
- **삭제**는 같은 트랜잭션에서 지울 트리를 위에서 아래로 `FOR UPDATE` 잠그고(`lockSubtrees`) 잠근 행으로 휴지통 바이트를 센다. 잠긴 폴더 아래에는 외래 키 확인 때문에 새 행이 들어올 수 없다.
- **중복 제거 링크**: 업로드가 같은 내용의 파일(twin)에 하드 링크할 때는 트랜잭션 안에서 `lockedLocationOf(tx, accountId, twinId)`(`services/node/location.ts`)로 twin과 조상 폴더를 `FOR SHARE`로 잠그고 경로를 계산한다. 커밋 전에는 그 경로의 이름 변경·이동·삭제가 기다린다. 잠금 순서는 삭제와 같이 루트에서 아래로라 서로 교착되지 않는다.
- **데이터 마이그레이션**: `npm run data:migrate` 한 번이 advisory lock(`run:data-migrations`)을 쥐고 돈다(`MIGRATION.runLockHours`까지). 두 번째 실행(k3s Job과 수동 실행)은 기다렸다가 끝난 단계를 건너뛴다.
- 생성 파일(썸네일·미리보기·변환본) 쓰기는 이 잠금을 쓰지 않는다. 이동 중에 만들어져 빠지더라도 다시 만들 수 있다.

### 휴지통 (Recently deleted)

File Manager 툴바의 시계 아이콘(`/files/deleted`)이 지운 항목을 보여 준다(`features/trash`, `services/trash.service.ts`, `repositories/deleted-item.repo.ts`).

- **보관 기간**: `TRASH_RETENTION_HOURS`(기본 24, 1–720)이다.
  - 서버는 `storage/trash-retention.ts`로 읽는다. 매일 정리 기준 시각과 `expiresAt`이 이 값을 쓴다.
  - 클라이언트 문구는 shell의 `ClientConfig.trashRetentionHours`로 받는다. 삭제 대화상자, 중복 정리, Recently deleted 페이지가 이 값을 쓴다.
  - 휴지통 바이트는 그동안 계정 용량에 포함되므로, 길게 잡으면 그만큼 용량을 더 쓴다.

- **삭제**(`deleteItems`): 지금처럼 한 스토리지 트랜잭션에서 트리를 `lockSubtrees`로 잠그고 행을 지운 뒤 맨 위 항목마다 `moveToTrash`한다. 같은 트랜잭션에서 잠근 행의 모든 컬럼을 읽어(`nodeRowsByIds`) 맨 위 항목별로 나누고(`domain/trash.ts` `groupByTop`), 항목마다 `TrashedBytes` 행 하나(그 항목의 파일 바이트, `addTrashedBytes`가 id를 돌려준다)와 `DeletedItem`(볼륨, `moveToTrash`가 돌려준 휴지통 경로, 그 `TrashedBytes` id, 이름·종류·크기·항목 수, 원래 부모 id와 당시 폴더 이름, `nodes` = 행 스냅샷 JSON)을 쓴다. 항목별 바이트의 합은 예전의 한 행과 같아서 쿼터 계산은 바뀌지 않는다.
- **스냅샷**: 다시 넣는 데 필요한 Node 컬럼 전부(id, parentId, 이름, 종류, 크기, sha256, `missing`, `linkId`, 공유 설정, 다운로드 수, 태그, 생성·수정·촬영 시각). 계정은 `DeletedItem`의 것을 쓰고, 생성 파일 표시(`hasThumb`·`hasDerived`·`stripFailed`)는 복원할 때 false(생성 파일은 삭제 때 지워진다), `updatedAt`은 복원 시각. 나중에 Node에 컬럼을 더하면 옛 스냅샷에는 없으므로 기본값을 가져야 한다(zod 스키마가 모르는 키는 버린다).
- **복원**(`POST /api/trash/:id/restore`): 항목의 볼륨이 계정의 현재 볼륨과 다르면 409(파일은 옛 볼륨의 휴지통에 있고 그 휴지통과 함께 지워진다). `assertItemRoom`으로 항목 수를 확인한 뒤 `withAccountWrite`(`lockAccountForWrite`) → `DeletedItem` 삭제(행 잠금이라 같은 항목의 두 번째 복원·영구 삭제는 기다렸다가 없음을 보고 404) → 대상 폴더 결정(원래 부모가 계정의 폴더로 남아 있으면 그 폴더, 아니면 계정 루트. `lockedLocationOf`로 대상과 조상을 `FOR SHARE` 잠가 그 사이 이름 변경·이동·삭제를 막는다) → `uniqName` → 같은 id·`linkId`로 행 삽입(이미 쓰이는 `linkId`가 있으면 그 행만 새 링크) → 그 `TrashedBytes` 행 삭제 → 마지막에 `restoreFromTrash`(실패하면 `returnToTrash`가 같은 휴지통 항목으로 되돌린다). `restoreFromTrash`는 대상 이름에 디스크의 무엇이든 있으면 덮어쓰지 않고 실패한다. 커밋 뒤 이미지·영상을 미디어 큐에 다시 넣는다. 폴더를 먼저 복원하면 그 폴더에서 지웠던 항목은 id가 같으므로 원래 자리로 돌아간다.
- **복원되지 않는 것**: 링크 활동 기록(`LinkEvent`)과 지운 폴더의 업로드 링크(`FileRequest`)는 삭제 때 cascade로 지워진다. 썸네일·제거본·미리보기·변환본은 다시 만든다. 만료(`expAt`)나 첫 다운로드 후 삭제로 정리 작업이 지운 항목(`recoverable: false`)은 링크가 끝났으므로(`LinkTombstone`) 목록에 넣지 않는다.
- **영구 삭제**(`DELETE /api/trash/:id`): 같은 잠금 아래 `DeletedItem`과 그 `TrashedBytes`를 지우고, 커밋 뒤 `removeFromTrash`로 디스크에서 지운다(실패하면 매일 정리가 지운다).
- **정리**: 매일 정리가 `forgetTrashedBefore`와 같은 기준 시각·같은 규칙(실제로 비운 `ACTIVE`·`DRAINING` 볼륨만)으로 `forgetDeletedBefore`를 부른다. `deletedAt`은 휴지통으로 옮긴 뒤의 시각이라 기록이 지워지는 항목은 파일도 이미 지워졌다. 그 반대(파일만 먼저 지워진 짧은 틈)는 복원이 410으로 답한다. 계정을 지우면 `DeletedItem`도 cascade로 지워진다. 휴지통 경로는 항목 이름만 보므로(`trashEntry`) 볼륨 마운트 경로가 바뀌어도 찾는다.

### 공유 목록 (Shared by me)

File Manager 툴바의 공유 아이콘(`/files/shared`)이 밖에서 열 수 있는 항목을 모아 보여 준다(`features/shared-by-me`, `services/shared-items.service.ts`, `domain/shared-items.ts`).

- 후보는 공개이거나 자기 공유 제한(비밀번호, 다운로드 한도, 만료, 첫 다운로드 후 삭제, 다운로드 중지)이 있는 행이다(`node-share.repo` `sharedCandidates`, 새것부터 `SHARE.sharedListMax`개).
- 실제 공개 여부는 계정의 폴더 목록 하나로 메모리에서 계산한다(`visibilityInside`). 공개된 부분의 맨 위 항목과, 공개 상태에서 자기 제한이 있는 항목만 남긴다(`isListedShare`). 공개 폴더 아래 항목은 그 폴더 행이 대신한다.
- "Make private"는 `visibility`만 PRIVATE로 바꾼다(링크 id·설정은 그대로라 다시 공개하면 같은 링크가 열린다).

### 즐겨찾기 (Favorites)

루트 목록 맨 위의 "Favorites"(`/files/favorites`)는 가상 폴더다(`features/favorites`, `services/favorites.service.ts`, `repositories/favorite.repo.ts`, `domain/favorites.ts`).

- **모델**: `Favorite { nodeId @unique, folderId? }`는 "이 항목을 Favorites의 이 위치에 보여 준다"는 표시일 뿐 복사본이 아니다. 그래서 Favorites에서 열기·공유·이름 변경·태그를 하면 원본 항목이 바뀐다. 한 항목은 한 곳에만 있다(`nodeId` unique).
- **정리용 폴더**: `FavoriteFolder { parentId? }`는 Favorites 안에서만 있는 폴더다. 디스크와 공유 링크에는 아무것도 없고, 중첩할 수 있다(`FILES.favoriteFolderMaxDepth`).
  - 형제 이름 중복은 서비스가 막는다. `parentId`가 null인 맨 위까지 막으려면 `NULLS NOT DISTINCT` 인덱스가 필요한데, Prisma가 표현하지 못해 `migrate dev`가 drift로 보기 때문이다.
  - 모든 변경은 계정별 advisory lock(`lockFavoritesOf`) 아래에서 정리용 폴더 전체(최대 200개)를 읽고, `domain/favorites.ts`로 경로·깊이·순환을 계산한다. 그래서 개수 한도, 이름, 순환 검사가 동시 요청에도 맞는다.
- **즐겨찾기한 실제 폴더**: `/files/favorites/<즐겨찾기 폴더>/<하위>/…`에서 연다. 서버(`favoriteFolderPage`)는 첫 id가 즐겨찾기이고 다음 id가 각각 앞 폴더의 직속 하위인지 확인한 뒤 평소의 `getFolderView`를 돌려준다. 화면은 같은 `FileManager`이고, 경로 막대와 하위 폴더 링크만 Favorites 경로를 따른다(`FolderNav`).
- **항목 수명주기**
  - replace 업로드로 node id가 바뀌면 즐겨찾기가 새 행으로 옮겨 간다(`moveFavoriteToNode`).
  - 삭제하면 FK cascade로 즐겨찾기가 사라진다. 그 전에 위치를 휴지통 스냅샷(`favorite.folderId`)에 남겨, 복원할 때 다시 넣는다(`relistFavorites`). 정리용 폴더가 사라졌으면 맨 위에 넣고, 한도 안에서만 넣는다.
  - 복사본은 새 노드라 즐겨찾기가 아니다.
- **목록 표시**: 폴더 뷰와 검색 결과는 행마다 한 번의 `favoriteFoldersOf` 조회로 `favorite: true`를 붙인다. 루트는 `favoriteCount`도 함께 보낸다(Favorites 행의 항목 수).
- **Favorites 화면의 찾기·보기**: 파일 관리자와 같은 툴바(`Toolbar`, 전체 선택·그리드/리스트·검색·정렬·새로고침, 공유·스토리지·휴지통 링크는 숨김), 유형 필터(`FilterBar`), 단축키(`/`, `G`, Ctrl/⌘A, Backspace)를 쓴다(`features/favorites/useFavoriteItems.ts`).
  - 이름 검색은 지금 단계의 즐겨찾기와 정리용 폴더만 거른다. `#tag` 검색은 정리용 폴더와 상관없이 즐겨찾기 전체에서 찾는다(`GET /api/favorites/tags`, 결과는 `FILES.maxFavorites`까지라 잘리지 않는다). 태그 검색 중에는 정리용 폴더를 숨긴다.
  - 정렬은 `Recently added`(기본, 서버 순서 = 즐겨찾기에 넣은 최신순)와 파일 관리자의 정렬 키(이름·생성일·크기·유형, `domain/favorites.ts` `sortFavorites`). 정리용 폴더는 항상 항목 위에 이름순이고 "Name Z → A"일 때만 거꾸로다(`visibleFavoriteFolders`). 유형 필터는 All·Folders에서만 정리용 폴더를 보여 준다.
  - 그리드에서는 정리용 폴더도 카드(`FavoriteFolderCard`)로 보인다. 보기·정렬은 기기별로 파일 관리자와 따로 기억한다(`relay.favoritesView`, `useViewPrefs`).

### 사진 타임라인 (Photos)

`/files/photos`(File Manager 도구 막대의 그림 아이콘)는 계정의 사진·영상을 찍은 날짜 최신순으로 달별로 보여 준다. 날짜는 워커가 EXIF·영상 메타데이터에서 읽은 `Node.takenAt`, 없으면 파일 날짜(`modifiedAt`, 업로드 때 브라우저가 알려 준 값), 그것도 없으면 올린 시각이다(순번 정리와 같은 규칙, `domain/renumber.ts`). 달 경계는 보는 사람의 시간대로 나눈다(`domain/timeline.ts` `groupByMonth`).

- 쿼리(`repositories/timeline.repo.ts`): `COALESCE(takenAt, modifiedAt, createdAt) DESC, id DESC`의 keyset 페이지. cursor는 앞 페이지 마지막 항목의 `(날짜, id)`라 몇 번째 페이지든 비용이 같다. `@@index([accountId, kind])`가 계정의 미디어만 고르고, 정렬은 그 행들에서 한다. 미디어가 수십만 개로 늘면 정렬 키를 저장 열로 두고 `(accountId, 그 열, id)` 인덱스를 거는 것이 다음 단계다(COALESCE 식 인덱스는 Prisma 스키마로 표현되지 않아 CI drift 검사에 걸린다).
- 화면(`features/photos`): 첫 페이지는 서버가 그린다. 나머지는 "Load more"로 이어 붙인다. 격자와 카드는 File Manager 격자와 같은 값(`minmax(160px)`, `gap-3`, `aspect-[4/3]`, `content-visibility:auto`)을 쓰고, 그림은 `MediaPreview`, 뷰어는 `useFileMedia`(지금까지 불러온 항목 순서로 넘김)를 그대로 쓴다. 각 카드의 폴더 아이콘이 그 파일이 있는 폴더로 간다.

### 순번 정리 (Renumber files)

폴더 메뉴의 "Renumber files"는 폴더 바로 아래 파일 이름을 `01, 02, 03…`(확장자 유지)으로 바꾼다(`domain/renumber.ts` 계획, `services/renumber.service.ts` 실행).

- 정렬: 이름(자연 정렬), 생성일(`createdAt`), 수정일(`modifiedAt`), 촬영일(`takenAt`), 오름·내림차순. 같은 값은 이름 → id 순이라 계획이 매번 같다.
- **촬영일**(`Node.takenAt`): 워커가 미디어 자체의 메타데이터에서 읽는다(`domain/media-date.ts`, `server/media/date-taken.ts`).
  - 사진: sharp가 헤더만 읽어 준 EXIF에서 `DateTimeOriginal` → `DateTimeDigitized` → IFD0 `DateTime` 순, 시간대는 `OffsetTimeOriginal`. 오프셋이 없으면 `JOBS_TIMEZONE`(기본 Asia/Seoul)의 시각으로 본다.
  - 영상: `ffmpeg -map_metadata 0 -c copy -t 0 -f ffmetadata`(디코딩 없음, 입력은 기존 `ffmpegInput` 허용 목록 그대로)로 `com.apple.quicktime.creationdate`(현지 시각+오프셋) → `creation_time`(UTC) 순.
  - 1971년 이전(시계가 설정되지 않은 카메라의 0값)과 미래 값은 버린다. 메타데이터가 없으면 null이고, 정렬은 수정일 → 생성일로 대신하며 미리보기가 그 개수를 알려 준다.
  - 업로드·복사·`storage:import` 뒤 `processMedia`가 함께 읽는다. 이 기능 전에 올린 파일은 데이터 마이그레이션 `20261101-queue-date-taken`이 `task: "taken"` 작업을 큐에 넣고(파일당 하나, `taken-<nodeId>`), 워커가 릴리스 뒤 백그라운드로 읽는다.
- 건드리지 않는 것: 하위 폴더, 숨김(점으로 시작하는) 파일(`.env`가 `05`가 되지 않게), 디스크에 없는 파일(`missing`). 새 이름이 이들과 겹치면 실행하지 않는다.
- 이름만 바뀌고 노드 id는 그대로다. 태그, 공유 링크(`linkId`), 공유 설정, 링크 활동, 썸네일·미리보기(`system/*/<nodeId>`)는 모두 id 기준이라 영향이 없다.
- 실행은 `withStorageTransaction` 하나: ① `pg_advisory_xact_lock(hashtext('renumber:'||folderId))`로 같은 폴더의 실행을 줄 세우고, 잠금 뒤 계획을 다시 계산해 클라이언트가 본 계획(`expect`)과 다르면 409. ② 바뀌는 파일마다 숨김 임시 이름(`.relayfiles-renumber-<무작위>-<n>`)으로, ③ 그다음 번호 이름으로 바꾼다(DB 행과 디스크를 함께). `(parentId, name)` 유일 인덱스가 지연되지 않고 `fs.rename`은 대상을 덮어쓰므로 두 단계가 필요하다.
- 디스크 이름 변경은 `StorageDriver.renameNoReplace`: `link()` 뒤 `unlink()`라 대상 이름이 이미 있으면 `EEXIST`로 실패하고 아무것도 덮어쓰지 않는다(하드 링크가 안 되는 곳에서는 존재 확인 후 `rename`). 같은 순간 그 이름으로 업로드가 들어와도 파일을 잃지 않고 실행이 실패한다.
- 어느 단계에서든 실패하면 DB는 롤백되고 undo 스택이 디스크 이름을 역순으로 되돌린다(스크립트의 `rollback`/`rollback_stage2`와 같은 결과). 한 번에 바꾸는 파일 수는 `RENUMBER_MAX_FILES`(기본 10,000, `.env`에서 변경)까지다. 넘으면 미리보기에 이유가 나오고 실행 버튼이 꺼진다. DB 이름은 단계마다 SQL 한 번(`renameChildren`, `unnest`로 일괄 UPDATE)으로 바꾸고 디스크만 파일마다 바꾼다. 트랜잭션 제한 시간은 `max(STORAGE.transactionTimeoutSec, 바뀌는 파일 수 × RENUMBER.transactionMsPerFile(20ms))`이다(개발 환경 측정: 2만 개 10초, 파일당 약 0.5ms). Nginx 응답 대기 시간은 1시간이고, Cloudflare Tunnel을 거치면 100초가 넘는 요청은 브라우저에 524가 보여도 서버에서는 끝까지 실행된다.
- 클라이언트는 바뀌는 파일만(`expect`)과 번호 대상 전체 수(`count`)를 보낸다. 서버는 잠금 뒤 계획을 다시 계산해 바뀌는 목록과 개수가 같을 때만 실행한다(그 사이 파일이 추가·삭제되면 409).

### 중복 파일 찾기 (Find duplicates)

- 한 번에 비교하는 파일 수는 `DUPLICATES_MAX_SCAN`(기본 10,000, `.env`에서 변경)까지이고, 넘으면 결과에 "only part of the folder was scanned"가 붙는다.
- 폴더(선택하면 하위 폴더까지)의 파일을 SHA-256과 크기로 묶는다(`domain/duplicates.ts`, `services/duplicates.service.ts`). 이름은 보지 않는다. 읽기만 하고, 지우기는 일반 삭제를 쓴다.
- 처음에는 묶음마다 가장 오래된 파일을 남기고 나머지를 선택한다. 묶음의 모든 사본을 선택하면 삭제 버튼이 꺼진다.
- 중복 제거(`STORAGE_DEDUPE`)로 이미 하드 링크를 공유하는 사본은 지워도 쿼터만 줄고 디스크 공간은 마지막 링크가 지워질 때 돌아온다(대화상자에 안내).
- SHA-256이 없는 파일(처음 커밋부터 업로드는 해시를 기록했으므로 보통 없음)은 비교하지 않고 `unchecked`로 센다. 데이터 마이그레이션 `20261101-backfill-sha256`이 릴리스 때 채운다.

### 자동 정리 (Auto clean)

- 폴더마다 규칙 하나(`FolderRule { folderId, olderThanDays, basis: CREATED | MODIFIED }`)를 둔다. 루트에는 걸 수 없다(계정 전체가 대상이 되므로). Favorites는 노드가 아니라 대상이 아니다.
- 매일 정리 작업(`runMaintenance`)이 `runCleanup` 뒤, 휴지통 비우기 전에 `runAutoClean`을 돌린다. 규칙은 `folderId` 순 keyset 페이지(`AUTO_CLEAN.rulePage`)로 읽는다. 대상은 **폴더 바로 아래 파일**이고, `basis` 날짜(수정일이 없으면 추가일)가 `olderThanDays`보다 오래된 파일이다. 하위 폴더와 디스크에 없는 파일(`missing`)은 그대로 둔다.
- 옮기기는 일반 삭제(`deleteItems`, recoverable)라 Recently deleted에서 보존 기간 동안 되돌릴 수 있다. 한 규칙이 하루에 옮기는 파일은 `AUTO_CLEAN.perRunLimit`(5,000)까지이고, 나머지는 다음 날 이어서 옮긴다. `AUTO_CLEAN.batchSize`(500)개마다 저장 트랜잭션 하나를 쓰므로 중간에 실패해도 앞 배치는 남는다. 한 폴더가 실패해도(잠긴 하위 트리, 읽기 전용 볼륨) 다른 규칙은 계속 돈다.
- 대화상자는 고른 규칙이 지금 옮길 파일 수를 `GET /api/nodes/:id/auto-clean?days=&basis=`(count 쿼리)로 보여 준다. 판정 규칙과 문구는 `domain/auto-clean.ts`에 있다. 폴더 헤더에는 `Auto clean · 30 days` 태그가 붙는다(규칙은 폴더 페이지가 서버에서 읽는다. API v1 `FolderView`는 바뀌지 않는다).

## 설정과 환경 변수

- 정책 값(기간, 임계값, 크기)은 `src/config/policy/`의 영역별 파일(`accounts`, `storage`, `files`, `share`, `media`, `operations`, `deploy`, `time`)에 이름을 붙여 두고, 쓰는 쪽은 재수출 파일 `@/config/policy`에서 가져온다. 배포마다 다른 값(포트, 호스트, 경로, 도메인, 비밀값)은 env로 빼고, env는 `policy.ts`의 기본값을 덮어쓰기만 한다.
- env 그룹 스키마는 `src/config/env/`(공통 필드는 `fields.ts`)에 영역별로 두고 `src/config/env.ts`가 모은다. 앱은 `src/config/env.ts`의 그룹별 getter(`getAppEnv()`, `getEnv("database")` 등)로만 env를 읽는다. 그룹(`app`, `database`, `redis`, `storage`, `uploads`, `secrets`, `policy`, `jobs`, `observability`, `deploy`, `offsite`, `notify`, `testing`)은 처음 쓰일 때 검증되므로, 빌드는 DB 비밀번호 없이 통과하고 실행 시 빠진 키는 목록으로 바로 실패한다.
- 커밋되는 env 파일은 `.env.example` 하나다. 스키마의 키 집합과 `.env.example`의 키 집합이 같은지 `env.test.ts`가 검사하므로, 새 설정은 두 곳을 같은 PR에서 바꾼다.
- 기본값이 있는 키는 `.env.example`에 `# KEY=기본값` 주석으로만 적는다(`ENV_KEYS_ALWAYS_SET`의 `NODE_ENV`·`PUBLIC_URL`·`STORAGE_ROOT`만 값을 둔다). 복사한 `.env`가 오늘의 기본값을 고정하지 않아 다음 릴리스의 기본값이 서버에 닿는다. `env.test.ts`가 주석의 값이 실제 기본값인지 검사하고, `npm run env:check`는 기존 `.env`에서 기본값과 같은 키를 알려 준다(`keysAtDefault`).
- compose는 `${VAR}`, Nginx 설정은 템플릿(Docker·k3s 모두 nginx 이미지의 envsubst), k3s 매니페스트는 `deploy/k3s/*.yaml.template`(`render-template.mjs`)으로 같은 `.env` 값을 쓴다. 코드·compose·Nginx 설정에 값을 하드코딩하지 않는다.
- `DATABASE_URL`, `REDIS_URL`은 개별 키를 `${VAR}`로 조합한다(Next `@next/env`, Docker Compose, Prisma 설정이 같은 `.env`를 읽는다).

## 버전 관리 (호환성 규칙)

운영 중에 바뀌는 형식은 버전을 붙이고, 다시 실행해도 안전하게, 중단 후 이어서 할 수 있게 바꾼다.

| 대상 | 규칙 | 절차 |
|---|---|---|
| DB 스키마 | expand → migrate → contract. 파괴적 SQL에는 `-- relayfiles: contract <이유>` | [runbook.md "DB 스키마"](runbook.md#db-스키마-prisma) |
| 데이터 값 | `src/server/migrations/`의 `DATA_MIGRATIONS`, 배치마다 커서 저장 | [runbook.md "데이터 마이그레이션"](runbook.md#데이터-마이그레이션-백필-값-변환) |
| 디스크 레이아웃 | 볼륨 표시 파일의 `layoutVersion`, `LAYOUT_MIGRATIONS` | [runbook.md "스토리지 레이아웃"](runbook.md#스토리지-레이아웃-storagemigrate) |
| 비밀 키 | 암호문 앞의 키 id, `*_PREVIOUS`로 교체 기간 동안 함께 읽기 | [runbook.md "비밀값 교체"](runbook.md#비밀값-교체) |
| Redis 키 | `REDIS_KEY_PREFIX`(`rf:v1:`). 형식이 바뀌면 접두사 버전을 올려 옛 키를 자연 만료시킨다 | — |
| API 계약 | `src/contracts/`는 하위 호환으로만 바꾼다(필드 추가는 가능, 삭제·의미 변경은 새 필드로). 배포 중 남아 있는 옛 클라이언트도 동작해야 한다 | — |
| CLI(`cli/`) | API 타입은 `docs/openapi.json`에서 생성한다(`npm run generate`). v1 계약을 바꾸면 같은 PR에서 다시 생성하고, CI가 차이를 검사한다. 옛 CLI도 동작하도록 v1은 필드 추가만 한다 | [cli/README.md](../cli/README.md) |
| 브라우저 저장값 | localStorage는 `{ v, data }`로 저장하고 버전이나 형식이 다르면 버린다(`shared/lib/local-setting.ts`) | — |
| 공유 링크 | `/d/<linkId>` 형식과 `linkId`, 계정 토큰은 어떤 변경에서도 바뀌지 않는다 | — |
