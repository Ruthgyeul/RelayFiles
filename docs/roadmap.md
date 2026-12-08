# 개선 로드맵 v3 (v2 완료 후속)

## Context

- 로드맵 v2(2026-12 전체 리뷰 후속, Phase 0–4)는 모두 끝났다. 결과는 아래 "v2 결과" 절에 PR 링크로 남긴다.
- v3는 v2에서 남은 약점(데이터 무결성)과 체감 UX(P3 목록의 앞부분), 하드웨어 활용(VAAPI, TPM2), 리뷰에서 남은 보안 심층 방어 항목, 기능 확장을 PR 단위로 나눈 계획이다.
- 항목 ID(SRV-M7, FE-M6, I-3 등)는 [리뷰 보고서](reviews/2026-12-03-full-review.md)의 ID다.

### 확정된 결정

| 항목 | 결정 |
|---|---|
| 범위 | 데이터 무결성(A) + 체감 UX(B) + 하드웨어(C) + 보안 심층 방어(D) + 기능 확장(E) |
| LUKS 자동 잠금 해제 | **TPM2(PCR 7)에 봉인하고 키 파일 슬롯은 지운다.** 패스프레이즈와 복구 키는 남긴다 |
| VAAPI | N95(Intel UHD)에서 자동 감지, 실패하면 소프트웨어(libx264)로 돌아간다. Pi 워커는 소프트웨어 |
| 제외 | 관측·운영 묶음(RED 지표, 계정 용량 알림, k3s 미디어 probe, GHCR pull release), TOTP. 아래 "제외" 절에 목록만 둔다 |

## 진행 방법

- 위에서 아래 순서로 PR을 하나씩 진행한다. 브랜치는 `fix/…`·`feat/…`·`refactor/…`·`chore/…`·`docs/…`·`test/…`·`perf/…`로 `main`에서 만들고, 병합은 Merge Commit이다.
- 각 항목의 제목을 그대로 커밋·PR 제목으로 쓰고, 끝난 항목은 제목 옆에 PR 링크를 적는다.
- 머지 전에 `npm run check`를 통과해야 한다. DB나 스토리지를 건드리면 CI integration job도, UI를 건드리면 CI e2e(360/768/1280)도 통과해야 한다.
- 사용자가 보는 변경은 `CHANGELOG.md` Unreleased에 한 줄 적는다.
- 스키마는 expand → migrate → contract 순서를 따른다(`npm run check:migrations`).
- VAAPI와 TPM2는 CI에서 확인할 수 없다. 병합 뒤 서버에서 "서버 확인 절차"를 따른다.

## Phase 0

| PR | 내용 |
|---|---|
| 0-1 `docs(roadmap): plan v3` | 이 문서. v2는 "v2 결과" 절로 줄인다 |

## Phase A: 데이터 무결성

### A-1 `fix(uploads): retry placement on lock conflicts instead of re-uploading`

- 문제: `finalizeUpload`는 어떤 오류든 스테이징된 바이트를 지운다. 잠금 충돌(409)이나 deadlock이면 클라이언트가 파일 전체를 다시 올린다. 트랜잭션이 `moveIntoPlace` 뒤에 실패하면 바이트가 휴지통으로 간다.
- 변경: 해시를 계산한 뒤의 배치 단계만 서버 안에서 다시 시도한다(정책 값 `UPLOAD.placeRetries`, 지연 목록). `moveIntoPlace`의 undo는 파일을 스테이징으로 되돌려 다음 시도가 같은 바이트를 쓴다. 재시도가 모두 실패할 때만 지금처럼 지우고 409를 돌려준다.
- 테스트: 재시도 헬퍼 단위 테스트, 배치 중 충돌이 한 번 겹쳐도 재업로드 없이 한 번 배치되는 통합 테스트.

### A-2 `fix(shares): retire expired links in the delete transaction`

- 문제: 만료 항목 삭제와 tombstone 기록이 따로 커밋된다. 사이에서 실패하면 링크가 410 "expired" 대신 404가 된다. 잠그기 전에 링크 목록을 읽어 그 사이에 생긴 링크는 빠진다.
- 변경: `deleteItems`에 잠근 행으로 같은 트랜잭션 안에서 실행할 `onDeleted(tx, rows)`와 잠근 뒤 다시 확인하는 `onlyIf`를 둔다. 만료 항목과 만료 계정 정리가 이것으로 tombstone을 남긴다.

### A-3 `fix(jobs): sweep every file still missing media, not just the last two days`

