# 02 사실 검증 (1회 · 2026-12-20)

> 바깥 주장 = Claude(opus 5.5 하위 작업자 · 웹) 가 sol 조사 주장 6건을 원문 대조 · 안쪽 주장 = 아래 B절(안쪽 조사 도착 뒤 지휘 창이 파일 대조 · sol 재검증은 계획 검토 astra 에 합침 — 아래 「검증 방식 바꿈」).

## A. 바깥 주장 (research-outside.md)
| # | 주장 | 판정 | 근거 |
|---|---|---|---|
| 1a | Duet 한국 지원 · 청구 국가 기준 | 확인됨(👤 도 주계정 로그인 확인 · C9) | support.claude.com/en/articles/17631495 |
| 1b | Pro/Max/Ultra/Team 추가 요금 없음 · 사용량은 플랜 한도에서 차감 | 확인됨 | 같은 글 |
| 1c | 연결 앱을 몇 시간마다 확인 | 확인됨 | 같은 글 · academy 한국어 안내 |
| 1d | Duet 휴대폰 알림은 **별도 Duet 앱** | **확인 불가** — 문서엔 「독립 앱으로 제공」·「알림 켜면 휴대폰에서 확인」만 | 세 출처 |
| 1e | Claude Code 세션 시작·기존 세션에 메시지 가능(보내기 전 묻고 「항상 허용」 가능) | 확인됨 — 단 👤 환경에서 실제로 「지시」해 본 적은 없음(C10) | 지원 글 · 공지 글 |
| 2 | 데스크톱 로컬 예약: 깨어 있음+앱 실행 중만 · 최근 7일 중 가장 최근 1건만 보충 · 새 세션 | 확인됨 + 이 창 실측(research-app §1) | code.claude.com/docs/en/desktop-scheduled-tasks |
| 3 | 클라우드 예약: PC 무관 · 최소 1시간 · 로컬 파일 못 읽음(새 복제) · GitHub 이벤트·API 시작 | 확인됨 | code.claude.com/docs/en/routines |
| 4a | 휴대폰 푸시 4조건 · 로컬 프로세스 종료 시 끊김 | 확인됨 | code.claude.com/docs/en/remote-control |
| 4b | 예약 세션에도 Remote Control 자동 연결 | **문서에 없음** — 실측: 12-20 예약 창은 켜짐, 12-19 따라잡기 창은 꺼짐(research-app §3·§4) | — |
| 5a | merge queue: 조직 비공개 저장소는 Enterprise Cloud 만 | 확인됨(간접) | GitHub merge queue 문서 요지 · 2023 변경 기록 |
| 5b | 필수 검사·auto-merge 는 Team 이상 | 일부 확인(보호 브랜치 = Team 비공개 기능) · auto-merge 플랜 조건 원문 미확인 | githubs-plans |
| 6 | 버린 대안 「Duet 을 정지 경보 통로로」 | **버린 판단 맞음** — 최소 간격·웹훅·API 문서 없음 · 「정해진 간격으로 확인해 급한 일은 바로 못 볼 수 있음」 명시 | 세 출처 |

**연결 한 줄(바깥 → 우리)**: ① 정지 경보 = 로컬 세션의 Claude 앱 푸시만 후보(Duet·클라우드 예약 제외) ② Duet = 매일 보고를 「본다」 용도(PC 꺼진 날 「보고가 안 왔다」를 알아채는 눈) ③ 깃러너 앞 절반 GitHub 위임 = 조직 플랜이 Team 이면 merge queue 불가 → 보호 브랜치+필수 검사까지만(플랜은 👤 확인 필요).

## B. 안쪽 주장 (research-inside.md)
| # | 주장 | 판정 | 근거(지휘 창이 직접 연 곳) |
|---|---|---|---|
| B1 | 깃러너 `running/` 고아는 다시 안 집힌다(qlist 는 queue 만) | 확인됨 | git-runner/scripts/gitrunner.sh:36-37(qlist) · 61-62(mv queue→running) · 28-31(죽은 잠금 넘겨받기만) |
| B2 | 엔진은 러너일감 대기열을 안 읽는다 | 확인됨 | `grep -rn runner-feed batch-24-multiAG/engine/` = epic-retro.mjs:81 문구(「등재는 러너일감 몫」)와 시험 1곳뿐 |
| B3 | 자동 흡수·요청서 생성을 끼울 자리 | 확인됨 | run-night.mjs:1319 `pushBranchOnce` · 2148 `runRetroStep` · 2202 `doDownSync()` · 2207 `selectQueue()` |
| B4 | Baroos 개발선은 main 에 안 합친다(자동 요청서 대상 아님) | 확인됨 | jng-os-runner `RELEASE-LINES.md`:11 「이 체인은 main 에 머지하지 않는다」 · :77 |
| B5 | BarosOne 러너 클론에 `bmad-retrospective` 없음 | 확인됨 | `C:\Projects\baros-runner\.claude\skills\` = baroone-design·bmad-code-review·bmad-create-story·bmad-dev-story 4개 |
| B6 | `needs-human.json` 아직 없음 | 확인됨 | 병행 갈래 `auto/2026-12-20-nonstop-floor` = origin/main 과 차이 0 커밋(이 창 `git log origin/main..`) |
| B7 | 하루 done 평균(5.7 / 2.3 / 1.0) · 손 넘김 하루 12~15 | 확인 불가(재계산 안 함) — 계획에선 「지금 값(추정)」으로만 쓰고 운영 뒤 같은 방법으로 다시 잼 | 하위 작업자 계산 방법 = 상태표 done 줄 수 날짜별 차이 |

**연결 한 줄(안쪽 → 계획)**: ① 자동 연결 ①(러너→깃러너)은 **BarosBid 한 곳만** 실제 효과(Baroos = 정책상 제외, BarosOne = 이미 자동) ② 자동 연결 ②(일감 흡수)가 손작업의 대부분(하루 약 9건) — 가장 값지다 ③ 회고 자동화는 BarosOne 회고 막힘(스킬 없음)을 먼저 풀어야 의미가 있다.

## 검증 방식 바꿈
안쪽 주장의 반대편 검증은 원래 sol 몫이나, 계획 검토자 astra 가 계획을 **코드와 대조**하므로 같은 일을 두 번 하지 않도록 안쪽 핵심 주장은 지휘 창이 파일을 직접 열어 대조하고(B절), astra 지시문에 「B절 주장도 코드로 재확인」을 넣는다. (DECISIONS 🔵 D1)
