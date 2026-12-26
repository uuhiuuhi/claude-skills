# 배포 요청서 — 새 작업 창용 (깃러너 · 2026-11-11 · 승인 C안 2026-11-29)

> 배포·main 반영은 **깃러너 한 곳**만 한다. 작업 창(러너 지휘 창 포함)은 리뷰까지 끝낸 뒤 이 요청서를 **스스로** 넣고 끝낸다.
> 직접 `main` 에 푸시하거나 `wrangler deploy` 를 치지 않는다(창마다 배포하면 나중 판이 앞 판의 수정을 빠뜨린다 — 11-09 실사례).

## 1. 넣기 전 조건
- 작업 갈래 `auto/<날짜>-<주제>` 에 커밋 · **origin 에 푸시**(또는 본선 저장소 `C:/Projects/jng-os` 에 갈래가 있으면 됨).
- **가능하면 최신 `origin/main` 위에서** 만든다(`git fetch && git rebase origin/main` 또는 merge). 깃러너가 합치긴 하지만 충돌이 나면 멈춘다.
- `npm run qa` GREEN · 교차 검토(다른 회사 모델) 끝 · 스토리 done.
- **실제 화면 확인(주인 = 요청서를 내는 창 · 👤 2026-12-26)**: 요청 직전에 요청 창이 `screen-check` 로 실제 화면을 확인하고 결과를 `checks` 에 적는다. 화면이 안 바뀌는 변경은 `checks` 에 「화면 변경 없음」이라고 적는다.
- 새 마이그레이션이 있으면 개발 DB 에 적용돼 있고 가드 시험이 파일명을 참조한다.

## 2. 요청서 파일
`C:/Users/user/.baroos-auto/gitrunner/queue/<YYYYMMDD-HHMM>-<주제>.json` 에 아래 모양으로 저장(파일 이름 = `id` + `.json`). 이름 순서대로 한 건씩 처리된다.