- 문제: 매일 스윕은 최근 2일 안에 바뀐 파일만 본다. 큐에 넣기 실패는 경고만 남긴다. Redis나 워커가 2일 넘게 멈추면 그동안 올라온 파일은 `media:backfill` 전까지 썸네일이 없다.
- 변경: 기간 하한을 없애고 id 커서로 하루 `sweepMax`만큼 훑는다. 처리에 실패한 파일은 다시 잡지 않는다. 큐에 넣기는 성공 여부를 돌려주고, 스윕은 실제로 넣은 수만 보고한다.

### A-4 `feat(storage): periodic hash scrub` (SRV-M7)

- 매일 maintenance 역할이 원본을 조금씩(정책 값 바이트·시간 예산) 다시 해시해 저장된 SHA-256과 비교한다. 이어서 할 곳은 커서로 남긴다.
- 하드링크(중복 제거)는 inode마다 한 번만 읽는다. `sha256`은 덮어쓰지 않고 불일치를 따로 기록한다.
- 불일치는 알림(`file-corrupt`), Server 페이지, Prometheus 지표, 파일 목록의 경고로 드러난다. `npm run storage:scrub`으로 직접 돌릴 수 있다.

### A-5 `feat(db): enforce ownership and value invariants in the database`

- CHECK 제약: 크기·횟수·바이트는 0 이상, `reservePct` 0–100, 폴더는 크기 0·해시 없음, 초대 사용 횟수 ≤ 최대, `ServerConfig`는 한 행.
- 같은 계정 보장: 부모·자식, 업로드 링크 폴더, 폴더 규칙, 컬렉션 항목이 같은 계정인지 트리거로 검사한다. 계정마다 루트는 하나(partial unique index).
- 마이그레이션은 위반 행이 있으면 이유를 말하고 멈춘다.

## Phase B: 체감 UX

| PR | 내용 |
|---|---|
| B-1 `feat(files): paste files to upload, more shortcuts` | Ctrl/⌘V로 클립보드의 파일·이미지를 현재 폴더(Home에서는 새 폴더)에 올린다. 이름 없는 스크린샷은 `Pasted image <날짜 시각>.png`. 단축키 Esc(선택 해제), F2(이름 바꾸기), Shift+Del(삭제)를 추가한다 |
| B-2 `feat(files): right-click menu on items` | 행·카드 우클릭으로 항목 메뉴를 커서 위치에 연다. 우클릭한 항목이 여러 개 선택 안에 있으면 일괄 동작 메뉴를 보인다 |
| B-3 `feat(files): keep search, filter and sort in the url` (FE-M6) | 검색어·종류 필터·정렬을 `?q=`·`?type=`·`?sort=`에 둬 새로고침·뒤로 가기·링크 공유에도 유지한다. 뷰어는 열 때 기록을 남겨 뒤로 가기로 닫힌다 |
| B-4 `perf(files): optimistic rename, move, delete and favorite` (FE-M10) | 이름 바꾸기·이동·삭제·즐겨찾기를 응답 전에 목록에 반영하고, 실패하면 되돌리고 오류를 알린다 |
| B-5 `feat(mobile): long-press to select, share sheet, viewer swipe` | 길게 눌러 선택, 공유 시트(`navigator.share`, 안 되면 복사), 뷰어 좌우 스와이프로 이동·아래로 닫기, 공유 대상(share target)이 텍스트·URL도 받는다 |
| B-6 `feat(files): move dialog with search, recent folders and new folder` (FE-M8) | 폴더 트리 접기·펼치기, 이름 필터, 최근 이동한 폴더, 새 폴더 만들기, 키보드 탐색 |

## Phase C: 하드웨어 활용

### C-1 `feat(media): vaapi hardware encoding with software fallback`

- env `VIDEO_HWACCEL=auto|vaapi|off`(기본 auto), `VAAPI_DEVICE`, compose용 `RENDER_GID`.
- 프로세스마다 VAAPI 인코딩을 한 번 시험해 결과를 캐시한다(일반 → 저전력 순). 실패하거나 장치가 없으면 libx264를 쓴다. 하드웨어 실행이 출력 전에 실패하면 libx264로 한 번 다시 실행한다.
- amd64 이미지에만 Intel VA 드라이버를 넣는다. 장치가 있을 때만 compose가 `/dev/dri` 장치와 render 그룹을 붙인다. k3s 저장 노드는 선택, Pi 미디어 Pod는 꺼 둔다.
- Server 페이지 "Media tools"에 쓰는 인코더를 보인다.

### C-2 `feat(deploy): unlock the ssd with the tpm2`

