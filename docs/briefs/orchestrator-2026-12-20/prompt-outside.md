이 지시문이 완전한 절차다. 설치된 스킬·uv·테스트 실행 금지. 파일 읽기와 웹 검색만 한다. 실패해도 멈추지 말고 끝까지 쓴다. 한국어로 쓴다.

# 과제: 「여러 프로젝트의 24시간 무인 AI 개발 러너 위에 얹는 총괄 관리자」 — 바깥 선례·공식 기능 조사

배경(3줄): 1인 비개발자가 AI 코딩 에이전트(Claude Code)를 예약 작업으로 24시간 돌려 웹 제품 3개를 개발한다. 일꾼 = 러너(스토리 구현·검토, Windows 예약 작업) · 깃러너(main 반영·배포 단일 창구, 지금 한 프로젝트 전용 셸 스크립트) · 감시자(watchdog). 빠진 것 = 이들 위에서 진행 보고·막힘 진단·사람 호출·정해진 넘김을 하는 총괄.
틀: 이 저장소의 `docs/briefs/orchestrator-2026-12-20/00-frame.md` 를 먼저 읽어라. 평가서 요약은 같은 폴더에 없으니 틀만 본다.

## 꼭 조사할 것 (공식 문서·변경 기록 우선 · 출처 주소 필수)
1. **Claude Duet**(Anthropic 의 먼저 말 거는 비서 · 클라우드): 공식 문서에서 확인되는 것만 — 무엇을 볼 수 있나(GitHub 저장소·PR·이슈? Claude Code 세션 기록? 로컬 PC 파일?), 확인 주기, 알림 통로, 지역(한국) 사용 가능 여부, 요금제 조건. 공식 문서에서 못 찾으면 「확인 불가」로 쓰고 추정은 추정이라 표시. 이름이 다를 수 있으니 Anthropic 공식 사이트·도움말·발표에서 「proactive assistant」 류로도 찾아라.
2. **Claude Code 데스크톱 앱의 예약 실행(scheduled tasks)·클라우드 예약(routines/schedule)·Remote Control·푸시 알림** 공식 문서: 예약이 새 세션을 만드는지, PC 가 꺼져 있던 시각의 예약은 어떻게 되는지(건너뜀/나중 실행), 푸시 알림이 휴대폰에 가는 조건, 클라우드 예약이 로컬 파일을 읽을 수 있는지.
3. **GitHub 기본 기능으로 깃러너 앞 절반(한 건씩 최신 main 과 합쳐 검사 후 반영) 대체**: merge queue 의 조건(개인 계정 저장소 / 조직 저장소 · 공개/비공개 · 요금제), 필수 상태 검사(required status checks), 자동 합치기(auto-merge), self-hosted runner(Windows PC 에서 검사 돌리기)의 제약. 비공개 조직 저장소 기준으로 표로.
4. **선례**: AI 에이전트 여러 개를 운영하는 「감독(supervisor) 에이전트」·작업 대기열 패턴(예: Devin·OpenHands·SWE-agent 류의 오케스트레이션, Anthropic 의 multi-agent 연구 글, 소규모 팀 운영 관례). 우리처럼 1인·로컬 PC 기반에서 맞는 것만.
5. **BMad Method**(github bmad-code-org/BMAD-METHOD) 의 correct-course · retrospective · sprint-status 기능과, gstack(garrytan/gstack)의 retro · ship · land-and-deploy · canary 기능이 「총괄」과 겹치는 부분.

## 낼 것
1) 요약 5줄
2) 표: 항목 · 기능/사실 · 출처 주소 · 「문서로 확인 / 추정 / 확인 불가」
3) 우리 조건(1인 · Windows PC 1대 · 비공개 GitHub 조직 저장소 `jngsystem-corp/*` · 총괄이 죽어도 러너는 돌아야 함 · 경보는 Claude 앱 푸시 한 종류 · 운영 DB·배포는 사람 승인 또는 깃러너)에 맞는 것 / 안 맞는 것
4) 추천 3~5개(각각 효과 · 만드는 크기 · 위험)
5) 확인 못 한 것

금지: 회사명·사람 이름·저장소 이름을 검색어에 넣지 않는다. 추정은 추정이라고 쓴다.