```json
{
  "id": "20261111-1030-quote-finder",
  "requester": "견적 창 (local_…)",
  "humanRequested": false,
  "waitingFollowUp": "배포 뒤 이 대화 창이 기다리는 후속 작업 한 줄(없으면 이 칸을 빼기) — 예: 운영 견적 1,376건 담당자 바로잡기",
  "branch": "auto/2026-11-11-quote-finder",
  "commit": "<갈래 끝 40자리 커밋 번호>",
  "base": "<만든 기준 main 40자리 커밋 번호>",
  "summary": "무엇이 바뀌었는지 한 줄(사람이 읽는 말)",
  "checks": "qa GREEN(… 파일 · … 통과) · 검토 astra 2회 · 화면 확인 …",
  "crossReview": "codex sol r2 통과(지적 0) — Edge Function 변경이 있을 때 필수",
  "businessImpact": "👤 에게 물을 일이 있을 때만(아래 C안) — 예: 다음 근무일부터 관리팀이 매일 10시 사내 알림 1건을 받기 시작합니다(고객·외부 발송 0)",
  "db": {
    "files": ["supabase/migrations/2027…_x.sql"],
    "compat": "ⓖ 지금 운영 화면(직전 배포본)이 이 DB 변경 뒤에도 그대로 도는 이유",
    "access": "ⓗ 새 정책·함수·뷰를 누가 읽고 실행하나(GRANT·RLS·SECURITY DEFINER)",
    "index": "ⓘ 색인 대상 표와 행 수(유일 색인이면 깃러너가 운영 중복 0 을 실측한다)"
  },
  "ef": [],
  "screens": ["https://baro.jngsystem.co.kr/… — 볼 역할 · 메뉴 · 상자 이름"],
  "rollback": "되돌리는 법(화면은 깃러너가 직전 판으로 · DB 는 무엇을 남겨도 되는지)"
}
```
- DB 변경이 없으면 `"db": { "files": [] }`. Edge Function 변경이 있으면 `ef` 에 함수 이름. **이미 운영에 있는 함수의 코드 수정은 자동 배포**한다(👤 2026-11-12) — 조건 = 요청서에 `"crossReview": "<교차 검토 결과 · 예: codex sol r2 통과>"`(없으면 멈춤) · 깃러너 검사 통과 · DB 적용 다음·화면 배포 전에 올린 뒤 익명 POST 401/403 실측 · 실패하면 직전 main 판으로 다시 배포해 되돌리고 멈춤.
- **승인 방식 = C안(👤 2026-11-29 「추천으로」)** — 기술 판정은 깃러너의 자동 검사가 하고, 👤 에게는 **업무 영향만** 묻는다.
  - **A 자동(사람 질문 없음)**: ① 「허용 값 목록」 CHECK 교체 — 파일에 `alter table … drop constraint <c>` + `alter table … add constraint <c> check (<칸> in ('…'))` **만** 있고(다른 문장은 다른 파일로 나눈다), 새 목록이 직전 정의 값을 전부 두고 1값 이상 더할 때. 깃러너가 적용 직전 운영 `pg_get_constraintdef` 를 실측해 직전 원문 정의와 같을 때만 넣는다(다르면 멈춤). ② 발송 담당 함수(outbox-dispatch·marketing-publish)의 바뀐 줄이 알림 이름표 사전(`export const …LABELS = { … }`) 안 `키: '글자',` 줄·주석 더하기뿐일 때 — 위 기존 함수 자동 배포와 같은 조건. ③ 유일 색인 — 깃러너가 운영 기존 자료 중복 0 을 실측하면(단순 칸·함수식 · `where` 조건 · `nulls not distinct` 까지 읽는다 · 못 읽으면 멈춤).
  - **B 👤 업무 확인**: 예약 실행(pg_cron)·트리거 켜기 · 외부 발송(발송 논리 변경 · SNS·고객 메시지 · Teams 새로 켬) · 기존 자료 UPDATE/DELETE · DROP·RENAME·타입 변경·NOT NULL · 권한 축소 · 새 Edge Function · 새 비밀값 이름(`Deno.env.get`). **요청 창은 이런 변경이 있으면 `"businessImpact"` 에 「누가 무엇을 새로 받기 시작하나 · 무엇이 사라지거나 바뀌나」를 기술 용어 없이 한 줄로 적는다** — 없으면 깃러너가 「businessImpact 없음」으로 멈춘다. 깃러너는 `held/<id>.result.json` 의 `result.ask`(= 그 문장)·`result.askTopics`(주제) 를 남기고, 깃러너 창이 **그 문장을 그대로** 👤 에게 묻고 답을 `"businessApproved": "<👤 답 원문·시각>"` 와 `"businessApprovedKey": "<result.askKey>"` 에 적어 다시 넣는다(열쇠 = 요청 커밋 + 문장 + 주제 · 커밋이나 문장이 바뀌면 열쇠가 달라져 다시 묻는다).
  - **C 그대로 멈춤(깃러너 창이 직접)**: 이미 있던 마이그레이션 수정 · 공용 `_shared` 변경(운영에서 부르는 기능 0 이고 부르게 될 곳이 이번에 같이 들어가는 새 서버 기능뿐이거나, 부르는 곳이 이번에 같이 다시 배포되는 기존 서버 기능 **하나뿐**이면 깃러너 창이 techChecked·techCheckedKey 로 통과(crossReview 필수) — 👤 2026-11-30 · 12-01 · 12-02 · 같이 배포되지 않는 기능이 쓰거나 기존 기능과 다른 기능이 함께 바뀌거나 발송 담당 기능이 끼면 멈춤) · 판정기가 읽지 못한 DB 문장(깃러너 창이 기술 확인 뒤 `"techChecked": "<확인 내용·시각>"` + `"techCheckedKey": "<result.techKey>"` — 👤 질문 아님 · 업무 영향이 보이면 그때 B 로 · 서버 기능이 비밀값을 글자 이름 없이 읽는 변경도 여기).
  - 옛 칸 `efApproved`·`dbApproved`·`uniqueChecked`(11-11~11-29)가 적힌 요청은 종전대로 통과한다. 요청 창은 businessApproved·techChecked·efApproved·dbApproved·uniqueChecked·sideEffectAck 를 적지 않는다(`sideEffectAck` = 부작용 이력이 있는 id 를 깃러너 창이 확인하고 다시 넣을 때 그 원장 시각 · E1).