- `deploy/scripts/ssd-tpm2.sh check|enroll|verify|remove-keyfile|reenroll`.
- `enroll`이 TPM2(PCR 7)에 키를 봉인하고 복구 키를 한 번 출력하며 crypttab을 `tpm2-device=auto`로 바꾼다. 재부팅으로 확인한 뒤 `remove-keyfile`이 키 파일 슬롯을 지우고 키 파일을 파쇄한다.
- 펌웨어·Secure Boot를 바꾼 뒤에는 패스프레이즈나 복구 키로 열고 `reenroll`한다. 절차는 deploy-ubuntu §2와 runbook에 둔다.

## Phase D: 보안 심층 방어

| PR | 내용 |
|---|---|
| D-1 `fix(security): domain-separated cookie signatures, token encryption aad` (I-3, I-4) | 서명 쿠키의 서명 입력에 purpose 구분자를 넣고, 토큰 암호화에 purpose를 AAD로 묶는다. 옛 형식은 읽기만 계속 받고 `keys:rotate`가 새 형식으로 바꾼다 |
| D-2 `fix(auth): rate-limit api token failures before hashing` (I-6) | API 토큰 검증의 argon2 비교 전에 실패 횟수 한도를 검사한다 |
| D-3 `fix(security): proxy matcher, request link ids, docx sanitizing` (I-1, I-7, I-9) | proxy matcher가 이미지 확장자로 끝나는 페이지 경로를 건너뛰지 않게 한다. 새 업로드 링크 id를 공유 링크와 같은 길이로 늘린다. DOCX 미리보기는 정화한 DOM을 그대로 붙인다 |

## Phase E: 기능 확장

| PR | 내용 |
|---|---|
| E-1 `feat(files): file activity log` | 업로드·이름 바꾸기·이동·삭제·복원·버전·공유 생성/제거·링크 다운로드·업로드 링크 수신을 파일별로 기록하고 Properties의 Activity에 보인다. 실제 IP·토큰은 남기지 않고, 보존 기간이 지나면 지운다 |
| E-2 `feat(photos): dimensions, location and account-wide duplicates` | 사진 크기·위치를 저장해 타일을 비율대로 그리고 Places 필터와 지도 링크를 둔다. 계정 전체 중복 사진 보기. 공개 링크 사본에는 위치가 없다 |
| E-3 `fix(cli): retries, timeouts and directory sync` (TL-M5) | CLI가 429·423에서 `Retry-After`를 따르고, 요청 시간 제한과 서버 하위 경로를 지원한다. `relayfiles sync <dir> <folder>`로 단방향 동기화 |

## 서버 확인 절차 (병합 뒤)

- **C-1 VAAPI**: `ls -l /dev/dri`와 `getent group render`로 장치와 GID를 확인해 `.env`에 넣는다 → `release.sh` → Server 페이지 "Media tools"가 vaapi인지 → `?transcode=1` 재생 중 CPU 사용률을 이전과 비교.
- **C-2 TPM2**: `sudo deploy/scripts/ssd-tpm2.sh check` → `enroll`(복구 키 보관) → `verify` → 재부팅해 자동 마운트 확인 → `remove-keyfile` → 다시 재부팅해 확인.

## 이번 계획에서 제외 (다음 후보)

- 관측·운영: API RED 지표(`apiHandler` 히스토그램), 계정별 용량 경고 알림, k3s 미디어 Pod probe, Compose release를 GHCR 이미지 pull로, `lib.sh env_value` 따옴표 처리, 백업 시각 정렬(OPS-M9).
- 보안·계정: TOTP 2단계 인증, 이메일 알림 채널.
- 프론트: 목록·모달 a11y(FE-M9), reactCompiler(FE-M11), `--t5` 대비 조정.
- 기타: Pi 워커 메모리(SRV-M10, Pi 보류), `LICENSE`(사용자 결정), 4-9의 TL-M6(tools 이미지 크기를 잰 뒤 결정).

---

## v2 결과 (2026-12-06 완료)

