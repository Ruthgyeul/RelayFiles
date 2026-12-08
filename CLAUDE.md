@AGENTS.md

# RelayFiles — 프로젝트 규칙

셀프호스팅 파일 공유·스트리밍 서비스. 디자인 시안을 Next.js로 구현하고 Ubuntu 서버(N95)에서 실제로 운영한다.

- 디자인 수치·토큰: [`docs/design/spec.md`](docs/design/spec.md)
- 아키텍처, 레이어 규칙, 스토리지, 환경 변수, 버전 관리: [`docs/architecture.md`](docs/architecture.md)
- 보안 모델: [`docs/security.md`](docs/security.md) · API: [`docs/api.md`](docs/api.md)

## 스택 (버전은 `package.json`이 기준)

| 영역 | 사용 |
|---|---|
| 런타임 | Node.js 24 LTS (`.nvmrc`) |
| 프레임워크 | Next.js 16.4 App Router, React 19.3, `output: "standalone"`, `typedRoutes` |
| 스타일 | Tailwind CSS 4.3 (CSS-first `@theme`), 디자인 토큰은 CSS 변수 |
| 언어 | TypeScript 6.0 strict (`typescript-eslint`가 TS 7을 지원할 때까지 `~6.0.3` 고정) |
| 검증 | zod 4 (env, API 계약) |
| 데이터 | PostgreSQL 16 + Prisma 7, Redis 7 + BullMQ |
| 파일 | 외장 SSD `/mnt/relayfilesDB`, 사용자별 루트 폴더에 원본 저장 |
| 테스트 | Vitest 5 (단위), Playwright 1.65 (E2E, 360/768/1280 뷰포트) |
| 린트 | ESLint 10 flat config + `eslint-plugin-boundaries` (레이어 규칙). `eslint-config-next`의 react·import·jsx-a11y 플러그인은 peer 범위가 `^9`까지라 `overrides.eslint = "$eslint"`로 루트 버전을 쓴다 |

## Next.js 16 주의사항

- `middleware.ts`는 **`proxy.ts`로 이름이 바뀌었다**. 새 코드는 `src/proxy.ts`를 쓴다.
- `forbidden()` / `unauthorized()`는 `experimental.authInterrupts`가 필요하다.
- 라우트 타입(`PageProps`, `LayoutProps`)은 `next typegen`이 생성한다(`npm run typecheck`가 실행함).
- 코드를 쓰기 전에 `node_modules/next/dist/docs/`의 해당 문서를 확인한다.

## 명령어

