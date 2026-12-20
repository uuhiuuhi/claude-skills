# research-app — 앱 예약·창 이어받기·푸시 실측 (지휘 창 직접 · 2026-12-20)

> 조사 ①②③ 담당. 근거 = 이 창에서 도구를 실제로 불러 받은 글(도구 설명 포함) + 1회성 예약 시험 `orchestrator-push-probe-1220`(결과 = 아래 §4).

## 1. 예약 실행(데스크톱 앱 `mcp__scheduled-tasks__*`)
| 사실 | 근거 | 판정 |
|---|---|---|
| 예약은 실행마다 **새 세션(창)을 만든다** — 실행 기록에 session_id 가 남는다 | `list_task_runs baroos-staff-request-mail-2` → 세션 `local_8bb7f216…` · `scheduledTaskId` 연결 | 실측 |
| 실행 창은 **이전 대화 기억 없이** 시작 — 지시문이 자족적이어야 한다 | create_scheduled_task 설명 「Each run starts fresh」 | 문서 |
| **앱이 열려 있고 PC 가 깨어 있을 때만** 돈다. 앱이 닫혀 있던 시각의 예약은 **다음 실행 때 1번** 돈다(7일 넘게 늦은 반복은 건너뜀) | create_scheduled_task 설명 · 실측: 평일 21:30 예약이 12-19(토) 13:06 에 한 번 따라잡아 돎(`lastRunAt 2026-12-19T04:06Z`) | 문서 + 실측 |
| 반복 예약은 최대 약 15분 늦춰 돈다(부하 분산) | cron 설명 · 실측 jitter 27~511초 | 문서 + 실측 |
| 실행 창의 모델·노력은 예약에 고정할 수 있다(실측 창 = fable · medium) | get_session `local_8bb7f216` | 실측 |
| **권한 모드**: 예약을 만든 차례가 데스크톱 앱에서 사람이 직접 친 메시지로 시작된 경우에만 그 창의 모드(auto 등)가 예약에 저장된다. 아니면 기본 모드로 돌아 **권한 확인에서 멈출 수 있다** | 이 창이 시험 예약을 만들 때 받은 응답 글 | 실측 |
| 실행 중 사람이 승인한 도구는 예약에 저장돼 다음부터 자동 적용 · 「지금 실행」 한 번으로 미리 승인 가능 | 같은 응답 글 | 문서 |
| 클라우드 예약(`schedule` 스킬 · RemoteTrigger)은 PC 가 꺼져도 돌지만 클라우드 에이전트라 **로컬 PC 파일(상태 폴더)을 못 읽는다**(추정 — 바깥 조사로 확인) | schedule 스킬 설명 「starts a cloud agent」 | 추정 |

## 2. 창 이어받기·연결 끊기·보관
| 사실 | 근거 | 판정 |
|---|---|---|
| 예약 실행 창은 **누가 연 곁창(side session)이 아니다** — `parentSessionId` 없음 → 「연결 끊기(detach)」가 필요 없다. 매일 새 예약 창 = 그 자체로 독립 창 | get_session `local_8bb7f216` (parentSessionId 없음) | 실측 |
| `detach_session` 은 **무인 세션에서 쓸 수 없다** | detach_session 설명 「Unavailable in unattended sessions」 | 문서 |
| `archive_session` 은 사람 승인 카드가 뜬다(auto 모드면 자동 판단·bypass 면 안 물음) · 「사람이 그 창 보관에 동의한 뒤에만」 부르라는 규칙 · 화면에 열려 있거나 고정된 창은 보관 안 됨 | archive_session 설명 | 문서 |
| 앱 설정 `auto_archive_inactive_days`(지금 0 = 안 함)로 「N일 활동 없는 창 자동 보관」 가능 — 옛 총괄 창 정리를 **앱 설정**으로 할 수 있다(사람이 켜는 설정) | get_settings | 실측 |
| 이어받기 = 옛 창 대화를 넘기는 기능은 없다 → **인수인계 파일**(총괄 상태 파일)을 새 창이 읽는 방식만 된다 | 「Each run starts fresh」 | 문서 |

