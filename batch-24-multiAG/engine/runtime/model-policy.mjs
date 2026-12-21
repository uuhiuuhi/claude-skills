// Shared by the planner and workers. Model IDs are explicit; CLI defaults are never a policy.
export const MODEL_CATALOG = Object.freeze({
  fable: { provider: 'claude', tier: 3 },
  opus: { provider: 'claude', tier: 2 },
  sonnet: { provider: 'claude', tier: 1 },
  'codex:gpt-6-astra': { provider: 'codex', tier: 3, effort: 'high' },
  'codex:gpt-5.6-sol': { provider: 'codex', tier: 2, effort: 'high' },
  'codex:gpt-5.6-terra': { provider: 'codex', tier: 1, effort: 'medium' },
});
export const providerOf = (model) => MODEL_CATALOG[model]?.provider ?? (/^codex(:|$)/.test(model) ? 'codex' : 'claude');
export const canonicalModel = (model) => model === 'codex' ? 'codex:gpt-6-astra' : String(model ?? '').replace(/^claude:/, '');

/** Codex 구현(dev) 허용 정책 — 👤 2026-09-26 「astra·sol 을 더 써서 opus 사용량을 줄여줘」 → (나) · 같은 날 20:5x 「opus 를 astra 로 대체 · astra 하던 일을 opus 가」.
 *  설정 `modelPolicy.codexDev = { enabled, maxRisk, models, review }` 가 켜져 있을 때만 dev 후보에 Codex 모델이 들어가고
 *  위험도 상한(maxRisk)까지 허용한다. **maxRisk -1 = 새 Codex 구현 0건**(위험도 0 도 안 준다) — enabled 는 켜 둔 채 이미 Codex 가 구현한
 *  스토리의 교차 검토(codexPairCross · review)만 살려 두는 「끄기」다. enabled=false 는 그 교차 검토까지 끊으므로 진행 중인 Codex 구현분이 없을 때만 쓴다. 꺼져 있으면(기본) 종전 경계 그대로 — 고위험(risk ≥ 4) 구현은 Claude 만.
 *  models = dev 를 맡을 Codex 모델 목록(기본 sol) · review = Codex 구현 뒤 리뷰를 맡을 **Claude** 모델(예: opus · 비우면 codex 의 다른 모델이 리뷰).
 *  review 를 적으면 Codex 구현 스토리에 한해 리뷰 품질 하한이 그 모델의 tier 까지 내려간다(👤 20:5x 결정 — opus 리뷰) · Claude 리뷰는 stream-json 열람 증거로 T6 를 채운다. */
export const CODEX_DEV_DEFAULT = Object.freeze({ enabled: false, maxRisk: 3, models: Object.freeze(['codex:gpt-5.6-sol']), review: '' });
export function codexDevPolicy(policy = null) {
  const p = policy && typeof policy === 'object' ? policy : {};
  const models = (Array.isArray(p.models) ? p.models : CODEX_DEV_DEFAULT.models).map(canonicalModel)
    .filter((m) => MODEL_CATALOG[m]?.provider === 'codex');
  const maxRisk = Number.isFinite(Number(p.maxRisk)) ? Math.max(-1, Math.min(10, Number(p.maxRisk))) : CODEX_DEV_DEFAULT.maxRisk;
  const review = canonicalModel(p.review ?? '');
  return { enabled: p.enabled === true && models.length > 0, maxRisk, models: models.length ? models : [...CODEX_DEV_DEFAULT.models],
    review: MODEL_CATALOG[review]?.provider === 'claude' ? review : '' };
}
/** 이 위험도의 구현을 Codex 에 줄 수 있는가(정책이 켜져 있고 상한 안). */
export const codexDevAllowed = (risk, policy = null) => { const p = codexDevPolicy(policy); return p.enabled && Number(risk ?? 0) <= p.maxRisk; };
/** codex 끼리의 교차 — 제공자가 같아도 **모델**이 다르면(sol ≠ astra) 다른 눈으로 인정한다. */
/** codex 계열(sol·astra·terra) — 실행 때 같은 계열은 판 장부의 같은 최신 id 로 돌므로(2026-12-21) 이름이 아니라 계열로 비교한다. */
export const codexFamily = (m) => { const c = canonicalModel(m); const f = /^codex:gpt-\d+(?:\.\d+)*-(sol|astra|terra)$/.exec(c)?.[1]; return f ?? c; };
export const codexPairCross = (a, b) => providerOf(canonicalModel(a)) === 'codex' && providerOf(canonicalModel(b)) === 'codex' && codexFamily(a) !== codexFamily(b);