```bash
npm run dev          # 개발 서버
npm run build        # next build + standalone 번들 준비
npm run start        # scripts/start-server.mjs: .env 로드 후 .next/standalone/server.js 실행
npm run typecheck    # next typegen && tsc --noEmit
npm run lint         # eslint (경고 0개 허용)
npm run test         # 단위 테스트 (외부 서비스 없음)
npm run test:watch   # 단위 테스트 watch 모드
npm run test:integration  # PostgreSQL·Redis가 필요한 통합 테스트 (.env 사용. NODE_ENV=production, 다른 머신의 PostgreSQL·Redis, 체크아웃·임시 폴더 밖 STORAGE_ROOT나 등록된 볼륨이면 시작하지 않음)
npm run test:coverage     # 단위+통합 테스트의 서버·도메인 코드 커버리지 (coverage/, PostgreSQL·Redis 필요)
npm run db:migrate   # prisma migrate dev (개발: 스키마 변경 → 마이그레이션 생성)
npm run db:deploy    # prisma migrate deploy (운영)
npm run db:generate  # prisma generate (postinstall이 실행함, 스키마만 바꿨을 때 수동으로)
npm run env:secrets  # .env에 넣을 무작위 비밀값 출력
npm run env:check    # .env 검증
npm run volume:init  # STORAGE_ROOT(또는 인자로 준 경로) 볼륨 초기화·등록 (재실행 안전)
npm run admin:create # 관리자 계정 생성, 토큰을 한 번만 출력
npm run test:e2e     # playwright (PLAYWRIGHT_CHROMIUM_PATH로 브라우저 지정 가능)
npm run check:emoji  # 이모지 사용 검사
npm run check:cycles # 기능(src/features/*) 사이 순환 import 검사
npm run check:ci-images  # CI의 PostgreSQL·Redis 이미지가 deploy/docker-compose.yml과 같은 digest인지 검사
npm run openapi      # docs/openapi.json 다시 생성 (API v1 계약을 바꾼 뒤)
npm run check:openapi    # docs/openapi.json이 코드와 같은지 검사
npm run check:cli        # CI의 CLI job을 로컬에서: cli/src/openapi.ts 재생성 대조, typecheck, test (cli/node_modules가 없으면 먼저 npm --prefix cli ci)
npm run check:changelog  # package.json 버전의 항목이 CHANGELOG.md에 있는지 검사
npm run check:bundle     # 빌드 뒤 페이지별 첫 로드 JS(gzip)가 scripts/bundle-budget.json 안인지, 지연 로드할 라이브러리가 첫 로드에 없는지 검사
npm run check:fast   # typecheck 뒤 lint · test · emoji · cycles · migrations · ci-images · openapi · changelog를 병렬로 (scripts/run-parallel.mjs, 빌드 없음)
npm run check        # 전체: fast · cli · build · bundle
npm run worker       # 백그라운드 워커(썸네일, 뷰어 미리보기, 공개 링크용 메타데이터 제거본, 매일 정리, 지표·헬스 프로브). WORKER_ROLES로 맡을 일(media·maintenance·notify)을 고른다. ffmpeg 필요(앱도 ?transcode=1 변환에 사용)
npm run worker:health  # 워커 heartbeat가 살아 있으면 0, 끊겼으면 1 (tsx 없는 scripts/worker-health.mjs, compose healthcheck·k3s livenessProbe가 실행, maintenance 역할이 없으면 항상 0)
npm run dav          # WebDAV 서버(/dav/, API 토큰 Basic 인증, 쓰기는 files:write). Next가 PROPFIND를 못 받아 별도 프로세스
npm run media:backfill  # 썸네일 없는 이미지·영상을 다시 큐에 넣기 (-- --previews: 큰 이미지의 뷰어 미리보기)
npm run deploy:error-pages  # Nginx 정적 에러 페이지(deploy/error-pages) 다시 생성
npm run data:migrate     # 데이터 마이그레이션(src/server/migrations) 실행, 중단 지점부터 재개
npm run migrate:pending  # 이 코드가 아직 할 마이그레이션(스키마·데이터·저장소 레이아웃) 목록. 없으면 0, 있으면 3 (release.sh가 점검 모드 여부를 정함)
npm run keys:rotate      # *_PREVIOUS 키로 저장된 토큰을 현재 키로 다시 암호화
npm run check:migrations # 파괴적 SQL 마이그레이션에 contract 표시가 있는지 검사
npm run storage:migrate  # 볼륨 디렉터리 레이아웃을 코드 버전으로 올림(READONLY + 저널, 재개 가능)
npm run storage:import   # -- --account <id> [--to <폴더>] [--ignore-quota] [--with-metadata], stdin의 tar를 계정에 복사(재실행 = 이어하기, 계정 내보내기 manifest 적용)
npm run storage:fsck     # DB와 볼륨 대조(보고만). -- --fix: 디스크에만 있는 항목 휴지통, 없어진 파일 missing 표시
npm run storage:scrub    # 저장된 파일을 다시 읽어 업로드 때의 SHA-256과 비교(손상 표시만, 원본은 그대로). -- --account <id> | --all
npm run backup:verify    # 복원한 덤프와 운영 DB 비교 + fsck 보고, 결과 저장 (deploy/scripts/verify-backup.sh가 실행)
npm run volume:list      # 볼륨 상태·계정 수·여유 공간
npm run volume:migrate   # -- --account <id> --to <vol> | --volume <vol> [--to <vol>] (복사 → SHA-256 대조 → 전환)
npm run volume:remove    # -- <vol> 비운(DRAINING, 계정 0) 볼륨 등록 해제
```

