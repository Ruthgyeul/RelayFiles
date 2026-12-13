# API

모든 API는 `src/app/api/**/route.ts`에 있고, `apiHandler()`(`src/server/http/api-handler.ts`)를 거친다(예외: tus 업로드 경로와 `HEAD /api/health`).

## 응답 형식

```ts
// 성공
{ success: true, data: T }
// 실패
{ success: false, error: string, code: ErrorCode, fields?: Record<string, string>, retryAfter?: number }
```

- 모든 응답에 `x-request-id` 헤더가 붙는다(요청에 있으면 그대로, 없으면 새로 생성). 에러 화면의 "Ref"와 서버 로그를 이 값으로 맞춘다.
- `ApiError(code, message?)`는 지정한 상태 코드와 사용자에게 보여도 안전한 메시지로 응답한다.
- zod 검증 실패는 `400 BAD_REQUEST` + `fields`(필드 경로 → 메시지).
- 그 밖의 예외는 로그에만 전체를 남기고, 응답은 항상 `500 INTERNAL "Something went wrong."`(스택, 쿼리, 내부 경로 노출 없음).
- 429 응답은 `retry-after` 헤더와 `retryAfter` 필드를 함께 보낸다.
- 실패 응답은 항상 `cache-control: no-store`(아직 없는 썸네일의 404가 캐시되지 않게).
- 보안 헤더(CSP, HSTS 등): [security.md "응답 헤더·자원 제한"](security.md#응답-헤더자원-제한).
- 파일 응답의 캐시(`Cache-Control`): [architecture.md "미리보기 전송"](architecture.md#미리보기-전송).

## 에러 코드 (`src/contracts/errors.ts`)

| code | HTTP | 클라이언트 처리 |
|---|---|---|
| `BAD_REQUEST` | 400 | 필드 오류 표시 또는 `/error/400` |
| `UNAUTHORIZED` | 401 | 로그인 모달 / `unauthorized.tsx` |
| `INVALID_TOKEN` | 401 | 로그인 모달에 메시지 표시(남은 시도 횟수 포함) |
| `INVALID_INVITE` | 400 | 로그인 모달에 메시지 표시 |
| `SIGNUP_CLOSED` | 403 | 로그인 모달의 Closed 안내 |
| `FORBIDDEN` | 403 | `forbidden.tsx` |
| `REAUTH_REQUIRED` | 403 | 관리자 세션이 최근 `AUTH.reauthWindowMin`분 안에 토큰을 입력하지 않았다. `apiFetch`가 "Confirm it's you" 대화상자를 열고, 토큰을 입력하면 같은 요청을 한 번 더 보낸다 |
| `NOT_FOUND` | 404 | 다른 계정 리소스도 404(존재 여부 비공개) |
| `CONFLICT` | 409 | 이름 중복 등, 대화상자에 메시지 표시 |
| `ALREADY_SIGNED_IN` | 409 | 로그인 모달에 메시지 표시 |
| `GONE` | 410 | `/error/410`(삭제된 계정·링크) |
| `PAYLOAD_TOO_LARGE` | 413 | 토스트 |
| `UNSUPPORTED_MEDIA` | 415 | 공개 링크에서 위치 정보를 지울 수 없는 사진(HEIC 등, 또는 워커가 정리하지 못한 깨진·너무 큰 사진). 메시지 표시 |
| `RATE_LIMITED` | 429 | `/error/429?retry=<초>&from=<경로>` 또는 모달 카운트다운 |
| `INTERNAL` | 500 | `error.tsx` |
| `MAINTENANCE` | 503 | `/error/503` |
| `STORAGE_OFFLINE` | 503 | `/error/storage-offline` |
| `SCAN_PENDING` | 503 | 업로드 링크로 받은 파일이 아직 바이러스 검사 중이다. `Retry-After`(`SCAN.pendingRetrySec`) 뒤 다시 요청 |
| `FILE_BLOCKED` | 403 | 업로드 링크로 받은 파일을 검사하지 못했다(너무 큼, clamd 거부). 소유자만 받을 수 있다 |
| `MEDIA_NOT_READY` | 503 | 공개 링크 사진의 메타데이터 제거본을 워커가 아직 만들지 않았다. `Retry-After`(`MEDIA.stripPendingRetrySec`) 뒤 다시 요청 |
| `STORAGE_BUSY` | 503 | 토스트(계정 이동·레이아웃 마이그레이션 중. 탐색·다운로드는 계속됨) |
| `INSUFFICIENT_STORAGE` | 507 | 토스트 + 용량 배너 |

## 엔드포인트

| 메서드 | 경로 | 설명 |
|---|---|---|
| `HEAD` | `/api/health` | 생존 확인(204, 백엔드 작업 없음). Status 페이지가 2.5초마다 지연 시간을 잰다 |
| `GET` | `/api/health` | 준비 상태: `{ status, time, components: { database, redis, storage, scanner? } }`. `scanner`는 `CLAMAV_HOST`가 있을 때만 (clamd PING). DB가 죽으면 503. 인증이 없으므로 앱 버전은 보내지 않고, `STATUS.healthCacheMs`(1초) 안의 요청은 한 번의 검사 결과를 함께 쓴다(DB·Redis·디스크 왕복이 요청 수만큼 늘지 않는다) |
| `GET` | `/api/status` | 공개 Status 페이지 데이터: `{ latency, components, server, incidents }` |
| `GET` | `/api/auth/session` | 이 기기에 로그인한 계정 목록, 활성 계정 id, 가입 모드, 활성 계정 사용량 `usage { usedBytes, rootItems, storageBusy }`(`SessionState`). `storageBusy`가 true면 파일을 새 저장소로 옮기는 중이라 변경이 잠시 막힌다(배너 표시). 무효 세션이 있으면 쿠키를 정리한다 |
| `POST` | `/api/auth/anonymous` | `{ inviteCode? }` → 201 `{ account, token, session }`. 익명 계정을 만들고 이 기기를 로그인시킨다. 토큰은 이 응답에서만 평문으로 나온다 |
| `POST` | `/api/auth/token` | `{ token }` → `SessionState`. 실패 시 401 `INVALID_TOKEN`, 잠금 시 429 `retryAfter` |
| `POST` | `/api/auth/reauth` | `{ token }` → `{ confirmed: true }`. 활성 계정의 토큰을 다시 입력해 이 세션의 토큰 보기·재발급, 계정 삭제, 관리자 작업을 `AUTH.reauthWindowMin`분 동안 허용한다. 틀리면 401 `INVALID_TOKEN`(로그인과 같은 잠금) |
| `POST` | `/api/csp-report` | 브라우저의 CSP 위반 보고(`application/csp-report`, `application/reports+json`). 인증 없음, 16KB까지만 읽고 본문 하나에서 위반 10개까지, 주소당 1시간에 본문 60개, 전체 1시간에 로그 200줄까지. 같은 위반은 1시간에 한 번 경고 로그. 항상 204 |
| `POST` | `/api/auth/switch` | `{ accountId }` → `SessionState`. 이 기기에 로그인한 다른 계정을 활성화 |
| `POST` | `/api/auth/signout` | `{ accountId? }`(기본: 활성 계정) → `SessionState`. 세션을 DB에서 폐기 |
| `GET` | `/api/me/token?accountId=` | 이 기기에 로그인한 계정(기본: 활성 계정)의 전체 토큰(`cache-control: no-store`). 다른 기기의 계정은 404. 최근 로그인·재인증이 필요하다(`REAUTH_REQUIRED`). 관리자 계정 토큰 보기는 감사 로그에 남는다 |
| `GET` | `/api/folders/:id` | `id` = `root` 또는 폴더 id. `FolderView { folder, isRoot, path, effectiveVisibility, children, favoriteCount?, allFileCount? }`. 폴더 항목은 하위 전체 크기(`size`)와 직계 항목 수(`itemCount`)를 담는다. 하위 폴더 항목은 Grid 뷰 표지로 쓸 사진·영상 id(`cover`)와 표지 방식(`coverMode: auto\|file\|icon`)을 담는다. `auto`는 썸네일이 있는 파일 중 가장 먼저 업로드된 것(`FOLDER_COVER.maxDepth`(3)단계까지, 디스크에 없는 파일·검사 전·실패한 방문자 업로드 제외), `file`은 지정한 파일(그 파일이 더 이상 조건에 맞지 않거나 폴더 밖으로 옮겨졌으면 `auto`처럼 고른다), `icon`은 표지 없음. 표지가 없으면 `cover`를 생략한다. 썸네일은 `/api/files/:cover/thumb`. 검색·Favorites·Shared by me 등 폴더 경로가 붙는 목록의 폴더 항목도 같은 `cover`를 담는다. 각 항목의 `busy`는 공유 링크 다운로드 혼잡도 배지(`Busy`/`Server busy`/`Downloads paused`, 없으면 null), 즐겨찾기에 있으면 `favorite: true`. 루트만 `favoriteCount`(Favorites 항목 수)와 `allFileCount`(All Files에 나오는 파일 수)를 담는다. 다른 계정 폴더는 404 |
| `POST` | `/api/folders` | `{ parentId, name }` → 201 `{ folder, requestedName, renamed }`. DB와 볼륨에 함께 만든다. 이름이 겹치면 `Name (2)`로 만들고 `renamed: true` |
| `GET` | `/api/nodes/:id` | Properties 대화상자 정보: 항목, 위치(루트→부모 이름), 실제 공개 범위, 폴더면 하위 파일·폴더 수 |
| `GET` | `/api/folders/tree` | 계정의 모든 폴더 `{ id, name, parentId }`(이동·복사 대상 선택) |
| `PATCH` | `/api/nodes/:id` | `{ name }` 이름 변경(디스크도 함께). 이름이 겹치면 409와 `Suggested:` 문구 |
| `POST` | `/api/nodes/transfer` | `{ ids, targetId, mode: move\|copy }` → `{ done, renamed, targetName }`. 자기 자신·하위로 이동 불가, 겹치는 이름은 `Name (2)`, 복사는 새 id·링크, 다운로드 수 0, 용량 초과 시 507 |
| `POST` | `/api/nodes/delete` | `{ ids }` → `{ deleted }`. DB에서 지우고 볼륨의 `system/trash`로 옮긴다(정리 작업이 비움). 맨 위 항목마다 "Recently deleted" 항목(`DeletedItem`)이 생겨 휴지통이 비워질 때까지 복원할 수 있다. API v1 `DELETE /api/v1/nodes/:id`도 같다 |
| `GET` | `/api/trash` | "Recently deleted": `DeletedItemDto[] { id, name, type, kind, size, itemCount, deletedAt, expiresAt, location }`, 최근 삭제 순, 최대 `STORAGE.recentlyDeletedListMax`(1,000)개. `size`는 하위 파일 바이트 합(문자열), `itemCount`는 자신 포함 항목 수, `expiresAt` = `deletedAt` + `TRASH_RETENTION_HOURS`(기본 24시간, 실제 삭제는 그 뒤 첫 매일 정리), `location`은 삭제 당시 있던 폴더의 이름(루트부터). 만료·첫 다운로드 후 삭제로 정리 작업이 지운 항목은 들어오지 않는다 |
| `POST` | `/api/trash/:id/restore` | → `RestoredItem { name, renamed, folderId, folderName, folderIsRoot, inOriginalFolder }`. 같은 id·`linkId`·공유 설정·태그로 행을 되살리고 파일을 휴지통에서 꺼낸다. 원래 폴더가 계정에 있으면 그 안, 없으면 계정 루트(`inOriginalFolder: false`). 이름이 겹치면 `Name (2)`. 링크 활동 기록·업로드 링크는 복원되지 않는다. 다른 계정의 항목·이미 복원한 항목은 404, 계정이 그 뒤 다른 볼륨으로 옮겨졌으면 409, 휴지통이 이미 비워졌으면 410, 항목 수 한도를 넘으면 400 |
| `DELETE` | `/api/trash/:id` | "Delete forever" → `{ deleted: true }`. 항목과 그 휴지통 바이트 기록을 지우고(용량이 바로 돌아온다) 휴지통의 파일을 지운다. 다른 계정은 404, 다른 볼륨으로 옮겨진 계정은 409 |
| `POST` | `/api/nodes/tags` | `{ ids, add, remove }`. 태그는 소문자·공백→`-`·24자, 항목당 20개 |
| `POST` | `/api/nodes/rename-batch` | `{ items: [{ id, name }] }`(id 중복 없이 최대 `FILES.maxBatchItems` 500개) → `{ renamed }`. 선택한 여러 항목의 "Rename". 한 폴더의 항목만 받는다(섞이면 400 `Rename items of one folder at a time.`, 루트 400). 이름이 잘못됐거나 둘이 같은 이름이면 400. 선택 밖 항목이 쓰는 이름이면 409 `"<이름>" already exists here.`(아무것도 바뀌지 않음). 임시 이름을 거쳐 바꾸므로 서로 이름을 맞바꿀 수 있다. 다른 계정 항목은 404. 노드 id·링크·태그·설정은 그대로 |
| `GET` | `/api/nodes/:id/renumber?sort=name\|created\|modified\|taken&order=asc\|desc` | "Renumber files" 미리보기(바뀌는 것 없음). `id` = `root` 또는 폴더 id. `RenumberPreview { entries: [{ id, from, to }], skipped: [{ id, name, reason: hidden\|missing }], changes, conflict }`. 대상은 폴더 바로 아래 파일만(하위 폴더·숨김 파일·디스크에 없는 파일은 그대로). 번호는 최소 2자리(`01`), 파일이 100개 이상이면 자릿수가 늘어난다. 확장자는 원래 표기 그대로. `modified`는 파일 자체의 수정 시각(`modifiedAt`), `taken`은 사진·영상 메타데이터의 촬영일(`takenAt`, 없으면 수정일 → 생성일)이고 그때만 `takenFallbacks`(촬영일이 없어 다른 시각으로 정렬된 파일 수)가 붙는다. 새 이름이 남는 항목과 겹치면 `conflict`에 이유 |
| `POST` | `/api/nodes/:id/renumber` | `{ sort, order, expect: [{ id, to }], count }` → `{ renamed, unchanged }`. `expect`는 미리보기 `entries` 중 이름이 바뀌는 항목(순서 그대로), `count`는 `entries` 개수. 서버가 다시 계산한 계획과 다르면 409 `This folder changed. Review the new order.`(아무것도 바뀌지 않음). `count`가 없으면 `expect`를 전체 `entries`로 본다(첫 릴리스 클라이언트). 바뀌는 파일이 `RENUMBER_MAX_FILES`(기본 10,000)를 넘으면 400(미리보기 `conflict`에도 같은 문구). 노드 id·링크·태그·설정은 그대로 |
| `GET` | `/api/nodes/:id/auto-clean[?days=1–3650&basis=created\|modified]` | 폴더 자동 정리 규칙 → `AutoCleanView { rule: { olderThanDays, basis } \| null, due }`. `due`는 쿼리로 준 규칙(없으면 저장된 규칙)이 지금 옮길 파일 수(폴더 바로 아래 파일만). 루트는 400, 다른 계정의 폴더는 404 |
| `PUT` | `/api/nodes/:id/auto-clean` | `{ olderThanDays, basis }` 저장 → `AutoCleanView`. 매일 정리 작업이 다음 실행부터 오래된 파일을 Recently deleted로 옮긴다 |
| `DELETE` | `/api/nodes/:id/auto-clean` | 규칙 끄기 → `{ removed: true }`(이미 옮겨진 파일은 Recently deleted에 그대로) |
| `PUT` | `/api/nodes/:id/cover` | 폴더 표지 지정 `{ mode: "auto" }` · `{ mode: "icon" }` · `{ mode: "file", fileId }` → `NodeItem`. `file`은 그 폴더 아래 `FOLDER_COVER.maxDepth`(3)단계 안의 사진·영상만(아니면 400). `id` = `root`는 400, 다른 계정의 폴더·파일은 404. 설정은 복사본(지정 파일은 그 복사본으로)과 Recently deleted 복원에도 이어진다 |
| `GET` | `/api/nodes/:id/versions` | 파일의 이전 버전, 최신순 `FileVersionDto[] { id, size, mime, modifiedAt, replacedAt, expiresAt }`. 덮어쓰기 업로드가 만든다(`FILE_VERSIONS_DAYS` 동안 보관, 용량에 포함). 폴더나 다른 계정의 파일은 404 |
| `GET` | `/api/nodes/:id/versions/:vid/content` | 이전 버전 다운로드(첨부, 파일 이름 그대로, Range·ETag 지원) |
| `POST` | `/api/nodes/:id/versions/:vid/restore` | 이전 버전을 현재 파일로 되돌린다 → `{ nodeId }`. 현재 내용은 버전이 되고, 덮어쓰기처럼 새 node id가 공유 링크·설정·태그·즐겨찾기·버전을 이어받는다. 그사이 파일이 바뀌었으면 409 |
| `DELETE` | `/api/nodes/:id/versions/:vid` | 이전 버전을 바로 지운다(복원 불가) |
| `GET` | `/api/nodes/:id/duplicates?recursive=0\|1` | 내용(SHA-256·크기)이 같은 파일 묶음 `DuplicatesResult { groups: [{ sha256, size, wasted, files: [{ id, name, folderPath, parentId, parentIsRoot, kind, hasThumb, createdAt, modifiedAt }] }], scanned, unchecked, truncated }`. 묶음은 낭비 바이트가 큰 순, 파일은 오래된 순. `recursive=1`이면 하위 폴더까지. 해시가 없는 파일은 `unchecked`. `DUPLICATES_MAX_SCAN`(기본 10,000)개·`DUPLICATES.maxGroups`(500)개를 넘으면 `truncated`. 지우기는 일반 삭제(`/api/nodes/delete`)로 한다 |
| `GET` | `/api/tags` | 계정에서 쓰는 태그와 개수(태그 제안) |
| `PUT` | `/api/nodes/:id/settings` | 공유 설정(공개 범위, 만료·첫 다운로드 후 삭제는 관리자만, 다운로드 한도, `dailyCapGb` 일일 트래픽 한도(GB, `null` = 없음, 빼면 그대로), 비밀번호(argon2), 접근, 메모, 하위 항목에 적용) |
| `POST` | `/api/nodes/:id/link` | 공유 링크 재발급(옛 링크 즉시 무효, 활동 기록에 남음) |
| `GET` | `/api/nodes/:id/activity` | 링크 활동 최신 200개(폴더는 하위 항목 포함). Activity 대화상자가 이 목록으로 종류별(열기·보기·재생·다운로드) 합계와 최근 7일·30일 수를 센다(`domain/link-activity.ts`) |
| `GET` | `/api/nodes/:id/activity/csv` | 같은 기록을 CSV로 내려받기(`text/csv; charset=utf-8`, UTF-8 BOM, `Content-Disposition: attachment; "<이름> activity.csv"`, `no-store`). 열 `Time (UTC),Event,File,Device,Address,Country`, 최신순 최대 `SHARE.activityExportLimit`(10,000)개. `= + - @`(또는 탭·CR)로 시작하는 칸은 앞에 `'`를 붙여 수식으로 실행되지 않게 한다(`domain/csv.ts`). 소유자만, 다른 계정 항목은 404 |
| `GET` | `/api/nodes/:id/history?before=<id>` | 항목의 기록(Properties "History"): 업로드, 교체, 이름 바꾸기, 이동, 복사, 삭제, 복원, 이전 버전 복원, 공개 범위 변경, 링크 재발급. 폴더는 지금 안에 있는 항목과 그 일이 있을 때 안에 있던 항목(지웠거나 옮긴 항목)의 기록도 포함한다. 최신순 `FILE_ACTIVITY.pageSize`(30)개씩, `{ entries: [{ id, action, actor, name, self, detail, at }], nextCursor }`. `actor`는 `owner`·`token`·`dav`·`link`(업로드 링크 방문자)·`system`(매일 정리 등). 다른 계정 항목은 404 |
| `PUT` | `/api/nodes/:id/pause` | 관리자: 다운로드 일시정지/재개 |
| `POST` | `/api/nodes/:id/scan` | "Scan again": 바이러스 검사가 실패한(`scan: "failed"`) 파일을 다시 검사 큐에 넣는다 → `{ queued: true }`. `CLAMAV_HOST`가 없거나 실패한 파일이 아니면 400, 다른 계정은 404 |
| `POST` | `/api/uploads` | 업로드 준비 `{ target: home\|root\|폴더id, files: [{ rel, size }], dup?, fallbackName? }` → `{ kind: duplicates, names }` / `{ kind: nothing }` / `{ kind: ready, batchId, endpoint, folder, files }`. 이름 검증, 용량·볼륨 여유 공간(507), Home 업로드 폴더 생성. `dup`: `replace`(새 내용은 새 node id, 공유 링크·설정·태그·링크 기록은 유지, 옛 내용은 `FILE_VERSIONS_DAYS` 동안 이전 버전으로 남는다) · `keep`("name (2)") · `skip` |
| `POST` | `/api/uploads/resume` | 새로고침으로 끊긴 업로드 이어 올리기 `{ batchId, slot, uploadId }` → `{ offset }`. 이 계정의 끝나지 않은 업로드이고 길이·파일 이름이 배치의 `slot` 항목과 같으면 그 칸으로 넘겨받는다(이후 같은 업로드 URL로 tus HEAD/PATCH, 완료되면 새 배치의 폴더에 놓인다). 그 밖에는 404 → 처음부터 보낸다 |
| tus | `/api/uploads/tus/:volumeId[/:uploadId]` | 재개 가능한 업로드(tus 1.0, 청크 `UPLOAD_CHUNK_SIZE_MB`). 메타데이터 `batch`, `index`, `filename`, `lastModified`(선택, 파일의 `File.lastModified` ms. 없거나 미래 값이면 업로드 시각을 `modifiedAt`으로 저장). 업로드한 기기의 계정만 이어 올리거나 조회할 수 있다. 완료되면 `{ success, data: { nodeId, name, folderId } }`. `proxy.ts`를 거치지 않는다(본문 버퍼링 방지) |
| `GET` | `/api/favorites?folder=` | 즐겨찾기 한 단계 `FavoritesView { folder, path, folders, items, tree }`. `folder` 없음 = 맨 위. `items`는 항목이 실제로 있는 곳(`parentPath`, `parentId`)과 함께, 최근 추가 순. `folders`는 그 단계의 정리용 폴더(`itemCount` = 바로 안의 즐겨찾기·폴더 수), `tree`는 모든 정리용 폴더(이동 대상 선택). 없는 정리용 폴더는 404 |
| `GET` | `/api/favorites/tags?tags=a,b` | 정리용 폴더와 상관없이 태그를 모두 가진 즐겨찾기 `TaggedItem[]`(최근 추가 순, 최대 `FILES.maxFavorites`). Favorites 화면 검색의 `#tag` 모드. 태그 규칙은 `/api/search?tags=`와 같다(1–10개, 없으면 400) |
| `POST` | `/api/favorites` | `{ nodeIds, folderId? }` → 201 `{ added }`. 항목을 그 자리에 둔 채 Favorites(정리용 폴더 `folderId`, 없으면 맨 위)에 넣는다. 복사하지 않으므로 이름·공유·다운로드 수는 원본 그대로다. 이미 있는 항목은 옮기지 않는다. 계정 루트는 400, 다른 계정 항목은 404, `FILES.maxFavorites`(500)를 넘으면 400 |
| `POST` | `/api/favorites/remove` | `{ nodeIds }` → `{ removed }`. 즐겨찾기에서만 뺀다(항목은 그대로) |
| `POST` | `/api/favorites/move` | `{ nodeIds?, folderIds?, to }` → `{ moved }`. Favorites 안에서 즐겨찾기·정리용 폴더를 다른 정리용 폴더(`to`, null = 맨 위)로 옮긴다. 자기 자신·하위로는 400, 깊이 `FILES.favoriteFolderMaxDepth`(8) 초과 400, 같은 이름 폴더 409 |
| `POST` | `/api/favorites/folders` | `{ parentId, name }` → 201 `FavoriteFolderDto`. Favorites 안에만 있는 정리용 폴더(디스크에는 아무것도 없다). 이름 규칙은 파일 이름과 같고, 같은 이름은 409, 계정당 `FILES.maxFavoriteFolders`(200)개 |
| `GET` | `/api/favorites/folders/:id` | `{ favorites }`: 그 폴더와 하위 폴더 안의 즐겨찾기 수(삭제 대화상자) |
| `PATCH` | `/api/favorites/folders/:id` | `{ name }` 이름 변경(같은 이름 409) |
| `DELETE` | `/api/favorites/folders/:id?mode=remove\|lift` | 정리용 폴더 삭제 → `{ removedFavorites, movedUp }`. `remove`: 안의 즐겨찾기(하위 폴더 포함)를 함께 해제, `lift`: 즐겨찾기와 하위 폴더를 한 단계 위로 옮긴다(겹치는 폴더 이름은 "Name (2)"). 어느 쪽이든 항목 자체는 지우지 않는다 |
| `GET` | `/api/search?q=…` | 전역 검색(Ctrl/⌘ K): 빈 값이면 최근 파일 8개. 그 밖에는 모든 조건에 맞는 항목: `#태그`(모두 가진 항목), `type:folder\|video\|audio\|image\|other`(여러 개면 그중 하나), `newer:30d` / `older:1y`(수정일, 없으면 추가일. 단위 `d` `w` `m`(30일) `y`(365일)), 나머지 단어는 이름(후보 200개를 순위로 정렬해 최대 30개). 모르는 `type:`·`newer:` 값은 이름의 일부로 본다(`domain/search.ts`). 결과마다 폴더 경로. `q`는 200자까지 |
| `GET` | `/api/search?tags=a,b` | 계정 전체에서 모든 태그를 가진 항목(최대 500개)과 폴더 경로 |
| `GET` | `/api/saved-searches` | 저장한 전역 검색 `SavedSearchDto[] { id, query }`(오래된 순) |
| `POST` | `/api/saved-searches` | `{ query }` → `SavedSearchDto`. 정규화한 형태(`#trip type:image newer:14d beach`)로 저장하고, 같은 검색을 다시 저장하면 있는 것을 돌려준다. 빈 검색은 400, 계정당 `SEARCH.maxSaved`(50)개를 넘으면 400 |
| `DELETE` | `/api/saved-searches/:id` | → `{ deleted: true }`. 다른 계정의 것이나 없는 것은 404 |
| `GET`·`HEAD` | `/api/files/:id/download` | 원본 그대로 첨부 파일로 받기. SHA-256 ETag(304), Range(206/416), RFC 6266 파일명(한글). `STORAGE_ACCEL_ENABLED`면 Nginx `X-Accel-Redirect`로 넘긴다. 받은 바이트는 `TrafficDaily`에 기록 |
| `GET` | `/api/files/:id/hls/:segment` | 브라우저가 못 여는 영상의 HLS 재생. `index.m3u8`: 영상 전체의 VOD 목록(4초 세그먼트, 이름에 `?v=<버전>`). `<n>.ts`: 그 세그먼트(MPEG-TS, 720p H.264/AAC, 메타데이터 없음), 요청할 때 그 자리부터 변환한다. 아직 변환 중이면 503 `VIDEO_CONVERTING` + `Retry-After`, 변환 슬롯이 없으면 429, ffmpeg가 열 수 없는 파일은 404 |
| `GET`·`HEAD` | `/api/files/:id/stream` | 뷰어·인라인 재생용. 영상·음악·이미지만 inline, SVG·HTML은 항상 첨부(`nosniff`). `?transcode=1`: 브라우저가 못 여는 영상을 ffmpeg로 720p H.264/AAC fragmented MP4로 변환하며 전송(동시 `VIDEO_TRANSCODE_MAX`개, 꽉 차면 429 + `Retry-After`, 0이면 404). 저장된 변환본이 있으면 그것을 Range로 보낸다. 응답(HEAD 포함)의 `x-relayfiles-transcode`가 `stored` 또는 `live` |
| `GET`·`HEAD` | `/api/files/:id/preview` | 뷰어용 이미지: 워커가 만든 WebP 미리보기(최대 2560px, 메타데이터 없음). 없으면(작은 파일, GIF, 처리 전) `stream`과 같은 원본 |
| `GET` | `/api/files/:id/thumb` | 워커가 만든 WebP 썸네일(최대 576px, 메타데이터 없음). 아직 없으면 404 |
| `GET` | `/api/zip?ids=a,b` | 파일·폴더를 하나의 zip으로(store 모드, 폴더 구조와 빈 폴더 유지). 이름은 `폴더.zip` / `파일.zip` / `상위 · N items.zip` |

### 내 계정 (My Profile)

| 메서드 | 경로 | 설명 |
|---|---|---|
| `POST` | `/api/me/token` | 새 토큰 발급. 최근 로그인·재인증이 필요하다(`REAUTH_REQUIRED`). 기존 토큰은 즉시 무효, 이 기기를 뺀 모든 기기 로그아웃, 개인 API 토큰 전부 폐기. 새 토큰을 한 번 돌려준다 |
| `GET`·`DELETE` | `/api/me/sessions` | 이 계정에 로그인된 기기 목록(이 기기 먼저) / "Sign out all others" |
| `DELETE` | `/api/me/sessions/:id` | 다른 기기 하나 로그아웃 |
| `GET` | `/api/me/security-log` | 이 계정의 보안 로그, 최신순 `?cursor=&limit=`(기본 `SECURITY_LOG.pageSize` 20, 최대 100) → `{ events: [{ id, kind, detail, os, browser, ipMasked, country, at }], nextCursor }`. 다른 계정이나 정리된 항목의 cursor는 400. 종류는 `src/domain/security-log.ts` |
| `POST` | `/api/me/export` | 내보내기를 지금 시작할 수 있는지만 확인한다 → `{ ready: true }`. 최근 로그인이 아니면 `REAUTH_REQUIRED`(403, 앱이 확인 창을 연다), 최근에 시작했으면 429 + `retryAfter` |
| `GET` | `/api/me/export` | 계정 전체를 tar 하나로 받는다(`relayfiles-<계정>-<YYYYMMDD>.tar`, 디스크에서 바로 스트리밍). 폴더 구조 그대로이고, 끝에 `.relayfiles/manifest.json`(경로별 태그·메모·공개 범위·접근·다운로드 한도·만든/바꾼 시각·SHA-256, 즐겨찾기와 정리용 폴더, 읽지 못해 빠진 파일 `skipped`)이 붙는다. 링크 id와 링크 비밀번호는 넣지 않는다. 최근 로그인이 필요하고, 계정당 동시에 1개, `EXPORT.repeatAfterMinutes`(10분)에 한 번 시작할 수 있다(429 + `Retry-After`). 보낸 바이트는 트래픽에 더하고, 보안 로그에 `account.exported`를 남긴다 |
| `GET` | `/api/files/all` | All Files 페이지(`/files/all`) → `{ items, nextCursor, counts }`. 계정의 모든 파일(하위 폴더 안까지, 폴더 제외)을 한 목록으로 준다. 항목은 `TaggedItem`(`parentPath` 등 위치 포함). `?sort=date\|date-asc\|name\|name-desc\|size\|size-asc`(기본 `date`: 추가한 날짜 최신순, 같으면 id 순), `kind=all\|video\|audio\|image\|other`, `q`(전역 검색과 같은 문법: 이름 단어, `#태그`, `type:`, `newer:`/`older:`. `type:folder`만 주면 빈 목록), `cursor`(앞 페이지의 `nextCursor`), `limit`(기본 `ALL_FILES.pageSize` 120, 최대 `ALL_FILES.listLimit` 500). keyset 페이지라 뒤 페이지도 비용이 같다. `counts`(첫 페이지만, 뒤 페이지는 null)는 검색에 맞는 파일 수를 전체와 종류별로 준다(종류 필터 자신은 빼고 센다). 디스크에 없는 파일과 교체되며 비켜난 행은 빠지고, 정렬과 다른 cursor는 400 |
| `GET` | `/api/timeline` | Photos 페이지(`/files/photos`) → `{ items, nextCursor }`. 계정의 사진·영상을 찍은 날짜(`takenAt`, 없으면 `modifiedAt`, 그것도 없으면 `createdAt`) 최신순, 같으면 id 순. `?cursor=`(앞 페이지의 `nextCursor`)`&limit=`(기본 `TIMELINE.pageSize` 120, 최대 `TIMELINE.listLimit` 500). 항목은 `{ id, name, kind, size, hasThumb, date, dated, parentId, parentIsRoot }`(`dated`: `date`가 찍은 날짜인지). 디스크에 없는 파일, 교체되며 비켜난 행, 바이러스 검사 전·실패한 방문자 업로드는 빠진다. 모르는 cursor는 400 |
| `GET` | `/api/me/storage` | Storage 페이지 → `{ usedBytes, trashBytes, quotaBytes, bars, largest, stale, staleAfterDays }`. `bars`는 루트 바로 아래 항목마다 하위 전체 파일 바이트(큰 순, `STORAGE_VIEW.maxBars` 8개를 넘으면 나머지를 "Other" 하나로). `largest`는 가장 큰 파일 `STORAGE_VIEW.largestFiles` 50개, `stale`은 `STORAGE_VIEW.staleAfterDays`(180일)보다 전에 추가됐고 그 뒤 공유 링크로 열기·보기·재생·다운로드가 없는 파일(최대 200개, 큰 순). 둘 다 `TaggedItem`(경로 포함). 소유자 본인의 다운로드는 기록하지 않으므로 공유 링크 기준이다 |
| `GET` | `/api/shares` | Shared by me → `{ items, truncated }`. 밖에서 열 수 있는 항목, 새것부터. 공개된 부분의 맨 위 항목(위가 비공개인데 자기가 Public), 그리고 공개 상태에서 자기 비밀번호·다운로드 한도·만료·첫 다운로드 후 삭제·다운로드 중지가 있는 항목만 나온다. 위 폴더 덕분에 공개된 항목은 따로 나오지 않는다. 항목은 `TaggedItem` + `lastActivityAt`(공유 링크의 마지막 열기·재생·다운로드, 없으면 null). 후보는 `SHARE.sharedListMax`(1,000)개까지 읽고, 넘으면 `truncated: true` |
| `GET` | `/api/collections` | 컬렉션 링크 `CollectionDto[] { id, linkId, url, name, note, expiry, expAt, burn, downloadLimit, downloads, hasPassword, access, createdAt, items }`(새것부터, `items`는 순서대로이고 지운 항목은 빠진다) |
| `POST` | `/api/collections` | `{ name, nodeIds, note?, expiry?, burn?, downloadLimit?, password?, access? }` → 201 `CollectionDto`. 이 계정의 파일·폴더 여러 개(`SHARE.collectionMaxItems` 500개까지)를 링크 하나로 공유한다. 다른 계정의 항목이 하나라도 있으면 404. `expiry`·`burn`은 관리자만 적용된다(항목 설정과 같다). 계정당 `SHARE.collectionsPerAccount`(200)개 |
| `PATCH` | `/api/collections/:id` | 보낸 필드만 바꾼다(`nodeIds`는 항목 전체를 그 순서로 바꾼다, `password: ""`는 해제) → `CollectionDto`. 다른 계정의 것은 404 |
| `DELETE` | `/api/collections/:id` | 컬렉션 링크를 지운다(링크는 즉시 404, 항목은 그대로) → `{ deleted: true }` |
| `POST` | `/api/shares/private` | `{ ids }`(최대 `FILES.maxBatchItems`)를 한꺼번에 Private로 바꾼다 → `{ updated }`. 모두 이 계정의 항목이어야 하고, 하나라도 아니면 아무것도 바꾸지 않고 404 |
| `PATCH` | `/api/me/preferences` | `{ stripMetadataOnShare }` 공개 링크 사진의 위치·카메라 정보 제거 |
| `POST` | `/api/me/purge` | "Purge now": 만료된 항목(만료 시각이 지났거나 1회 다운로드 후 삭제가 사용됨)을 바로 삭제 → `{ deleted }` |
| `DELETE` | `/api/me` | 계정, 토큰, 모든 파일 삭제(폴더는 볼륨 휴지통으로) 후 이 기기에서 로그아웃. 최근 로그인·재인증이 필요하다(`REAUTH_REQUIRED`). 관리자 계정 삭제는 감사 로그에 남으며, 마지막 관리자는 400 `Keep at least one admin` |
| `GET`·`POST` | `/api/me/api-tokens` | 개인 API 토큰 목록(토큰 값은 없음) / 새 토큰 `{ name, scopes, expiresInDays: 7\|30\|90\|365\|null }` → `{ token, item }`(201, 토큰은 이때 한 번만). 최근 로그인·재인증이 필요하다(`REAUTH_REQUIRED`). `metrics:read`는 관리자만(403). 계정당 `API.maxTokensPerAccount`(20)개. 감사 로그 `apiToken.create` |
| `DELETE` | `/api/me/api-tokens/:id` | 토큰 폐기(즉시 무효). 다른 계정의 토큰은 404. 감사 로그 `apiToken.revoke` |

### API v1 (스크립트·앱용, 개인 API 토큰)

기계가 읽는 명세는 [`docs/openapi.json`](openapi.json)(OpenAPI 3.1)이다. `src/contracts/api-v1-routes.ts`의 라우트 목록과 zod 스키마에서 `npm run openapi`로 만들고, `npm run check:openapi`(`npm run check`·CI)가 코드와 다르면 실패한다. 응답 스키마는 앱이 쓰는 TypeScript 타입과 같은지 타입 검사가 확인하고(`api-v1.test.ts`), `src/app/api/v1`의 라우트가 목록에 빠지면 `api-v1-routes.test.ts`가 실패한다.

프로필 "API tokens"에서 만든 토큰(`rfp_<id>_<43자>`)을 `Authorization: Bearer <token>`으로 보낸다. 쿠키는 읽지 않는다(브라우저 세션으로는 호출할 수 없다). 응답 형식과 에러 코드는 위와 같다.

- 토큰이 없거나 틀리거나 만료됐거나 계정이 삭제일에 닿으면 401, 범위(scope)가 없으면 403.
- 토큰마다 분당 `API.requestsPerMinute`(120)회를 넘기면 429 + `Retry-After`.
- 범위: `files:read`(보기·다운로드·검색·공유 설정 읽기), `files:write`(업로드·폴더 만들기·이름 변경·이동·공유 설정 변경·링크 재발급·삭제), `metrics:read`(관리자, `/metrics`용).
- 다른 계정의 항목은 404.

| 메서드 | 경로 | 범위 | 설명 |
|---|---|---|---|
| `GET` | `/api/v1/me` | 아무거나 | 계정 id·이름·관리자 여부, `quotaBytes`, `usedBytes`, 이 토큰의 `scopes` |
| `GET` | `/api/v1/folders/:id` | `files:read` | 폴더(`root` 또는 id), 경로, 하위 항목(웹 앱의 `/api/folders/:id`와 같은 형식) |
| `POST` | `/api/v1/folders` | `files:write` | `{ parentId: "root"\|id, name }` 폴더 만들기(201). 이름이 겹치면 "Name (2)" |
| `POST` | `/api/v1/files?folder=root\|id&name=` | `files:write` | 요청 본문 전체가 파일 하나(`Content-Length` 필수). 이름이 겹치면 "name (2)". 용량·항목 수·크기 한도는 tus 업로드와 같다. 201 `{ nodeId, name, folderId, linkId, url }` — `url`은 공유 링크(공개 여부는 폴더 설정을 따른다). 본문은 Nginx `client_max_body_size`(`NGINX_MAX_BODY_MB`)까지, 더 큰 파일은 `POST /api/v1/uploads`(tus)로 |
| `POST` | `/api/v1/uploads` | `files:write` | 큰 파일·이어 올리기용 tus 배치를 만든다. 본문 `{ folder: "root"\|id, files: [{ rel, size }], dup? }` → 웹 앱 `/api/uploads`와 같은 `{ kind: "ready", batchId, endpoint, folder, files }`(이름이 겹치고 `dup`이 없으면 `{ kind: "duplicates", names }`). 각 파일은 `endpoint`로 tus 1.0(메타데이터 `batch`·`index`·`filename`)을 보낸다. **같은 토큰**(`Authorization: Bearer`, `files:write`)만 그 배치의 파일을 만들고·이어 보내고·취소할 수 있다(다른 토큰은 404, 토큰 없음 401). tus 요청은 토큰마다 분당 `API.uploadRequestsPerMinute`(600)회까지. `dup: "replace"`면 덮어쓴 파일은 버전으로 남는다. CLI(`cli/`)가 이것을 쓴다 |
| `GET`·`HEAD` | `/api/v1/files/:id` | `files:read` | 원본 다운로드(Range·ETag는 웹 앱과 같다). `HEAD`는 같은 헤더(`Content-Length`·`ETag`)에 본문 없음, 트래픽으로 세지 않는다 |
| `GET` | `/api/v1/search?q=` | `files:read` | 웹 앱 `/api/search`와 같다: 빈 값이면 최근 파일, `#태그`(URL에서는 `%23`), `type:`, `newer:`/`older:` 조건과 이름(규칙은 `/api/search`). `?tags=a,b`도 받는다. 결과마다 폴더 경로(`TaggedItem[]`) |
| `GET` | `/api/v1/shares` | `files:read` | 웹 앱 `/api/shares`와 같은 `{ items, truncated }` |
| `GET` | `/api/v1/collections` | `files:read` | 웹 앱 `/api/collections`와 같은 `CollectionDto[]` |
| `POST` | `/api/v1/collections` | `files:write` | 웹 앱 `POST /api/collections`와 같다 → 201 `CollectionDto` |
| `GET` | `/api/v1/favorites?folder=` | `files:read` | 웹 앱 `/api/favorites`와 같은 `FavoritesView`. 정리용 폴더 관리(만들기·이름 변경·이동·삭제)는 웹 앱에서만 한다 |
| `PATCH` | `/api/v1/nodes/:id` | `files:write` | `{ name?, parentId?: "root"\|id, favorite?: boolean }`(하나 이상) 이름 변경·이동(디스크도 함께)·즐겨찾기(`true` = Favorites 맨 위에 추가, 이미 있으면 그대로, `false` = 빼기) → `NodeItem`. 이동이 먼저라 새 이름은 대상 폴더에서 검사한다. 끝나는 곳에 같은 이름이 있으면 409와 `Suggested:` 문구(웹 앱 이동과 달리 "Name (2)"로 바꾸지 않는다). 자기 자신·하위·루트 이동은 400 |
| `DELETE` | `/api/v1/nodes/:id` | `files:write` | 파일이나 폴더(안의 모든 것 포함) 삭제, 볼륨 휴지통으로 → `{ deleted }` |
| `GET` | `/api/v1/nodes/:id/share` | `files:read` | 공유 링크와 설정 `ApiV1Share { id, name, type, linkId, url, visibility: inherit\|private\|public, effectiveVisibility, access: both\|stream, downloadLimit, downloads, note, hasPassword, expiry, expAt, burn }` |
| `PATCH` | `/api/v1/nodes/:id/share` | `files:write` | 보낸 필드만 바꾼다 `{ visibility?, access?, downloadLimit?(null=없음), note?, password?(문자열=설정, null·""=해제), applyDown?, expiry?, burn? }` → `ApiV1Share`. 모르는 필드는 400. `expiry`·`burn`은 관리자만(그 밖에는 403) |
| `POST` | `/api/v1/nodes/:id/link` | `files:write` | 공유 링크 재발급(옛 링크 즉시 무효, 활동 기록에 남음) → `ApiV1Share` |

ShareX 예: Request URL `https://<도메인>/api/v1/files?name={filename}`, Method `POST`, Body `Binary`, Header `Authorization: Bearer rfp_…`, URL `{json:data.url}`. curl: `curl -H "Authorization: Bearer $TOKEN" --data-binary @a.png "https://<도메인>/api/v1/files?name=a.png"`.

### WebDAV (`npm run dav`)

별도 프로세스(`scripts/dav-server.mts`)가 `DAV.prefix`(`/dav`) 아래에서 답한다(Next.js route handler는 PROPFIND를 받을 수 없다). Nginx가 `/dav/`를 `DAV_HOST:DAV_PORT`로 넘긴다.

- **인증**: 개인 API 토큰을 Basic 인증의 비밀번호로 보낸다(사용자 이름은 무시). Bearer도 된다. 읽기(`PROPFIND`, `GET`, `HEAD`)는 `files:read`, 변경은 `files:write` 범위가 필요하다. 없거나 틀리면 401 + `WWW-Authenticate: Basic`, 범위가 없으면 403.
- **요청 한도**: 토큰마다 분당 `DAV.requestsPerMinute`(600)회. API v1과 따로 센다. 넘으면 429 + `Retry-After`.
- **경로**: 토큰 계정의 루트에서 시작한다(`/dav/Photos/a.jpg`). 다른 계정의 항목은 없는 것과 같다(404).
- `OPTIONS`: `DAV: 1, 2`, `Allow`에 아래 메서드를 모두 적는다. 인증이 필요 없다. 그 밖의 메서드는 405다.
- `PROPFIND`: `Depth: 0`은 그 항목만, `Depth: 1`은 폴더와 바로 아래 항목을 207 multistatus로 준다. 속성은 `displayname`, `creationdate`, `getlastmodified`, `resourcetype`, `getcontentlength`, `getcontenttype`, `getetag`(SHA-256)이다. `Depth`가 없거나 `infinity`면 403 `propfind-finite-depth`다.
- `GET`·`HEAD`: 파일 다운로드(첨부, Range·ETag 지원). 폴더는 405.
- `PUT`: 파일 하나를 통째로 받는다(`direct-upload.service` `uploadWholeFile`, 웹 업로드와 같은 이름 검증·항목 한도·용량 예약·해시·미디어 큐).
  - 크기는 `Content-Length`로, 없으면 Finder가 chunked 본문과 함께 보내는 `X-Expected-Entity-Length`로 받는다. 둘 다 없으면 411.
  - 같은 이름의 파일이 있으면 **Replace**로 처리한다: 옛 내용은 버전(`FILE_VERSIONS_DAYS`)으로 남고 공유 링크·설정·태그는 그대로다. 새 파일 201, 교체 204.
  - 폴더가 없으면 409, 그 이름이 폴더면 405.
  - macOS의 `._이름`·`.DS_Store`는 받고 버린다(`DAV.skipMacMetadata`). 없는 이 파일의 `DELETE`도 204다.
- `MKCOL`: 새 폴더 201. 이름이 이미 있으면 405, 상위 폴더가 없으면 409, 본문이 있으면 415.
- `DELETE`: "Recently deleted"로 보낸다(204). 루트는 403.
- `MOVE`·`COPY`: `Destination`(절대 URL 또는 경로, `/dav` 아래)으로 옮기거나 복사한다. 새 이름이면 201, 있던 항목을 바꾸면 204.
  - 대상 폴더가 없으면 409. 자기 자신이나 루트로는 403, 폴더를 자기 안으로(또는 자기 상위 위로) 보내면 409.
  - 대상에 항목이 있으면 `Overwrite: F`일 때 412, 아니면 바꾼다. **파일을 파일 위로 옮기면**(편집기가 임시 파일로 저장한 뒤 원본 이름으로 바꾸는 방식) Replace와 같다: 옛 내용은 버전으로 남고 공유 링크·설정·즐겨찾기·버전 기록이 옮긴 파일로 넘어간다. 그 밖의 경우는 대상을 "Recently deleted"로 보낸 뒤 옮긴다.
  - `COPY`의 `Depth: 0`은 폴더만(내용 없이) 만든다.
- `LOCK`·`UNLOCK`: Finder와 Windows는 잠금이 없으면 읽기 전용으로 연결한다. 잠금은 **권고용**이다(토큰을 주고 갱신하지만 다른 요청을 막지 않는다). 시간은 `Timeout`의 `Second-N`, 최대 `DAV.lockTimeoutSeconds`(3600). 없는 이름을 잠그면 빈 파일을 만든다(201).
- `PROPPATCH`: 207로 성공을 답하지만 사용자 속성은 저장하지 않는다(Windows가 파일 시각을 쓰려고 보낸다).

### Prometheus 지표

| 메서드 | 경로 | 설명 |
|---|---|---|
| `GET` | `/metrics` | Prometheus 텍스트(0.0.4). 관리자의 개인 API 토큰(`metrics:read`)을 `Authorization: Bearer`로, `ADMIN_ALLOWED_CIDRS`가 있으면 그 대역에서만. 토큰 없음 401, 범위 없음·멤버·대역 밖 403. 계정·파일·클라이언트를 레이블에 넣지 않는다. 지표 목록은 [runbook.md "Prometheus·Grafana"](runbook.md#prometheusgrafana) |

### 관리자 (`ADMIN_ALLOWED_CIDRS`로 접근 주소 제한 가능)

| 메서드 | 경로 | 설명 |
|---|---|---|
| `GET` | `/api/admin/accounts` | 모든 계정과 파일 수·사용량, 이 기기에 로그인된 계정(`here`)과 활성 계정(`you`) |
| `PATCH` | `/api/admin/accounts/:id` | Manage: `{ isAdmin, days: 0\|7\|30\|90\|365\|"default"\|"never", reset, quotaGb\|null }`. 연장은 현재 삭제일(지났으면 오늘)에 더한다. 마지막 관리자는 강등 불가(400 `Keep at least one admin`) |
| `DELETE` | `/api/admin/accounts/:id` | 멤버 계정과 모든 파일 삭제(관리자는 먼저 멤버로 바꿔야 함) |
| `GET` | `/api/admin/settings` | 가입 모드, 최근 공지, 초대 코드 |
| `PUT` | `/api/admin/settings/signup` | `{ mode: open\|invite\|closed }` |
| `POST`·`DELETE` | `/api/admin/announcement` | `{ text, level: info\|warn\|maint }` 게시(이전 공지는 내려감) / 내리기. File Manager 상단에 표시, 브라우저별로 닫기 |
| `POST` | `/api/admin/invites` | 초대 코드 `XXXX-XXXX` 생성 `{ maxUses?, expiresInDays? }`(기본 1개 계정, `INVITE.defaultExpiryDays`(7)일. 최대 `INVITE.maxUses`(100)개, `maxExpiryDays`(90)일, `expiresInDays: null`이면 만료 없음). 재인증 필요, 감사 로그에 한도 기록 |
| `DELETE` | `/api/admin/invites/:code` | 아직 쓸 수 있는 코드 취소(다 쓴 코드·만료된 코드는 404) |
| `POST` | `/api/admin/cleanup` | "Run cleanup now": 삭제일이 지난 계정과 만료 항목 삭제 → `{ accounts, items }` |
| `GET` | `/api/admin/audit` | 감사 로그 최신순 페이지 `{ events: AuditEntry[], nextCursor }`. `?limit=`(기본 `AUTH.auditPageSize` 50, 최대 200) · `?cursor=<이전 페이지 마지막 id>`(없어진 id는 400) · `?group=accounts\|signup\|tokens\|server` · `?account=<계정 id>`(행위자 또는 대상). Server 페이지 "Audit log" 카드가 쓴다(역할·삭제일·용량 변경, 계정 삭제, 가입 모드, 정리 실행, 초대 생성·취소, 관리자 토큰 보기·재발급, 공지 게시·내리기, 장애 등록·수정·삭제, API 토큰 만들기·폐기, 사용량 리포트 CSV 받기) |
| `GET` | `/api/admin/usage` | 사용량 리포트 `?from=&to=`(UTC 날짜, 양끝 포함; 생략하면 오늘까지 `ADMIN_REPORT.defaultDays` 30일, 최대 `ADMIN_REPORT.maxDays` 366일, 벗어나면 400). 계정마다 사용 바이트·할당량·파일·폴더 수·휴지통 바이트(현재 값), 기간의 공유 트래픽, API 토큰 수, 마지막 로그인. 전체 공유 트래픽은 월별로 준다. 파일 이름·링크·IP는 넣지 않는다 |
| `GET` | `/api/admin/usage/csv` | 같은 리포트의 CSV(수식 주입 방지 `domain/csv.ts`). 감사 로그 `report.export` |
| `GET` | `/api/events` | 파일 목록 실시간 갱신 SSE(활성 계정). 다른 기기·WebDAV·CLI·워커가 계정의 파일을 바꾸면 `data: changed`(내용 없음)를 보낸다. 몰려 온 변경은 `LIVE.coalesceMs`(1초)마다 하나로 합친다. `LIVE.heartbeatMs`(25초)마다 주석 줄, 세션은 `LIVE.sessionCheckMs`(60초)마다 다시 확인, `LIVE.maxLifetimeMs`(1시간) 뒤 끝나면 브라우저가 다시 연결한다. 한 계정이 한 앱 프로세스에 `LIVE.maxPerAccount`(10)개까지 열 수 있고 넘으면 429 |
| `GET` | `/api/admin/server/stream` | Server 페이지 실측 지표 SSE(1.5초마다 스냅샷, 느린 스냅샷은 겹치지 않고 건너뜀) |
| `POST` | `/api/admin/incidents` | Status 페이지 Incident 등록 `{ title, text, severity, date, duration, resolved }` |
| `PUT`·`DELETE` | `/api/admin/incidents/:id` | Incident 수정 / 삭제 |

### 업로드 전용 링크 (File request)

폴더 메뉴 "Upload links"에서 만든다. 방문자는 `/r/<id>`에서 그 폴더에 파일을 넣을 수 있지만 폴더 내용은 볼 수 없다([security.md](security.md#업로드)).

| 메서드 | 경로 | 설명 |
|---|---|---|
| `GET` | `/api/file-requests?folder=root\|id` | 그 폴더의 업로드 링크(`FileRequestDto`: `url`, 제목, 비밀번호 여부, `status: open\|expired\|full`, 만료, 한도, 받은 파일 수·바이트). 로그인 필요 |
| `POST` | `/api/file-requests` | `{ folderId, title, password\|null, expiresInDays: 1\|7\|30\|null, maxFiles\|null, maxMb\|null }` → 201. 다른 계정의 폴더는 404, 계정당 `FILE_REQUEST.maxPerAccount`(50)개 |
| `DELETE` | `/api/file-requests/:id` | 링크 삭제(받은 파일은 남는다). 다른 계정의 링크는 404 |
| `GET` | `/api/r/:id` | 방문자용 `FileRequestView` `{ status: open\|locked\|expired\|full, title, ownerName, filesLeft, bytesLeft, maxFileBytes }`. 없는 링크는 404 |
| `POST` | `/api/r/:id/unlock` | `{ password }`. 맞으면 `rf_sh` 쿠키에 기록, 틀리면 403 `Wrong password`, 주소당 10분에 10회·네트워크당 10분에 30회·전체 1시간에 200회를 넘기면 429 |
| `POST` | `/api/r/:id/uploads` | `{ files: [{ name, size }] }`(최대 100개) → `{ batchId, endpoint }`. 이후 웹 앱과 같은 tus 엔드포인트로 보낸다(배치 순서 = `index`). 잠김 401, 만료·가득 참 410, 한도 초과 400(`This link accepts 2 more files.`), 쿼터·공간 부족 507, 주소당 시간당 30배치 초과 429 |

### 공유 링크 (공개, 로그인 불필요)

페이지 `/d/<linkId>`(하위 폴더는 `?f=<folderId>`)는 서버가 상태를 판정한다. 링크 id는 항목(`Node.linkId`)이나 컬렉션(`ShareCollection.linkId`)의 것이다. 컬렉션 페이지는 컬렉션 이름의 폴더처럼 보이고(맨 위 `view.root.id`·`folder.id` = 컬렉션 id, "Download all"은 `zip?folder=<컬렉션 id>`), 그 안의 폴더 항목으로 들어갈 수 있다. 상태는 컬렉션 자신의 만료·첫 다운로드 후 삭제·한도·비밀번호(와 소유자 계정 삭제일)로 정하고 항상 공개다. 항목은 비공개여도 컬렉션에 넣은 것이면 나오지만, 계정 루트부터 그 항목까지에 비밀번호가 있거나 만료됐거나 첫 다운로드 후 삭제가 쓰인 항목은 빠진다(파일 요청 404). 다운로드는 컬렉션과, 경로 위에서 한도가 걸린 항목에 함께 센다. 순서: 만료(링크나 위 폴더의 만료 시각이 지났거나, "다운로드 1회 후 삭제"가 사용됨, 또는 소유자 계정이 삭제일에 닿음) → 다운로드 한도 도달 → 비공개 → 비밀번호(링크와 위 폴더의 비밀번호 모두) → 열림. 비공개이거나 자기 비밀번호가 있거나 만료된 하위 항목은 목록·크기·zip에서 빠진다. 열 수 있거나 비밀번호로 열 수 있는 링크만 `name`을 보낸다([security.md](security.md#공유-링크다운로드)). 링크 소유자가 보면 "Visitor preview" 바가 붙고, 다운로드 수·활동 기록에 남지 않는다.

| 메서드 | 경로 | 설명 |
|---|---|---|
| `POST` | `/api/share/:linkId/unlock` | `{ password }` argon2 확인. 맞으면 서명된 `rf_sh` 쿠키(12시간)에 그 비밀번호를 가진 항목(링크나 위 폴더)을 기록. 다른 비밀번호가 남았으면 페이지가 다시 묻는다. 틀리면 403 `Wrong password`, 주소당 10분에 10회·네트워크당 10분에 30회·전체 1시간에 200회를 넘기면 429 |
| `GET` | `/api/share/:linkId/files/:id/hls/:segment` | 소유자 `hls`와 같은 HLS 재생. 다운로드 한도나 첫 다운로드 후 삭제가 걸린 파일은 `index.m3u8`을 열 때 브라우저마다 한 번 세고(`rf_dv`), 세그먼트는 그 브라우저의 grant가 있어야 한다(없으면 403). 세그먼트마다 일일 트래픽 한도에 넣는다 |
| `GET`·`HEAD` | `/api/share/:linkId/files/:id/stream` | 방문자 재생·보기. 처음 요청만 "Played/Viewed"로 기록(30분 중복 제거). 다운로드 한도나 첫 다운로드 후 삭제가 걸린 파일은 브라우저마다 한 번 다운로드로 센다(`rf_dv` 쿠키). `?transcode=1`은 소유자 `stream`과 같은 변환 |
| `GET`·`HEAD` | `/api/share/:linkId/files/:id/preview` | 뷰어용 이미지(WebP 미리보기, 메타데이터 없음, 없으면 `stream`과 같은 응답). "Viewed" 기록, 다음 사진 미리 받기(`x-relayfiles-prefetch` 헤더)는 세지 않는다 |
| — | 만료로 지워진 링크 | 만료(자체 만료일, 첫 다운로드 후 삭제, 계정 삭제일)로 항목이 정리되면 그 링크와 하위 항목의 링크를 `LinkTombstone`에 `SHARE.tombstoneDays`(90일) 동안 남긴다. 그동안 `/d/<linkId>`는 "This link has expired" 카드, 파일 요청은 410. 존재한 적 없는 링크나 새 링크로 바뀐 옛 링크는 계속 404 |
| `GET` | `/api/share/:linkId/files/:id/thumb` | 목록 미리보기(WebP, 메타데이터 없음). 공유 페이지의 폴더 항목 `cover`(표지 파일 id)도 이 주소로 보인다. 표지는 방문자가 볼 수 있는 파일(비공개·비밀번호·만료된 하위 항목 제외)에서만 고른다. 재생과 같은 접근 검사(만료 410, 잠김 401, 비공개 404)이고 Stream only 링크에서도 허용. 세거나 기록하지 않는다. 썸네일이 아직 없으면 404 |
| `GET`·`HEAD` | `/api/share/:linkId/files/:id/download` | 방문자 다운로드. 파일, 링크, 경로 위의 한도·첫 다운로드 후 삭제 항목의 다운로드 수 +1(이어받기 허가는 `rf_dv` 쿠키, `If-Range`가 ETag와 다르면 파일 전체로 판단), "Downloaded" 기록, 10분 창 혼잡도에 반영. 5회 이상이면 속도 제한(`X-Accel-Limit-Rate` 또는 앱 스로틀), 10회 이상이면 429 + `Retry-After`. 경로 위 항목(링크의 항목과 그 위 폴더, 파일 자신)의 일일 트래픽 한도나 계정의 `SHARE_DAILY_BYTES_CAP_GB`를 다 쓰면 429 + `Retry-After`(UTC 자정까지, `stream`·`zip`도 같다). Stream only 링크는 403. HEAD는 확인만 하고 세지 않는다 |
| `GET`·`HEAD` | `/api/share/:linkId/zip?folder=id` | "Download all": 방문자가 볼 수 있는 내용만 zip으로. HEAD는 확인만(세지 않음, 주소당 1분에 30회). 항목이 `SHARE.zipMaxItems`(100,000)를 넘으면 413 |

- 이미지는 계정 설정 "Strip metadata on public links"(기본 켬)일 때 위치·카메라 정보를 지운 사본으로 나간다(워커가 만든 사본만, 요청 중에는 이미지를 디코딩하지 않는다). 사본이 아직 없으면 503 `MEDIA_NOT_READY`와 `Retry-After`(다시 큐에 넣는다), 지울 수 없는 형식이나 워커가 실패한 파일(ffmpeg 7.1 미만의 HEIC 포함)(`Node.stripFailed`)은 415로 거절한다. zip에서는 빼고 `Not included.txt`에 이유와 함께 적는다.