/** Claude 끼리의 교차 — 👤 2026-11-18 「코덱스 주간 한도 소진 · 코덱스 사용은 중단하고 fable 로 대체」.
 *  설정 `modelPolicy.claudeCross = { enabled, review, dev }` 가 켜져 있을 때만, **구현 모델이 dev 목록의 Claude 모델이고
 *  검토 모델이 review 에 적힌 Claude 모델**인 짝을 「만든 쪽과 다른 쪽」으로 인정한다(좁은 예외 · 기본 꺼짐 = 종전 그대로).
 *  review = 검토 전담 Claude 모델(예 fable) · dev = 그 검토를 받을 수 있는 구현 모델 목록(예 opus·sonnet).
 *  dev 목록에는 **review 보다 등급(tier)이 낮은** Claude 모델만 남긴다 — 같은 모델·같거나 높은 등급은 걸러진다(자기 검토·하향 검토 금지).
 *  켜져 있는 동안 Claude 구현은 dev 목록 안에서만 고른다(review 모델이 구현하면 그 스토리를 검토할 눈이 없어진다).
 *  열람 증거 요건은 그대로다 — Claude 검토는 stream-json Read 추적으로 스토리·diff·변경 파일 열람을 증명해야 한다. */
export const CLAUDE_CROSS_DEFAULT = Object.freeze({ enabled: false, review: '', dev: Object.freeze([]) });
export function claudeCrossPolicy(policy = null) {
  const p = policy && typeof policy === 'object' ? policy : {};
  const wanted = canonicalModel(p.review ?? '');
  const review = MODEL_CATALOG[wanted]?.provider === 'claude' ? wanted : '';
  const dev = review ? [...new Set((Array.isArray(p.dev) ? p.dev : []).map(canonicalModel))]
    .filter((m) => MODEL_CATALOG[m]?.provider === 'claude' && MODEL_CATALOG[m].tier < MODEL_CATALOG[review].tier) : [];
  return { enabled: p.enabled === true && Boolean(review) && dev.length > 0, review, dev };
}
/** 이 (구현, 검토) 짝이 claudeCross 예외에 드는가 — 모델 기록이 한쪽이라도 비면 거짓. */
export const claudePairCross = (policy, devModel, reviewModel) => {
  const p = claudeCrossPolicy(policy), d = canonicalModel(devModel), r = canonicalModel(reviewModel);
  return p.enabled && Boolean(d) && Boolean(r) && d !== r && r === p.review && p.dev.includes(d);
};

/** 👤 2026-11-29 「어려운 스토리에서는 노력을 높음으로」 — 위험도(storyRisk · 5범주 경로 판정)가 문턱 이상인 스토리의
 *  Claude **구현**(dev·repair) 호출에만 `--effort high` 를 붙인다(사용량 절감 10-17 · 검토·계획은 기본값 유지).
 *  설정 `modelPolicy.claudeEffortByRisk = { enabled, minRisk }` — 기본 켬 · 문턱 7. `false` 또는 `{ enabled: false }` 면 끈다. */
export const CLAUDE_EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
/*  👤 2026-12-10 「절감안 모두 적용」 — 본문 낱말(권한·auth·배포·RLS·보안)만으로 10점이 된 스토리까지 high 로 돌아
 *  건당 사용량이 두 배를 넘었다(12월 BarosBid 80건 중 75건 · BarosOne 15건 중 13건). 이제 high 는 근거가 있을 때만:
 *  ① 위험 ≥ 문턱 **이면서** 경로 근거(pathEvidence — storyRisk 민감 경로 flags 또는 File List 가 autonomy.noDeferPaths 에 걸림)
 *  ② 스토리가 `[5범주]` 표식을 지님(fiveCategory). 낱말로 오른 점수는 모델 배정에는 종전대로 쓰고 노력만 기본값. */