## 3. 푸시 알림(PushNotification)·Remote Control
| 사실 | 근거 | 판정 |
|---|---|---|
| 푸시는 데스크톱 알림 + **Remote Control 이 연결돼 있을 때만 휴대폰** | PushNotification 설명 | 문서 |
| 앱 설정 「새 세션 Remote Control 자동 연결」= 켜짐 — 단 **「사용자가 이 PC 에서 시작한 세션」만** | get_settings `connect_new_sessions_to_remote_control` 의미 글 | 문서 |
| **예약 실행 창은 Remote Control 꺼짐으로 시작했다** | get_session `local_8bb7f216` → `remoteControlState: "off"` | 실측 |
| `set_remote_control` 은 **무인 세션에서 거절**되고, 새 연결은 사람이 PC 앞에서 승인해야 한다 | set_remote_control 설명 | 문서 |
| 사람이 연 이 창(곁창이지만 사람 쪽에서 시작된 흐름)은 Remote Control 켜짐 | get_session self → `remoteControlState: "on"` | 실측 |
| 사람이 화면을 보고 있으면 푸시는 건너뛴다 | PushNotification 설명 · 12-20 시험 기억 | 문서 + 기억 |

**결론(시험 전 가설)**: 매일 예약으로 생긴 총괄 창이 직접 PushNotification 을 불러도 **휴대폰엔 안 갈 가능성이 높다**(데스크톱 알림만). → §4 시험으로 확인.

## 4. 1회성 시험 결과 (`orchestrator-push-probe-1220` · haiku 5.5 · 12:16)
| 관찰 | 근거 | 판정 |
|---|---|---|
| 예약 창이 정시에 새 창으로 열림(12:16:34) | list_task_runs → `local_495fa816…` | 실측 |
| **이번 예약 창은 Remote Control 켜짐**으로 시작 — §3 의 12-19 창(꺼짐)과 다름. 12-19 창은 앱 시작 때 따라잡아 돈 실행이라 연결 전이었을 가능성(추정) | get_session `local_495fa816` → `remoteControlState: "on"` | 실측(원인은 추정) |
| 창은 get_session → get_usage → **PushNotification 호출** → archive_session 호출 → Bash → Write 순으로 진행한 뒤 **「사람 입력 필요」(needs_input)로 멈춤** — 기본 권한 모드라 파일 쓰기(작업 폴더 밖)나 보관 승인에서 확인 창이 뜬 것 | list_events · get_session `state: needs_input` · 만들 때 받은 「권한 모드 저장 안 됨」 응답 | 실측 |
| 보관(archive self)은 **거절** — 도구 응답 「사람 승인이 필요한데 아무도 이 예약 실행을 열지 않았다」 | 결과 파일 `side-session-notes/local_9adada21…/push-probe-result.md` §4 | 실측 |
| **PushNotification = 「Mobile push requested.」**(휴대폰 푸시 요청 성공) · 실제 도착 = 👤 확인 필요(12:16:5x 「[시험] 총괄 설계…」) | 결과 파일 §3 | 실측(도착은 확인 불가) |
| 권한 모드 = default · 그래도 끝까지 갔음(파일 쓰기에서 잠시 needs_input 이었으나 12:16:58 기록 완료) | 결과 파일 §1·끝 시각 | 실측 |
| **창 하나 여는 기본 사용량 ≈ 10.5만 토큰**(haiku 5.5 · 도구 3~4회만 부른 상태 · 대부분 시스템 지시·도구 목록) | 결과 파일 §2 `tokensUsed 104,670` | 실측 |

**시험이 알려 준 것(계획 반영)**
1. 총괄 예약은 반드시 **👤 이 데스크톱 앱에서 직접 친 메시지의 차례에서** 만들거나, 만든 뒤 앱에서 「지금 실행」을 한 번 눌러 필요한 도구를 미리 승인해야 한다 — 아니면 매일 창이 권한 확인에서 멈춘다(무인 실패).
2. 총괄 창이 쓰는 파일은 **그 창의 작업 폴더 안**(또는 미리 승인한 경로)으로 한정한다.
3. 「옛 창 보관」은 총괄 창 스스로 하지 않는다 — 앱 설정 「N일 활동 없는 창 자동 보관」(👤 이 켬) 또는 👤 이 손으로. (archive 는 사람 동의가 전제인 도구)
4. Remote Control 이 켜진 예약 창이 있었으므로 푸시가 휴대폰에 갈 **가능성은 있다** — 단 PC 재시작 직후 따라잡기 실행은 꺼진 채였으므로 「매일 아침 창이 푸시를 못 보낼 수 있음」을 전제로, **푸시 실패 시 대체 = 다음 보고에 실음** 으로 설계한다.

## 5. 사용량
- 계정 = Ultra · 주간 전체 40% · Fable 14%(12-20 12:1x 기준 · 23일 리셋).
- 상태만 읽는 짧은 창 1회 = **약 10.5만 토큰(대부분 시작 비용)** → 「30분마다 창을 깨워 감시」는 하루 48회 × 10만 = 약 500만 토큰으로 비싸다. **감시(정지 감지)는 스크립트(LLM 0)가 하고, 창은 하루 1회(보고) + 사건 때만** 깨우는 구조가 맞다.
