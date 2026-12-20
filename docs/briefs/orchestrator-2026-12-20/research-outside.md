> ⚠ 정정(02-verify A절): ① 「Duet 알림 = 별도 Duet 앱」은 문서로 확인 불가 ② 「예약 세션의 Remote Control 자동 연결」은 문서에 없음 — 실측은 켜짐/꺼짐 둘 다 있음(research-app §3·§4) ③ merge queue 비공개 조직 저장소 = Enterprise Cloud 만(간접 확인).

# 24시간 AI 개발 러너 총괄 관리자 조사

## 1. 요약 5줄

1. **Windows 예약 작업은 독립적으로 두고, 총괄은 세 프로젝트의 상태 수집·막힘 진단·사람 호출·정해진 넘김을 맡기는 구성이 맞습니다.** [저장소의 설계 틀](docs/briefs/orchestrator-2026-12-20/00-frame.md)
2. **Claude Duet은 한국 청구 계정에서 쓸 수 있고 아침 보고에 적합합니다.** 별도 Duet 앱에 알림을 보내며, 기본 점검 주기가 몇 시간 단위여서 60분 장애 경보에는 맞지 않습니다. [Duet 도움말](https://support.claude.com/en/articles/17631495-get-started-with-claude-duet) · [Claude Academy](https://academy.claude.com/ko/tutorials/use-claude-duet)
3. **Claude Code Desktop 예약은 로컬 파일을 읽고, 놓친 실행은 최근 7일 중 최신 1건만 보충합니다.** 클라우드 예약은 PC가 꺼져도 돌지만 Windows 로컬 파일을 직접 읽을 수 없습니다. [Desktop 예약](https://code.claude.com/docs/en/desktop-scheduled-tasks) · [클라우드 예약](https://code.claude.com/docs/en/routines)
4. **비공개 조직 저장소의 GitHub merge queue는 Enterprise Cloud에서 쓸 수 있습니다.** 최신 `main` 기준 검사와 순차 병합은 맡길 수 있으며, 병합이 끝날 때까지 기존 작업 슬롯을 지키는 조정은 별도로 필요합니다. [GitHub merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue)
5. **첫 우선순위는 감시자 신호가 실제 Claude 앱 푸시로 60분 안에 도착하는지 확인하는 것입니다.** 넘김은 대화와 독립된 기록으로 남기고, BMad와 gstack에서는 상태 보고·변경 제안·회고·배포 검증 절차를 가져올 수 있습니다. [Remote Control 푸시](https://code.claude.com/docs/en/remote-control#mobile-push-notifications) · [BMad v6.12](https://raw.githubusercontent.com/bmad-code-org/BMAD-METHOD/V6.12/docs/plan/break-work-into-stories-and-track-it.md) · [gstack 기능 문서](https://github.com/garrytan/gstack/blob/main/docs/skills.md)

## 2. 공식 기능과 선례

### Claude Duet과 Claude Code

| 항목 | 기능/사실 | 출처 주소 | 판정 |
|---|---|---|---|
| Duet · 한국과 요금제 | 한국은 지원 목록에 있습니다. 접속 위치보다 **유료 플랜 청구 국가**가 기준입니다. Pro·Max·Ultra·Team에 추가 구독료 없이 포함되며 Team은 조직에서 켜져 있어야 합니다. Free는 제외되고 Enterprise는 비공개 베타를 요청할 수 있습니다. 아침 보고와 수시 점검은 주간 Claude 사용량을 함께 쓰며, 한도에 닿으면 일시 중지될 수 있습니다. | [공식 도움말](https://support.claude.com/en/articles/17631495-get-started-with-claude-duet) · [공식 출시 발표](https://claude.com/resources/articles/claude-duet-waitlist-lifted) | 문서로 확인 |
| Duet · 주기와 알림 | 자체 클라우드에서 연결 앱을 **몇 시간마다** 확인합니다. 아침 브리핑, 진행 업데이트, 검토·승인 요청을 Duet 대화에 보내고, 알림을 허용하면 휴대폰의 **별도 Duet 앱**에서 받습니다. 지정 시각과 반복 작업도 설정할 수 있습니다. 점검의 정확한 간격, 사용자 예약의 최소 간격, 푸시 도착 시간 보장은 확인 불가입니다. | [Claude Academy](https://academy.claude.com/ko/tutorials/use-claude-duet) · [공식 도움말](https://support.claude.com/en/articles/17631495-get-started-with-claude-duet) | 문서로 확인 / 세부 간격·보장 확인 불가 |
| Duet · GitHub | Claude의 기본 GitHub 연동은 권한을 부여받은 비공개 저장소에서 선택한 브랜치의 파일명과 내용을 가져옵니다. 이 파일 동기화의 범위에서 PR·이슈·커밋 이력은 제외됩니다. Duet은 연결 앱을 이어받지만 일부 기능에는 제한이 있습니다. **Duet에서 이 연동을 통해 비공개 저장소 파일을 읽고 PR·이슈를 자동 감시하는 범위**는 공식 Duet 자료에서 확인 불가입니다. | [Claude GitHub 연동](https://support.claude.com/en/articles/10167454-use-the-github-integration) · [Duet 연결 앱](https://support.claude.com/en/articles/17631495-get-started-with-claude-duet) | 기본 연동은 문서로 확인 / Duet의 접근 범위는 확인 불가 |
| Duet · 세션과 로컬 파일 | 접근 설정에 따라 Claude Code 세션과 연동하고, 새 세션을 열거나 기존 세션에 메시지를 보낼 수 있습니다. **Windows 예약 작업에서 이미 끝난 비대화형 세션의 전체 기록**을 자동 열람할 수 있는지는 확인 불가입니다. Windows 로컬 파일은 첨부한 파일을 볼 수 있습니다. 허용한 로컬 폴더를 직접 읽는 예외는 Mac 앱에 문서화되어 있습니다. | [Duet 공식 도움말](https://support.claude.com/en/articles/17631495-get-started-with-claude-duet) · [세션 연동 발표](https://claude.com/resources/articles/claude-duet-waitlist-lifted) | 세션 연동·파일 제한은 문서로 확인 / 비대화형 기록은 확인 불가 |
| Claude Code Desktop · 로컬 예약 | PC가 깨어 있고 Desktop 앱이 실행 중일 때 매분 일정을 확인하며, 실행마다 **새 세션**을 엽니다. 예정 시각에는 몇 분의 지연이 붙을 수 있습니다. 전원 꺼짐·절전·앱 종료 중에는 실행이 없고, 앱 시작 또는 절전 해제 시 **최근 7일 중 가장 최근 누락 1건**을 실행합니다. 로컬 폴더를 읽을 수 있습니다. 문서가 명시하는 보충 실행 알림은 Desktop 알림입니다. | [Desktop 예약과 누락 실행](https://code.claude.com/docs/en/desktop-scheduled-tasks#missed-runs) | 문서로 확인 |
| Claude Code · 클라우드 예약 | 이전 이름은 routines입니다. 사이트 또는 `/schedule`에서 만들며, PC 전원과 무관하게 시각·API·GitHub 이벤트로 실행합니다. 시간 예약의 최소 간격은 **1시간**이고 정각 실행은 몇 분 늦을 수 있습니다. 일반 예약은 실행마다 새 세션을 열며, 프로젝트에 연결한 예약은 기존 스레드를 이어갈 수 있습니다. 기본 클라우드는 권한이 있는 원격 저장소를 매번 복제하고 연결 서비스를 사용하므로 Windows 로컬 파일은 직접 읽을 수 없습니다. GitHub App을 붙이면 PR·이슈 이벤트를 받을 수 있습니다. Pro·Max·Ultra·Team·Enterprise에 제공되며 조직 설정의 영향을 받습니다. | [클라우드 예약](https://code.claude.com/docs/en/routines) · [실행 환경 비교](https://code.claude.com/docs/en/desktop-scheduled-tasks#compare-scheduling-options) | 문서로 확인 |
| Claude Code · Remote Control 푸시 | 실행은 Windows에 남고 휴대폰이나 웹에서 세션을 봅니다. **활성 Remote Control 세션**, **같은 계정·조직으로 로그인한 Claude iOS/Android 앱**, **휴대폰 OS 알림 허용**, **`/config`의 자동 알림 또는 응답 필요 알림 설정**이 조건입니다. 긴 작업 완료나 결정 요청 때 푸시가 올 수 있습니다. 로컬 프로세스가 종료되면 연결도 끊기며, 연결 터미널에서 입력 중이면 푸시를 건너뜁니다. | [Remote Control과 모바일 푸시](https://code.claude.com/docs/en/remote-control#mobile-push-notifications) | 문서로 확인 |
| Claude Code · 예약 자체의 푸시 | 공식 변경 기록에 **클라우드 routine 푸시 설정**과 **일부 예약 실패 알림**이 나옵니다. 클라우드 완료 푸시의 설정 경로는 외부 가이드에 나오지만, 공식 예약 문서에서는 완료·승인 대기·API 실행별 발송 조건을 확인하지 못했습니다. Desktop 로컬 예약이나 기존 비대화형 예약에서 일반 Claude 앱 푸시가 자동으로 이어지는지도 확인 불가입니다. | [공식 변경 기록](https://code.claude.com/docs/en/changelog) · [공식 예약 문서](https://code.claude.com/docs/en/routines) · [외부 설정 가이드](https://automationace.com/guides/claude-code-scheduled-task-notifications-slack-email-push) | 클라우드 푸시 존재는 문서로 확인 / 세부 발송 조건은 확인 불가 |

### GitHub 기본 기능 · `jngsystem-corp/*` 비공개 조직 저장소 기준

| 항목 | 기능/사실 | 출처 주소 | 판정 |
|---|---|---|---|
| Merge queue · 플랜과 소유권 | GitHub.com에서 **조직 소유 공개 저장소는 플랜과 무관하게**, **조직 소유 비공개 저장소는 Enterprise Cloud에서만** 지원합니다. 개인 소유 저장소는 공개·비공개 모두 지원 대상에서 빠집니다. GitHub Enterprise Server는 별도 제품이며 조직 소유 저장소에서 지원합니다. | [GitHub.com 조건](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue) · [Enterprise Server 조건](https://docs.github.com/en/enterprise-server%403.22/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue) | 문서로 확인 |
| Merge queue · 최신 `main` 검사와 한 건씩 반영 | 최신 대상 브랜치와 큐 앞에 있는 변경을 합친 임시 `merge_group`을 검사한 뒤 순서대로 반영합니다. CI에 `merge_group` 이벤트를 추가해야 합니다. **검사 동시성 1, 한 번에 병합할 PR 최소·최대 1, 모든 PR의 검사 통과 필수**로 설정할 수 있습니다. 세 저장소 전체의 공용 슬롯은 별도 조정이 필요합니다. | [큐 설정과 동작](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue#managing-a-merge-queue) | 큐 기능은 문서로 확인 / 공용 슬롯은 적용 판단·추정 |
| Required status checks | 비공개 조직 저장소에서는 **Team·Enterprise Cloud**의 브랜치 보호로 적용할 수 있습니다. 엄격 모드를 켜면 PR 브랜치가 최신 `main`을 포함해야 합니다. `main`이 움직이면 브랜치를 다시 갱신하고 검사해야 할 수 있습니다. 건너뛴 작업이 성공으로 처리되는 경우가 있으므로 필수 검사가 실제로 실행됐는지 결과를 확인해야 합니다. | [브랜치 보호](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches) · [필수 검사 문제 해결](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks) | 문서로 확인 |
| Auto-merge | 비공개 조직 저장소에서는 **Team·Enterprise Cloud**에서 저장소 설정으로 허용할 수 있습니다. PR별로 켜면 필수 리뷰와 검사를 모두 만족하는 시점에 병합합니다. PR을 최신 `main`과 다시 합쳐 검사하는 순서나 Windows 작업 슬롯은 관리하지 않습니다. | [저장소 설정과 플랜](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-auto-merge-for-pull-requests-in-your-repository) · [PR별 동작](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/automatically-merging-a-pull-request) | 문서로 확인 |
| Self-hosted Actions runner · Windows PC | Windows 10·11 x64에서 실행 가능하고 서비스로 등록할 수 있습니다. 조직 정책에서 허용해야 하고, 러너 앱이 실행 중이며 외부 HTTPS 443 연결이 가능해야 합니다. 일치하는 유휴 러너가 없으면 작업은 대기하고, **24시간 초과 시 실패**합니다. 병합 큐 자체의 검사 타임아웃은 그보다 먼저 올 수 있습니다. 지속형 러너에서 PR 코드는 같은 기기에 남은 자격증명이나 다른 작업에 영향을 줄 수 있습니다. | [지원 OS·네트워크·대기](https://docs.github.com/en/actions/reference/runners/self-hosted-runners) · [Windows 서비스](https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/add-runners) · [보안 지침](https://docs.github.com/en/actions/reference/security/secure-use#hardening-for-self-hosted-runners) | 문서로 확인 |

### 감독·작업 대기열·회고 선례

| 항목 | 기능/사실 | 출처 주소 | 판정 |
|---|---|---|---|
| Anthropic 연구 · 감독과 작업자 | 리드 에이전트가 독립 작업을 나눠 병렬로 맡기고 결과를 모읍니다. 장애 후 중간 상태에서 재개하도록 설계했습니다. 세 프로젝트에 가져올 부분은 **작업별 결과 기록과 총괄의 요약**입니다. | [멀티에이전트 연구](https://www.anthropic.com/research/multi-agent-research-system) | 문서로 확인 |
| Devin · OpenHands · SWE-agent | Devin은 독립 작업을 병렬 세션으로 나눕니다. OpenHands는 부모 에이전트가 하위 작업을 위임하고 결과를 기다리는 방식도 제공합니다. SWE-agent는 파일에서 작업 목록을 읽고 작업자 수를 제한하며, CPU가 적으면 컨테이너 시작이 몰려 타임아웃이 날 수 있다고 명시합니다. 1대 PC에는 **작업 단위 기록과 동시 실행 상한**이 적용하기 좋습니다. | [Devin 사용 사례](https://docs.devin.ai/use-cases/index) · [OpenHands SDK 논문](https://proceedings.mlsys.org/paper_files/paper/2026/file/8ae9cf363ea625161f885b798c1f1f78-Paper-Conference.pdf#page=7) · [SWE-agent 배치 실행](https://swe-agent.com/latest/usage/batch_mode/) | 문서로 확인 |
| 비동기 대기열과 팀 보고 | 지속되는 대기열에서 작업자가 요청을 가져가고 처리 결과를 기록하면 생산자와 소비자의 장애가 분리됩니다. 재시도할 때는 같은 요청을 처리해도 결과가 중복되지 않아야 합니다. 원격 팀의 짧은 서면 진행 보고는 **완료·다음·막힘** 형식으로 적용할 수 있습니다. | [대기열 패턴](https://learn.microsoft.com/en-us/azure/architecture/patterns/competing-consumers) · [원격 운영 사례](https://www.thoughtworks.com/content/dam/thoughtworks/documents/report/tw_report_edition2_tech_society_covid_dei_01_en.pdf#page=9) | 문서로 확인 |
| BMad v6.12 · `correct-course` | 한 스토리로 흡수할 수 없는 요구·의존성·설계 변경이면 PRD, 에픽, 설계, UX의 영향 범위와 변경 순서를 제안합니다. 총괄의 **막힘 진단과 변경안 상신**에 해당합니다. v7 문서는 진행 중 변경을 담당 에이전트와 제품 담당 흐름으로 안내합니다. | [v6.12 Correct Course](https://raw.githubusercontent.com/bmad-code-org/BMAD-METHOD/V6.12/docs/plan/break-work-into-stories-and-track-it.md#correct-course) · [v7 Learn and Adjust](https://docs.bmad-method.org/learn/learn-and-adjust/) | 문서로 확인 |
| BMad v6.12 · `sprint-status` | `sprint-status.yaml`에서 상태별 건수, 오래된 상태, 검토 대기, 미결 회고 조치와 다음 작업을 보여줍니다. 상태 파일 복구는 제안 결과를 보여주고 확인을 받은 뒤에 씁니다. 총괄의 **진행 보고와 상태 불일치 진단**에 해당합니다. | [v6.12 Sprint Status](https://raw.githubusercontent.com/bmad-code-org/BMAD-METHOD/V6.12/docs/plan/break-work-into-stories-and-track-it.md#view-status) | 문서로 확인 |
| BMad · `retrospective` | 에픽 완료 시 명세·스토리·커밋·전체 변경을 근거로 판정과 후속 조치를 냅니다. v7은 이전 회고 조치의 이행도 점검하며, 실제 반영 여부는 사람이 결정합니다. 총괄의 **회고 조치 추적과 승인된 일감 넘김**에 해당합니다. | [v6.12 회고](https://raw.githubusercontent.com/bmad-code-org/BMAD-METHOD/V6.12/docs/build/finish-an-epic.md) · [v7 Finish an Epic](https://docs.bmad-method.org/learn/finish-an-epic/) | 문서로 확인 |
| gstack · `retro`, `ship` | `retro`는 Git 이력에서 주간 반영량·작업 패턴·테스트 추세를 요약합니다. `ship`은 현재 문서에서 `/gstack-ship`으로 안내하며, 최신 `main` 동기화와 검사 후 작업 브랜치를 푸시하고 근거가 담긴 PR을 만듭니다. 각각 **주간 보고**, **깃러너에 보낼 준비 증거**와 겹칩니다. | [retro](https://github.com/garrytan/gstack/blob/main/docs/skills.md#retro) · [gstack-ship](https://github.com/garrytan/gstack/blob/main/docs/skills.md#gstack-ship) | 문서로 확인 |
| gstack · `land-and-deploy`, `canary`, 로컬 감독 | `land-and-deploy`는 PR의 정확한 커밋과 대상 브랜치에 대해 승인을 받고 병합·배포·검증합니다. `canary`는 배포 뒤 주요 페이지 오류, 성능, 화면 변화를 관찰합니다. 로컬 Captain 문서는 작업별 worktree, 시간·비용 상한, 장애 후 작업 보존, PR 번호·커밋을 담은 인계 기록을 보여줍니다. | [land-and-deploy](https://github.com/garrytan/gstack/blob/main/docs/skills.md#land-and-deploy) · [canary](https://github.com/garrytan/gstack/blob/main/docs/skills.md#canary) · [로컬 Captain](https://github.com/garrytan/gstack/blob/main/docs/captain-without-capy.md) | 문서로 확인 |

## 3. 우리 조건에 맞는 것과 안 맞는 것

**맞는 것**

- **독립 감시와 한 곳의 읽기 전용 보고.** 감시자와 총괄을 별도 예약으로 두고, 총괄은 `needs-human.json`과 기존 상태를 읽어 세 프로젝트의 마지막 관측 시각, 막힘의 근거, 필요한 결정 한 가지를 보여줍니다. 총괄 대화가 끊겨도 러너는 자기 예약과 일감으로 계속 진행합니다.
- **정해진 넘김은 파일과 스크립트로 처리.** 러너→깃러너 요청, 러너일감 반영, 승인된 회고 조치를 고유 ID와 완료 기록으로 연결합니다. 총괄은 넘김 실패를 보고하고, 깃러너는 슬롯과 `main` 반영·배포를 맡습니다. 운영 DB 변경은 사람 승인을 거칩니다. [작업 대기열과 중복 처리](https://learn.microsoft.com/en-us/azure/architecture/patterns/competing-consumers)
- **PC가 꺼진 동안의 아침 보고는 마지막 관측 시각을 명시.** 정해진 아침 시각에 PC가 꺼져 있어도 보고하려면 최소 상태를 PC가 켜져 있을 때 클라우드에서 읽을 수 있는 곳에 남겨야 합니다. 그 경우에도 관측이 끊긴 동안의 원인은 `미관측`으로 표시합니다. 로컬 예약의 보충 실행은 PC가 돌아온 시점의 보고에 적합합니다. [Desktop 누락 실행](https://code.claude.com/docs/en/desktop-scheduled-tasks#missed-runs) · [클라우드 실행 환경](https://code.claude.com/docs/en/routines)

**안 맞는 것**

- **Duet을 유일한 장애 감시자로 쓰는 구성.** 기본 점검이 몇 시간 단위이고, Duet 알림은 사용자가 지정한 일반 Claude 앱 푸시와 앱이 다릅니다. Claude 클라우드의 매시간 예약도 실행·발송 지연을 합치면 60분 경보의 근거로 쓰기 어렵습니다. [Duet 안내](https://academy.claude.com/ko/tutorials/use-claude-duet) · [클라우드 예약 주기](https://code.claude.com/docs/en/routines#add-a-schedule-trigger)
- **검사가 끝나는 즉시 GitHub가 병합하도록 켜는 구성.** 큐 등록이 슬롯 안에서 이루어져도 검사 후 병합은 슬롯 밖에서 끝날 수 있습니다. 현재 조건에서는 깃러너가 병합 완료까지 해당 슬롯을 확보할 수 있을 때만 큐 위임이 맞습니다. Windows CI를 같은 PC에 얹으면 기존 러너와 자원을 공유하고 배포 자격증명과의 격리도 필요합니다. [병합 큐 동작](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue#how-merge-queues-work) · [Windows 러너 보안](https://docs.github.com/en/actions/reference/security/secure-use#hardening-for-self-hosted-runners)

## 4. 추천

아래 크기와 효과는 설계 추정입니다.

| 순서 | 추천 | 효과 | 만드는 크기 | 위험 |
|---|---|---|---|---|
| 1 | **감시자 신호에서 Claude 앱 푸시까지 먼저 검증.** 독립 로컬 Remote Control 경로와 클라우드 API 트리거 경로를 후보로 두고, 실제 휴대폰 수신이 확인된 한 경로만 채택합니다. 동일 장애는 반복 푸시를 억제하고, 발송 요청과 실제 수신을 구분합니다. | K1의 60분 목표에 직접 대응 | 작음~중간 | 앱·프로세스·로그인 상태, 휴대폰 알림 설정, 클라우드 한도에 따라 누락될 수 있습니다. |
| 2 | **기존 상태를 읽는 세 프로젝트 통합 보고.** 마지막 관측 시각, 하루 `done` 수, 대기열과 검토 대기, 필요한 사람 결정을 한 곳에 둡니다. 아침 보고는 상태가 오래됐을 때 그 시각을 보여줍니다. | K3의 창 1개 목표를 지원하고 K4 처리량을 비교할 수 있습니다. | 작음 | 오래된 파일을 현재 상태로 해석하거나, 요약이 공용 Claude 사용량을 잠식할 수 있습니다. |
| 3 | **세 가지 넘김을 고유 ID와 처리 기록으로 연결.** 깃러너가 요청을 가져가되 PR 번호, 검사한 커밋, 반영 결과를 남깁니다. 러너일감과 회고 조치도 완료 기록을 남겨 재시도 시 중복 반영을 막습니다. | K2의 수동 넘김 0회에 직접 대응 | 중간 | 처리 도중 종료된 상황에서 재시도 규칙이 틀리면 중복 처리나 요청 유실이 생길 수 있습니다. |
| 4 | **GitHub에는 필수 검사부터 맡기고 병합 위임은 조건부로 결정.** Team이면 엄격한 필수 검사와 깃러너의 순차 반영을 조합합니다. Enterprise Cloud면 한 저장소에서 큐를 검토하고, 깃러너가 병합 완료까지 슬롯을 보장할 수 있을 때 적용합니다. 배포 후에는 배포된 커밋과 상태 확인 결과를 남깁니다. | 깃러너의 검사 부담을 줄이고 반영 근거를 남깁니다. | 필수 검사 작음~중간 · 큐와 슬롯 연동 중간 | 검사 타임아웃, Windows 자원 경합, 슬롯 밖 병합, 이전 배포가 응답하는 상태를 새 배포 성공으로 오인할 위험이 있습니다. |

## 5. 확인 못 한 것

- **Duet** — 비공개 조직 저장소의 파일·PR·이슈를 계정에 연결한 뒤 Duet에서 어떤 도구로 얼마나 자주 읽는지, 종료된 Windows 비대화형 Claude Code 세션의 기록을 어디까지 볼 수 있는지, 예약 최소 간격과 푸시 도착 시간 보장.
- **Claude Code 푸시** — 실제 Windows 예약 계정에서 로그아웃·잠금·재부팅 후 Remote Control이 복구되는지, 클라우드 API 실행에서 원하는 조건에만 일반 Claude 앱 푸시를 보낼 수 있는지, 한도 도달과 네트워크 장애 때의 실제 수신율.
- **현장 조건** — `jngsystem-corp/*`의 실제 GitHub 플랜과 조직 정책, 기존 깃러너의 슬롯 확보 방식, `needs-human.json`의 필드와 갱신 주기, 세 프로젝트의 실제 처리량. 조사 범위는 지정된 틀 문서와 공개 자료이며, 설치나 실행 검증은 하지 않았습니다.