export const EFFORT_PATH_FLAGS = Object.freeze(['migration', 'auth-path', 'env-file', 'edge-function']);
export function claudeEffortFor({ role, risk, policy, pathEvidence = false, fiveCategory = false } = {}) {
  if (policy === false) return '';
  const p = policy && typeof policy === 'object' ? policy : {};
  if (p.enabled === false) return '';
  if (role !== 'dev' && role !== 'repair') return '';
  if (fiveCategory === true) return 'high';
  const n = Number(p.minRisk);
  const minRisk = Number.isFinite(n) ? n : 7;
  return pathEvidence === true && Number(risk ?? 0) >= minRisk ? 'high' : '';
}
/** 노력 근거 — storyRisk flags · File List · 스토리 본문 · 프로젝트 noDeferPaths(정규식 문자열)로 { pathEvidence, fiveCategory } 를 낸다. */
export function effortEvidence({ flags = [], files = [], text = '', noDeferPaths = [] } = {}) {
  const res = [];
  for (const s of Array.isArray(noDeferPaths) ? noDeferPaths : []) { try { res.push(new RegExp(String(s), 'i')); } catch { /* 잘못된 정규식은 무시 */ } }
  const paths = (Array.isArray(files) ? files : []).map((f) => String(f ?? '').trim().replace(/\\/g, '/')).filter(Boolean);
  const pathEvidence = (Array.isArray(flags) ? flags : []).some((f) => EFFORT_PATH_FLAGS.includes(f))
    || paths.some((f) => res.some((re) => re.test(f)));
  return { pathEvidence, fiveCategory: String(text ?? '').includes('[5범주]') };
}

/** 👤 2026-10-21 reviewMinTier 「검토 하한 규칙을 바꿔서 위험도 높은 스토리 검토도 sol로 해줘」(코덱스 사용량 60% 초과).
 *  설정 `modelPolicy.reviewMinTier`(1~3)가 위험도 4 이상 **검토**의 품질 하한이다 — 없으면 3(astra 만 · 종전과 동일).
 *  2 이면 후보 = sol → astra(선호 모델이 먼저 · 막히면 astra). 위험도 4 미만·교차검증·5범주 판정은 불변.
 *  되돌리기 = auto.config.json 에서 `modelPolicy.reviewMinTier` 키 삭제. */
export const reviewMinTierOf = (value) => { const n = Number(value); return Number.isInteger(n) && n >= 1 && n <= 3 ? n : 3; };