v2(2026-12-03 리뷰 후속)의 항목과 PR이다. 두 번째 링크는 병합 뒤 리뷰 지적을 고친 후속 PR이다. 계획 원문은 이 파일의 git 기록(#236 시점)에 있다.

| 단계 | 항목 · PR |
|---|---|
| 0 | 0-1 계획 v2 [#194](https://github.com/Ruthgyeul/RelayFiles/pull/194) |
| 1 결함 (P0) | 1-1 통합 테스트 운영 환경 거부 [#196](https://github.com/Ruthgyeul/RelayFiles/pull/196)·[#234](https://github.com/Ruthgyeul/RelayFiles/pull/234) · 1-2 잠금 아래 경로 계산 [#197](https://github.com/Ruthgyeul/RelayFiles/pull/197)·[#235](https://github.com/Ruthgyeul/RelayFiles/pull/235) · 1-3 DAV 견고성 [#198](https://github.com/Ruthgyeul/RelayFiles/pull/198)·[#232](https://github.com/Ruthgyeul/RelayFiles/pull/232) · 1-4 보이는 선택만 드래그 [#199](https://github.com/Ruthgyeul/RelayFiles/pull/199) · 1-5 k3s requests [#200](https://github.com/Ruthgyeul/RelayFiles/pull/200)·[#233](https://github.com/Ruthgyeul/RelayFiles/pull/233) · 1-6 백업 로그·오래된 덤프 [#201](https://github.com/Ruthgyeul/RelayFiles/pull/201) |
| 2 축소 | 2-1 systemd 배포 제거 [#209](https://github.com/Ruthgyeul/RelayFiles/pull/209) · 2-2 테마 하나(Slate Sky) [#202](https://github.com/Ruthgyeul/RelayFiles/pull/202) |
| 3 하드닝 (P1) | 3-1 잃은 작업 재큐 [#204](https://github.com/Ruthgyeul/RelayFiles/pull/204) · 3-2 쓰기 잠금 시간 제한 [#208](https://github.com/Ruthgyeul/RelayFiles/pull/208) · 3-3 링크 업로드 집계 [#205](https://github.com/Ruthgyeul/RelayFiles/pull/205) · 3-4 공개 가입 경고·네트워크 한도 [#207](https://github.com/Ruthgyeul/RelayFiles/pull/207) · 3-5 nginx 본문 한도 [#210](https://github.com/Ruthgyeul/RelayFiles/pull/210) · 3-6 postgres 튜닝 [#211](https://github.com/Ruthgyeul/RelayFiles/pull/211) · 3-7 안전한 롤백 [#212](https://github.com/Ruthgyeul/RelayFiles/pull/212) · 3-8 worker healthcheck [#213](https://github.com/Ruthgyeul/RelayFiles/pull/213) · 3-9 오류 토스트 [#206](https://github.com/Ruthgyeul/RelayFiles/pull/206)·[#231](https://github.com/Ruthgyeul/RelayFiles/pull/231) · 3-10 큰 폴더 [#214](https://github.com/Ruthgyeul/RelayFiles/pull/214) · 3-11 CI 이미지 승격 [#215](https://github.com/Ruthgyeul/RelayFiles/pull/215) · 3-12 동시 업로드 [#203](https://github.com/Ruthgyeul/RelayFiles/pull/203) |
| 4 구조 (P2) | 4-1 `.env.example` 기본값 [#225](https://github.com/Ruthgyeul/RelayFiles/pull/225) · 4-2 계약 단일화 [#216](https://github.com/Ruthgyeul/RelayFiles/pull/216) · 4-3 정책 상수 [#217](https://github.com/Ruthgyeul/RelayFiles/pull/217) · 4-4 서버 정리 [#226](https://github.com/Ruthgyeul/RelayFiles/pull/226) · 4-5 lint 강화 [#221](https://github.com/Ruthgyeul/RelayFiles/pull/221)·[#230](https://github.com/Ruthgyeul/RelayFiles/pull/230) · 4-6 빠른·전체 검사 [#222](https://github.com/Ruthgyeul/RelayFiles/pull/222) · 4-7 file-list 키트 [#227](https://github.com/Ruthgyeul/RelayFiles/pull/227) · 4-8 지연 다이얼로그 [#229](https://github.com/Ruthgyeul/RelayFiles/pull/229) · 4-9 의존성 [#228](https://github.com/Ruthgyeul/RelayFiles/pull/228) · 4-10 S3 예약 제거 [#223](https://github.com/Ruthgyeul/RelayFiles/pull/223)·[#230](https://github.com/Ruthgyeul/RelayFiles/pull/230) · 4-11 문서 정리 [#224](https://github.com/Ruthgyeul/RelayFiles/pull/224) |
| 별도 | cross-spawn 보안 패치 [#195](https://github.com/Ruthgyeul/RelayFiles/pull/195) · roadmap PR 링크 [#236](https://github.com/Ruthgyeul/RelayFiles/pull/236) |

그 전의 로드맵(2026-11 감사 후속, Phase 1–5와 후속 A–F)은 #142–#188이다.