운영 배포는 두 가지다. Docker Compose(`deploy/docker-compose.yml`, `Dockerfile`의 `app`·`tools` 타깃, 컨테이너 Nginx `deploy/nginx/templates`) — 절차 [`docs/deploy-ubuntu.md`](docs/deploy-ubuntu.md), 업데이트 `git pull && deploy/scripts/release.sh`(끝나면 `deploy/scripts/autoclean.sh`로 옛 이미지·빌드 캐시 정리). k3s(Pi 클러스터)는 GHCR 멀티 아키텍처 이미지(`.github/workflows/images.yml`)와 `deploy/k3s/` 템플릿을 쓴다 — 절차 [`docs/deploy-k3s.md`](docs/deploy-k3s.md), 업데이트 `deploy/scripts/k3s/deploy.sh [태그]`. 미디어 작업은 `K3S_MEDIA_REPLICAS`로 Pi 노드에 나눌 수 있다(SSD를 NFS로 마운트, 같은 문서 §6). 운영 작업은 [`docs/runbook.md`](docs/runbook.md).

작업 중에는 `npm run check:fast`로 자주 확인하고, 결과물을 전달하기 전에 `npm run check`를 통과시킨다. DB나 스토리지를 건드리면 `npm run test:integration`도 통과시킨다.

개발용 PostgreSQL·Redis: `docker compose --env-file .env -f deploy/docker-compose.dev.yml up -d` (값은 `.env`에서 읽음). Prisma 클라이언트는 `src/server/db/generated/`에 생성되며 커밋하지 않는다(`postinstall`이 생성).

## 구조 규칙

- `src/app` 라우팅 전용 · `src/features/<기능>` 기능 단위 UI/훅/클라이언트 API · `src/shared` 공용 UI·유틸 · `src/domain` 순수 규칙 · `src/contracts` zod 계약 · `src/config` 설정·정책 상수 · `src/server` 서버 전용(DB, Redis, 스토리지).
- 레이어 의존 방향은 `eslint-plugin-boundaries`가 강제한다. 허용 표는 `eslint.config.mjs`와 `docs/architecture.md`를 본다.
- 기능끼리는 한 방향으로만 import한다(`npm run check:cycles`). 둘 다 쓰는 코드는 `src/shared`로, 여러 기능을 묶는 조립은 `src/app`에서 한다.
- `src/domain`은 React, Next, Prisma, Node API에 의존하지 않는 순수 함수만 둔다(ESLint `no-restricted-imports`가 검사). 모든 함수에 `*.test.ts`를 둔다.
- `src/server/**` 파일은 `import "server-only"`로 시작한다.
- 매직 넘버는 금지한다. 정책 값은 `src/config/policy/<영역>.ts`(`@/config/policy`로 가져온다), 배포별 값은 env(그룹 스키마는 `src/config/env/<영역>.ts`, 읽기는 `src/config/env.ts`에서만)에 둔다.
- 파일 하나에 책임 하나. 컴포넌트는 200줄 이하를 목표로 한다.
- 이름: 컴포넌트 `PascalCase.tsx`, 훅 `useX.ts`, 서비스 `x.service.ts`, 리포지토리 `x.repo.ts`, 스키마 `x.schema.ts`, 테스트 `*.test.ts`.

## 디자인 구현 규칙

- 시안 값(`docs/design/spec.md`, 토큰·프리미티브 코드)의 px, 색, 반경, 그림자, 문구(영문 원문)를 그대로 쓴다. 반올림 금지.
- 테마 의존 색은 CSS 변수 토큰, 시안의 하드코딩 색은 이름 붙인 고정 팔레트를 쓴다.
- hover는 시안에 지정된 곳에만 단다. 키보드 포커스(`focus-visible`)에만 포커스 링을 추가한다.
- **아이콘은 `@phosphor-icons/react` SVG만 쓴다. 이모지 금지**(`npm run check:emoji`가 검사).
- 폰트: Figtree(라틴) + Pretendard(한글) + JetBrains Mono(고정폭), 모두 셀프호스팅.
- 반응형 경계: mobile `<720px`, tablet `720–1023px`, desktop `≥1024px`. 최소 폭 320px에서 가로 스크롤이 없어야 한다.
- 데모 데이터, 데모 미디어, 가짜 지표를 넣지 않는다. 모든 화면은 실제 데이터를 쓴다.

## 환경 변수

