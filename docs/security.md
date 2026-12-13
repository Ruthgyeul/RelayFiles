# 보안 모델

코드와 함께 갱신한다. 구조와 저장소 역할은 [architecture.md](architecture.md)를 본다.

## 파일 스토리지

| 위협 | 구현 |
|---|---|
| 경로 조작 | 경로는 클라이언트에서 받지 않고 노드 이름으로 서버가 만든다. 각 이름은 `domain/names.ts`의 `nameError`(빈 값, `.`/`..`, `/`, C0·C1 제어 문자(NUL·줄바꿈 포함), 텍스트 방향 제어 문자(U+202A–202E, U+2066–2069: "invoice\u202Efdp.exe"처럼 확장자를 숨긴다), 앞뒤 공백, 255바이트 초과 거부)를 통과해야 한다. 결과 경로가 `users/<accountId>` 아래인지 `path.resolve` 뒤 다시 확인한다(`storage/safe-path.ts`) |
| 계정 id 위조 | 계정 id는 12자 base32 형식(`domain/ids.ts`)만 허용한다 |
| 심볼릭 링크 | 계정 루트부터 대상까지 모든 구성요소를 `lstat`으로 확인해 링크가 있으면 거부한다. 파일은 `O_NOFOLLOW`로 연다 |
| 업로드 경로 | 완료된 업로드와 복사본은 볼륨의 `system/tmp/uploads` 아래에서만 옮긴다 |
| 덮어쓰기 | 디스크의 이름 변경·이동·제자리 옮기기(업로드, 복사, 파일 위로 옮기기)는 모두 `renameNoReplace`(`link()` 뒤 `unlink()`, 하드 링크가 안 되면 확인 후 `rename`)로 한다. DB와 디스크가 어긋나 디스크에만 있는 항목이 그 이름에 있으면 아무것도 덮어쓰지 않고 409 "Something on the server's disk is in the way…"로 끝난다(`StorageTargetExistsError`, `apiHandler`·tus·WebDAV가 같은 답을 준다). `storage:fsck`로 무엇인지 확인한다 |
| 중복 제거 | 하드 링크는 같은 계정의 파일 사이에만 만들고, 원본 경로도 같은 경로 검사(`pathOf`)를 거친다. 폴더 복사는 일반 파일과 폴더만 따라가고 그 밖의 항목(심볼릭 링크 등)이 있으면 거부한다. 재업로드는 DB의 SHA-256과 디스크의 크기가 모두 같을 때만 링크한다 |
| 권한 | 디렉터리 `0700`, 마커 파일 `0600`. 운영에서는 전용 계정(uid 10001)이 소유한다 |
| SSD 미마운트 | `.relayfiles-volume` 마커가 없으면 볼륨을 offline으로 판단하고 쓰지 않는다. 마커가 다른 볼륨이거나 레이아웃 버전이 다르면 사용하지 않는다 |
| DB·디스크 불일치 | `withStorageTransaction`이 DB 트랜잭션 실패 시 파일 변경을 역순으로 되돌린다. 되돌리기 실패는 `storage rollback step failed` 에러 로그로 남는다. `npm run storage:fsck`가 DB와 디스크를 대조해 디스크에만 있는 항목(휴지통으로 이동), DB에만 있는 파일(`missing` 표시), 크기가 다른 파일을 찾는다(기본은 보고만, `--fix`로 정리. `--fix`는 볼륨을 `READONLY`로 잡고 진행 중인 쓰기가 끝난 뒤에만 고친다: 커밋 전인 업로드·복사의 파일을 "디스크에만 있음"으로 휴지통에 넣지 않는다) |
| 볼륨 이동 | 이동 중인 계정(`migrating`)과 레이아웃 마이그레이션 중인 볼륨(`READONLY`)은 쓰기를 503 `STORAGE_BUSY`로 막는다. 쓰기는 시작할 때 한 번, 그리고 스토리지 트랜잭션 안에서 계정·볼륨 쓰기 잠금(advisory lock, 공유)을 잡은 뒤 다시 확인한다. 이동·마이그레이션은 같은 잠금을 배타로 잡아 진행 중인 쓰기가 끝난 뒤 표시를 켜므로, 오래 걸린 복사·업로드가 떠나는 볼륨에만 파일을 남기지 않는다([architecture.md "쓰기 잠금"](architecture.md#쓰기-잠금)). 복사본은 모든 파일의 SHA-256이 원본과 같고, 전환 직전에 원본이 해시한 그대로이며 DB의 모든 항목이 복사본에 있을 때만 사용한다. 원본은 휴지통에 `TRASH_RETENTION_HOURS`(기본 24시간) 남긴다 |
| 분실·도난 | SSD 전체를 LUKS2로 암호화한다(앱은 파일을 따로 암호화하지 않으며, 디스크의 파일은 업로드한 원본과 같다) |

## 로그

- `server/logger.ts`의 `redact()`가 `token`, `password`, `secret`, `authorization`, `cookie`, `ip`, `x-forwarded-for`, `cf-connecting-ip` 키의 값을 `[redacted]`로 바꾼다.
- 운영 로그 레벨은 warn 이상, 파일은 `LOG_DIR`(기본 `/var/log/relayfiles`)에 쓴다.
- Nginx 접근 로그(세 배포 모두 `log_format relayfiles`)에는 클라이언트 주소와 쿼리 문자열이 없다. 경로는 클라이언트가 보낸 요청(`$request_uri`)에서 만든다. 아는 사람은 누구나 쓸 수 있는 공유 링크·업로드 링크 id(`/d/`, `/api/share/`, `/r/`, `/api/r/`)는 `:id`로, WebDAV 경로(폴더·파일 이름)는 `/dav/:path`로 바꿔 남긴다. X-Accel로 넘어간 내부 경로(`/_protected/…`)도 남지 않는다. Nginx는 정규화한 경로로 라우팅하므로, 정규화되지 않은 경로(`%` 인코딩, `//`, `/.` 구간이 있는 경로)는 가리기 규칙을 비켜 가지 못하게 경로 대신 `/:unusual`로 남긴다.

## 알림 (웹훅)

관리자가 `.env`에 넣은 `NOTIFY_WEBHOOK_URL` 한 곳으로만 보낸다([runbook.md "알림 설정"](runbook.md#알림-설정)). 방문자나 계정이 받는 곳을 정할 수 없다.

| 보내는 것 | 보내지 않는 것 |
|---|---|
| 업로드 링크: 소유 계정 이름, 링크 제목, 파일 이름·크기(묶음이면 개수·합계) | 방문자 IP·기기·브라우저, 링크 URL·id, 폴더 id·경로, 파일 내용, 비밀번호 |
| 볼륨: 볼륨 id, 여유 바이트, 예비 비율, 원인 종류(표시 파일 없음·다른 볼륨·쓰기 불가) | 마운트 경로 등 내부 경로, 디스크 오류 원문 |
| 백업 검증: 덤프 파일 이름, 문제 목록(`backupProblems`의 문장: 시각, 스키마 이름, 행 수, fsck 차이 수, restic 결과) | 복원 DB 연결 문자열, 계정·파일 이름 |
| 모든 알림: 사이트 origin(`PUBLIC_URL`), 시각, 제목 | 토큰, 쿠키, 세션 |

- 주소 검사(`env.ts`): https, 또는 LAN 호스트로 가는 http만 받는다(평문이 인터넷을 지나지 않게). URL에 사용자·비밀번호를 넣을 수 없고, 비밀값은 `NOTIFY_WEBHOOK_TOKEN`(`Authorization: Bearer`)으로 따로 둔다. Discord·Telegram은 URL 자체가 비밀이므로 로그·오류 메시지에 URL을 넣지 않는다(`webhook answered 401`, `webhook not reached: ECONNREFUSED`처럼 상태·오류 코드만).
- 요청: 워커만 보낸다(웹 요청 안에서 외부로 나가지 않는다). `AbortSignal.timeout(NOTIFY.requestTimeoutMs)`, 리디렉트는 따라가지 않고 실패로 본다(다른 호스트로 보내지는 일이 없다). 응답 본문은 읽지 않고 버린다.
- 내용 주입: 이름의 제어 문자(줄바꿈 등)는 공백으로 바꾼다. Discord는 `allowed_mentions: { parse: [] }`로 `@everyone` 같은 이름이 아무도 부르지 않게 하고, Telegram은 `parse_mode` 없이 평문으로 보낸다. ntfy 헤더(제목·우선순위)에는 고정 문구만 넣는다.
- 양: 업로드 링크 알림은 링크마다 60초에 한 번으로 묶이고(방문자가 파일 1만 개를 올려도 메시지는 몇 개), 볼륨 경보는 종류·볼륨마다 반복 제한이 있다.

## 실시간 갱신 스트림

- `GET /api/events`는 로그인한 계정의 것만 열리고(`auth: "active"`), 세션을 `LIVE.sessionCheckMs`마다 다시 확인해 로그아웃되면 끝난다. 이벤트는 `changed` 한 단어라 파일 이름이나 경로가 실리지 않는다. 받은 페이지는 평소의 요청(권한 검사, 다른 계정은 404)으로 다시 읽는다.
- 한 계정이 한 앱 프로세스에 여는 스트림은 `LIVE.maxPerAccount`(10)개까지다. Redis 채널 이름에 `REDIS_KEY_PREFIX`가 붙어 Redis를 함께 쓰는 다른 설치와 섞이지 않는다(tus 잠금 해제 채널도 같다).

## API

- 예상하지 못한 예외는 응답에 내용을 싣지 않는다(`apiHandler`). 요청 id로 로그를 찾는다.

## 인증

- **계정 토큰**(40자)은 평문으로 저장하지 않는다. `Account.tokenLookup` = HMAC-SHA256(`TOKEN_HMAC_KEY`)으로 로그인 시 계정을 찾고, `Account.tokenEnc` = AES-256-GCM(`TOKEN_ENC_KEY`, `[키 id 4B][IV 12B][tag 16B][암호문]`)으로 소유자가 프로필에서 다시 볼 수 있게 한다(`server/auth/token-crypto.ts`). 계정 id를 GCM의 인증 데이터(AAD)로 넣어, 암호문을 다른 계정 행에 복사하면 복호화되지 않는다. AAD 없이 저장된 옛 값은 읽히고, 다음 로그인이나 `npm run keys:rotate`가 새 형식으로 다시 쓴다.
- **키 교체**: `*_PREVIOUS`를 설정하면 옛 키로 만든 값도 읽힌다. 다음 로그인 때 새 키로 다시 암호화·해시한다. `npm run keys:rotate`가 모든 계정을 새 키로 다시 저장하면 `*_PREVIOUS`를 지운다(절차: [runbook.md](runbook.md#비밀값-교체)).
- **기기 쿠키** `rf_s`: 이 기기에 로그인한 세션 id 목록(최대 10)과 활성 세션만 담고 HMAC으로 서명한다(`COOKIE_SECRET`, 교체 시 `COOKIE_SECRET_PREVIOUS`). 서명 입력은 `relayfiles-cookie-v2\0<용도>\0<값>`이라 한 쿠키용으로 서명한 값을 다른 쿠키(`rf_sh` 등)가 받지 않는다. 용도를 구분하기 전의 서명은 `COOKIES.acceptLegacySignatures`가 켜져 있는 동안 받는다(기존 기기가 로그아웃되지 않게. 세션 쿠키 수명 365일이 지난 릴리스에서 끈다). `HttpOnly`, `SameSite=Lax`, `PUBLIC_URL`이 https면 `Secure`. 토큰은 쿠키에 넣지 않는다.
- **세션 폐기**: 요청마다 DB에서 `Session.revokedAt`과 계정 만료를 확인하므로 다른 기기에서 로그아웃하거나 만료되면 즉시 무효가 된다. 무효 세션은 쿠키에서 지운다.
- **세션 절대 수명**(`domain/session.ts`): 로그인(`Session.createdAt`)부터 관리자 `AUTH.adminSessionDays`(7일), 일반 `AUTH.memberSessionDays`(14일)가 지나면 세션이 끝난다. 계정이 만료되지 않는 관리자라도 기기 세션은 영구적이지 않다.
- **재인증**: 토큰 보기·재발급, 자기 계정 삭제(마지막 관리자는 지울 수 없다)와 관리자의 계정 관리(역할·삭제일·용량)·삭제, 가입 모드 변경은 세션이 최근 `AUTH.reauthWindowMin`(10분) 안에 로그인했거나 토큰을 다시 입력했을 때만 허용한다(`requireRecentAuth`, 아니면 403 `REAUTH_REQUIRED`). 일반 계정도 같다. 토큰은 만료되지 않고 어디서나 로그인할 수 있어서, 두고 간 기기나 페이지에 주입된 스크립트가 읽으면 계정이 영구히 넘어가기 때문이다. 새 계정은 가입 직후(창 안)에 토큰을 볼 수 있다. 입력은 `POST /api/auth/reauth`이고 로그인과 같은 잠금 단계를 쓰지만, 세는 단위는 주소가 아니라 **계정**이다(`reauth:<accountId>`). 같은 주소(CGNAT, 공용 네트워크)의 다른 사람이 로그인을 틀려도 관리자의 재인증은 막히지 않고, 재인증 추측은 주소를 바꿔도 그 계정의 잠금으로 모인다.
- **감사 로그**(`AuditEvent`): 관리자 작업(위 작업 + 정리 실행, 초대 생성·취소)을 행위자 id·이름, 대상, 짧은 설명, 마스킹한 주소와 함께 남긴다. 초대 코드는 앞 4자만 적는다. `AUTH.auditRetentionDays`(365일)가 지나면 매일 정리 작업이 지운다. 조회: Server 페이지 "Audit log" 카드(`GET /api/admin/audit`).
- **사용량 리포트**(Accounts 페이지 "Usage report", `GET /api/admin/usage`): 관리자에게 계정별 용량·항목 수·휴지통·공유 트래픽·API 토큰 수·마지막 로그인을 보여 준다. 숫자로 된 집계만 담고 파일 이름·링크·IP는 넣지 않는다. CSV 받기는 감사 로그 `report.export`에 남는다. 계정 이름은 수식으로 시작해도 `domain/csv.ts`가 앞에 작은따옴표를 붙여 글자로 남긴다.
- **개인 보안 로그**(`AccountEvent`): 계정마다 자기 기록을 Profile "Security log" 카드(`GET /api/me/security-log`)에서 본다. 기록하는 것: 계정 생성, 토큰 로그인, 로그아웃, 다른 기기 로그아웃(기기 이름)·모두 로그아웃(대수), 새 토큰 발급(함께 폐기된 API 토큰 수), 재인증 성공·실패, API 토큰 만들기·폐기(이름), 거부된 API 토큰(토큰 이름과 이유: `wrong secret`·`expired`). 각 행에는 OS·브라우저·국가와 마스킹한 주소만 남고 실제 IP는 저장하지 않는다.
  - 거부된 API 토큰은 토큰 id가 실제로 있는 경우에만, 토큰당 `SECURITY_LOG.rejectedTokenRepeatSec`(10분)에 한 번 남긴다(Redis `SET NX`). 같은 스크립트가 옛 토큰으로 계속 재시도해도 로그가 넘치지 않는다.
  - **한계**: 로그인 화면에서 틀린 계정 토큰은 어느 계정과도 맞지 않으므로 누구의 로그에도 남지 않는다(주소별 잠금은 그대로 동작한다). 재인증 실패는 로그인된 계정을 알기 때문에 남는다.
  - 기록 실패는 동작을 실패시키지 않는다(로그만 남긴다). `SECURITY_LOG.retentionDays`(90일)가 지나면 매일 정리 작업이 지우고, 계정을 삭제하면 함께 지워진다(FK cascade).
- **`env:check`**: 운영 모드에서 `ADMIN_ALLOWED_CIDRS`가 비어 있으면 경고한다.
- **관리자 역할 변경 직렬화**: 강등과 관리자 계정 삭제는 트랜잭션 안에서 advisory lock(`lockAdminRoles`)을 잡고 관리자 수를 센다. 두 관리자가 동시에 서로를 강등해도 0명이 되지 않는다.
- **관리자 작업 기록**: 초대 생성·정리 실행은 재인증이 필요하고, 공지 게시·내리기, 장애 등록·수정·삭제도 감사 로그에 남는다.
- **관리자 Server 스트림(SSE)**: `METRICS.streamSessionCheckMs`(30초)마다 세션을 다시 읽어 로그아웃·강등·대역 밖이면 끊고, 한 연결은 `streamMaxLifetimeMs`(1시간)까지(EventSource가 다시 연결하며 다시 확인), 계정당 동시 `streamMaxPerAccount`(3)개까지.
- **세션 정리**: 기기 쿠키는 세션 10개까지라, 새 로그인이 밀어낸 가장 오래된 세션은 DB에서도 폐기한다. 매일 정리 작업이 폐기된 세션과 가장 긴 세션 수명보다 오래된 세션 행을 지운다.
- **로그인 잠금**: 클라이언트 주소(HMAC으로 가린 키, IPv6는 `/64` 단위 — `rateLimitSubject`)마다 Redis에 시도 횟수를 센다. 5회마다 30초 → 120초 → 600초 잠금(`LOGIN_MAX_ATTEMPTS`, `LOGIN_LOCK_SECONDS`). 잠긴 동안에는 올바른 토큰도 429로 거부한다. 시도는 토큰을 확인하기 **전에** Lua 스크립트 하나로 센다(잠김 확인·증가·잠금이 원자적이라 동시에 보낸 추측이 잠금 전에 모두 통과하지 못한다). 맞는 토큰은 자기 시도 하나만 돌려받고, 같은 주소의 이전 실패는 그대로 남는다(자기 계정으로 로그인해 다른 계정 추측의 실패 기록을 지울 수 없다).
- **익명 가입 제한**: 같은 주소에서 시간당 10개(`SIGNUPS_PER_HOUR`), 같은 네트워크(IPv4 /24, IPv6 /48)에서 합쳐 시간당 30개(`SIGNUPS_PER_NETWORK_HOUR`, 기본값은 `config/policy.ts`). 크롤러가 디스크에 계정 폴더를 채우는 것을 막고, 한 대역 안에서 주소를 바꿔 가며 가입해도 네트워크 한도에 걸린다. 가입이 열려 있는데 `ANON_TOTAL_QUOTA_GB`가 비어 있으면 운영 `env:check`와 Server 페이지의 가입 카드가 경고한다. 공유·업로드 링크의 새 비밀번호는 8자 이상이다(`MIN_SHARE_PASSWORD_LENGTH`, 이미 정한 비밀번호는 그대로 쓴다). 가입 모드(Open/Invite only/Closed)는 `ServerConfig.signupMode`, 초대 코드는 만들 때 정한 수(`maxUses`, 기본 1)의 계정만 만들고 만료일(`expiresAt`, 기본 7일)이 지나면 쓸 수 없다. 사용은 한 번의 조건부 UPDATE(`uses < maxUses`, 만료 전)라 마지막 남은 사용에 동시에 가입해도 하나만 통과한다. 다 썼거나 만료된 코드는 `INVITE.keepFinishedDays`(30일) 뒤 매일 정리 작업이 지운다.
- **계정 생성의 원자성**: 계정 행, 루트 폴더 노드, 기기 세션, 볼륨의 `users/<accountId>/` 디렉터리를 `withStorageTransaction`으로 함께 만든다. 중간에 실패하면 DB는 롤백되고 디렉터리는 휴지통으로 옮긴다.
- **클라이언트 주소**: `CF-Connecting-IP` → `X-Real-IP` 순으로 읽는다. 앱 포트는 Nginx를 통해서만 접근 가능해야 한다(직접 노출하면 헤더 위조로 잠금을 우회할 수 있음). Docker 배포의 app 컨테이너는 포트를 공개하지 않고, k3s의 app Service는 클러스터 안에서만 열린다(ClusterIP). `npm run start`로 직접 띄우면 `APP_HOST`(기본 `127.0.0.1`, 비어 있어도 루프백)로 루프백에만 연다. 앞단 Nginx는 방문자가 보낸 `CF-Connecting-IP`를 비워서 넘긴다. 세션에는 마스킹한 주소(`a.b.•••.•••`)와 Cloudflare 국가·도시 헤더만 저장한다.
- **`src/proxy.ts`**: 모든 요청에 `x-request-id`를 붙이고(클라이언트가 보낸 값은 UUID일 때만 쓴다. 로그와 에러 페이지에 임의 문자열이 들어가지 않게), `ADMIN_ALLOWED_CIDRS`가 있으면 `/admin/*`·`/api/admin/*`를 그 대역에서만 허용한다(페이지는 프록시가 직접 보내는 403 HTML, API는 403 JSON. rewrite를 쓰면 상태가 200이 되고 `x-middleware-rewrite`에 내부 주소가 드러난다). 정적 파일 확장자 제외는 `/api` 밖에서만 적용한다(`.png`로 끝나는 API 경로도 CSRF·대역 검사를 받는다). 관리자 대역은 `requireAdmin`과 관리자 레이아웃에서도 다시 확인한다(`DeviceSession.adminNetwork`). 다른 사이트 Origin에서 온 API 쓰기 요청(POST 등)은 403으로 거부한다(CSRF 방어). 권한 검사는 각 핸들러에서 다시 한다.
- **개인 API 토큰**(`/api/v1`): `rfp_<토큰 id 12자>_<난수 43자>`(약 250비트). 평문은 만들 때 한 번만 보여 주고 `ApiToken.secretHash` = argon2id 해시만 저장한다(DB가 새도 토큰을 되살리거나 대조할 수 없다). 요청은 토큰 id로 행을 찾아 argon2로 확인하고, 같은 프로세스는 확인한 토큰을 `API.verifyCacheSec`(5분) 동안 기억해 요청마다 해시하지 않는다(행은 매 요청 다시 읽으므로 폐기·만료는 즉시 반영된다). 없는 id는 해시 계산 없이 401이라 추측 요청으로 CPU를 쓰게 할 수 없다. 있는 id에 대한 비밀 확인(argon2)도 실행하기 **전에** 센다(`auth/api-token-limiter.ts`): 클라이언트 네트워크(IPv4 /24, IPv6 /48)마다 10분에 30회(`API.secretChecksPerNetwork`), 토큰 id마다 어디서든 10분에 100회(`secretChecksPerToken`). 넘으면 해시 없이 429다. 맞는 비밀은 자기 확인 하나를 돌려받고, 확인된 토큰은 5분 동안 다시 확인하지 않으므로 정상 사용은 예산을 쓰지 않는다. 대신 id를 아는 사람이 계속 추측하면 그 토큰의 새 확인이 10분 동안 429가 될 수 있다(의도한 트레이드오프). 키를 쓰지 않으므로 `TOKEN_HMAC_KEY` 교체와 무관하다. `Authorization: Bearer`로만 받고 쿠키는 읽지 않으므로 다른 사이트가 브라우저를 통해 호출할 수 없다(그래서 `/api/v1/files` 업로드는 본문을 버퍼링하지 않게 `proxy.ts`를 거치지 않는다). 범위(`files:read`·`files:write`·`metrics:read`, 마지막은 관리자만)를 매 요청 확인하고(읽기·다운로드·검색·공유 설정 보기는 `files:read`, 업로드·이름 변경·이동·삭제·공유 설정 변경·링크 재발급은 `files:write`, 항목의 만료·첫 다운로드 후 삭제는 웹 앱처럼 관리자 계정만 바꿀 수 있다), 토큰마다 분당 `API.requestsPerMinute`(120)회, 계정당 `API.maxTokensPerAccount`(20)개. 만료일(7·30·90·365일 또는 없음)이 지난 토큰은 거부하고 매일 정리 작업이 지운다. 계정이 삭제일에 닿으면 토큰도 무효. 만들기는 재인증이 필요하고 만들기·폐기는 감사 로그에 남는다. 계정 토큰과 달리 로그인에는 쓸 수 없다.
- **쓰지 않는 토큰 경고**: 프로필의 "API tokens" 목록은 상태가 ok가 아닌 토큰에 경고 칩을 붙인다(`domain/api-token.ts` `tokenHealth`). 판정은 브라우저 시계로 하고, 서버 응답에는 상태를 넣지 않는다.
  - 만료가 `API.expiringWarnDays`(7일) 안에 있으면 "Expires soon".
  - `API.staleAfterDays`(90일) 동안 쓰이지 않았으면 "Not used for 90 days".
  - 만든 지 `API.unusedAfterDays`(7일)가 지나도록 한 번도 쓰이지 않았으면 "Never used".
  - 잊힌 토큰은 계정에 들어오는 상시 통로이므로 뒤의 두 경우는 폐기를 권한다. 자동으로 폐기하지는 않는다.
- **토큰 재발급의 범위**(`regenerateToken`): 새 계정 토큰을 만들면 같은 트랜잭션에서 다른 기기 세션을 폐기하고 개인 API 토큰도 모두 지운다. 계정 토큰이 샜을 때 재발급하는 것인데, 훔친 사람이 그 사이(새 로그인은 재인증 창 안이다) 만료 없는 API 토큰을 만들어 두었다면 그것으로 계속 들어올 수 있기 때문이다. 토큰 개수 한도(`API.maxTokensPerAccount`)는 계정별 advisory lock 아래에서 세고 만들므로 동시에 만들어도 넘지 않는다.
- **토큰 교체와 동시 쓰기**: 로그인은 토큰을 트랜잭션 밖에서 확인하므로, 그 사이 다른 기기에서 재발급하면 옛 토큰으로 세션이 생기거나(재발급의 세션 폐기 뒤) 옛 토큰이 다시 저장될 수 있었다. 로그인 트랜잭션은 먼저 "읽은 토큰이 아직 그대로일 때만" 마지막 로그인 시각을 쓰고(`touchAccountLoginIf`, 행 잠금), 아니면 401이다. `keys:rotate`도 읽은 토큰이 그대로일 때만 다시 저장한다(`restoreAccountTokenIf`).
- **`/metrics`**: 관리자 계정의 `metrics:read` 토큰과 `ADMIN_ALLOWED_CIDRS`(설정된 경우)를 매 요청 확인한다. 토큰을 만든 뒤 멤버로 강등되면 그 토큰으로도 읽지 못한다. 레이블에는 서비스·구성 요소 이름, 디스크 장치 이름, 작업 상태만 쓴다(계정 id·이름, 파일 이름, 주소는 넣지 않는다).
- **첫 관리자**: 서버에서 `npm run admin:create`. 토큰은 터미널에 한 번만 출력된다.

## 업로드

- 업로드는 `POST /api/uploads`로 배치를 만든 뒤 tus로 보낸다. 배치(계정, 볼륨, 대상 폴더, 파일 목록, 중복 처리 방식)는 Redis에 `UPLOAD_TMP_TTL_HOURS` 동안 저장되고, tus 업로드는 시작할 때 크기를 밝혀야 하고(`Upload-Defer-Length` 불가) 배치에 적힌 크기와 같아야 시작된다. 그 크기로 용량·여유 공간을 검사하고, 완료 시 받은 바이트 수를 다시 대조한다.
- **진행 중인 업로드 예약**(`server/upload/reservations.ts`, `space.service.ts`): 확정된 파일만 보면 동시에 시작한 업로드가 각각 검사를 통과해 쿼터나 디스크를 넘는다. tus 업로드를 시작할 때 계정·볼륨·익명 계정 전체(`ANON_TOTAL_QUOTA_GB`) 범위마다 남은 공간과 진행 중 예약 합계를 Lua 스크립트 하나로 확인하고 예약한다. 완료(파일이 사용량에 들어감)·거부·취소(tus DELETE) 때 풀고, 남은 예약은 `UPLOAD_TMP_TTL_HOURS` 뒤 저절로 소멸한다(그때 조각도 정리된다). 배치 준비(`POST /api/uploads`)도 예약을 포함해 검사한다.
- **배치 칸은 파일 하나만 놓는다**(`server/upload/batches.ts` `claimSlot`): tus 업로드는 메타데이터의 배치 id·칸 번호만으로 만들어지므로, 막지 않으면 같은 칸으로 업로드를 몇 번이든 만들어 파일을 계속 놓을 수 있다(0바이트 업로드는 POST 한 번에 끝나 쿼터에도 안 걸린다). 업로드를 만들 때 Lua 스크립트로 `upload:claim:<배치>:<칸>`을 이 업로드로 잡는다. 칸의 파일이 이미 놓였거나 놓이는 중이면 400 "This file was already uploaded."로 거절한다(tus 클라이언트가 재시도하는 409는 쓰지 않는다). 아직 끝나지 않은 업로드가 칸을 잡고 있으면 새 업로드가 넘겨받고 옛 업로드는 서버에서 끝낸다(예약을 풀고 받은 조각을 지운다). 연결이 끊겨 POST 응답을 받지 못한 클라이언트가 다시 만드는 경우다. 완료 단계는 업로드가 아직 칸을 잡고 있을 때만 파일을 놓고 칸을 "놓음"으로 바꾸므로 칸 하나에 파일은 하나뿐이다. 취소(tus DELETE)·거부·완료 실패는 칸을 풀어 다시 보낼 수 있게 한다. 크기가 배치와 다른 요청은 칸을 잡기 전에 거절한다. 이어 올리기는 새 배치의 칸을 넘겨받은 업로드 id로 잡되, 다른 업로드가 잡은 칸은 넘겨받지 않는다(404). 완료 단계에서도 항목 수 한도를 다시 확인한다(그 사이 다른 배치의 파일이 들어왔을 수 있다).
- 파일별 취소는 보내는 중인 파일에 tus DELETE를 보내므로 그 파일의 예약이 바로 풀린다(위와 같은 경로). 아직 시작하지 않은 파일은 서버에 아무것도 만들지 않는다.
- tus 업로드 id마다 소유 계정을 Redis에 기록하고, 이어 올리기·조회·취소 요청은 같은 기기에 그 계정이 로그인해 있을 때만 허용한다(다른 계정은 404).
- **새로고침 뒤 이어 올리기**(`POST /api/uploads/resume`, `server/upload/resume.ts`): 새 배치의 파일 하나가 이 기기의 끝나지 않은 tus 업로드를 넘겨받는다. 업로드 소유 계정과 새 배치 계정이 요청한 계정과 같고(업로드 전용 링크의 업로드는 대상 아님), 업로드가 배치 볼륨의 임시 영역에 남아 있으며 받은 바이트 < 길이, 길이·파일 이름이 배치 항목과 같고, 같은 배치의 다른 칸이 이미 가져가지 않았을 때만 허용한다. 하나라도 어긋나면 404(존재 여부를 드러내지 않음)이고 클라이언트는 그 파일을 처음부터 보낸다. 업로드 id가 그대로라 공간 예약은 같은 id로 갱신되고(두 번 세지 않음), 소유자 기록을 새로 고친 뒤 `upload:slot:<id>`에 새 배치·칸을 적는다. tus 완료 단계는 메타데이터의 배치보다 이 값을 먼저 읽어 새 배치의 폴더·중복 처리로 둔다.
- 조각은 볼륨의 `system/tmp/uploads/`에 쌓이고, 완료되면 같은 파일시스템 안에서 `rename`으로 사용자 폴더에 들어간다(복사 없음). 파일 종류는 내용(매직 바이트)으로 판정하고, SHA-256을 기록한다.
- 완료 처리가 실패하면(그 사이 대상 폴더가 지워짐, 이름 충돌 등) 받은 조각을 바로 지운다. 6시간 뒤 정리를 기다리는 동안 어떤 용량 검사에도 잡히지 않기 때문이다. `moveIntoPlace`는 상위 폴더를 다시 만들지 않는다(완료 중 이름이 바뀐 폴더의 옛 경로가 디스크에 되살아나지 않게). 계정 루트 폴더만 다시 만든다.
- Home 업로드도 폴더 깊이(`STORAGE.maxFolderDepth`)를 검사한다.
- **휴지통 바이트도 용량에 들어간다**(`TrashedBytes`): 지운 파일은 매일 정리 전까지 볼륨 휴지통에서 디스크를 차지한다. 그 바이트를 계정 쿼터와 익명 전체 한도에 넣고, 매일 정리 작업이 휴지통과 같은 기준 시각으로 기록을 지운다. "올리고 지우기"를 반복해 볼륨을 채울 수 없다. 지운 바이트는 삭제 트랜잭션 안에서 지울 트리 전체를 `FOR UPDATE`로 잠근 뒤 센다(그 사이 폴더에 들어온 파일도 함께 지워지고 함께 센다). 기록은 휴지통이 있는 볼륨(`TrashedBytes.volumeId`)을 갖고, 매일 정리는 실제로 비운 볼륨(`ACTIVE`·`DRAINING`)의 기록만 지운다(`READONLY`·`OFFLINE` 볼륨의 휴지통은 계속 센다).
- **복사**(`copyNodes`)는 업로드처럼 계정·볼륨·익명 전체 범위에 공간을 예약한다(동시에 보낸 복사가 모두 통과하지 못한다). 바이트는 DB 트랜잭션 밖에서 볼륨의 `system/tmp/uploads/copy-<id>/item`으로 먼저 복사하고(reflink 가능), 짧은 트랜잭션에서 행 삽입과 `rename`만 한다. 큰 복사가 DB 연결을 붙잡거나 트랜잭션 제한 시간을 넘긴 뒤 롤백되지 않는다. 복사는 처음 읽은 DB 행마다 파일을 하나씩 만든다(디스크의 폴더를 통째로 읽지 않는다). 그래서 DB에 없는 디스크 파일은 따라오지 않고, 그 사이 이름이 바뀌거나 지워진 파일이 있으면 409로 멈추며 아무것도 남기지 않는다. 매일 정리는 복사 준비 폴더 자체의 시각을 보므로(하드 링크된 파일은 원본의 옛 mtime을 가진다) 진행 중인 복사를 지우지 않는다.
- 계정당 파일·폴더 수는 `FILES.maxItemsPerAccount`(10만, 관리자는 무제한)까지다. 0바이트 파일은 쿼터를 쓰지 않으므로 개수 제한이 없으면 inode와 DB를 고갈시킬 수 있다.
- 휴지통 항목 이름은 `<시각>-<무작위 8자>-<계정>-<이름>`이다(같은 밀리초에 같은 이름을 지워도 충돌하지 않는다).
- **복원(Recently deleted)**: `DeletedItem`은 계정 범위로만 찾으므로 다른 계정의 id는 404다(목록에도 나오지 않는다). 휴지통 경로는 클라이언트에서 받지 않고 서버가 저장한 값만 쓰며, 드라이버는 그 경로의 항목 이름(형식 검사)만 써서 볼륨 휴지통 바로 아래 항목만 다룬다. 되돌릴 위치는 서버가 원래 부모 id(계정의 폴더일 때만) 또는 계정 루트로 계산하고, `resolveInsideUserRoot`·심볼릭 링크 검사를 그대로 거친다. 복원은 다른 쓰기와 같이 `lockAccountForWrite` 아래에서 하고, 계정이 다른 볼륨으로 옮겨졌으면 409로 거절한다(옛 볼륨에 쓰지 않는다). 디스크에 같은 이름이 있으면 덮어쓰지 않는다. 복원한 항목은 같은 `linkId`와 공유 설정(비밀번호 해시, 공개 범위, 다운로드 수·한도)을 되찾으므로 지우기 전에 보낸 링크가 다시 열린다. 스냅샷에는 Node 행과 같은 정보(비밀번호는 argon2 해시만)가 들어 있다. 만료·첫 다운로드 후 삭제로 지워진 항목은 링크를 되살리지 않도록 복원 대상이 아니다. 복원으로 휴지통 바이트가 파일 바이트로 바뀔 뿐이라 쿼터는 그대로이고, 항목 수 한도(`FILES.maxItemsPerAccount`)는 다시 확인한다.
- tus 서버의 CORS는 `PUBLIC_URL` origin만 허용한다(기본값 `*` 대신). tus 경로는 `apiHandler`를 쓰지 않지만 예외를 잡아 내부 내용 없이 500으로 답하고, 깨진 쿠키 인코딩은 로그아웃 상태로 본다.
- `proxy.ts` matcher는 정적 파일을 확장자가 아니라 이름(`_next/static/`, `_next/image`, `favicon.ico`, `icon.svg`, `apple-icon.png`, `icons/`)으로만 건너뛴다. `.png` 등으로 끝나는 페이지·API 경로(관리 페이지, 링크 id, 파일 이름)도 관리 대역 검사, CSRF 검사, request id, 보안 헤더를 거친다.
- tus 경로(`/api/uploads/tus/*`)는 `proxy.ts` matcher에서 제외한다. 프록시는 요청 본문을 메모리에 복사(기본 10MB 제한)하기 때문이다. 이 경로는 쿠키(SameSite=Lax)와 배치 소유권으로 보호된다. 배치를 만드는 `POST /api/uploads`는 프록시의 Origin 검사를 거친다.
- **업로드 전용 링크**(`/r/<id>`, `FileRequest`): 방문자(계정 없음)가 소유자의 폴더 하나에 파일을 넣는다. 방문자에게는 제목·소유자 이름·남은 한도만 보이고 폴더 id·이름·내용은 보내지 않는다(tus 완료 응답도 파일 이름만). 파일은 이름만 받고(폴더 구조 없음) 같은 이름이 있으면 "name (2)"로 둔다. 비밀번호는 공유 링크와 같이 argon2로 저장하고, 입력한 기기는 `rf_sh` 쿠키에 `req:<id>` 항목(비밀번호 해시 태그 포함)으로 기억한다. 틀린 비밀번호는 요청·주소당 `SHARE.unlockMaxAttempts`회까지. 업로드 배치는 요청·주소당 시간당 `FILE_REQUEST.batchesPerHour`(30)개, 한 번에 `maxFilesPerBatch`(100)개까지. 소유자의 쿼터·항목 수·볼륨 공간이 그대로 적용되고, 링크 자체의 "파일 N개까지"·"총 X MB까지"는 업로드 예약과 같은 Lua 예약(`request-files`·`request-bytes` 범위)으로 지켜 동시에 시작한 업로드가 한도를 함께 넘지 못한다. tus 이어 올리기·완료는 업로드 id에 기록된 요청이 아직 받을 수 있고 이 기기가 비밀번호를 입력했을 때만 허용한다(배치 id만 알아서는 보낼 수 없다). 링크를 지우거나 만료되면 진행 중인 업로드도 멈춘다. 만료된 링크는 `FILE_REQUEST.expiredKeptDays`(30일) 동안 "expired"로 답한 뒤 매일 정리에서 지워지고, 받은 파일은 폴더에 남는다. 소유자 계정이 삭제일에 닿으면 링크도 만료로 본다.

### 업로드 링크 검사 (ClamAV)

`CLAMAV_HOST`가 설정되면 업로드 전용 링크로 받은 파일을 clamd(INSTREAM, `server/scan/clamd.ts`)로 검사한다. 소유자가 직접 올린 파일은 검사하지 않는다(`scanState = NONE`).

- **흐름**: 받은 파일은 `PENDING`으로 놓인다. 썸네일과 공유 제거본은 만들지 않고 검사 작업(`media` 큐의 `scan` task)만 큐에 넣는다.
  - 깨끗하면 `CLEAN`이 되고, 그때부터 미디어 작업을 큐에 넣는다.
  - 감염이면 `deleteItems`로 휴지통에 옮긴다. `DeletedItem.reason = INFECTED`와 시그니처를 남기고, 복원은 403으로 거부한다. 소유자에게는 긴급 알림 `file-infected`를 보낸다.
  - clamd가 거부하면(크기 한도 등) `FAILED`가 된다. `SCAN.maxBytes`(2GB)보다 큰 파일은 보내지 않고 바로 `FAILED`로 둔다.
  - clamd에 닿지 못하거나 시간이 넘으면 작업을 다시 시도한다(`MEDIA.jobAttempts`). 마지막 시도도 실패하면 `FAILED`로 둔다. `PENDING`으로 영원히 남는 파일은 없다.
- **차단**: 방문자는 `NONE`·`CLEAN` 파일만 받는다(`share-access.ts` `resolveSharedFile`).
  - `PENDING`이면 503 `SCAN_PENDING`과 `Retry-After`, `FAILED`면 403 `FILE_BLOCKED`.
  - 파일·스트림·썸네일·미리보기·변환 모두 같은 함수를 거친다. zip에서는 빠지고 "Not included.txt"에 적힌다.
  - 소유자(내려받기, 링크 미리보기)는 받을 수 있다. 목록에 SCANNING / NOT SCANNED 배지가 붙고, `FAILED`에는 메뉴 "Scan again"(`POST /api/nodes/:id/scan`)이 있다.
- **복원과 복사**: 휴지통 스냅숏에 `scanState`를 남기므로, 검사 중이거나 실패한 파일을 지웠다가 복원해도 그대로다. 복사본도 같은 상태를 이어받는다.
- **한계**: 같은 내용의 파일이 계정에 이미 있어도 다시 검사한다. clamd 서명은 컨테이너의 freshclam이 갱신하므로, `scan` 네트워크는 인터넷에 나갈 수 있다(worker와 clamav만 연결).

## 미디어 워커 (NFS)

k3s에서 미디어 워커를 Pi 노드로 나누면(`K3S_MEDIA_REPLICAS` ≥ 1, [deploy-k3s.md §6](deploy-k3s.md#6-미디어-워커-분리-pi-노드)) 저장소 노드가 `STORAGE_ROOT`를 NFS로 내보낸다. 기본은 꺼져 있다.

| 위협 | 대응 |
|---|---|
| LAN의 다른 기기가 마운트 | `/etc/exports`에 미디어 노드 주소를 하나씩 적는다(대역 금지). 방화벽으로 2049/tcp도 그 주소에만 연다 |
| uid 위조(`sec=sys`) | NFS는 클라이언트가 보낸 uid를 믿는다. 목록에 있는 노드에서 root를 얻으면 uid 10001로 모든 파일을 읽고 쓸 수 있다. 그래서 미디어 노드는 저장소 노드만큼 관리한다(SSH 공개키, 다른 사람의 워크로드를 돌리지 않음). `root_squash`로 root 자체의 접근은 막는다 |
| 전송 중 노출 | NFS 트래픽은 평문이다(LUKS2는 디스크만 보호). 같은 스위치의 신뢰하는 기기만 있을 때 쓰고, 아니면 WireGuard/Tailscale 위로 보내거나 쓰지 않는다 |
| SSD가 빠진 채 내보내기 | `mp=<마운트 지점>` 옵션으로 SSD가 마운트되어 있을 때만 내보낸다. 미디어 워커도 볼륨 표시 파일이 없으면 쓰지 않는다 |
| 미디어 워커 Pod 탈취 | 다른 워커와 같은 제한(uid 10001, 읽기 전용 루트, `drop: [ALL]`, `seccompProfile: RuntimeDefault`, 서비스 계정 토큰 없음). 앱 Pod에는 닿지 못하고(NetworkPolicy `relayfiles-app`), PostgreSQL·Redis만 연결할 수 있다(`relayfiles-data`) |
| 비밀값 | 다른 Pod처럼 Secret `relayfiles-env`(호스트 전용 키 제외)를 받는다. 오프사이트 백업 키는 빈 값으로 덮는다 |

## 순번 정리·중복 찾기

- 두 기능 모두 활성 계정의 폴더만 다룬다(다른 계정 폴더는 404). 경로는 서버가 노드 id로 계산하고, 클라이언트가 보내는 것은 정렬 방식과 미리보기에서 받은 `{ id, to }` 목록뿐이다. 서버는 그 목록을 믿지 않고 잠금 뒤 계획을 다시 계산해 같을 때만 실행한다.
- 이름 변경은 대상 이름이 있으면 실패하는 `renameNoReplace`로만 한다(어떤 경우에도 다른 파일을 덮어쓰지 않는다). 실패하면 모든 이름을 되돌린다.
- 볼륨 이동·레이아웃 마이그레이션 중에는 다른 변경처럼 `STORAGE_BUSY`(503)로 거절한다.
- 폴더로 저장하는 다운로드는 사용자가 고른 폴더에만 쓰고, 이미 있는 파일을 덮어쓰지 않는다. 요청은 같은 출처의 다운로드 URL(`/api/files/<id>/download`, `/api/zip`)만 쓰므로 서버 쪽 권한·제한은 그대로다.

## WebDAV

- 개인 API 토큰을 Basic 인증의 비밀번호로 받는다. Basic은 매 요청 토큰을 그대로 보내므로 **반드시 TLS(https) 뒤에서만** 쓴다. Nginx 앞단이 Cloudflare Tunnel이나 certbot으로 https를 끝내는 구성이 전제다.
- 토큰 확인은 API v1과 같다(`requireApiCaller`: argon2 해시, 폐기·만료 즉시 반영, 거부는 보안 로그). 읽기는 `files:read`, 변경은 `files:write` 범위가 필요하다. 요청 한도만 `DAV.requestsPerMinute`(600/분)로 따로 센다.
- 경로는 토큰 계정의 루트 아래로만 해석한다(`domain/dav.ts` `davSegments`: 퍼센트 디코딩 뒤 `nameError`로 `..`·`/`·제어 문자를 거부). 다른 계정의 항목은 404다.
- `PROPFIND`의 `Depth: infinity`는 계정 전체를 한 번에 훑게 되므로 거부한다.
- 변경은 웹 앱과 같은 서비스를 탄다: 용량·항목 한도, 이름 검증, 볼륨 쓰기 잠금, 덮어쓴 파일의 버전 기록, 삭제는 "Recently deleted". `MOVE`·`COPY`의 `Destination`도 같은 계정의 `/dav` 아래 경로로만 해석한다(다른 호스트를 적어도 경로만 본다).
- `PUT`은 파일 하나를 한 요청으로 받으므로 Nginx `/dav/`는 `client_max_body_size 0`이다. 크기 상한은 앱이 `UPLOAD_MAX_FILE_SIZE_GB`와 용량 예약으로 검사하고, 약속한 크기보다 긴 본문은 중간에 끊는다. Cloudflare Tunnel을 거치면 Cloudflare의 요청 크기 제한(무료 요금제 100MB)이 먼저 걸린다.
- `LOCK`은 권고용이다(한 사람의 파일이라 잠금을 저장하지 않는다). 두 기기에서 같은 파일을 동시에 고치면 나중에 저장한 쪽이 이기고, 앞의 내용은 버전으로 남는다.

## API 토큰으로 올리는 tus 업로드

- `POST /api/v1/uploads`가 만든 배치에는 만든 토큰의 id(`apiTokenId`)가 들어가고, tus 서버는 그 배치의 파일을 같은 토큰(Bearer, `files:write`)으로만 받는다. 만든 업로드에도 토큰 id를 기록해(`upload:token:<uploadId>`) 이어 보내기(`PATCH`)·확인(`HEAD`)·취소도 같은 토큰만 할 수 있다. 세션 쿠키로는 열 수 없고, 같은 계정의 다른 토큰도 404다.
- 토큰을 폐기하거나 재발급하면 진행 중인 업로드도 바로 401이 된다(매 요청 `requireApiCaller`). tus 요청은 청크마다 오므로 API v1과 따로 `API.uploadRequestsPerMinute`(600/분)로 센다.
- tus 경로는 proxy.ts의 교차 출처 검사에서 빠져 있다(본문 스트리밍). 쿠키 세션 업로드는 tus 서버의 `allowedOrigins`, 토큰 업로드는 Bearer라 교차 출처 위조 대상이 아니다.

## 계정 내보내기

- `GET /api/me/export`는 계정의 모든 파일을 한 번에 내보내므로 **최근 로그인**(`AUTH.reauthWindowMin`)이 필요하다(토큰 보기와 같은 기준). 다른 기기에 남은 오래된 세션으로는 받을 수 없다.
- 계정당 동시에 하나(Redis 세마포어), 시작은 `EXPORT.repeatAfterMinutes`(10분)에 한 번이다. 디스크 읽기를 반복해 서버를 붙잡는 것을 막는다.
- manifest에는 링크 id, 링크 비밀번호 해시, 토큰을 넣지 않는다. 다시 가져올 때(`storage:import -- --with-metadata`) 태그·메모·즐겨찾기만 적용하고 공개 설정은 적용하지 않는다(가져온 항목은 소유자가 다시 공유할 때까지 비공개).
- 내보낼 때마다 보안 로그에 "Downloaded the whole account"가 남는다.

## 공유 링크·다운로드

- 다운로드는 `nosniff`, 미디어 재생 외에는 `attachment`. HTML·SVG는 `application/octet-stream`으로 보낸다.
- **링크 id**(`domain/ids.ts`): 새 링크와 재발급한 링크는 16자(31자 알파벳, 약 79비트)다. 모든 항목이 만들어질 때 링크 id를 받으므로 공개 폴더 아래 항목 수만큼 추측 대상이 늘어나는데, 예전 10자(약 50비트)는 대량 추측에 너무 짧았다. 이미 만든 10자 링크는 그대로 쓰인다(링크 id는 어떤 마이그레이션에서도 바뀌지 않는다). 업로드 링크(`/r/<id>`)도 새로 만들면 16자다(추측하면 소유자 폴더에 올릴 수 있다). 예전 12자 링크는 그대로 열린다. 공유 페이지(`/d/<id>`)는 없는 링크와 비공개 링크를 소유자가 아닌 방문자에게 똑같이 404로 답하고(비공개 카드는 "진짜 링크를 찾았다"는 신호가 된다), 주소마다 1시간에 이런 헛걸음이 `SHARE.linkMissesPerAddress`(30)번을 넘으면 그 시간 동안 모든 링크를 404로 답한다(프록시 주소가 없는 로컬 개발 요청은 제외).
- **업로드 전용 링크로 받은 파일은 비공개**로 만든다(`visibility: PRIVATE`). 대상 폴더가 공개 상태여도 방문자가 보낸 파일이 소유자 도메인의 공개 링크로 바로 배포되지 않는다. 소유자가 직접 공유해야 열린다.
- 링크 비밀번호는 argon2 해시로 저장한다. 맞히면 서명한 `rf_sh` 쿠키(v2)로 12시간(`SHARE.unlockHours`) 열린다. 쿠키 항목은 `[linkId, until, pwTag]`이고 `pwTag`는 `HMAC(COOKIE_SECRET, passwordHash)` 앞 8바이트다. 비밀번호를 바꾸면 기존 기기는 다시 입력해야 한다(v1 쿠키는 무시). 틀린 비밀번호는 아직 필요한 비밀번호를 가진 항목마다 세 가지 예산으로 센다(`share/unlock-limit.ts`, `countInWindow`, INCR+EXPIRE 원자 실행): 주소마다 600초에 10회(`SHARE.unlockMaxAttempts`), 그 주소의 네트워크(IPv4 /24, IPv6 /48, `rateLimitNetwork`)마다 600초에 30회(`unlockNetworkMaxAttempts`), 모든 곳을 합쳐 1시간에 200회(`unlockSubjectMaxAttempts`). 하나라도 넘으면 argon2를 돌리기 전에 429. IPv6 대역이나 봇넷으로 주소를 바꿔 가며 추측해도 예산이 끝난다. 대신 전체 예산이 끝나면 그 링크의 정상 방문자도 최대 1시간 동안 비밀번호를 입력하지 못한다(의도한 트레이드오프). 어느 링크로 시도해도 같은 항목의 횟수에 쌓이므로, 잠긴 폴더 아래 여러 링크를 번갈아 써도 시도 횟수가 늘지 않는다. 맞힌 비밀번호는 그것이 연 항목에서 이번 시도 하나만(세 예산 모두) 돌려받는다(로그인과 같다). 아는 비밀번호로 다른 비밀번호의 실패 기록을 지울 수 없다. 업로드 전용 링크도 같다.
- 혼잡도: 10분에 다운로드 5회부터 속도를 제한하고, 10회부터 멈춘다(429 + `Retry-After`).
- **일일 트래픽 한도**(`share/traffic-cap.ts`): 방문자의 다운로드·재생·변환 재생·zip은 시작할 때 두 가지를 확인한다. 하나라도 넘었으면 429 + `Retry-After`(UTC 자정까지)로 거부한다.
  - 항목 한도: 항목의 "Daily traffic limit"(`Node.dailyBytesCap`, 1·5·10·50 GB). 계정 루트부터 보내는 파일(zip은 그 폴더)까지 경로 위에 한도가 걸린 항목을 모두 확인하고 모두에 센다. 그래서 폴더의 한도는 그 안 파일·하위 폴더의 링크로 받은 트래픽에도 적용된다(다른 링크로 돌아가 한도를 피할 수 없다). Redis `traffic:link:<항목 id>:<UTC 날짜>`에 센다.
  - 계정 한도: 계정의 모든 링크를 합한 `SHARE_DAILY_BYTES_CAP_GB`(비어 있으면 없음). `TrafficDaily`로 센다.
  - 응답을 시작하기 전에 확인하므로, 한도를 넘기는 응답 하나는 끝까지 보낸다. 소유자 본인의 요청은 세지만 막지 않는다. 미리보기 이미지와 목록 썸네일은 세지 않는다.
- **경로 전체의 설정**(`domain/share.ts` `strictestGuard`, `share-link.ts`): 링크로 연 항목은 계정 루트에서 그 항목까지 위에 있는 모든 폴더(계정 루트 폴더 자신 포함)의 설정을 함께 따른다. 위 폴더가 만료됐거나 첫 다운로드 후 삭제가 이미 쓰였으면 만료, 위 폴더에 비밀번호가 있으면 그것까지 입력해야 열린다(비밀번호를 하나 맞히면 그 비밀번호를 가진 항목들이 열리고, 남은 것이 있으면 다시 묻는다). 소유자 계정이 삭제일에 닿아도 정리 작업 전에 링크가 닫힌다.
  - 반대로 폴더 링크 아래에서 **자기 비밀번호가 있거나 만료된 항목**은 그 폴더 링크에 나오지 않는다(목록·크기·zip에서 빠지고 파일 요청은 404). 그런 항목은 자기 링크로만 연다.
  - Stream only와 관리자의 다운로드 일시정지도 경로 전체를 따른다(`WayAbove`): 위 폴더 하나에 걸려 있으면 그 아래 항목은 어느 링크로 열어도 다운로드·zip이 막힌다. 재생은 그대로 된다.
  - 다운로드는 파일, 링크 루트, 그리고 경로 위에서 다운로드 한도나 첫 다운로드 후 삭제가 걸린 모든 항목에 함께 센다. 첫 다운로드 후 삭제가 걸린 파일은 폴더 링크로 받아도 한 번만 받는다.
  - 비공개·만료·한도 도달 링크 페이지는 항목 이름을 보내지 않는다(열 수 있거나 비밀번호로 열 수 있는 링크, 소유자에게만).
- **컬렉션 링크**(`ShareCollection`, `domain/collection.ts`): 계정의 항목 여러 개를 링크 하나로 연다. 링크 id는 항목 링크와 같은 16자이고, 만들 때 항목·다른 컬렉션·끝난 링크(`LinkTombstone`)의 것과 겹치지 않는지 확인한다. 항목은 만든 계정의 것만 넣을 수 있다(하나라도 아니면 404, 다른 계정의 컬렉션도 404). 컬렉션 자신의 비밀번호·만료·한도에 더해 항목마다 경로 전체의 설정을 따른다: 계정 루트부터 항목까지 비밀번호가 있거나 만료됐거나 첫 다운로드 후 삭제가 쓰인 항목은 나오지 않는다(그 비밀번호는 항목 자신의 링크만 묻는다). 항목 아래의 비공개·비밀번호·만료 항목은 폴더 링크처럼 빠지고, Stream only·일시정지·다운로드 한도·일일 트래픽 한도는 경로 위 것까지 적용된다(컬렉션 zip은 모든 항목의 트래픽 한도를 확인한다). 비밀번호 추측 예산은 컬렉션 id로 센다.
- 다운로드 횟수(`domain/share-access.ts` `downloadDecision`): Range 헤더 문자열이 아니라 **실제로 보낼 범위**로 판단한다(`effectiveRange`). 첫 바이트를 보내는 요청(Range 없음, `bytes=0-…`, 파일 전체를 덮는 `bytes=-N`)은 시작으로 세고, 그 브라우저에 `dl:grant:<링크>:<파일>:<방문자 id>`를 `SHARE.downloadGrantHours` 동안 준다. 방문자 id는 `rf_dv` 쿠키(무작위 128비트, `Path=/api/share`, HttpOnly)다. IP가 아니므로 같은 NAT 뒤의 다른 사람은 grant를 쓰지 못한다. 0이 아닌 위치에서 시작하는 Range(이어받기)는 grant가 있을 때만 보낸다(없으면 403, 다시 시작하면 한 번 더 센다). grant는 그 다운로드를 센 링크에만 있다(다른 링크의 grant로 그 링크의 한도를 넘지 못한다). grant가 있는 이어받기는 다운로드가 다 떨어진 링크(한도 도달 "blocked", 첫 다운로드 후 삭제가 쓰인 "expired")나 파일도 통과하지만, 그 밖에는 열려 있어야 한다(`resumable`: 시간 만료·비공개·잠김이면 거절). 실제로 보낼 범위가 처음부터면(`If-Range` 불일치 등) 새 다운로드로 세려다 한도에 막혀 403이다.
  - `If-Range`가 파일의 ETag와 다르면 Nginx와 `sendFile`은 Range를 무시하고 파일 전체를 보낸다. 그래서 그런 요청은 파일 전체 요청으로 판단한다(만든 `If-Range`로 미리보기 한도나 Stream only, 다운로드 횟수를 넘지 못한다). 이어받기는 앱의 ETag(SHA-256)를 보내므로 범위가 유지된다. Docker 템플릿의 X-Accel location은 Nginx 자체 ETag 대신 앱의 ETag를 보낸다(`etag off; add_header ETag $upstream_http_etag`).
  - 다운로드는 첫 바이트부터 읽는 요청(Range 없음, `bytes=0-…`)마다 센다. 그래서 링크를 가진 사람은 1바이트 요청으로도 한도나 첫 다운로드 후 삭제를 소진하고 혼잡도를 올릴 수 있다. 링크를 가진 사람은 파일을 받을 수 있는 사람이라는 전제로 받아들인 동작이다.
  - 다운로드 한도나 첫 다운로드 후 삭제가 걸린 파일은 재생(`/stream`)도 센다(`limitedStreamDecision`): 첫 요청이 한 번 세고 grant를 받으며, 같은 브라우저의 탐색·재요청은 grant로 통과한다. 변환 재생(`?transcode=1`)도 같은 규칙으로 센다. HLS 재생은 재생 목록(`index.m3u8`)을 열 때 한 번 세고 grant를 주며, 세그먼트는 grant가 있는 브라우저에만 보낸다(세그먼트만 따로 받아 한도를 피할 수 없다). 실시간 변환은 Range를 무시하고 영상 전체를 보내므로 어떤 파일로도 만족할 수 없는 Range는 전체 요청으로 본다. 이런 이미지는 세지 않는 뷰어 미리보기 대신 세는 재생 경로로 보낸다.
- 카운트는 원자적이다(`share.repo.ts` `claimDownload`): 센 항목 모두를 한 트랜잭션에서 `downloads < downloadLimit`(첫 다운로드 후 삭제면 `downloads = 0`) 조건으로 올리고, 하나라도 실패하면 되돌린다. 한도 N-1에서 동시에 들어온 요청은 하나만 통과한다.
- "Download all"(zip)은 파일마다 단일 다운로드와 같은 규칙(`downloadBlock`: Stream only, 한도 도달, 일시정지·혼잡도 2단계)으로 거르고, 압축하는 폴더 **안쪽** 폴더의 다운로드 한도·첫 다운로드 후 삭제도 적용한다(`domain/share-limits.ts` `limitingFoldersBelow`: 그런 폴더는 zip마다 한 번 세고, 남은 횟수가 없으면 그 아래 파일을 뺀다. 예전에는 위쪽 폴더만 세어 안쪽 폴더의 한도를 zip으로 무한히 넘을 수 있었다), 뺀 파일은 사유와 함께 `Not included.txt`에 적는다. 넣은 파일은 각각 한 번씩 센다(`claimEachDownload`, 그 사이 한도에 닿은 파일은 뺀다). 폴더 아래 항목이 `SHARE.zipMaxItems`(100,000)를 넘으면 아무것도 세지 않고 413으로 거절한다(소유자도. zip은 트리 전체를 메모리에 읽는다). zip 항목 이름은 세그먼트마다 `\`·`:`·제어 문자를 `_`로 바꾸고 `.`·`..`을 `_`로 바꿔(`zipEntryName`), 이름에 역슬래시가 든 파일이 압축을 풀 때 대상 폴더 밖으로 나가지 못하게 한다(zip slip).
- 공유 재생 경로(`/stream`, `streamReach`)는 뷰어가 읽는 만큼만 보낸다: 미디어와 PDF는 범위 제한 없음, 텍스트·코드·표는 앞 `DOCUMENT_PREVIEW.textMaxBytes`, SVG·폰트·Word·Excel은 앞 `assetMaxBytes`까지(넘으면 403), 미리보기가 없는 형식(압축, 실행 파일, 디스크 이미지 등)은 404. 소유자 본인에게는 적용하지 않는다.
- **Stream only는 DRM이 아니다.** 재생할 수 있는 영상·음악·이미지·PDF는 브라우저가 받은 바이트를 저장하거나 화면을 녹화할 수 있다. 다운로드 버튼과 zip, 미리보기가 없는 형식, 문서 전체 받기를 막을 뿐이다.
- **제거 범위**(`SHARE_METADATA_STRIP`, 기본 `sensitive`): 원본은 업로드 때도 그 뒤에도 바꾸지 않는다. 공유 링크로 나가는 사진·영상만 워커가 만든 제거본(`derived`)을 쓴다.
  - `sensitive`: 위치(GPS IFD, 영상의 `com.apple.quicktime.location.ISO6709`·`location`), 기기·렌즈 일련번호, 소유자·작성자 이름(Artist, CameraOwnerName), UserComment, ImageUniqueID, MakerNote, XMP·IPTC, JPEG 주석, EXIF 안의 썸네일(IFD1, 자르기 전 원본이 남을 수 있다)을 지운다. 남기는 것은 촬영·디지털화 시각과 그 offset·초 단위, 방향, 카메라·렌즈 이름, 노출값, 색 공간, 크기다. 허용 목록 방식이라 모르는 태그는 지운다(`domain/exif-filter.ts`, 영상은 `domain/video-metadata.ts`).
  - `all`: 방향과 색 프로필만 남긴다(촬영 날짜도 지운다). 영상은 모든 컨테이너·스트림·챕터 메타데이터를 지운다.
  - `none`: 서버 전체에서 원본을 그대로 보낸다. 계정의 "Strip metadata on public links"도 꺼진 것으로 표시된다.
  - 영상 제거본은 스트림을 다시 인코딩하지 않고 복사한다(`-c copy`, 데이터 스트림·첨부·챕터 제외). 그래서 영상 크기만큼 디스크를 더 쓰고, `MEDIA.maxVideoStripBytes`(20GB)보다 크거나 복사할 수 없는 형식이면 `stripFailed`(415)가 된다.
  - 제거본은 만든 모드를 `Node.derivedMode`에 적는다. 지금 모드보다 덜 지운 사본(`SENSITIVE` 사본인데 env가 `all`)은 내보내지 않고 503으로 다시 만든다. 이 컬럼 전의 사본(null)은 모두 지운 것으로 본다. 모드를 바꾼 뒤에는 `npm run media:backfill -- --derived`로 다시 만든다.
  - GIF·AVIF·TIFF는 다시 인코딩하면서 모든 메타데이터가 빠지므로 항상 `all` 사본이다.
- 공개 링크 이미지·영상은 워커가 만든 메타데이터 제거본만 보낸다. 요청 처리 중에는 이미지를 메모리에 올리거나 디코딩하지 않는다(비로그인 방문자가 큰·깨진 사진 폴더로 앱 메모리를 고갈시킬 수 있었다). 사본이 없으면 503 `MEDIA_NOT_READY` + `Retry-After`, 워커가 파일 자체를 정리하지 못한 파일(`stripFailed`: 디코딩 불가, 너무 큼)과 제거할 수 없는 형식은 415. 디스크 I/O 오류·볼륨 분리·시간 초과 같은 저장소 문제는 `stripFailed`로 기록하지 않고 작업을 다시 시도하므로 그동안 503으로 남는다(원본이 메타데이터째 나가는 일은 어느 쪽이든 없다). PNG·WebP는 허용 목록 청크만 남긴다(이미지 데이터, 색 정보, 애니메이션: C2PA `caBX`·`C2PA`, 텍스트·EXIF·XMP·개인 청크는 모두 지운다). 뷰어 미리보기도 메타데이터 없이 다시 인코딩한 WebP다.
- 변환 재생(`?transcode=1`)은 `-map_metadata -1 -map_metadata:s -1 -map_chapters -1`로 원본의 메타데이터(휴대폰이 기록한 촬영 위치 `©xyz` 등)를 넘기지 않는다. 변환하지 않는 영상 재생·다운로드는 위의 제거본을 보낸다(`SHARE_METADATA_STRIP=none`이거나 소유자가 끈 경우에만 원본). 워커가 저장하는 변환본(자주 재생되는 영상)과 HLS 세그먼트도 같은 인자로 만들어 메타데이터가 없다.

## 리버스 프록시·헤더

- API 쓰기 요청의 CSRF 검사(`proxy.ts`): `Sec-Fetch-Site: cross-site`이면 거부하고, Origin은 `PUBLIC_URL`의 origin 또는 브라우저가 보낸 `Host`와 같아야 한다. 클라이언트가 보낼 수 있는 `X-Forwarded-Host`는 보지 않는다.
- Nginx는 `X-Forwarded-Host`를 `$host`로 덮어쓴다. Docker 템플릿의 `X-Forwarded-Proto`는 신뢰 피어(cloudflared, `TRUSTED_PROXY_IP`)가 보낸 `http`/`https`만 넘기고, 그 밖에는 이 홉의 scheme을 쓴다.
- 렌더링 스크립트는 `.env` 값에 줄바꿈·`;`·`{}`·따옴표·`$`·`\`가 있으면 거부한다(`render-template.mjs`). `setup-ssd.sh`는 `STORAGE_ROOT`가 평범한 경로인지, UID·GID가 숫자인지 확인한 뒤 fstab·crypttab에 쓴다.
- X-Accel location은 `disable_symlinks on from=<볼륨 루트>`다. 앱이 `lstat`으로 확인한 뒤 Nginx가 파일을 다시 열기 때문에, 그 사이에 생긴 심볼릭 링크를 거부한다.
- Nginx `limit_req`(앱의 Redis 제한 앞단), 클라이언트 주소마다:
  - `POST /api/auth/*`·`POST /api/share/*/unlock`·`POST /api/r/*/unlock`·`POST /api/csp-report`: 분당 20회(버스트 20, `NGINX_AUTH_RATE_PER_MIN`·`NGINX_AUTH_BURST`).
  - `POST /api/uploads`·`POST /api/r/*/uploads`(배치 만들기): 분당 60회(버스트 30, `NGINX_UPLOAD_RATE_PER_MIN`·`NGINX_UPLOAD_BURST`).
  - `POST /api/uploads/tus/*`(파일 하나의 새 업로드): 분당 600회(버스트 120, `NGINX_TUS_RATE_PER_MIN`·`NGINX_TUS_BURST`). 작은 파일이 많은 폴더도 연달아 보내므로 넉넉하게 두고, 브라우저는 429를 받으면 잠시 뒤 다시 보낸다. 청크(PATCH)는 세지 않는다.
  - WebDAV `/dav/*`: 분당 600회(버스트 300, `NGINX_DAV_RATE_PER_MIN`·`NGINX_DAV_BURST`). 매 요청이 API 토큰으로 로그인하므로, 있는 토큰 id에 틀린 비밀값을 보내면 토큰별 제한 전에 argon2가 돈다.
  - 개인 API 토큰 요청 `/api/v1/*`·`/metrics`와 공유 페이지 `/d/*`: 분당 120회(버스트 60, `NGINX_API_RATE_PER_MIN`·`NGINX_API_BURST`). 있는 토큰 id에 틀린 비밀값을 보내면 앱의 토큰별 제한 전에 argon2가 돌고, `/d/*`는 링크 id 추측을 앱보다 먼저 막는다.
  - 공통: 한도를 넘으면 API 형식 JSON 429와 `Retry-After: 60`. 요청 본문은 `NGINX_MAX_BODY_MB`(100)까지.
- 호스트 이름(DNS 리바인딩): Nginx는 `SERVER_NAME`(공백으로 여러 개)과 `127.0.0.1`(릴리스 스크립트의 헬스 체크)로 온 요청만 앱에 넘기고, 다른 `Host`는 응답 없이 연결을 끊는다(444). Docker·k3s 템플릿은 `default_server`가 이 일을 한다(`SERVER_NAME=_`이면 모든 이름을 받는다).
- **프록시 공유 비밀**(`PROXY_SHARED_SECRET`, `domain/network.ts` `clientIp`): Nginx(두 배포 모두)는 모든 요청에 `X-Relay-Proxy: <비밀>`을 붙이고, 앱은 이 값이 맞는(길이에만 시간이 달린 비교) 요청의 `CF-Connecting-IP`·`X-Real-IP`만 방문자 주소로 쓴다. 아니면 주소를 모르는 요청이 된다(관리자 대역 밖, 잠금은 "unknown" 한 칸). 앱 포트에 Nginx를 거치지 않고 닿는 프로세스(같은 Compose 네트워크의 cloudflared 등)가 주소를 꾸며 관리자 대역과 로그인·잠금 해제 제한을 피하지 못한다. 비어 있으면 예전처럼 헤더를 믿고 운영에서 `env:check`가 경고한다.
- Compose: PostgreSQL·Redis는 `internal` 네트워크(`data`)에만 있어 Nginx·cloudflared가 닿지 못하고 밖으로도 나가지 못한다.
- k3s: 앱 Pod는 NetworkPolicy로 Nginx Pod와 워커(Status 페이지 프로브)의 연결만 받는다. 앱은 `X-Real-IP`·`CF-Connecting-IP`로 방문자 주소를 정하므로(관리자 대역, 로그인·잠금 해제 제한), 클러스터의 다른 Pod가 앱에 직접 붙어 이 헤더를 꾸미지 못하게 한다. k3s 내장 정책 컨트롤러(kube-router)가 적용한다(`--disable-network-policy`로 띄운 서버에서는 적용되지 않는다).

## 설치 앱 · 공유 대상 · 서비스 워커

- **공유 대상 POST**(`/share-target/receive`)는 서버가 받지 않는다. 세션 쿠키는 `SameSite=Lax`라 OS 공유 시트나 다른 사이트가 시작한 POST 이동에는 붙지 않고, 붙는다 해도 다른 사이트의 폼이 같은 요청을 만들 수 있다(CSRF). 서버 라우트는 본문을 읽지 않고 아무것도 저장하지 않은 채 303으로 설명 페이지에 보낸다. 프록시는 본문 버퍼링을 피하려고 이 경로를 건너뛴다(CSRF 검사는 `/api/` 쓰기에만 있고, 이 라우트는 쓰는 것이 없다).
- **서비스 워커**(`public/sw.js`)가 같은 출처의 그 POST만 가로채 파일을 메모리에만 두고(Cache Storage·IndexedDB 없음) `/share-target?share=<무작위 uuid>`를 연다. 파일은 같은 출처의 페이지가 `MessageChannel`로 그 id를 물을 때 한 번만 건네고, 아무도 가져가지 않으면 `SHARE_TARGET.holdMs`(3분) 뒤 버린다. 워커는 그 밖의 요청을 가로채지 않고, 캐시하지 않고, 스스로 네트워크 요청을 하지 않는다(`pwa.test.ts`가 `caches`·`indexedDB`·`importScripts`·`fetch(`가 없는지 검사). 비공개 파일이나 페이지가 기기에 남지 않는다.
- **올리기는 사용자가 누를 때만**: 서비스 워커는 공유 시트의 POST와 다른 사이트 폼의 POST를 구별할 수 없다. 공유 페이지는 받은 파일의 이름·크기와 올릴 계정("Uploading as …")을 보여 주고 "Upload to Home"을 눌러야 일반 업로드(로그인한 세션 쿠키, `POST /api/uploads` → tus, 같은 쿼터·크기·항목 수 제한)를 시작한다. 페이지는 프레임에 넣을 수 없으므로(`frame-ancestors 'none'`, `X-Frame-Options: DENY`) 다른 사이트가 버튼을 대신 누르게 할 수 없다. 로그인한 계정이 없으면 로그인 대화상자를 띄우고 파일은 페이지에만 둔다.
- 등록은 보안 컨텍스트(https, localhost)에서만 한다. CSP `worker-src 'self'`라 같은 출처의 `/sw.js`만 워커가 될 수 있고, 워커 응답에도 프록시의 CSP가 붙는다. `/sw.js`는 `Cache-Control: no-cache`로 방문할 때마다 새 버전을 확인한다.
- 매니페스트·아이콘은 공개 정적 파일이다(계정 정보 없음).

## 응답 헤더·자원 제한

- 모든 응답(`next.config.ts`): `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: same-origin`(공유 링크 URL이 다른 사이트로 새지 않게), `Permissions-Policy`(카메라·마이크·위치·결제·USB 끔).
- **Content-Security-Policy**(`src/proxy.ts`, 정책은 `domain/security-headers.ts`): 요청마다 nonce를 새로 만들어 요청 헤더(Next.js가 자기 스크립트에 nonce를 붙인다)와 응답 헤더에 넣는다. `script-src 'self' 'nonce-…' 'strict-dynamic'`(개발 모드만 `'unsafe-eval'`), `style-src 'self' 'unsafe-inline'`(React `style` prop), `img-src 'self' blob: data:`(SVG·docx 미리보기), `media-src 'self' blob:`(브라우저에서 WebVTT로 바꾼 자막 `<track>`), `font-src`·`connect-src`·`worker-src 'self'`, `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, `frame-ancestors 'none'`. SVG 미리보기나 Word HTML, 앞으로 생길 XSS가 페이지에 들어가도 스크립트를 실행하지 못한다.
  - `CSP_MODE=enforce`(기본)는 정책이 허용하지 않는 것을 막는다. `report-only`는 막지 않고 위반만 `/api/csp-report`로 받는다(정책을 바꾸기 전에 확인할 때.같은 위반은 1시간에 한 번 `csp violation` 경고 로그, 쿼리 문자열과 방문자 정보는 남기지 않는다). 인증 없는 경로라 모든 방향으로 상한을 둔다(`HEADERS`): 본문은 16KB까지, 본문 하나에서 위반 10개까지, 주소마다 1시간에 본문 60개까지(넘으면 읽지 않고 버린다), 모든 보고자를 합쳐 1시간에 로그 200줄까지. 중복 제거 키도 로그 줄 예산이 남았을 때만 만들어, 보고를 쏟아부어도 Redis 키와 로그가 그 이상 늘지 않는다. report-only는 `frame-ancestors`를 무시하므로 액자 삽입은 `X-Frame-Options: DENY`가 막는다. 프록시가 강제 CSP 헤더를 하나 더 보내면 안 된다: Next.js는 프록시 응답 헤더를 렌더링할 요청에도 복사하고 `content-security-policy`를 먼저 읽기 때문에 nonce를 찾지 못한다. 로그에 위반이 없으면 `CSP_MODE=enforce`로 바꾼다([runbook.md "CSP 강제 적용"](runbook.md#csp-강제-적용)). 운영(`NODE_ENV=production`)에서 report-only면 `env:check`가 경고한다.
  - E2E는 `CSP_MODE=enforce`로 돌고, 테스트 페이지에서 CSP 위반이 하나라도 나면 실패한다(`e2e/fixtures.ts`).
  - 클라이언트가 보낸 CSP 요청 헤더는 지우고 프록시가 만든 것만 넘긴다(nonce 위조 방지).
- **Strict-Transport-Security**: `PUBLIC_URL`이 https이고 요청 Host가 그 호스트일 때만 `max-age=HSTS_MAX_AGE_SEC`(기본 1년)를 보낸다. LAN의 `http://192.168.0.100` 접속에는 보내지 않는다. `HSTS_INCLUDE_SUBDOMAINS=true`는 같은 도메인의 모든 서브도메인이 https일 때만 켠다. Cloudflare에서 HSTS를 켰다면 `HSTS_MAX_AGE_SEC=0`으로 한 곳에서만 보낸다.
- Word(.docx) 미리보기는 mammoth HTML을 DOMPurify가 DOM 조각(`RETURN_DOM_FRAGMENT`)으로 돌려주고, 그 노드를 그대로 붙인다. HTML 문자열로 되돌렸다 다시 파싱하면 DOMPurify가 검사한 것과 다른 요소가 생길 수 있다(mutation XSS).
- SVG 미리보기는 DOMPurify(svg·svgFilters 프로필)로 스크립트·이벤트 핸들러·외부 참조를 지운 뒤 blob `<img>`로 그린다. blob URL을 새 탭에서 열어도 앱 출처에서 스크립트가 돌지 않는다.
- 캐시: 파일 응답은 [architecture.md "미리보기 전송"](architecture.md#미리보기-전송), API 에러는 `no-store`. 다운로드는 한도·횟수 때문에 캐시하지 않는다.
- ffmpeg 입력(`server/media/ffmpeg-input.ts`): 업로드 파일은 `-protocol_whitelist file -format_whitelist <MEDIA.ffmpegDemuxers>`로만 연다. HLS 플레이리스트·concat 목록처럼 다른 파일을 가리키는 형식은 이름이나 내용과 상관없이 거부되므로, 조작한 업로드로 ffmpeg가 서버의 다른 파일을 읽어 변환 결과로 돌려줄 수 없다. Docker 이미지는 `node:24-trixie-slim`(ffmpeg 7.1)이다.
- 프로세스 격리: Compose의 app·worker·tools는 `cap_drop: ALL`, `read_only`(쓰기는 tmpfs `/tmp`, app은 `.next/cache`도), `pids_limit: 512`, `mem_limit`/`cpus`(`APP_MEMORY_MAX`·`APP_CPUS`, `WORKER_MEMORY_MAX`·`WORKER_CPUS`)로 돈다. nginx도 `cap_drop: ALL`. 폭주한 변환·썸네일 작업은 자기 서비스 상한에서 멈추고 PostgreSQL을 OOM으로 끌고 가지 않는다.
- 영상 변환(`?transcode=1`, HLS `/hls/`)은 모든 앱 프로세스를 합쳐 동시에 `VIDEO_TRANSCODE_MAX`개(0이면 끔)까지만 돌고(Redis 슬롯 `redis-semaphore.ts`, 프로세스가 죽으면 `TRANSCODE.slotLeaseMs` 뒤 풀린다. Redis가 안 되면 프로세스마다 같은 수로 제한), 넘으면 429와 `Retry-After`. 요청자(소유자 계정, 또는 링크 방문자의 주소 키)마다 따로 `TRANSCODE.maxPerRequester`(2)개까지만 돌려(슬롯 `transcode:by:<요청자>`) 방문자 한 명이 모든 슬롯을 차지하지 못한다. 출력을 `TRANSCODE.idleTimeoutMs`(2분) 동안 아무도 읽지 않거나(일시정지했거나 일부러 천천히 읽어 backpressure로 슬롯을 붙잡는 경우) `TRANSCODE.maxRunMs`(4시간)를 넘기면 SIGKILL로 멈추고 슬롯을 돌려준다. 워커가 변환본을 저장할 때도 같은 슬롯을 쓴다. 슬롯을 잃은 변환(임대가 지난 사이 다른 프로세스가 모든 슬롯을 잡음)은 갱신이 이를 알아채 멈추므로 상한을 넘기지 않는다. 출력은 4GB에서 끊는다(저장본은 ffmpeg `-fs`). HLS는 세그먼트 이름(`<n>.ts`, 영상 길이 안)만 받고 경로는 서버가 정한다. 세션은 플레이어보다 45개 앞서면 멈추고 30개 뒤는 지우며, 1분 동안 요청이 없으면 끝나므로 디스크와 CPU를 붙잡지 않는다. ffmpeg은 셸 없이 실행하고 시간 초과 시 SIGTERM 후 SIGKILL, 출력은 메모리 상한까지만 받는다(`PROCESS`). 저장 변환의 시간 제한은 `TRANSCODE.storeTimeoutSec`(6시간)이고, 멈춘 ffmpeg가 슬롯을 영원히 쥐거나 워커 종료를 막지 못한다(종료 시 중단 신호로 멈춘다).
