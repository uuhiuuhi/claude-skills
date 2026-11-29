// dev-status — BMad 프로젝트 개발 현황판: HTML 생성기 (다크 슬레이트 중립 팔레트)
import { writeFileSync, mkdirSync, existsSync, copyFileSync, statSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { scan, OUT_DIR, ROOT } from './scan.mjs'
import {
  BATCH_CSS, renderDiagnosis, renderHero, renderInbox, renderMetrics,
  renderNight, renderQueue, renderVerdictTick, storyExtras,
} from './render-batch.mjs'
import { freshnessChecks, freshnessVerdict, stamp as frStamp } from './freshness.mjs'

const CSS = `
*{margin:0;padding:0;box-sizing:border-box}
:root{
  --bg:#020617; --ticker:#0A0F1E; --card:#0E1223; --elev:#1E293B; --line:#334155;
  --t1:#F8FAFC; --t2:#94A3B8; --t3:#64748B;
  --blue:#0070F3; --lblue:#7FB8FF; --orange:#E85C0D; --green:#22C55E;
  --mono:ui-monospace,'Cascadia Mono','D2Coding',monospace;
}
body{
  background:var(--bg); color:var(--t1);
  font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Malgun Gothic","Apple SD Gothic Neo",sans-serif;
  font-size:14px; line-height:1.5; padding:24px 24px 64px; position:relative;
}
body::before{content:"";position:absolute;top:-160px;left:50%;transform:translateX(-50%);
  width:920px;height:460px;pointer-events:none;
  background:radial-gradient(closest-side,rgba(127,184,255,.08),transparent)}
.wrap{max-width:1240px;margin:0 auto;position:relative}
.mono{font-family:var(--mono);font-variant-numeric:tabular-nums;letter-spacing:.01em}
a{color:var(--lblue);text-decoration:none}
a:hover{text-decoration:underline}
button{font:inherit;color:inherit;background:none;border:0;cursor:pointer}
:focus-visible{outline:2px solid var(--lblue);outline-offset:2px;border-radius:4px}
@media (prefers-reduced-motion:no-preference){
  .row,.chip,.epic-head{transition:background 180ms,border-color 180ms}
}

/* 헤더 */
.head{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:16px}
.brand{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap}
.brand b{font-size:20px;font-weight:800}
.brand span{font-size:12px;color:var(--t2);word-break:break-all}
.stamp{font-size:12px;color:var(--t3);text-align:right}
.live{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--green)}
.live i{width:7px;height:7px;border-radius:50%;background:var(--green);display:inline-block}
.live.off{color:var(--t3)} .live.off i{background:var(--t3)}

/* 상단 경고 배너 — 매치 0건·엔진 경로 불일치 */
.warnbar{background:rgba(232,92,13,.10);border:1px solid rgba(232,92,13,.55);border-radius:8px;
  padding:12px 16px;margin-bottom:16px;font-size:12px;color:var(--orange);line-height:1.7}

/* 티커 */
.ticker{background:var(--ticker);border:1px solid var(--line);border-radius:8px;
  padding:12px 16px;display:flex;gap:8px 24px;flex-wrap:wrap;align-items:center;margin-bottom:16px}
.tk{display:flex;align-items:baseline;gap:8px;font-size:12px;color:var(--t2)}
.tk b{font-size:16px;color:var(--t1);font-weight:600}
.tk.warn b{color:var(--orange)}
.dot{width:3px;height:3px;border-radius:50%;background:var(--t3);display:inline-block}

/* 상황판 */
.board{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:24px;margin-bottom:16px;
  display:grid;grid-template-columns:220px 1fr;gap:32px;align-items:center}
@media (max-width:760px){.board{grid-template-columns:1fr;gap:16px}}
.pct{font-size:52px;line-height:1;color:var(--lblue);font-weight:600}
.pct small{font-size:20px;color:var(--t2);margin-left:4px}
.pct-label{font-size:12px;color:var(--t2);margin-top:8px}
.bar{display:flex;height:14px;border-radius:7px;overflow:hidden;background:var(--elev)}
.bar i{display:block}
.legend{display:flex;gap:16px;flex-wrap:wrap;margin-top:12px;font-size:12px;color:var(--t2)}
.legend span{display:inline-flex;align-items:center;gap:6px}
.legend em{width:10px;height:10px;border-radius:3px;font-style:normal}

/* 분류 공통 */
.sec3{background:var(--card);border:1px solid var(--line);border-radius:8px;margin-bottom:16px;overflow:hidden}
.s3-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:16px;border-bottom:1px solid var(--line)}
.s3-head h2{font-size:16px;font-weight:600}
.s3-head .n{font-family:var(--mono);font-size:12px;border-radius:999px;padding:3px 10px;
  color:var(--lblue);border:1px solid rgba(127,184,255,.45)}
.s3-head .n.warn{color:var(--orange);border-color:rgba(232,92,13,.55)}
.s3-head .sub{font-size:12px;color:var(--t2);margin-left:auto}
.it{display:grid;grid-template-columns:1fr 220px;gap:16px;align-items:start;
  padding:14px 16px;border-bottom:1px solid rgba(51,65,85,.5)}
@media (max-width:860px){.it{grid-template-columns:1fr;gap:10px}}
.it:last-child{border-bottom:0}
.it:hover{background:rgba(248,250,252,.04)}
.it-top{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.tag{font-size:12px;border-radius:999px;padding:2px 8px;border:1px solid var(--line);color:var(--t2)}
.tag.rv{color:var(--lblue);border-color:rgba(127,184,255,.45)}
.tag.ip{color:var(--blue);border-color:rgba(0,112,243,.55)}
.tag.rd{color:var(--green);border-color:rgba(34,197,94,.55)}
.tag.bl{color:var(--t3)}
.tag.wa{color:var(--orange);border-color:rgba(232,92,13,.55)}
.it-sid{font-family:var(--mono);font-size:12px;color:var(--t3)}
.it b.t{display:block;font-size:14px;font-weight:600;margin-top:6px}
.it p{font-size:12px;color:var(--t2);margin-top:4px}
/* 카드 왼쪽 칸 — 그리드 아이템 기본 min-width 는 auto 라 안의 긴 줄이 1fr 을 밀어내고
   오른쪽 버튼째로 잘린다. 원천 경로는 한 줄 말줄임으로 자르지 않는다 — 어느 파일을 보라는 것이
   이 줄의 전부라 뒤가 잘리면 쓸모가 없어진다. 여러 줄로 접고 긴 경로만 강제 개행한다. */
.it > div:first-child{min-width:0}
.it .src{font-size:12px;color:var(--t3);font-family:var(--mono);margin-top:6px;
  line-height:1.6;overflow-wrap:anywhere}
.it-act{display:flex;flex-direction:column;gap:6px;align-items:stretch}
.sk{font-family:var(--mono);font-size:12px;color:var(--lblue);background:#080D1A;
  border:1px solid var(--line);border-radius:6px;padding:6px 10px;text-align:center;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cp{font-size:12px;color:var(--t1);border:1px solid var(--line);border-radius:6px;
  padding:8px 10px;background:var(--elev);min-height:36px}
.cp:hover{border-color:var(--lblue)}
.cp[disabled]{opacity:.45;cursor:not-allowed}
.cp[disabled]:hover{border-color:var(--line)}
.blocked{font-size:12px;color:var(--orange);margin-top:4px;line-height:1.5}
/* 자동 판정이 실행 버튼을 지웠을 때 — 근거와 대체 안내를 그 자리에 남긴다 */
.it .gatewhy{font-size:12px;color:var(--orange);margin-top:4px}
.noact{font-size:12px;color:var(--t3);line-height:1.5}
/* 실행 버튼이 없는 항목은 오른쪽 220px 칸을 비워 두지 않는다 — 내용이 길면 그 칸 대부분이
   빈 공간이 되어 내용이 왼쪽으로 쏠려 보인다. 안내문은 내용 아래 오른쪽 끝에 조용히 붙인다. */
.it:has(.it-act > .noact){grid-template-columns:1fr;gap:8px}
.it:has(.it-act > .noact) .it-act{align-items:flex-end}
.it:has(.it-act > .noact) .noact{text-align:right}

/* 무인 러너 실황(상태 폴더 slots.log) */
.run-card{background:var(--ticker);border:1px solid var(--line);border-radius:8px;padding:12px 16px;
  display:flex;gap:8px 16px;flex-wrap:wrap;align-items:center;margin-bottom:16px;font-size:13px}
.run-card b{font-weight:600}
.run-card.on{border-color:rgba(34,197,94,.4)}
.run-card.warn{border-color:var(--orange)}
.run-dot{width:8px;height:8px;border-radius:50%;background:var(--t3);flex:none}
.run-card.on .run-dot{background:var(--green)}
.run-card.warn .run-dot{background:var(--orange)}
@media (prefers-reduced-motion:no-preference){
  .run-card.on .run-dot{animation:runpulse 1.6s ease-in-out infinite}
  @keyframes runpulse{50%{opacity:.35}}
}
.run-par{font-size:11px;border:1px solid var(--line);border-radius:999px;padding:1px 8px;color:var(--lblue)}
.run-par.seq{color:var(--t2)}
.run-story{color:var(--t2)} .run-story b{color:var(--t1);font-weight:600}
.run-meta{margin-left:auto;color:var(--t3);font-size:12px}
.devline{margin:8px 0 12px;font-size:12px;color:var(--t2);line-height:1.7;overflow-wrap:anywhere}
.devline.off{color:var(--t3)}

/* DB 마이그레이션 적용 상태 카드 — 결측은 0 이 아니라 — 로, 운영 줄은 빗금 회색 상시 */
.it .mig-line{font-size:14px;color:var(--t1);margin-top:6px}
.it .mig-line b{font-weight:600}
.it .mig-prod{font-size:12px;color:var(--t3);margin-top:6px;padding:4px 8px;border-radius:4px;
  background:repeating-linear-gradient(135deg,rgba(100,116,139,.10) 0 6px,transparent 6px 12px)}
.it .mig-fail{font-size:12px;color:var(--t2);margin-top:6px;border-left:3px solid var(--line);padding-left:8px}
.pill{display:inline-block;font-size:12px;border-radius:999px;padding:2px 10px;margin:6px 6px 0 0}
.pill.fill{color:#020617;background:var(--orange);font-weight:600}
.mig-note{font-size:12px;color:var(--t3);text-align:center}
.batchbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;
  background:var(--card);border:1px solid var(--line);border-radius:8px;padding:10px 16px;margin-bottom:16px}
.batchbar em{width:8px;height:8px;border-radius:50%;font-style:normal;background:var(--t3);flex:0 0 auto}
.batchbar.on{border-color:rgba(232,92,13,.55);color:var(--t1)}
.batchbar.on em{background:var(--orange)}
.batchbar b{color:var(--t1);font-weight:600}
.batchbar span.q{color:var(--t3);font-family:var(--mono);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.bulk{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:12px 16px;
  border-bottom:1px solid rgba(51,65,85,.5);background:rgba(127,184,255,.04)}
.bulk .lb{font-size:12px;color:var(--t2);margin-right:4px}
.bulk button{font-size:12px;color:var(--t1);border:1px solid var(--line);border-radius:6px;
  padding:7px 12px;background:var(--elev);min-height:34px}
.bulk button:hover{border-color:var(--lblue)}
.bulk button[disabled]{opacity:.45;cursor:not-allowed}
.bulk button[disabled]:hover{border-color:var(--line)}
.bulk .note{font-size:12px;color:var(--t3);flex:1 1 240px;min-width:200px}
.grp{padding:0 16px 12px;border-bottom:1px solid rgba(51,65,85,.5);background:rgba(127,184,255,.04)}
.grp-l{font-size:12px;color:var(--t2);display:flex;gap:8px;flex-wrap:wrap;align-items:baseline;margin-top:6px}
.grp-l b{color:var(--t1);font-weight:600;flex:0 0 auto}
.grp-l .g{border:1px solid rgba(127,184,255,.45);border-radius:999px;padding:2px 8px;
  color:var(--lblue);font-family:var(--mono)}
.grp-l .g.u{color:var(--t3);border-color:var(--line)}
.grp-why{font-size:12px;color:var(--t3);margin-top:8px;line-height:1.7}
.grp-why code{font-family:var(--mono);color:var(--t2)}
.none3{padding:16px;font-size:12px;color:var(--green)}

/* 경보 */
.alert{background:rgba(232,92,13,.10);border:1px solid rgba(232,92,13,.55);border-radius:8px;
  padding:16px;margin-bottom:16px}
.alert-head{display:flex;align-items:center;justify-content:space-between;gap:16px}
.alert-title{color:var(--orange);font-size:14px;font-weight:600}
.alert-title small{color:var(--t2);font-weight:400;margin-left:8px;font-size:12px}
.alert ul{list-style:none;margin-top:12px;display:grid;gap:8px}
.alert li{font-size:12px;color:var(--t1);display:flex;gap:8px;align-items:flex-start}
.alert li b{color:var(--orange);flex:0 0 auto;font-weight:600;font-family:var(--mono)}
.alert li.mid b{color:var(--t2)}
.ok{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:16px;margin-bottom:16px;
  font-size:12px;color:var(--green)}

/* 필터 */
.filters{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:16px}
.chip{border:1px solid var(--line);border-radius:999px;padding:8px 14px;font-size:12px;color:var(--t2);
  background:var(--card);min-height:36px;display:inline-flex;align-items:center;gap:6px}
.chip[aria-pressed="true"]{border-color:var(--lblue);color:var(--t1);background:rgba(127,184,255,.10)}
.chip b{font-family:var(--mono);color:var(--t3)}
.chip[aria-pressed="true"] b{color:var(--lblue)}
.search{flex:1 1 220px;min-width:200px;background:var(--elev);border:1px solid var(--line);border-radius:8px;
  padding:9px 12px;color:var(--t1);font-size:14px;min-height:36px}
.search::placeholder{color:var(--t3)}
.hint{font-size:12px;color:var(--t3);margin:-8px 0 16px}

/* 에픽 */
.epic{background:var(--card);border:1px solid var(--line);border-radius:8px;margin-bottom:12px;overflow:hidden}
.epic-head{width:100%;display:grid;grid-template-columns:1fr 200px 84px 24px;gap:16px;align-items:center;
  padding:16px;text-align:left}
@media (max-width:760px){.epic-head{grid-template-columns:1fr 24px}.epic-head .bar-wrap,.epic-head .frac{display:none}}
.epic-head:hover{background:rgba(248,250,252,.04)}
.epic-title{font-size:14px;font-weight:600;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.epic-title u{text-decoration:none;color:var(--t3);font-family:var(--mono);font-size:12px}
/* 진행 순서 — 번호와 어긋나는 에픽이 눈에 띄게 */
/* 순서와 번호가 같으면 조용한 글자, 다르면 채워진 알약 — 색만으로 구분하지 않는다
   (배경이 네이비라 회색↔라이트블루 텍스트 대비만으로는 눈에 안 띈다) */
.epic-title .ord{font-family:var(--mono);font-size:12px;color:var(--t3);
  padding:0;margin-right:2px;letter-spacing:.02em}
.epic-title .ord.off{color:var(--lblue);font-weight:700;
  background:rgba(127,184,255,.14);border:1px solid rgba(127,184,255,.55);
  border-radius:999px;padding:2px 10px}
/* 에픽 헤더 왼쪽 칸 — 기본 min-width 가 auto 라 긴 줄이 있으면 칸을 밀어내 진행 막대까지 밀려난다 */
.epic-main{min-width:0}
/* 설명은 한 줄로 자르지 않고 두 줄까지 접는다 — 한 줄 말줄임으로는 뒷부분(범위·제외 사항)이 사라진다 */
.epic-desc{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;line-clamp:2;
  overflow:hidden;font-size:12px;color:var(--t2);margin-top:4px;line-height:1.5}
.frac{font-family:var(--mono);font-size:12px;color:var(--t2);text-align:right}
.caret{color:var(--t3);font-size:12px;justify-self:end}
.stories{border-top:1px solid var(--line)}
.row{display:grid;grid-template-columns:52px 1fr 128px 110px;gap:12px;align-items:center;
  padding:12px 16px;border-bottom:1px solid rgba(51,65,85,.5);font-size:14px}
@media (max-width:760px){.row{grid-template-columns:52px 1fr;row-gap:8px}.row .pipe,.row .st{grid-column:2}}
.row:last-child{border-bottom:0}
.row:hover{background:rgba(248,250,252,.04)}
.rid{font-family:var(--mono);font-size:12px;color:var(--t3)}
.rtitle{min-width:0}
.rtitle b{display:block;font-weight:500}
.rgoal{display:block;font-size:12px;color:var(--t2);margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rmeta{font-size:12px;color:var(--t3);margin-top:4px;display:flex;gap:12px;flex-wrap:wrap}
.st{font-size:12px;display:inline-flex;align-items:center;gap:6px;justify-self:start}
.st em{width:8px;height:8px;border-radius:50%;font-style:normal;flex:0 0 auto}
.pipe{display:flex;gap:5px}
.pipe i{width:14px;height:14px;border-radius:4px;border:1px solid var(--line);display:block}
.pipe i.on{background:var(--green);border-color:var(--green)}
/* ⑧ 추가 3열 — 워커 · 라운드 · 마지막 리뷰어(값이 하나라도 있을 때만 그린다) */
.row.rowx{grid-template-columns:52px 1fr 170px 128px 110px}
@media (max-width:980px){.row.rowx{grid-template-columns:52px 1fr}.row.rowx .rx{grid-column:2}}
.rx{font-size:12px;color:var(--t2);display:flex;gap:6px;align-items:center;flex-wrap:wrap;min-width:0}

.empty{font-size:12px;color:var(--t3);padding:24px 0}
.foot{margin-top:32px;font-size:12px;color:var(--t3);line-height:1.8}
.foot code{font-family:var(--mono);color:var(--t2)}
/* 참고로 접은 기록 한 줄 — 숫자에서는 뺐지만 숨기지는 않는다 */
.rulenote{font-size:12px;color:var(--t3);padding:10px 16px;line-height:1.7;
  border-bottom:1px solid rgba(51,65,85,.5)}

/* 현황판 신선도 검토 — 「이 화면이 지금을 반영하는가」. 색은 기존 토큰만 쓴다
   (빨강을 새로 만들지 않는다 — stale = 주황 채움 · warn = 주황 테두리 · ok = 초록 · unknown = 회색) */
.b-fresh{background:var(--ticker);border:1px solid var(--line);border-radius:8px;margin-bottom:16px;overflow:hidden}
.b-fresh.stale{border-color:var(--orange)}
.b-frh{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:12px 16px;border-bottom:1px solid var(--line)}
.b-frv{font-size:14px;font-weight:700;border-radius:999px;padding:4px 12px;
  border:1px solid var(--line);color:var(--t3)}
.b-frv.stale{background:var(--orange);color:#1A0700;border-color:var(--orange)}
.b-frv.warn{color:var(--orange);border-color:rgba(232,92,13,.55)}
.b-frv.ok{color:var(--green);border-color:rgba(34,197,94,.55)}
.b-frwhy{font-size:12px;color:var(--t2)}
.b-frc{font-size:12px;color:var(--t3);margin-left:auto;font-family:var(--mono)}
.b-frrow{display:grid;grid-template-columns:34px 190px 1fr;gap:12px;align-items:start;
  padding:10px 16px;border-bottom:1px solid rgba(51,65,85,.4)}
.b-frrow:last-child{border-bottom:0}
@media(max-width:760px){.b-frrow{grid-template-columns:34px 1fr;gap:8px}.b-frrow .b-frlab{grid-column:2}}
.b-frid{font-family:var(--mono);font-size:12px;color:var(--t3)}
.b-frlab{font-size:13px;font-weight:600;color:var(--t1)}
.b-frd{font-size:12px;color:var(--t2);line-height:1.65;min-width:0;overflow-wrap:anywhere}
.b-fra{display:block;font-size:12px;color:var(--orange);margin-top:4px}
.b-frrow.ok .b-frid{color:var(--green)}
.b-frrow.warn .b-frid{color:var(--orange)}
.b-frrow.stale .b-frid{color:#1A0700;background:var(--orange);border-radius:4px;text-align:center}
.b-frrow.unknown .b-fra{color:var(--t3)}
.b-frrow.na{opacity:.7}
.b-frrow.na .b-fra{color:var(--t3)}
`

const JS = `
const D = window.__DATA__
const STATUS = {
  done:        {label:'완료',     color:'var(--green)'},
  review:      {label:'리뷰 대기', color:'var(--lblue)'},
  'in-progress':{label:'진행 중',  color:'var(--blue)'},
  'ready-for-dev':{label:'개발 준비',color:'var(--t2)'},
  backlog:     {label:'대기',     color:'var(--t3)'},
  unregistered:{label:'상태 미등록',color:'var(--orange)'},
}
const ORDER = ['done','review','in-progress','ready-for-dev','backlog','unregistered']
const STAGES = [['create','기획서 작성'],['dev','개발'],['qa','검사(qa)'],['review','적대 리뷰']]
// ⑧ 스토리 표의 추가 3열(워커 · 라운드 · 마지막 리뷰어). 값이 하나도 없으면 X.on=false 라
// 열 자체를 그리지 않는다 — 빈 칸 3개는 화면만 좁힌다.
const X = (D.batch && D.batch.storyExtras) || {on:false, map:{}}
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]))
const allStories = D.epics.flatMap((e) => e.stories)

const UI = Object.assign({q:'', f:'all', open:{'1':true}}, JSON.parse(sessionStorage.getItem('dev-status-ui') || '{}'))
const saveUI = () => sessionStorage.setItem('dev-status-ui', JSON.stringify(UI))

function countBy(list){const o={};for(const s of list)o[s.status]=(o[s.status]||0)+1;return o}

function barHTML(list){
  const c = countBy(list), n = list.length || 1
  return ORDER.filter((k)=>c[k]).map((k)=>
    '<i style="width:'+(c[k]/n*100).toFixed(2)+'%;background:'+STATUS[k].color+'" title="'+STATUS[k].label+' '+c[k]+'건"></i>').join('')
}

function matches(s, epic){
  if (UI.f !== 'all' && s.status !== UI.f) return false
  const q = UI.q.trim().toLowerCase()
  if (!q) return true
  return (s.id+' '+s.title+' '+s.goal+' '+epic.title).toLowerCase().includes(q)
}

function pipeHTML(s){
  return '<span class="pipe">' + STAGES.map(([k,label])=>{
    const ts = s.pipeline[k]
    return '<i class="'+(ts?'on':'')+'" title="'+label+(ts?' 통과 · '+ts.slice(0,10):' 미통과')+'"></i>'
  }).join('') + '</span>'
}

function storyHTML(s){
  const st = STATUS[s.status] || STATUS.backlog
  const meta = []
  if (s.acCount) meta.push('수용기준 '+s.acCount+'묶음')
  if (s.storyFile) meta.push('<a href="'+esc(s.storyFile)+'" target="_blank" rel="noopener">스토리 문서</a>')
  const x = (X.on && X.map[s.slug]) || null
  const extra = X.on
    ? '<span class="rx" title="워커 · 라운드 · 마지막 리뷰어">'
      + (x && x.worker ? esc(x.worker) : '—') + '<span class="dot"></span>'
      + (x && x.rounds ? esc(x.rounds) : '—') + '<span class="dot"></span>'
      + (x && x.reviewer ? esc(x.reviewer) : '—') + '</span>'
    : ''
  return '<div class="row'+(X.on?' rowx':'')+'">'
    + '<span class="rid">'+esc(s.id)+'</span>'
    + '<span class="rtitle"><b>'+esc(s.title)+'</b>'
      + (s.goal ? '<span class="rgoal">'+esc(s.goal)+'</span>' : '')
      + (meta.length ? '<span class="rmeta">'+meta.join('<span class="dot"></span>')+'</span>' : '')
    + '</span>'
    + extra
    + pipeHTML(s)
    + '<span class="st"><em style="background:'+st.color+'"></em>'+st.label+'</span>'
    + '</div>'
}

function render(){
  const host = document.getElementById('epics')
  let shown = 0
  host.innerHTML = D.epics.map((e)=>{
    const list = e.stories.filter((s)=>matches(s,e))
    shown += list.length
    if (!list.length) return ''
    const open = UI.open[e.num] !== false && (UI.q.trim() || UI.f !== 'all' ? true : UI.open[e.num] === true)
    const done = e.stories.filter((s)=>s.status==='done').length
    return '<section class="epic">'
      + '<button class="epic-head" aria-expanded="'+open+'" data-epic="'+e.num+'">'
        + '<span class="epic-main"><span class="epic-title">'+ '<span class="ord'+(e.jump?' off':'')+'" title="'+ (e.jump?'번호는 '+e.num+' 이지만 진행 순서는 '+e.order+'번째입니다 — 여기서 번호가 튑니다':'진행 순서 '+e.order+'번째')+ '">순서 '+e.order+(e.jump?' · 번호 튐':'')+'</span>'+ '<u>EPIC '+e.num+'</u>'+esc(e.title)+'</span>'
          + '<span class="epic-desc">'+esc(e.desc)+'</span></span>'
        + '<span class="bar-wrap"><span class="bar">'+barHTML(e.stories)+'</span></span>'
        + '<span class="frac">'+done+'/'+e.stories.length+'</span>'
        + '<span class="caret">'+(open?'▲':'▼')+'</span>'
      + '</button>'
      + (open ? '<div class="stories">'+list.map(storyHTML).join('')+'</div>' : '')
      + '</section>'
  }).join('')
  if (!shown) host.innerHTML = '<p class="empty">조건에 맞는 스토리가 없습니다. 검색어나 필터를 바꿔 보세요.</p>'
  document.getElementById('shown').textContent = shown + '건 표시'
  host.querySelectorAll('.epic-head').forEach((b)=>b.addEventListener('click',()=>{
    const n = b.dataset.epic
    UI.open[n] = !(UI.open[n] === true)
    saveUI(); render()
  }))
}

function renderFilters(){
  const c = countBy(allStories)
  const items = [['all','전체',allStories.length]].concat(ORDER.filter((k)=>c[k]).map((k)=>[k,STATUS[k].label,c[k]]))
  document.getElementById('chips').innerHTML = items.map(([k,label,n])=>
    '<button class="chip" aria-pressed="'+(UI.f===k)+'" data-f="'+k+'">'+label+' <b>'+n+'</b></button>').join('')
  document.querySelectorAll('#chips .chip').forEach((b)=>b.addEventListener('click',()=>{
    UI.f = b.dataset.f; saveUI(); renderFilters(); render()
  }))
}

document.getElementById('q').addEventListener('input', (e)=>{ UI.q = e.target.value; saveUI(); render() })
document.getElementById('q').value = UI.q
renderFilters(); render()

// 갱신 방식 — 서버(serve.mjs)로 열었으면 새로고침(F5)할 때마다 서버가 다시 만들어 준다. 자동 리로드 없음.
const live = document.getElementById('live')
fetch('__served', {cache:'no-store'}).then((r)=>{ if(!r.ok) throw 0
  live.className = 'live'; live.lastChild.textContent = ' 새로고침(F5)하면 최신'
  // 러너 실황 카드만 20초마다 갈아 끼운다 — 전체 새로고침이 아니라 검색어·스크롤이 유지된다
  const pollRunner = ()=>fetch('__runner/status', {cache:'no-store'}).then((r)=>r.json())
    .then((d)=>{ const el = document.getElementById('runner'); if (el && d.html) el.innerHTML = d.html })
    .catch(()=>{})
  setInterval(pollRunner, 20000)
}).catch(()=>{ live.className = 'live off'; live.lastChild.textContent = ' 파일로 열림 — serve.mjs 로 열면 F5 마다 갱신' })

// 지시문 복사 (실행은 하지 않는다)
document.addEventListener('click', (e)=>{
  const b = e.target.closest('[data-copy]')
  if (!b) return
  navigator.clipboard.writeText(b.dataset.copy).then(()=>{
    const old = b.textContent
    b.textContent = '복사됨'
    setTimeout(()=>{ b.textContent = old }, 1200)
  }).catch(()=>{ b.textContent = '복사 실패' })
})
`

const fmt = (iso) => {
  const d = new Date(iso)
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

const escHtml = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// ── 현황판 신선도 검토 ───────────────────────────────────────────────────────
// 「이 화면이 현재 시점을 반영하는가」를 화면 스스로 검토한 결과 8줄. 판정은 freshness.mjs
// (순수 함수)가 하고 여기서는 그리기만 한다. 각 줄은 **무엇을 · 왜 · 다음에 뭘 하면 되는지** 순서다.
const FR_MARK = { ok: '✅', warn: '⚠️', stale: '🔶', unknown: '❔', na: '➖' }
export function renderFreshness(checks, verdict) {
  const rows = checks.map((c) =>
    '<div class="b-frrow ' + c.status + '">' +
    '<span class="b-frid">' + (FR_MARK[c.status] || '?') + '</span>' +
    '<span class="b-frlab">' + escHtml(c.id) + ' ' + escHtml(c.label) + '</span>' +
    '<span class="b-frd">' + escHtml(c.detail) +
    (c.action ? '<b class="b-fra">→ ' + escHtml(c.action) + '</b>' : '') +
    '</span></div>').join('')
  const n = verdict.counts
  return '<section class="b-fresh' + (verdict.level === 'stale' ? ' stale' : '') + '">' +
    '<div class="b-frh"><span class="b-frv ' + verdict.level + '">' + escHtml(verdict.label) + '</span>' +
    '<span class="b-frwhy">' + escHtml(verdict.why) + '</span>' +
    '<span class="b-frc">이상 없음 ' + n.ok + ' · 확인 ' + n.warn + ' · 낡음 ' + n.stale + ' · 판정 불가 ' + n.unknown +
    (n.na ? ' · 해당 없음 ' + n.na : '') + '</span>' +
    '</div>' + rows + '</section>'
}

// ── 무인 러너 실황 — build(정적)와 serve 의 __runner/status(20초 폴링)가 같은 렌더러를 쓴다 ──
export function renderRunner(r) {
  if (!r || !r.available) return '<div class="run-card off"><span class="run-dot"></span><b>무인 러너</b><span class="run-story">상태 폴더에 러너 로그(slots.log)가 없습니다(러너를 쓰지 않으면 정상)</span></div>'
  const stageKo = { create: '기획서', dev: '구현', review: '적대 리뷰' }
  const meta = []
  if (r.queueSize != null) meta.push('이번 큐 ' + r.queueSize + '건')
  if (r.today != null) meta.push('오늘 누계 ' + r.today + '배치')
  meta.push(r.ageMin <= 1 ? '방금 활동' : r.ageMin + '분 전 활동')
  if (r.running) {
    const par = r.batch.parallel > 1
      ? '<span class="run-par">병렬 ' + r.batch.parallel + '폭</span>'
      : '<span class="run-par seq">순차</span>'
    const rows = r.stories.map((s) =>
      '<span class="run-story"><b>' + escHtml(s.key) + '</b> · ' + escHtml(stageKo[s.stage] || s.stage) + ' (' + escHtml(s.model) + ')</span>').join('') ||
      '<span class="run-story">단계 준비 중 — ' + escHtml(r.batch.label) + '</span>'
    return '<div class="run-card on"><span class="run-dot"></span><b>무인 러너 작업 중</b>' + par + rows +
      '<span class="run-meta">' + meta.join(' · ') + '</span></div>'
  }
  if (r.stale) {
    return '<div class="run-card warn"><span class="run-dot"></span><b>무인 러너 심박 없음</b>' +
      '<span class="run-story">실행 표식(runner.lock)은 있는데 로그가 ' + r.ageMin + '분째 조용합니다 — 확인이 필요합니다</span>' +
      '<span class="run-meta">' + meta.join(' · ') + '</span></div>'
  }
  return '<div class="run-card off"><span class="run-dot"></span><b>무인 러너 대기</b>' +
    (r.lastDone ? '<span class="run-story">마지막 완주 — ' + escHtml(r.lastDone) + '</span>' : '') +
    '<span class="run-meta">' + meta.join(' · ') + ' · 다음 예약 실행이 다시 깨웁니다</span></div>'
}

/** 개발선(러너 클론) 덮어 읽기 한 줄 — 이 화면의 스토리 상태·문서 중 무엇이 클론에서 왔는지 밝힌다. */
export function renderDevLine(d) {
  if (!d) return ''
  if (!d.dir) {
    // 설정이 아예 없으면 조용히 한 줄만 — 러너가 이 폴더에서 도는 프로젝트가 대부분이다.
    return '<div class="devline off">' + (d.configured
      ? '개발선 덮어 읽기 못 함 — 적어 둔 러너 클론 경로를 찾지 못했습니다(' + escHtml(d.why || '') + '). 이 화면은 이 폴더만 반영합니다.'
      : '개발선 덮어 읽기 없음 — 러너 클론 경로 설정이 없어 이 폴더만 읽었습니다.') + '</div>'
  }
  const n = (a) => (Array.isArray(a) ? a.length : 0)
  return '<div class="devline">' +
    '<b>개발선 덮어 읽음</b> — 러너 클론 <code>' + escHtml(d.dir) + '</code>' +
    (d.sprintMtime ? ' · 상태 파일 ' + escHtml(fmt(d.sprintMtime)) : '') +
    ' · 앞선 상태로 덮은 스토리 <b class="mono">' + n(d.sprintOverridden) + '</b>건' +
    ' · 클론 문서 <b class="mono">' + n(d.storiesFromChain) + '</b>건' +
    ' <span style="color:var(--t3)">(클론이 이 폴더보다 앞선 항목만 · 뒤로 가는 값은 덮지 않음 · 읽기 전용)</span></div>'
}

/**
 * DB 마이그레이션 적용 상태 카드. 상태 3가지 고정(측정 안 함 / 직전 성공 + 실패 배너 / 성공).
 * 개수는 믿을 수 있는 측정(신선 · 개발용 프로젝트 확인)이 있을 때만 그린다 — 결측·낡음을 0 으로 보여 주지 않는다.
 */
export function renderMigration(m) {
  if (!m || !m.applicable) return ''
  const s = m.success
  const a = m.attempt
  const hide = !s || m.fresh === 'stale' || m.fresh === 'changed' || m.wrongProject || m.projectUnverified
  const num = (v) => (hide ? '—' : String(v))
  let head
  if (m.wrongProject) head = 'DB 마이그레이션 — 개발용이 아닌 프로젝트를 쟀습니다 · 링크 대상을 확인하세요'
  else if (!s) head = m.malformed
    ? 'DB 마이그레이션 — 측정 안 함 · 산출물 형식이 이상해 숫자를 쓰지 않았습니다'
    : 'DB 마이그레이션 — 측정 안 함 · 적용 상태를 알 수 없습니다'
  else if (m.projectUnverified) head = 'DB 마이그레이션 — 어느 프로젝트를 쟀는지 확인할 수 없어 숫자를 가립니다(devProjectRef 설정 필요)'
  else if (m.fresh === 'stale') head = 'DB 마이그레이션 — 마지막 측정이 7일을 넘어 숫자를 가립니다'
  else if (m.fresh === 'changed') head = 'DB 마이그레이션 — 측정 이후 로컬 파일이 바뀜 · 적용 상태 미상 (지금 로컬 ' +
    m.localFilesCount + '개 · 마지막 측정 당시 ' + s.total + '개)'
  else if (s.localOnly === 0 && s.remoteOnly === 0)
    head = 'DB 마이그레이션 ' + s.total + '개 전부 적용됨 · 미적용 0 (파일 적용 여부만 확인 · 내용 검증 아님)'
  else head = 'DB 마이그레이션 ' + s.total + '개 중 적용 ' + s.applied + ' · 미적용 ' + s.localOnly +
    (s.remoteOnly ? ' · 원격에만 ' + s.remoteOnly : '') + ' (파일 적용 여부만 확인 · 내용 검증 아님)'
  const pills =
    (m.fresh === 'changed' ? '<span class="pill fill">측정 이후 마이그레이션 파일이 바뀜 — 재측정 필요</span>' : '') +
    (m.fresh === 'stale' ? '<span class="pill fill">측정 필요</span>' : '') +
    (m.wrongProject ? '<span class="pill fill">링크 확인 필요</span>' : '') +
    (m.projectUnverified ? '<span class="pill fill">설정 필요</span>' : '')
  // 실패 배너는 숫자 위. 성공 이력이 없어도 뜬다 — 「실행했고 실패함」과 「실행 안 함」이 같아지면 안 된다.
  // 원시 에러 문자열은 화면에 싣지 않는다 — 원문은 터미널 출력과 산출물 파일에 남는다.
  const fail = (a && a.ok === false)
    ? '<p class="mig-fail">마지막 시도 실패(' + escHtml(fmt(a.at)) + ') — ' +
      (s ? '아래 숫자는 그 이전 측정값입니다' : '성공한 측정이 아직 없어 숫자를 낼 수 없습니다') +
      ' · 실패 원인은 터미널 출력과 ' + escHtml(m.probeFile) + ' 에 적혀 있습니다</p>' : ''
  const nums = s
    ? '<p class="mig-line">총 <b class="mono">' + num(s.total) + '</b> · 적용 <b class="mono">' + num(s.applied) +
      '</b> · 미적용 <b class="mono">' + num(s.localOnly) + '</b> · 원격에만 <b class="mono">' + num(s.remoteOnly) +
      '</b> · ' + escHtml(m.projectLabel) + '(' + escHtml(s.projectRef) + ') · ' + escHtml(fmt(s.measuredAt)) + ' 측정</p>'
    : '<p class="mig-line">총 <b class="mono">—</b> · 적용 <b class="mono">—</b> · 미적용 <b class="mono">—</b> · 원격에만 <b class="mono">—</b> · 측정 기록 없음</p>'
  // 「운영은 안 쟀다」 안내는 **실제로 개발을 쟀을 때만** 참이다 — 다른 걸 잰 상태에서 붙이면 같은 카드가 모순된다.
  const prod = (m.prodProjectRef && !m.wrongProject)
    ? '<p class="mig-prod">' + escHtml(m.prodLabel || '운영') + '(' + escHtml(m.prodProjectRef) + '): 측정 안 함 — 이 도구는 운영을 재지 않습니다</p>' : ''
  const text = [m.probeCommand, '',
    'DB 마이그레이션 적용 상태를 실측해 ' + m.probeFile + ' 에 기록하는 명령입니다.',
    '네트워크와 DB CLI 인증이 필요하고 몇 초 걸립니다. 끝나면 현황판을 새로고침(F5)하세요.'].join('\n')
  return '<section class="sec3"><div class="s3-head"><h2>DB 마이그레이션 적용 상태</h2>' +
    '<span class="n' + (hide || (s && (s.localOnly || s.remoteOnly)) ? ' warn' : '') + '">' + (hide ? '—' : s.localOnly) + '</span>' +
    '<span class="sub">실측은 사람이 명령으로 합니다 — 이 화면은 그 기록만 읽습니다</span></div>' +
    '<div class="it"><div><div class="it-top">' +
    '<span class="tag ' + (s && !hide ? 'rd' : 'wa') + '">적용 상태</span></div>' +
    '<b class="t">' + escHtml(head) + '</b>' + pills + fail + nums + prod +
    '<div class="src">' + escHtml(m.dir) + ' · ' + escHtml(m.probeFile) + '</div>' +
    '</div><div class="it-act"><button type="button" class="cp" data-copy="' + escHtml(text) + '">지시문 복사</button>' +
    '<span class="mig-note">측정 명령 — 터미널에서 사람이 실행합니다</span></div></div></section>'
}

/**
 * 원천을 못 읽었을 때의 화면 한 장(M4). 여기서는 **어떤 파일이 왜 안 읽혔는지**만 적는다 —
 * 진척·판정을 추측해 그리지 않는다(확인 못 한 것을 통과로 적지 않는다).
 */
function writeErrorPage(outDir, data) {
  const e = data.error || {}
  const rows = (list, empty) => (list && list.length
    ? '<ul>' + list.map((x) => '<li class="mono">' + escHtml(x) + '</li>').join('') + '</ul>'
    : '<p class="dim">' + empty + '</p>')
  const readList = (e.readErrors || []).map((r) => r.file + '   ' + r.code + ': ' + r.message)
  const html = '<!doctype html><html lang="ko"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>개발 현황판 — 원천을 읽지 못했습니다</title><style>' + CSS
    + '\n.errbox{border:1px solid var(--orange);border-radius:12px;padding:20px 24px;background:var(--card);max-width:960px}'
    + '\n.errbox h1{font-size:20px;margin-bottom:8px}.errbox h2{font-size:14px;margin:18px 0 6px;color:var(--t2)}'
    + '\n.errbox li{margin:2px 0 2px 18px;word-break:break-all;font-size:12px}.dim{color:var(--t3);font-size:12px}'
    + '</style></head><body><div class="wrap"><div class="errbox">'
    + '<h1>원천을 읽지 못했습니다</h1>'
    + '<p>' + escHtml(e.message || '알 수 없는 오류') + '</p>'
    + '<p class="dim">사유 코드 <code class="mono">' + escHtml(e.code || 'unknown') + '</code> · 루트 <code class="mono">'
    + escHtml(data.root || '') + '</code> · ' + escHtml(fmt(data.generatedAt)) + '</p>'
    + '<h2>확인한 경로</h2>' + rows(e.checked, '기록 없음')
    + '<h2>읽다가 실패한 파일</h2>' + rows(readList, '없음')
    + '<p class="dim">이 화면은 진척·배포 판정을 그리지 않습니다 — <b>확인 못 한 것을 통과로 적지 않습니다.</b> '
    + '위 경로를 고친 뒤 다시 생성하세요.</p>'
    + '</div></div></body></html>\n'
  const outFile = join(outDir, 'index.html')
  mkdirSync(outDir, { recursive: true })
  writeFileSync(outFile, html, 'utf8')
  return {
    file: outFile, version: data.generatedAt, stories: 0, epics: 0, drift: 0,
    verdict: 'unknown', error: e.code || 'scan-failed',
  }
}

/**
 * 프로젝트 고유 블록(플러그인)을 프로젝트 루트의 `tools/dev-status/plugins.mjs` 에서 읽는다.
 * 그 파일이 `export default [ { name, sections(data) } ]` 를 내보내면 그대로 쓴다. 파일이 없으면 빈 목록,
 * 읽다가 실패하면 그 사유를 경고 박스로 그리는 플러그인 1개를 돌려준다(화면의 나머지는 그대로).
 * sources.json 과 같은 자리 · 같은 소유(프로젝트)다 — 이 스킬에는 프로젝트 블록을 두지 않는다.
 */
export const PLUGINS_FILE = join(ROOT, 'tools', 'dev-status', 'plugins.mjs')
export async function loadProjectPlugins(file = PLUGINS_FILE) {
  if (!existsSync(file)) return []
  try {
    const m = await import(pathToFileURL(file).href + '?v=' + statSync(file).mtimeMs)
    const list = m.default ?? m.plugins ?? []
    return Array.isArray(list) ? list : [list]
  } catch (e) {
    const msg = String(e?.message ?? e)
    return [{ name: 'plugins.mjs', sections() { throw new Error('읽지 못했습니다 — ' + msg) } }]
  }
}

/**
 * 현황판 1장을 만든다.
 *
 * @param {object} [opts]
 *   outDir   출력 폴더(기본 = `_bmad-output/dev-status`). `--out` 은 스모크·미리보기용이며
 *            스토리 문서 상대 링크는 **정본 출력 폴더 기준**이라 다른 폴더에 쓰면 링크가 어긋난다.
 *   plugins  프로젝트 고유 블록. 계약 = `{ name, sections(data) => string[] }` 하나뿐이고
 *            반환한 HTML 을 스토리 표 **아래·footer 위**에 순서대로 끼운다.
 *            (프로젝트 고유의 목업 갤러리·앱 미리보기·출시 게이트 같은 블록이 이 자리에 온다.)
 *            플러그인이 던지면 그 플러그인만 경고 박스로 바뀌고 나머지 화면은 그대로다.
 */
export function build({ outDir = OUT_DIR, plugins = [] } = {}) {
  const data = scan()
  // scan() 은 던지지 않고 구조화 오류를 돌려준다(2026-09-02 교차리뷰 M4). 원천을 못 읽었으면
  // **예외 없이** 「원천을 읽지 못했습니다」 화면 한 장을 만든다 — 빈 화면도, 스택트레이스도 아니다.
  if (data.error) return writeErrorPage(outDir, data)
  for (const e of data.epics) for (const s of e.stories) delete s.body // 본문 전문은 화면에서 쓰지 않음

  // 개발선(러너 클론)에만 있는 스토리 문서는 화면 폴더의 devline/ 로 복사해 링크가 열리게 한다.
  // 클론에는 아무것도 쓰지 않는다. 복사에 실패한 항목은 readErrors 로 남겨 「복사 못 함」이 보이게 한다.
  for (const c of data.devLine?.copies ?? []) {
    try {
      const to = join(outDir, c.to)
      mkdirSync(dirname(to), { recursive: true })
      copyFileSync(c.from, to)
    } catch (err) {
      data.readErrors.push({ file: c.from, code: err?.code || 'COPY', message: '개발선 사본 복사 실패 — ' + String(err?.message || err) })
    }
  }

  const stories = data.epics.flatMap((e) => e.stories)
  const done = stories.filter((s) => s.status === 'done').length
  const pct = stories.length ? Math.round((done / stories.length) * 100) : 0
  const high = data.drift.filter((d) => d.level === 'high').length
  const counts = {}
  for (const s of stories) counts[s.status] = (counts[s.status] || 0) + 1
  const ORDER = ['done', 'review', 'in-progress', 'ready-for-dev', 'backlog', 'unregistered']
  const LABEL = { done: '완료', review: '리뷰 대기', 'in-progress': '진행 중', 'ready-for-dev': '개발 준비', backlog: '대기', unregistered: '상태 미등록' }
  const COLOR = { done: 'var(--green)', review: 'var(--lblue)', 'in-progress': 'var(--blue)', 'ready-for-dev': 'var(--t2)', backlog: 'var(--t3)', unregistered: 'var(--orange)' }

  const bar = ORDER.filter((k) => counts[k])
    .map((k) => '<i style="width:' + ((counts[k] / stories.length) * 100).toFixed(2) + '%;background:' + COLOR[k] + '"></i>')
    .join('')
  const legend = ORDER.filter((k) => counts[k])
    .map((k) => '<span><em style="background:' + COLOR[k] + '"></em>' + LABEL[k] + ' ' + counts[k] + '건</span>')
    .join('')

  const esc2 = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const B = data.board
  const STLABEL = { review: ['리뷰 대기', 'rv'], 'in-progress': ['진행 중', 'ip'], 'ready-for-dev': ['개발 준비', 'rd'], backlog: ['대기', 'bl'],
    'review-gated': ['리뷰 반복 · 사람 판단', 'wa'] }

  // 상대 링크 실존 확인 — 링크 대상이 없으면 stderr 경고 1줄(경로 조립은 scan.mjs 의 relFromOut 하나로 통일)
  for (const s of stories) {
    // 기준은 늘 정본 OUT_DIR 이다 — 상대 링크를 그 폴더 기준으로 만들었기 때문에(scan.relFromOut)
    // `--out` 으로 다른 폴더에 써도 이 검사의 잣대는 바뀌지 않는다.
    // 개발선 사본(devline/…)은 이번 출력 폴더에 복사했으므로 그 폴더 기준으로 본다.
    const base = String(s.storyFile || '').startsWith('devline/') ? outDir : OUT_DIR
    if (s.storyFile && !existsSync(resolve(base, s.storyFile))) {
      console.error('[dev-status] 경고: 링크 대상 없음 — ' + s.storyFile)
    }
  }

  // [지시문 복사] — 스킬 호출 + 파일 경로 + 항목 원문 한 덩어리. 콘솔이 실행하지는 않는다
  const instr = (parts) => parts.filter((x) => x != null).join('\n')
  const blocked = (skill) => B.batch.running && B.writesSprint.includes(skill)

  // 스킬이 비면 버튼을 아예 그리지 않는다 — "버튼이 있으면 나는 누른다"를 코드로 막는다.
  // (버튼만 비활성으로 두면 지시문 첫 줄이 스킬 없는 명령으로 새어 나간다)
  const actHTML = (skill, text) => {
    if (!skill) return '<div class="it-act"><span class="noact">실행 버튼 없음 — 사람이 정하거나 실행하는 항목입니다</span></div>'
    const stop = blocked(skill)
    return '<div class="it-act">' +
      '<span class="sk">' + esc2(skill) + '</span>' +
      '<button type="button" class="cp" data-copy="' + esc2(text) + '"' + (stop ? ' disabled' : '') + '>지시문 복사</button>' +
      (stop ? '<span class="blocked">무인 배치가 도는 중입니다 — 이 스킬은 상태 파일을 쓰므로 배치가 끝난 뒤에 실행하세요.</span>' : '') +
      '</div>'
  }

  // ① 다음 진행할 작업 — 상태값이 곧 할 일이다
  const nextHTML = B.next.length
    ? B.next.map((n) => {
      // 배지는 key 로 먼저 찾는다 — review-gated 는 status 가 그대로 review 라
      // status 로 찾으면 '리뷰 대기'로 잘못 표시된다
      const lb = STLABEL[n.key] || STLABEL[n.status] || ['', 'bl']
      const text = instr([
        n.skill + ' ' + (n.slug || n.story),
        '',
        '스토리: ' + n.story + ' ' + n.title,
        n.file ? '스토리 문서: ' + n.file : '스토리 문서: 아직 없음 — 이 스킬이 만듭니다',
        '현재 상태: ' + n.status + ' — ' + n.why,
      ])
      return '<div class="it"><div><div class="it-top">' +
        '<span class="tag ' + lb[1] + '">' + esc2(lb[0]) + '</span>' +
        '<span class="it-sid">' + esc2(n.story) + '</span>' +
        '<span class="it-sid">EPIC ' + n.epic + '</span></div>' +
        '<b class="t">' + esc2(n.title) + '</b>' +
        '<p>' + esc2(n.why) + '</p>' +
        (n.gateWhy ? '<p class="gatewhy">판정 근거 — ' + esc2(n.gateWhy) + '</p>' : '') +
        (n.file ? '<div class="src">' + esc2(n.file) + '</div>' : '') +
        '</div>' + actHTML(n.skill, text) + '</div>'
    }).join('')
    : '<div class="none3">지금 바로 진행할 스토리가 없습니다.</div>'
  // "N건 있는데 누를 것이 하나도 없다"를 섹션 머리에서 설명한다 — 이 한 줄이 없으면
  // 자동 판정이 버튼을 지웠다는 사실이 화면 어디에도 요약되지 않는다(원본 build.mjs 의 gatedN).
  const gatedN = B.next.filter((n) => n.key === 'review-gated').length

  // 묶음 실행 — 같은 상태의 스토리를 한 번에 무인 배치로 넘긴다.
  // 파일이 겹치는 스토리를 병렬로 돌리면 서로의 변경을 덮으므로, 겹치지 않는 것끼리
  // 묶어 "이 묶음은 병렬 안전 / 묶음끼리는 순차"를 지시문과 화면에 함께 적는다.
  // 커밋·푸시류 정책 플래그는 지시문에 넣지 않는다 — 각 프로젝트의 승인 규칙을 따른다.
  const bulkHTML = (B.bulk || []).map((g) => {
    const stop = blocked('auto-story-finish')
    const keys = g.list.map((n) => n.slug || n.story).join(',')
    const groupLines = g.groups.map((gr, i) => '  묶음 ' + (i + 1) + (gr.unknown ? ' (파일 목록 없음 — 단독으로)' : '') +
      ': ' + gr.stories.map((x) => x.story + ' ' + x.title).join(' · '))
    const text = instr([
      'auto-story-finish — 아래 스토리를 무인 배치로 마무리해 주세요.',
      '',
      '스토리(' + g.list.length + '건): ' + g.list.map((n) => n.story + ' ' + n.title).join(' / '),
      '',
      '파일 겹침 분석 — 같은 묶음 안은 서로 파일이 겹치지 않으니 워크트리 분리 병렬로,',
      '묶음끼리는 파일이 겹치니 묶음 순서대로 순차로 돌려 주세요.',
    ].concat(groupLines).concat([
      '',
      g.conflicts.length ? '겹침 근거(상위): ' + g.conflicts.slice(0, 4)
        .map((c) => c.a + '×' + c.b + ' ' + c.n + '건(' + c.sample.join(', ') + ')').join(' / ') : '',
      g.unknownCount ? '※ ' + g.unknownCount + '건은 아직 File List 가 없어 겹침을 판정할 수 없습니다 — 단독 순차로 두었습니다.' : '',
      '※ 판정 근거 = 각 스토리 문서의 File List. 진행 기록 문서(_bmad-output/**)는 스토리마다 붙으므로 제외했습니다.',
      '',
      'node "$HOME/.claude/skills/auto-story-finish/auto-story-pipeline.mjs" \\',
      '  --stories "' + keys + '" \\',
      '  --stages "' + g.stages + '"' + (g.force ? ' --force' : ''),
      '',
      '· 검사(qa)가 빨간불이면 그 스토리에서 멈춥니다.',
    ]))
    return '<div class="bulk"><span class="lb">묶어서 한 번에</span>' +
      '<button type="button" class="cp" data-copy="' + esc2(text) + '"' + (stop ? ' disabled' : '') + '>' +
      esc2(g.label) + ' ' + g.list.length + '건 묶음 지시문</button>' +
      '<span class="note">' + (stop
        ? '무인 배치가 도는 중입니다 — 동시 배치 2개는 로그·기록이 섞이므로 끝난 뒤에.'
        : '겹침 분석이 지시문에 함께 들어갑니다.') + '</span></div>' +
      '<div class="grp">' +
      g.groups.map((gr, i) => '<div class="grp-l"><b>묶음 ' + (i + 1) + '</b>' +
        gr.stories.map((x) => '<span class="g' + (gr.unknown ? ' u' : '') + '">' + esc2(x.story) + '</span>').join('') +
        '<span>' + esc2(gr.stories.map((x) => x.title).join(' · ')) + '</span></div>').join('') +
      '<p class="grp-why">같은 묶음 = 서로 파일이 겹치지 않아 <b>동시에 돌려도 안전</b>합니다. 묶음끼리는 겹치므로 순서대로 돕니다.' +
      (g.conflicts.length ? '<br>겹침 예: ' + g.conflicts.slice(0, 3)
        .map((c) => '<code>' + esc2(c.a + '×' + c.b) + '</code> ' + c.n + '건') .join(' · ') : '') +
      (g.unknownCount ? '<br>' + g.unknownCount + '건은 아직 파일 목록이 없어 판정 불가 — 단독으로 뒀습니다.' : '') +
      '</p></div>'
  }).join('')

  // ② 불일치
  const driftHTML = data.drift.length
    ? data.drift.map((d) => {
      const skill = 'bmad-sprint-planning'
      const text = instr([skill, '', '현황판이 잡은 불일치입니다.', d.where + ' — ' + d.msg, '',
        '원천: ' + data.sources.epics + ' · ' + data.sources.sprint])
      return '<div class="it"><div><div class="it-top">' +
        '<span class="tag ' + (d.level === 'high' ? 'wa' : 'bl') + '">' + (d.level === 'high' ? '높음' : '보통') + '</span>' +
        '<span class="it-sid">' + esc2(d.where) + '</span></div>' +
        '<b class="t">' + esc2(d.msg) + '</b>' +
        '</div>' + actHTML(skill, text) + '</div>'
    }).join('')
    : '<div class="none3">에픽 문서와 상태 파일이 일치합니다 — 확인할 불일치 없음</div>'

  // 접은 것 공시 — 판정이 끝난 과거 기록은 건수에서 빼되 **숨기지는 않는다**.
  // 숫자만 줄이고 말을 안 하면 다음 사람이 「왜 줄었지」를 다시 조사한다.
  const driftNoteHTML = (data.driftNotes || []).length
    ? '<p class="rulenote">' + data.driftNotes.map((d) => esc2(d.where + ' — ' + d.msg)).join('<br>') + '</p>'
    : ''

  const batchHTML = '<div class="batchbar' + (B.batch.running ? ' on' : '') + '"><em></em>' +
    '<b>' + (B.batch.running ? '무인 배치 가동 중' : '무인 배치 멈춤') + '</b>' +
    (B.batch.lastAt ? '<span>마지막 기록 ' + esc2(fmt(B.batch.lastAt)) + '</span>' : '') +
    '<span>' + (B.batch.running
      ? '상태 파일을 쓰는 스킬(스프린트 계획·범위 변경·스토리 생성·배치)은 배치가 끝난 뒤에 — 같이 쓰면 나중 것이 앞을 덮습니다.'
      : '상태 파일을 쓰는 스킬을 실행해도 됩니다.') + '</span>' +
    (B.batch.line ? '<span class="q">' + esc2(B.batch.line.slice(0, 110)) + '</span>' : '') + '</div>'

  const dqHTML = batchHTML +
    '<section class="sec3"><div class="s3-head"><h2>① 다음 진행할 작업</h2>' +
    '<span class="n">' + B.next.length + '건</span>' +
    '<span class="sub">상태값이 곧 할 일입니다 — 리뷰 대기 → 진행 중 → 개발 준비 → 대기 순' +
    (gatedN ? ' · 리뷰 반복 ' + gatedN + '건은 버튼 없이 표시됩니다' : '') + '</span></div>' + bulkHTML + nextHTML + '</section>' +
    '<section class="sec3"><div class="s3-head"><h2>② 불일치</h2>' +
    '<span class="n' + (data.drift.length ? ' warn' : '') + '">' + data.drift.length + '건</span>' +
    '<span class="sub">에픽 문서와 상태 파일이 서로 어긋난 지점</span></div>' + driftNoteHTML + driftHTML + '</section>'

  // 상단 배너 — 엔진 경로 불일치 + 매치 0건 경고(조용한 실패 방어)
  const bannerHTML =
    (data.engineMismatch ? '<div class="warnbar">무인 배치 엔진과 산출물 경로가 다릅니다 — 단계 배지와 배치 중 쓰기 차단이 동작하지 않습니다.</div>' : '') +
    (data.warnings.length ? '<div class="warnbar">' + data.warnings.map(esc2).join('<br>') + '</div>' : '')

  // ── 새 하네스 블록 ①②④⑤⑥⑦ ────────────────────────────────────────────
  // 하나가 던져도 화면 전체가 죽지 않게 블록마다 감싼다(원천이 손상돼도 나머지는 보여야 한다).
  const BA = data.batch
  const safe = (label, fn) => {
    try { return fn() } catch (e) {
      return '<div class="warnbar">' + esc2(label) + ' 블록을 그리지 못했습니다 — ' + esc2(e?.message ?? e) + '</div>'
    }
  }
  /** HTML 이 아닌 값(판정 목록 등)을 만드는 자리 — 던지면 빈 값이고 화면은 산다. */
  const safeVal = (label, fn, fallback) => {
    try { return fn() } catch { return fallback }
  }
  // 신선도 검토 — 다른 어떤 블록보다 먼저다. 아래 숫자들이 언제 것인지 여기서 밝힌다.
  const frChecks = safeVal('신선도 검토', () => freshnessChecks(data), [])
  const frVerdict = freshnessVerdict(frChecks)
  const freshHTML = safe('신선도 검토', () => renderFreshness(frChecks, frVerdict))
  const blockers = (BA.readiness.value?.blockers ?? []).length
  const heroHTML = safe('배포 판정', () => renderHero({
    verdict: BA.verdict, heartbeat: BA.heartbeat, lastNight: BA.lastNight,
    inbox: BA.inbox.value, queue: BA.queue.value, blockers,
  }))
  const inboxHTML = safe('결정 인박스', () => renderInbox(BA.inbox))
  const nightHTML = safe('지난밤 배치', () => renderNight({
    manifests: BA.lastNight.length ? BA.lastNight : BA.manifests.slice(0, 3),
    verifications: BA.verifications, metrics: BA.metrics, evidence: BA.evidence,
  }))
  const queueHTML = safe('오늘 예정 큐', () => renderQueue(BA.queue, { assign: new Map(BA.assignByStory) }))
  const metricsHTML = safe('계측', () => renderMetrics(BA.metricsTable, {
    historyMissing: BA.history.missing, badLines: BA.history.bad,
  }))
  const diagHTML = safe('자율 마무리 진단', () => renderDiagnosis({
    diagnosis: BA.diagnosis, backlog: BA.backlog, readiness: BA.readiness, report: BA.report,
  }))
  // ⑧ 3열 재료 — JS 쪽에서 쓰도록 data 에 얹는다(값이 하나도 없으면 on=false → 열 없음)
  const ex = storyExtras({ verifications: BA.verifications, assignByStory: new Map(BA.assignByStory) })
  BA.storyExtras = { on: ex.hasAny, map: ex.map }

  // 플러그인 — 계약은 `{ name, sections(data) => string[] }` 하나다.
  const pluginHTML = (plugins || []).map((p) => {
    try { return (p.sections(data) || []).join('') } catch (e) {
      return '<div class="warnbar">플러그인 「' + esc2(p?.name ?? '이름 없음') + '」이 던졌습니다 — ' + esc2(e?.message ?? e) + '</div>'
    }
  }).join('')

  // 「상태 파일 날짜」는 파일이 스스로 적은 주석이 아니라 **실제 근거**(커밋 시각 · 없으면 파일 시각)다 —
  // 주석은 손으로 적는 기록이라 낡는다(원 프로젝트 2026-09-21 실측: 주석 09-18 · 실제 커밋 09-21).
  const sp = data.freshness?.sprint ?? {}
  const sprintStamp = (sp.gitAt || sp.mtime)
    ? frStamp(sp.gitAt || sp.mtime) + (data.sprintUpdated ? ' (파일 주석은 ' + data.sprintUpdated + ')' : '')
    : (data.sprintUpdated || '?')

  // 마이그레이션 — 폴더가 있는 프로젝트에서만 섹션·티커 칸을 그린다(없으면 F6 이 「해당 없음」).
  const mig = data.migration
  const migHTML = safe('DB 마이그레이션', () => renderMigration(mig))
  const migShown = !!(mig && mig.applicable && mig.success && mig.fresh === 'fresh' && !mig.wrongProject && !mig.projectUnverified)
  const migTick = mig && mig.applicable
    ? '<span class="dot"></span><span class="tk' + (!migShown || mig.success.localOnly || mig.success.remoteOnly ? ' warn' : '') +
      '">미적용 <b class="mono">' + (migShown ? mig.success.localOnly : '—') + '</b></span>'
    : ''

  const json = JSON.stringify(data).replace(/</g, '\\u003c')

  const html = '<!doctype html>\n<html lang="ko"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>개발 현황판</title><style>' + CSS + BATCH_CSS + '</style></head><body><div class="wrap">' +
    '<header class="head"><div class="brand"><b>개발 현황판</b>' +
    '<span class="mono">' + esc2(data.root) + '</span></div>' +
    '<div class="stamp"><div id="live" class="live off"><i></i><span> 확인 중</span></div>' +
    fmt(data.generatedAt) + ' 기준 · 상태 파일 ' + esc2(sprintStamp) + '</div></header>' +

    bannerHTML +

    freshHTML +
    safe('개발선 덮어 읽기', () => renderDevLine(data.devLine)) +

    '<div class="ticker">' +
    '<span class="tk">에픽 <b class="mono">' + data.epics.length + '</b>개</span><span class="dot"></span>' +
    '<span class="tk">스토리 <b class="mono">' + stories.length + '</b></span><span class="dot"></span>' +
    '<span class="tk' + (high ? ' warn' : '') + '">불일치 <b class="mono">' + data.drift.length + '</b></span><span class="dot"></span>' +
    '<span class="tk">다음 작업 <b class="mono">' + B.next.length + '</b>건</span><span class="dot"></span>' +
    renderVerdictTick(BA.verdict) +
    migTick +
    '</div>' +

    '<div id="runner">' + safe('무인 러너', () => renderRunner(data.runner)) + '</div>' +

    heroHTML +
    inboxHTML +

    dqHTML +
    migHTML +

    '<section class="board"><div><div class="pct mono">' + pct + '<small>%</small></div>' +
    '<div class="pct-label">전체 진행률 · 완료 ' + done + ' / ' + stories.length + '건</div></div>' +
    '<div><div class="bar">' + bar + '</div><div class="legend">' + legend + '</div></div></section>' +

    nightHTML +
    queueHTML +
    metricsHTML +
    diagHTML +

    '<div class="filters"><div id="chips" style="display:flex;gap:8px;flex-wrap:wrap"></div>' +
    '<input id="q" class="search" type="search" placeholder="스토리 제목·번호·목표로 검색" aria-label="스토리 검색"></div>' +
    '<p class="hint">단계 배지 <span style="display:inline-block;width:12px;height:12px;border-radius:3px;background:var(--green);vertical-align:-2px"></span> = 통과 · 왼쪽부터 기획서 작성 → 개발 → 검사(qa) → 적대 리뷰 &nbsp;·&nbsp; <span id="shown"></span></p>' +
    '<div id="epics"></div>' +

    pluginHTML +

    '<footer class="foot">원천 — <code>' + esc2(data.sources.epics) + '</code>(스토리 목록) · ' +
    '<code>' + esc2(data.sources.sprint) + '</code>(상태) · ' +
    '<code>' + esc2(data.sources.state) + '</code>(단계) · ' +
    '<code>auto-pipeline-logs/batch-&lt;id&gt;-manifest.json</code>(지난밤 배치) · ' +
    '<code>auto-pipeline-logs/&lt;story&gt;-verification.json</code>(워커·게이트) · ' +
    '<code>auto-pipeline-logs/metrics-&lt;id&gt;.json</code> · ' +
    '<code>' + esc2(BA.stateDir) + '</code>(상태 폴더 — ' + esc2(BA.stateDirWhy) + ': metrics-history.jsonl · assign-history.json · auto-queue-*.json · archive/*-evidence/ · slots.log) · ' +
    '<code>' + esc2(data.batch.inboxPath) + '</code>(결정)<br>' +
    '지난밤 배치 재료는 ' + (BA.cloneLogDir
      ? '<b>두 자리</b>에서 읽어 합쳤습니다 — 이 폴더의 <code>auto-pipeline-logs</code> 와 러너 클론 <code>' +
        esc2(BA.cloneLogDir) + '</code>(경로 출처 ' + esc2(BA.cloneWhy) + ' · 읽기만 합니다). 같은 배치가 두 자리에 있으면 새것을 씁니다.'
      : '이 폴더의 <code>auto-pipeline-logs</code> 에서만 읽었습니다' +
        (data.devLine?.configured ? ' — 적어 둔 러너 클론을 찾지 못했습니다(' + esc2(BA.cloneWhy || '') + ').' : ' — 러너 클론 설정이 없습니다.')) + '<br>' +
    '이 화면은 열거나 새로고침(F5)할 때 위 파일에서 다시 만들어집니다. 직접 고치지 마세요 — 다음 갱신 때 덮어써집니다. ' +
    '판정 재료가 없는 항목은 「없음 / 판정 불가」로 적습니다 — <b>확인 못 한 것을 통과로 적지 않습니다.</b></footer>' +

    '</div><script>window.__DATA__=' + json + '</script><script>' + JS + '</script></body></html>\n'

  const outFile = join(outDir, 'index.html')
  mkdirSync(outDir, { recursive: true })
  writeFileSync(outFile, html, 'utf8')
  return {
    file: outFile, version: data.generatedAt, stories: stories.length,
    epics: data.epics.length, drift: data.drift.length, verdict: BA.verdict.level,
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  // `--out <폴더>` = 스모크·미리보기용 출력 위치(정본 폴더를 건드리지 않고 한 장 만들 때).
  const argv = process.argv.slice(2)
  const i = argv.findIndex((a) => a === '--out' || a.startsWith('--out='))
  const outArg = i < 0 ? null : (argv[i].startsWith('--out=') ? argv[i].slice('--out='.length) : argv[i + 1])
  const plugins = await loadProjectPlugins()
  const r = build(outArg ? { outDir: resolve(outArg), plugins } : { plugins })
  if (r.error) {
    // 화면 한 장은 이미 만들었다 — CLI 는 실패를 exit 2 로 알린다(라이브러리 경로는 그대로 진행).
    console.error('원천을 읽지 못했습니다(' + r.error + ') — 사유를 적은 화면을 만들었습니다\n' + r.file)
    process.exit(2)
  }
  console.log('생성 완료 — 에픽 ' + r.epics + ' · 스토리 ' + r.stories + ' · 불일치 ' + r.drift +
    ' · 배포 판정 ' + r.verdict + '\n' + r.file)
}