- **배포 안 하는 시간(👤 2026-11-11)**: 평일 **08:50~11:50 · 13:00~18:30**(👤 2026-12-02 · 종전 12:00·19:00 · **토·일·공휴일은 시간 지정 없이 바로 처리** 👤 2026-11-14) 에는 요청서가 대기열에서 기다린다(시간이 끝나면 자동 처리). 👤 박장훈님이 직접 「배포해줘」라고 한 건만 `"humanRequested": true` 로 적어 그 시간에도 바로 처리한다 — 작업 창이 스스로 true 를 적지 않는다. **배포 가능 시간에는 깃러너가 묻지 않고 바로 처리한다(👤 2026-11-11 13시).**
- **후속 대기 먼저(👤 2026-11-13)**: 배포가 끝나야 대화 창이 다음 일(운영 자료 정정·화면 확인 등)을 할 수 있으면 `"waitingFollowUp"` 에 그 일을 한 줄로 적는다. 깃러너는 배포 가능 시간이 되면 이 칸이 있는 요청을 먼저 처리한다(그 안과 나머지는 이름 순서). 순서만 바뀌고 검사·판정은 같다 — 앞 요청이 main 을 바꾸면 뒤 요청은 미리 검사를 다시 한다. 후속이 없는데 적지 않는다(모두 적으면 순서 효과가 없다).
- **사람 요청 재확인(👤 2026-11-13)**: 배포 안 하는 시간에 👤 이 배포를 요청하면, 깃러너 창이 먼저 「지금 배포를 진행합니다」 확인 칩(질문 선택지 — 휴대폰에서도 보임)을 올려 👤 이 고른 뒤에만 `"humanRequested": true` 와 `"humanConfirmed": "<확인 선택지·시각>"` 를 적는다. **`humanConfirmed` 가 없으면 깃러너는 배포 안 하는 시간에 그 요청을 처리하지 않는다**(배포 가능 시간에 일반 순서로). 근거: 11-13 「먼저 배포」를 즉시 배포로 알아들어 내보냈는데 👤 뜻은 「19:00 에 첫 번째로」였다.
- `요청서 넣기` = 파일 하나 쓰기. 쓰고 나면 5분 안에 예약 작업 `BaroOS-gitrunner` 가 집어 간다(앞 요청이 있으면 그다음 차례).

## 3. 깃러너가 하는 일(한 건씩 · 잠금)
- **미리 검사(👤 2026-11-11)**: 배포 안 하는 시간에도 아래 1~3(합치기·검사·판정)은 미리 돌린다. 걸리면 그때 바로 `held/` 로 옮겨 요청 창이 고칠 시간을 준다 · 통과하면 `precheck/<id>.ok` 를 남기고, 배포 가능 시간에 main 이 그대로면 검사 없이 4번부터 한다(main 이 바뀌었으면 다시 검사).
1. 최신 `origin/main` 과 합치기(앞으로 감기 우선) — 충돌이면 **멈춤**.
2. 합친 판 검사: 타입 검사 · 바뀐 파일 eslint · 정적 시험(원장 · 마이그레이션 가드 · 바뀐 시험).
3. 판정(C안): `tools/ops/additive-check.mjs --json` 판정 + A 자동 조건 실측(운영 읽기 전용) → B 는 `businessImpact` 질문으로 멈춤 · C 는 깃러너 창 몫으로 멈춤 · crossReview 없는 Edge Function 변경 → 멈춤.
4. **main 푸시 먼저**(실측) → 운영 DB 덧셈 적용(운영 장부에 없는 파일만 · 한 트랜잭션 · 교체 전 정의 보관) → 화면 배포(main 판 그대로).
5. 실측: 번들 해시 일치 · 조각 200 · `/manual/` 크기·장 표식 — RED 면 직전 판으로 되돌림.
6. RELEASE-LOG 기록 + 운영 판 태그 `prod/<날짜-시각>-<판>` → main 푸시.

## 4. 결과 보기
- 성공: `gitrunner/done/<id>.result.json` · 멈춤: `gitrunner/held/<id>.result.json`(이유 한 줄 · 깃러너 창이 처리)
- 한 줄 기록: `gitrunner/STATUS.log` · 자세한 기록: `gitrunner/logs/` · 산출물: `~/.baroos-auto/archive/release-<날짜>-gitrunner-<id>/`
- 멈춤이 생기면 깃러너 창에 「배포 요청 <id> 멈춤 — 봐 줘」 한 줄을 보낸다(깃러너 창 = 대화 목록의 「깃러너」).
- 판정만 연습(대기열·held/·STATUS.log 무변경): `GR_DRY=1 GR_DRY_REQ=<요청서 파일> bash gitrunner.sh` → `gitrunner/dry/<id>.result.json`(검사 ③ 생략 · 운영 읽기 전용 실측은 함 · 추가 변수는 gitrunner.sh 머리 주석).