export function modelCandidates({ role = 'dev', risk = 0, difficulty = 5, preferProvider = 'claude', limitRelief = false, codexDev = null, avoid = '', reviewMinTier = 3, claudeCross = null } = {}) {
  if (['orchestrate', 'create', 'replan', 'mockup'].includes(role)) return ['fable', 'opus', 'codex:gpt-6-astra', 'codex:gpt-5.6-sol'];
  const low = risk < 4 && difficulty <= 3;
  const claude = risk >= 4 ? ['fable', 'opus'] : low ? ['sonnet', 'opus', 'fable'] : ['opus', 'fable'];
  const highReview = ['codex:gpt-5.6-terra', 'codex:gpt-5.6-sol', 'codex:gpt-6-astra'].slice(reviewMinTierOf(reviewMinTier) - 1);
  const codex = risk >= 4 && role === 'review' ? highReview : low ? ['codex:gpt-5.6-terra', 'codex:gpt-5.6-sol', 'codex:gpt-6-astra'] : ['codex:gpt-5.6-sol', 'codex:gpt-6-astra'];
  // The verifiable pairing is Claude implementation + Codex review (Claude review carries read evidence only
  // through the stream-json trace — providers/claude.mjs parseClaudeTrace — which the review stage enables).
  // 👤 2026-09-07 「1 추천대로」: 사용량 한도(exit 5) 때 **회수 dev 만** sonnet 까지 강등을 허용한다(limitRelief).
  // 👤 2026-09-26 (나): modelPolicy.codexDev 가 켜져 있으면 dev 후보에 Codex 구현 모델이 든다 — 리뷰는 codexDev.review(Claude · 예 opus) 또는 codex 의 다른 모델.
  const cd = codexDevPolicy(codexDev);
  const cc = claudeCrossPolicy(claudeCross); // 👤 2026-11-18 claudeCross — 꺼져 있으면 아래 두 갈래 모두 종전 그대로
  if (role === 'dev') {
    const relief = limitRelief && !claude.includes('sonnet') ? [...claude, 'sonnet'] : claude;
    const base = cc.enabled ? relief.filter((m) => cc.dev.includes(m)) : relief;
    if (!codexDevAllowed(risk, codexDev)) return base;
    return preferProvider === 'codex' ? [...cd.models, ...base] : [...base, ...cd.models];
  }
  if (role === 'review') {
    if (cd.enabled && cd.review && providerOf(canonicalModel(avoid)) === 'codex') return [cd.review, ...codex];
    if (claudePairCross(claudeCross, avoid, cc.review)) return [cc.review, ...codex];
    return codex;
  }
  return preferProvider === 'codex' ? [...codex, ...claude] : [...claude, ...codex];
}

/** 👤 2026-10-11 「추천안 2」: 회수(recovery) dev 의 품질 하한을 설정으로 sonnet(tier 1)까지 내린다 — 신규 dev·review 는 그대로.
 *  `modelPolicy.recoveryDevFloor: 1` 일 때만 참. 한도(limitRelief) 와 같은 길(후보에 sonnet 추가 · 하한 1)을 쓴다. */
export function policyRelief({ stage = '', batchKind = '', policy = null } = {}) {
  return stage === 'dev' && batchKind === 'recovery' && Number(policy?.recoveryDevFloor) === 1;
}

export function selectModel({ role = 'dev', risk = 0, difficulty = 5, preferred = '', avoid = '', providers = {}, blocked = () => false, preferProvider = 'claude', crossProvider = true, exclude = [], candidates = null, limitRelief = false, codexDev = null, reviewMinTier = 3, claudeCross = null } = {}) {
  const initial = canonicalModel(preferred);
  const previous = canonicalModel(avoid);
  const cd = codexDevPolicy(codexDev);
  const cc = claudeCrossPolicy(claudeCross);
  const pool = [...new Set([initial, ...(candidates ?? modelCandidates({ role, risk, difficulty, preferProvider, limitRelief, codexDev, avoid, reviewMinTier, claudeCross }))].filter(Boolean))];
  // limitRelief 는 dev 에서만 하한을 1(sonnet)로 내린다 — review 하한(3/2)은 한도 사유로 내려가지 않는다(설정 reviewMinTier 만 예외 · 👤 2026-10-21).
  // 예외(👤 2026-09-26 20:5x 「astra 하던 일을 opus 가」): Codex 구현 스토리의 리뷰를 codexDev.review(Claude) 가 맡을 때만 그 모델의 tier 까지.
  const minimumTier = limitRelief && role === 'dev' ? 1 : risk >= 4 && role === 'review' ? reviewMinTierOf(reviewMinTier) : ['orchestrate', 'create', 'replan', 'mockup'].includes(role) || difficulty > 3 || risk >= 4 ? 2 : 1;
  const claudeReviewAfterCodex = role === 'review' && cd.enabled && Boolean(cd.review) && previous && providerOf(previous) === 'codex';
  const floorFor = (model) => claudeReviewAfterCodex && model === cd.review ? Math.min(minimumTier, MODEL_CATALOG[model].tier) : minimumTier;
  for (const model of pool) {
    const meta = MODEL_CATALOG[model];
    if (!meta || meta.tier < floorFor(model) || exclude.includes(model) || blocked(model)) continue;
    const provider = providers[meta.provider];
    if (provider?.enabled === false || provider?.available === false || provider?.max === 0) continue;
    if (meta.provider === 'codex' && !provider?.enabled) continue;
    if (Array.isArray(provider?.roles) && !provider.roles.includes(role)) continue;
    // Keep the existing project boundary: high-risk implementation stays on Claude —
    // unless modelPolicy.codexDev opens Codex implementation up to its maxRisk (and only for its listed models).
    if (role === 'dev' && meta.provider === 'codex' && !(cd.enabled ? (risk <= cd.maxRisk && cd.models.includes(model)) : risk < 4)) continue;
    // 👤 2026-11-18 claudeCross: while on, Claude implementation stays inside its dev list (the review model never implements —
    // otherwise no eye is left to review that story). Preferred/explicit models outside the list are skipped, not honoured.
    if (role === 'dev' && cc.enabled && meta.provider === 'claude' && !cc.dev.includes(model)) continue;
    // Review must be a different eye: a different provider, or — when Codex implements (codexDev) — a different Codex model,
    // or — when modelPolicy.claudeCross is on — its review model over a Claude model from its dev list (never the same model).
    if (role === 'review' && previous && (model === previous || (meta.provider === 'codex' && providerOf(previous) === 'codex' && codexFamily(model) === codexFamily(previous)) || (crossProvider && meta.provider === providerOf(previous) && !(cd.enabled && codexPairCross(model, previous)) && !claudePairCross(claudeCross, previous, model)))) continue;
    return { model, ...meta, reason: model === initial ? 'requested-and-eligible' : 'policy-selection' };
  }
  return null; // Never silently lower the required quality or invent an available model.
}

