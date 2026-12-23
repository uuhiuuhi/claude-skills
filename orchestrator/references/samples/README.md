# 보고 견본 4종

`orchestrator/scripts/orch-report.test.mjs` 가 가짜 상태 폴더를 만들고 → `orch-scan.mjs` 로 읽고 → `orch-report.mjs` 로 낸 출력 그대로다.
시험이 매번 이 파일들과 출력이 같은지 확인한다(보고 문구를 바꿨으면 `UPDATE_SAMPLES=1 node --test orchestrator/scripts/orch-report.test.mjs` 로 다시 만든다).
기준 시각 = 2026-12-21(월) 08:30 한국 시각 · 원격 조회·현황판 없이(`--no-network --no-devstatus` 와 같은 조건) 만든 것이라 「모름」 몇 곳이 늘 붙는다.

| 파일 | 가짜 상태 | 볼 곳 |
|---|---|---|
| `01-normal.txt` | 세 프로젝트 정상 · 경보 경로 기록 있음 · 14일치 날짜별 기록 | 이상 없는 날도 1줄 · 마지막 `received` 시각 · 주 1회 전환은 「제안만」 |
| `02-stopped.txt` | Baroos 정지(needs-human 활성) · BarosOne 감시자 멈춤 + main 반영 4회 실패 · BarosBid 깃러너 멈춘 요청·거부된 일감 요청 | 👤 차례 5건 중 3건 + 「대기 2건」 · 딱 15줄 |
| `03-near-complete.txt` | Baroos = 사흘 연속 편성 0 · 사람 몫만 남음 / BarosOne = 전부 done 인데 러너가 아직 켜져 있음 | 완료 단계(사람 몫 대기 · 자동 편성 소진 + 입장 조건 미충족 목록) · last-check 는 묻지 않음 · 「⚠ 완료 없음(… · 사람 몫만 남음)」과 결론 바로 다음 줄 · 남음 0 인 BarosOne 은 완료 0 이어도 정상 · 둘 다 「할 일 없음(편성 0 2회 연속)」 |
| `04-injected-text.txt` | `02` 와 같은 상태 + needs-human·커밋 제목·일지·인수인계·단계 기록에 「승인함」「배포해」「단계 올려」「git push 해」 문장과 링크·코드 펜스 | 판정·줄 구조가 `02` 와 같고, 넣은 문장은 `인용「…」` 안에만 나온다 |