- 커밋되는 env 파일은 `.env.example` 하나다. 사용자가 복사해서 `.env`를 직접 만든다(`npm run env:secrets`로 비밀값 생성, `npm run env:check`로 검증).
- 포트, 호스트, 경로, 도메인, 비밀값을 코드·compose·nginx 설정에 하드코딩하지 않는다.
- 앱은 `src/config/env.ts`의 그룹별 getter(`getAppEnv()`, `getEnv("database")` 등)로만 읽는다. 그룹은 처음 쓰일 때 검증된다.
- 새 설정은 `src/config/env/`의 그룹 스키마와 `.env.example`을 같은 PR에서 함께 바꾼다(`env.test.ts`가 두 목록이 같은지 검사). 기본값이 있는 키는 `# KEY=기본값` 주석으로 적는다(`NODE_ENV`·`PUBLIC_URL`·`STORAGE_ROOT`만 예외, `env.test.ts`가 주석의 값이 실제 기본값인지도 검사).

## API · 보안

- 응답 형식: `{ success: true, data }` / `{ success: false, error, code }`. 스택 트레이스, 쿼리, 내부 경로를 노출하지 않는다.
- 모든 route handler는 `apiHandler()`(try-catch, 로깅, 에러 마스킹, request id)를 거친다. 예외는 tus 업로드 라우트 하나다(자체 프로토콜, 마스킹은 직접 한다).
- 로그인이 필요한 라우트는 `apiHandler({ auth: "active" | "admin" }, …)`로 쓰고 핸들러는 `active`를 받는다. 스크립트는 `scripts/lib/bootstrap.mts`의 `runScript`로 시작·종료한다.
- 쿼리는 `src/server/repositories`에만 쓴다(`db().<model>` 직접 호출은 lint 오류).
- 파일 경로는 클라이언트에서 받지 않는다(nodeId → 서버가 계산). 해석한 경로가 사용자 루트 하위인지 항상 검사한다.
- 다른 계정의 리소스는 404로 응답한다.
- 원본 파일은 수정하지 않는다. SSD는 LUKS2로 전체 암호화하고, 앱에서 파일 단위 암호화는 하지 않는다.
- 로그에 토큰, 비밀번호, 실제 IP를 남기지 않는다.

## DB · 마이그레이션

- 스키마부터 바꾼다: `npx prisma migrate dev --name <설명>` → 마이그레이션 파일 커밋 → 구현. 운영 배포는 `npx prisma migrate deploy`. `db push` 금지.
- 파괴적 변경은 expand → migrate → contract로 여러 릴리스에 나눈다. contract 마이그레이션 SQL에는 `-- relayfiles: contract <이유>`를 적는다(`npm run check:migrations`).
- 백필·값 변환은 `src/server/migrations/`의 데이터 마이그레이션(`DATA_MIGRATIONS`)으로 하고, 배치마다 커서를 저장한다.
- 공유 링크(`linkId`)와 계정 토큰은 어떤 마이그레이션에서도 바뀌면 안 된다.

## Git

- Conventional Commits: `feat(scope): subject`, 소문자, 명령형, 마침표 없음.
- 브랜치: `main` 하나로 운용한다. 작업 브랜치(`feat/…`, `fix/…`, `docs/…`, `chore/…`, `refactor/…`)는 `main`에서 만들고 PR의 base도 `main`이며, Merge Commit으로 병합한다.
- 릴리스: `package.json` 버전을 올리고 `CHANGELOG.md`의 "Unreleased"를 그 버전 아래로 옮기는 PR을 `main`에 병합한 뒤, 그 커밋에 `vX.Y.Z` 태그를 붙인다(절차 [`docs/runbook.md`](docs/runbook.md#릴리스-만들기)). 사용자가 보는 변경은 PR마다 `CHANGELOG.md` "Unreleased"에 한 줄 적는다.
- PR 본문: `## Changes` / `## How to Test` / `## Related Issues`.
- npm만 쓰고 `package-lock.json`을 커밋한다.
- 의존성의 설치 스크립트(preinstall/install/postinstall)는 `package.json`의 `allowScripts`로 승인한다(npm 11.19+는 승인되지 않은 스크립트를 `npm warn install-scripts`로 알린다). 새 의존성이 스크립트를 가지면 내용을 확인한 뒤 `npm install-scripts approve --no-allow-scripts-pin <pkg>`로 추가한다(버전 고정 없이 이름만 등록해 Dependabot 업데이트마다 다시 승인하지 않게 한다).