// ---- 계정 한도 종료(CLI 가 직접 찍는 한도 줄) — 인증·기타보다 **먼저** 본다 (2026-12-14 · BarosOne 러너 실사고 2건) ----
// ① 12-11 11:0x 「You've hit your 5-hour limit · resets 12:50pm (Asia/Seoul)」 — 리뷰 워커 기록(stream-json 80만 자) 속
//    낱말(authentication·401…)이 먼저 걸려 kind=auth. ② 12-13 09:38 같은 줄이 「hit your」 어순이라 한도 패턴에 안 걸려
//    exit 1(other) → 스토리 STOP·🆘 4건. 처방: CLI 한도 줄(또는 rate_limit_error)이 **기록 끝부분**에 있으면 한도로 본다.
//    끝부분만 보는 이유: 작업 기록 본문에 한도 이야기가 섞여도 오판하지 않게(한도 줄은 CLI 가 마지막에 찍는다).
//    「monthly spend limit」 줄은 종전대로 spend(계정 지갑) — 계정 풀(account-pool)의 5시간·주간 창과 같은 「한도」 갈래다.
export const PLAN_LIMIT_RE = /(?:hit|reached) your [^\n"·]{0,40}?limit|"api_error_type"\s*:\s*"rate_limit_error"|usage limit reached/i;
const PLAN_LIMIT_TAIL = 6000;
export function planLimitKind(text = '') {
  const m = String(text).slice(-PLAN_LIMIT_TAIL).match(PLAN_LIMIT_RE);
  if (!m) return null;
  return /spend(ing)?.?limit/i.test(m[0]) ? 'spend' : 'limit';
}
/** 한도 줄의 풀림 시각 「resets 10:20am (Asia/Seoul)」·「resets Dec 15, 3pm」 → epoch ms(없거나 못 읽으면 null).
 *  시간대는 Asia/Seoul(표기 없음 포함)·UTC 만 읽는다 — 그 밖은 null(기본 대기로). 1분 여유를 더한다. */
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export function limitResetAt(text = '', now = Date.now()) {
  const m = String(text).slice(-PLAN_LIMIT_TAIL).match(/resets\s+(?:([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?:\s*\(([^)]+)\))?/i);
  if (!m) return null;
  const tz = (m[6] || 'Asia/Seoul').trim();
  const offset = /^(Asia\/Seoul|KST)$/i.test(tz) ? 9 : /^(UTC|GMT|Etc\/UTC)$/i.test(tz) ? 0 : null;
  if (offset === null) return null;
  const hour = Number(m[3]) % 12 + (m[5].toLowerCase() === 'pm' ? 12 : 0);
  const minute = Number(m[4] || 0);
  if (Number(m[3]) > 12 || minute > 59) return null;
  const local = new Date(now + offset * 3600_000); // 그 시간대의 벽시계를 UTC 필드로
  const month = m[1] ? MONTHS.indexOf(m[1].toLowerCase()) : local.getUTCMonth();
  if (month < 0) return null;
  const day = m[2] ? Number(m[2]) : local.getUTCDate();
  const at = (y) => Date.UTC(y, month, day, hour, minute) - offset * 3600_000;
  let t = at(local.getUTCFullYear());
  if (m[1]) { if (t < now - 3600_000) t = at(local.getUTCFullYear() + 1); }
  else if (t <= now) t += 24 * 3600_000;
  if (t - now > 8 * 24 * 3600_000) return null; // 주간 창보다 먼 값은 읽기 오류로 본다
  return t + 60_000;
}

export function failureKind(text = '') {
  const value = String(text);
  const plan = planLimitKind(value);
  if (plan) return plan;
  // 2026-12-07 실사고: 로그인 기한 만료 문구 「Failed to authenticate: this login reached its time limit …」가
  // 'authentication' 에 안 걸려 other → 스토리마다 STOP·🆘. 'authenticate' 와 만료 안내 문구를 인증으로 본다(한도 판정보다 먼저).
  if (/401|unauthori[sz]ed|authenticat(e|ion)|token.{0,12}expired|not logged in|login reached its time limit|sign-?in may have ended|claude auth login|claude setup-token/i.test(value)) return 'auth';
  if (/spend(ing)?.?limit/i.test(value)) return 'spend';
  if (/usage.?limit|rate.?limit|\b429\b|quota exceeded|limit (reached|exceeded|will reset)|reached your [^.\n]{0,40}limit|switch to another model|too many requests/i.test(value)) return 'limit';
  if (/model.{0,60}(not found|not available|unsupported)|unsupported.{0,30}model/i.test(value)) return 'unavailable';
  if (/\b(404|500|502|503|504|529)\b|overload|ETIMEDOUT|ECONNRESET|ENOTFOUND|fetch failed|timed? ?out/i.test(value)) return 'transient';
  return 'other';
}

/** 사용량 한도(limit) 때의 강등 정책 — 👤 2026-09-07 「1 추천대로」: 마감 재검수(review)는 강등 금지, 회수 dev 만 허용.
 *  설정 `modelPolicy.limitDowngrade = { review: false, dev: { recovery: true, new: false } }` 가 기본이다.
 *  반환: 'block' = 한도면 다른 모델을 고르지 않고 리셋 대기(exit 5) · 'relax' = 품질 하한을 sonnet 까지 내려 계속 ·
 *  'floor' = 종전대로 역할 하한 안에서만 다음 모델(fable→opus). create/replan/mockup 은 정책 대상이 아니다(floor). */
export const LIMIT_DOWNGRADE_DEFAULT = Object.freeze({ review: false, dev: Object.freeze({ recovery: true, new: false }) });
export function limitDowngradeMode({ stage, batchKind = 'new', policy = null } = {}) {
  const p = { ...LIMIT_DOWNGRADE_DEFAULT, ...(policy && typeof policy === 'object' ? policy : {}) };
  if (stage === 'review') return p.review === true ? 'floor' : 'block';
  if (stage === 'dev') {
    const dev = p.dev && typeof p.dev === 'object' ? { ...LIMIT_DOWNGRADE_DEFAULT.dev, ...p.dev } : LIMIT_DOWNGRADE_DEFAULT.dev;
    const kind = batchKind === 'closeout' ? 'new' : batchKind; // 마감 재검수 배치의 dev(리뷰 상한 뒤 replan→dev)는 신규와 같은 잣대
    return dev[kind] === true ? 'relax' : 'floor';
  }
  return 'floor';
}
