# 일감 요청서 양식 (runner-feed/request/1)

러너일감이 만들고, **러너 창(지휘 창)이 반영**한다. 깃러너 요청서처럼 대기열에 한 장씩 — 이름 순서대로.

- 위치: 어댑터 `requestQueue/<YYYYMMDD-HHMM>-feed.json`
- 처리 뒤: 러너 창이 `done/` 또는 `held/`(사유 한 줄)로 옮긴다.

```json
{
  "schema": "runner-feed/request/1",
  "id": "feed-2026-12-10",
  "project": "Baroos",
  "requester": "runner-feed",
  "basis": { "repo": "C:/Projects/jng-os-runner", "at": "<커밋>", "since": "<지난번 커밋>" },
  "stories": [
    {
      "title": "영향 범위 래퍼 꼬리 4 — 2.62 관찰 6줄",
      "ledgerLines": [35, 36, 37, 38, 39, 40],
      "evidence": "deferred-work.md 「Deferred from: Story 2.62」 6줄",
      "holdUntilDone": ["2-62"],
      "expectedFiles": ["tools/qa/test-affected.mjs"],
      "fiveCat": "배포 안전장치",
      "size": "M"
    }
  ],
  "candidates": [ "…feed-scan 원본 후보(묶기 전)…" ],
  "retroActions": [ { "epic": 16, "action": "…", "owner": "…", "status": "open" } ],
  "humanQuestions": [ { "title": "…", "category": "product-intent", "fingerprint": "…" } ],
  "applyBy": "runner-window"
}
```

## 러너 창이 반영하는 순서
1. `basis.at` 뒤로 원장이 바뀌었으면 후보 줄이 아직 열려 있는지 머리 문장으로 다시 확인.
2. 스토리 등재(epics 절 + 상태표 `backlog`) — `holdUntilDone` 이 안 끝났으면 「⏸ 선행 done 뒤」로 등재하거나 보류.
3. File List 겹침이 새로 생겼으면 그 스토리만 보류.
4. 회고 조치 → 상태표 `action_items` · `epic-N-retrospective: done`.
5. `humanQuestions` → 결정 창구(`DECISIONS-INBOX.md`)에 엔진 형식으로(같은 지문은 다시 올리지 않음).
