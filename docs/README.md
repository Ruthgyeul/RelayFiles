# 문서

| 문서 | 내용 |
|---|---|
| [architecture.md](architecture.md) | 레이어 규칙, 요청 흐름, 워커, 미리보기·캐시, 교체 가능한 인터페이스, 데이터 저장소, 스토리지, 환경 변수, 버전 관리 규칙 |
| [design/spec.md](design/spec.md) | 토큰·프리미티브 수치 스펙 (디자인 기준) |
| [api.md](api.md) | 응답 형식, 에러 코드, 엔드포인트 |
| [security.md](security.md) | 보안 모델 (스토리지, 로그, 인증) |
| [deploy-ubuntu.md](deploy-ubuntu.md) | Ubuntu 서버·외장 SSD·Docker Compose 배포(주력). 요청 흐름, 단계별 확인, 백업 자동화, 문제 해결, 배포 후 보안 점검 |
| [deploy-k3s.md](deploy-k3s.md) | Raspberry Pi k3s 클러스터 배포. GHCR 멀티 아키텍처 이미지, 템플릿 렌더링, 데이터·마이그레이션 Job, 롤아웃·롤백 |
| [runbook.md](runbook.md) | 운영 절차 (백업, 복구, 롤백, 점검, SSD, 마이그레이션, 볼륨 추가·교체, 서버 이전, 비밀값 교체) |
| [roadmap.md](roadmap.md) | 개선 로드맵 v3: 데이터 무결성 → 체감 UX → 하드웨어(VAAPI·TPM2) → 보안 심층 방어 → 기능 확장 순서의 PR 단위 계획, v2 결과 |
| [reviews/2026-12-03-full-review.md](reviews/2026-12-03-full-review.md) | 2026-12 전체 리뷰 보고서: 보안·서버·프론트·툴링·배포 영역별 발견 사항과 우선순위 (로드맵 v2의 근거) |
| [upgrade/README.md](upgrade/README.md) | 릴리스별 업그레이드 노트 목록과 작성 틀. 무엇이 바뀌었는지는 [CHANGELOG.md](../CHANGELOG.md) |
| [upgrade/v1.6.0.md](upgrade/v1.6.0.md) | 업데이트 가이드: systemd 배포 제거. systemd로 운영하던 서버를 Docker Compose로 옮기는 순서(DB 덤프·복원, 유닛·호스트 Nginx 정리), 확인, 롤백 |
| [upgrade/v1.5.0.md](upgrade/v1.5.0.md) | 업데이트 가이드: 순번 정리·중복 찾기·파일별 전송 진행률 릴리스를 운영 서버에 올리는 순서, 자동 처리 내용, 확인, 실패·롤백 |
