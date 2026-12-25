#!/usr/bin/env node
// auto-story-pipeline.v2.mjs — 헤드리스 BMad 배치 파이프라인 v2 (create → dev → qa게이트 → review)
// 스킬 `auto-story-finish`이 구동하는 결정적 엔진. 단계별 모델은 선택사항 —
// `--*-model` 미지정 시 `--model` 플래그 자체를 생략해 현재 CLI의 기본 모델을 쓴다
// (특정 모델명이 없는 환경(claude·codex 등 어디서든)에서도 모델을 찾아 헤매지 않음).
//
// 전역 정본 (2026-08-08 v3): ~/.claude/skills/auto-story-finish/ 에 스킬과 함께 설치되는
// 프로젝트 중립 엔진. (과거 v1→v2 스왑 절차는 완료되어 폐기.)
//
// v1 → v2 변경 (2026-07-13, A/B 재검토 심사 근거):
//   (U1) state.json 이어하기 — 완료 단계 기록, 재실행 시 자동 skip. --force = dev/review 재실행
//        (재실행되는 단계의 하위 기록 자동 무효화). create는 스토리 파일 존재 시 항상 skip(--force 무시).
//   (U2) 사후조건 검사 — create 후 스토리 파일 존재, dev/review 후 스토리 산출물 갱신(mtime).
//        exit=0 이어도 산출물 무변경이면 no-op 차단(exit 4). exit≠0 이어도 사후조건 통과면
//        "작업 완료 후 비정상 종료"로 경고 후 계속(stream-idle 거짓 실패 방어 — Epic 13 실사례).
//   (U3) 인증 오류 감지 — exit≠0 + 사후조건 실패 + 401/unauthorized 패턴이면 AUTH STOP(exit 3)
//        + "claude 재로그인 후 같은 명령 재실행(=이어하기)" 안내 (2026-07-08 토큰만료 사고 대응).
//   (U4) run-summary.log 누적 append — v1은 배치마다 덮어써 이전 기록이 소실됐음(L105 writeFileSync).
//   (U5) 단계 타임아웃 — 기본 120분(실측 최장 dev 53분의 2배+). 행(hang) 무한대기 방지.
//   (U6) 스토리 경계 인증 프로브 — 각 스토리 시작 전 1콜(수 초)로 인증 확인.
//        기본 = CLI 기본 모델. 저가 모델이 있는 환경이면 --probe-model(또는 PROBE_MODEL env)로 지정 가능.
//        토큰 만료를 스토리 "중간"이 아닌 "경계"에서 감지 = 배치 분할이 주던 안전 효과를 자동화.
//        (전량 skip 될 스토리는 프로브 생략 — 재개 실행에서 헛 호출 방지.)
//   (U7) --wait-auth-min N — 인증 오류 시 즉시 종료(exit 3) 대신 최대 N분 동안 재로그인을
//        폴링 대기(AUTH_POLL_SEC env, 기본 300초)하고, 복구되면 멈췄던 단계부터 자동 재개.
//        ⚠️ 진짜 "토큰 갱신"은 Claude Code CLI 로그인 시스템의 영역이라 엔진이 못/안 한다 —
//        사람이 다른 터미널에서 재로그인하면 이어가는 방식이 실현 가능한 최대치.
//   (U8) 사용량 한도(usage/rate limit) 감지 — 인증 오류와 구분해 처리(2026-08-08).
//        한도 초과는 재로그인이 아니라 "리셋 대기"로 복구되므로, --wait-auth-min 대기 모드에서
//        같은 폴링 루프로 리셋을 기다렸다가 자동 재개한다. 즉시 중단 시 exit 5.
//   (테스트) CLAUDE_BIN env 로 claude 실행 파일 오버라이드 가능(스텁 테스트용, 기본 "claude").
//
// v3 — 다중 프로바이더 하네스 (2026-09-02 · 설계: night-batch-ops/references/multi-provider-design.md):
//   (P1) 워커 프로바이더 계층 providers/{index,claude,codex}.mjs — 모델 스펙 문자열로 고른다.
//        "opus" = claude(종전 그대로) · "codex" · "codex:<model>". 큐·러너 스키마 무변경(하위 호환).
//        codex 는 스펙이 요청됐을 때만 감지(`codex --version` + `login status`)하고, 불가(미설치·미인증·
//        cwd 프라이버시)면 claude 대체 모델로 **폴백 + 경고** — Codex 문제로 배치가 서지 않는다.
//   (P2) Codex 리뷰 = read-only 샌드박스 + 구조화 JSON(--output-schema) → **엔진이** 원장 형식으로
//        스토리 파일에 기재하고 bmad-code-review 와 같은 상태 전이(findings → in-progress · 0건 → done)를
//        스토리 Status + sprint-status.yaml 에 반영. Codex dev/repair = workspace-write(네트워크 옵션).
//   (P3) 한도 사다리 확장 — 같은 프로바이더 차순위 → 다른 프로바이더(허용 역할 · 전환 1회 상한). spend 불변.
//   (P4) 품질 루프 — dev 뒤 테스트 무결성 검사 + qa 게이트 RED 시 자동 수리(--auto-repair N · 같은 원인
//        --repair-same-cause N). 기본 0 = 종전 동작(qa RED 즉시 STOP). 예산 소진 = 종전 STOP + 에스컬레이션 6절.
//   (P5) 검증 매니페스트 auto-pipeline-logs/<story>-verification.json (--no-manifest 로 끔).
//   (P6) 워커 커밋 가드 — dev/repair 워커가 HEAD 를 움직이면(직접 커밋) COMMIT GUARD STOP(exit 6).
//   (P7) 관찰 로그 `[<story>][CLAUDE|CODEX][DEV|REVIEW|REPAIR]` · `[<story>][QUALITY][PASS|FAIL]` —
//        현황판이 읽는 종전 줄(`→ [story] stage (…)` · `exit=`)은 그대로 둔다.
//
// 가드레일 (하드코딩 — 호출자가 끌 수 없음, v1과 동일):
//   · 스토리 순차 처리(호출자가 준 순서 = 의존성 순서)
//   · dev 후 qa 게이트 RED → 배치 즉시 중단(거짓 PASS 차단) — v3: 수리 예산이 있으면 그 안에서만 재시도
//   · nested claude 인스턴스는 git commit/push 절대 안 함 (프롬프트 금지 + pipeline-settings deny)
//   · (U9, 2026-08-17 승인) 엔진 자체의 스토리 단위 커밋·푸시는 **옵트인** — `--commit`(+`--branch auto/<x>` +`--push`).
//     기본(플래그 없음) = 커밋·푸시 0. 켜도 하드 가드: 화이트리스트 pathspec 스테이징 · 금지 경로(.env*, 외부 *.log, scratch-*, *.local.*, 키 파일) 검출 시 STOP ·
//     스테이징 diff 시크릿 패턴 스캔(걸리면 unstage + SECRET STOP exit 6) · 브랜치는 반드시 `auto/` 접두사(main·기타 금지, --push 는 --branch 필수) ·
//     커밋 시점 = 스토리의 마지막 단계 완료 후 1회 · amend·force·태그 0 · 푸시 실패는 경고 후 계속(아침 사람 재시도).
//   · 단계별 로그를 _bmad-output/implementation-artifacts/auto-pipeline-logs/ 에 기록
//
// exit code: 0=완료 / 1=단계·qa 실패(구현자 기록 누락 포함 — 한도가 아니다) / 2=인자 오류 / 3=인증 오류(재로그인 필요) / 4=no-op(산출물 무변경)
//            / 5=사용량 한도(리셋 후 같은 명령 재실행=이어하기) / 6=커밋 가드 STOP(금지 경로·시크릿 패턴·브랜치 규칙 위반)
//
// 사용 (실행 cwd = 대상 프로젝트 루트):
//   node ~/.claude/skills/auto-story-finish/auto-story-pipeline.mjs \
//     --stories "11-1,11-2,11-3" \
//     --stages create,dev,review \
//     [--create-model X] [--dev-model X] [--review-model X] [--probe-model X]   (X = claude 별칭 | codex | codex:<model>)
//     [--qa "npm run qa"] [--e2e "<배치 종료 후 1회 실행할 e2e 명령>"] [--ntfy-topic X] \
//     [--force] [--stage-timeout-min 120] [--wait-auth-min 0] [--dry-run]
//     [--commit] [--branch auto/<이름>] [--push] [--commit-paths "src,tests,..."]
//     [--auto-repair 0] [--repair-same-cause 3] [--integrity on|auto|off] [--no-manifest] [--defer-push] [--pipeline-settings <경로>]
//     [--providers claude,codex] [--codex-roles review] [--codex-network on|off] [--codex-cwd-marker <파일>] [--no-codex]
//   (모델 플래그 전부 선택사항 — 미지정 = CLI 기본 모델 / 커밋 플래그 전부 옵트인 — 미지정 = 커밋·푸시 0 / v3 플래그 미지정 = 종전 동작)

import { spawnSync } from "node:child_process";
import {
  mkdirSync, writeFileSync, appendFileSync, existsSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync,
} from "node:fs";
import { resolve, join, basename, dirname } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { parseModelSpec, formatModelSpec, shownSpec, detectProviders, providersLine, resolveWorkerSpec, nextWorkerDown, enforceCrossSpec } from "./providers/index.mjs";
import { buildClaudeCommand, runClaudeWorker } from "./providers/claude.mjs";
import { buildCodexCommand, loadCodexModelVersions, runCodexWorker, classifyCodexFailure, codexFailureText, inspectCwdForCodex, codexReviewPrompt, codexDevPrompt, codexRepairPrompt, GATES_BRIEF, renderReviewFindings, parseReviewJson, validateReviewRun, redactSecrets, isSensitivePath, stripSensitiveFileSections, hideSensitiveFiles, restoreEnvFiles, withCodexSlot, slotStaleMsFor } from "./providers/codex.mjs";
import { createGitGuard, findCredentialRemotes, stripRemoteCredentials, localGitFingerprintFor, isGuardBlocked } from "./providers/git-guard.mjs";
import { assertSafeModel, assertSafePath, normalizeCommand, spawnSafe } from "./providers/spawn-safe.mjs";
import { safeGitPush } from "./push-guard.mjs";
import { newTestsFromDiff, strengthenCompletion, renderCompletionNotes, reviewPendingOnly, recoveryPendingOnly, openTaskCount } from "./completion-rules.mjs";
import { StageRouter, preferredDevProvider } from './stage-router.mjs';
import { readUsageSnapshot, reclassifySpend } from './usage-probe.mjs';
import { policyRelief, MODEL_CATALOG, failureKind, providerOf, limitDowngradeMode, codexDevPolicy, codexDevAllowed, codexPairCross, claudeCrossPolicy, claudePairCross, claudeEffortFor, effortEvidence, planLimitKind, limitResetAt } from './model-policy.mjs';
import { storyRisk, storyDifficulty } from '../assign.mjs';
import { readEvidenceFor, normPath } from './providers/codex.mjs';
import { deepRedact } from './providers/redact.mjs';
import { ENV_STOP, implementerRecord, parseFileList, REVIEW_PENDING_EXIT } from '../runner-rules.mjs';
import { unstageNewLogArtifacts } from '../worktree-refresh.mjs';
import { countReviewRounds, recoveryReviewPromotion } from '../story-ledger.mjs';
import { applyReviewTail, applyReviewTailBlock, routeForeignFindings } from './review-tail.mjs';
import { safeReviewScope, dropFileSections, foreignScopeBrief, ownerOfPath, summarizeExcluded, isRunnerToolingPath, isSharedDocPath } from './review-scope.mjs';
import { insertReviewFindings, setStoryStatus, setSprintStatus, appendDeferredWork, appendForeignDeferred, appendDecisionsInbox, appendCompletionNotes, countOpenFindings } from "./story-writes.mjs";
import { detectGates, parseQaChain, classifyQaFailure, repairDecision, buildVerificationManifest, escalationReport, compactQualityLedger } from "./quality-rules.mjs";

import { fingerprint as qualityFingerprint, generated as generatedPath, classifyRisk, qualityRunOutcome, qualityFailureKind, environmentFailure, timeoutOnlyFailure } from './quality-gates.mjs';
import { readRecord, writeFileAtomic } from './schema-migration.mjs';
import { acquireQaMutex } from './qa-mutex.mjs';
const SKILL_DIR = dirname(fileURLToPath(import.meta.url));
const CODEX_REVIEW_SCHEMA = join(SKILL_DIR, "providers", "codex-review.schema.json");

// ---- 인자 파싱 ----
const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : def;
};
const flag = (name) => argv.includes(`--${name}`);

const stories = (opt("stories", "") || "").split(",").map((s) => s.trim()).filter(Boolean);
const stages = (opt("stages", "create,dev,review") || "").split(",").map((s) => s.trim()).filter(Boolean);
// 단계 화이트리스트 — mockup(AI 목업 초안)·replan(시니어 재계획)은 자율운전(2026-09-03)에서 추가됐다.
// 모르는 단계 이름은 조용히 아무것도 안 하는 대신 **시작 전에** 거부한다(exit 2).
const KNOWN_STAGES = ["create", "mockup", "replan", "dev", "review"];
{
  const bad = stages.filter((s) => !KNOWN_STAGES.includes(s));
  if (bad.length) {
    console.error(`✖ 알 수 없는 단계: ${bad.join(", ")} — 허용 = ${KNOWN_STAGES.join(",")}`);
    process.exit(2);
  }
}
// 자율운전(--autonomy full · 2026-09-03 👤): 결정을 사람에게 넘기지 않는다 — dev/replan 이 ⭐추천안을 채택하고
// 인박스 「🔵 사후 확인」에 근거를 남긴다. 사람 몫은 되돌릴 수 없는 실행(main 머지·배포·운영 DB·외부 발송)뿐이다.
const autonomy = opt("autonomy", "guarded");
if (!["guarded", "full"].includes(autonomy)) {
  console.error(`✖ --autonomy 는 guarded | full 만 허용: ${JSON.stringify(autonomy)}`);
  process.exit(2);
}
const FULL = autonomy === "full";
const replanHint = opt("replan-hint", ""); // 프롬프트 본문(stdin)에만 실린다 — argv 로 나가지 않는다
const mockupsDir = (opt("mockups-dir", "mockups") || "mockups").replace(/[\\/]+$/, "");
const mockupVerdicts = opt("mockup-verdicts", "tools/dev-status/mockup-verdicts.json") || "tools/dev-status/mockup-verdicts.json";
// 빈 값 = --model 플래그 생략 = 현재 CLI 기본 모델 (환경 불문 안전 기본값)
// v3: 값은 「모델 스펙」이다 — 접두사 없으면 claude 별칭(종전) · "codex" · "codex:<model>".
const models = {
  create: opt("create-model", ""),
  mockup: opt("mockup-model", ""),
  replan: opt("replan-model", ""),
  dev: opt("dev-model", ""),
  review: opt("review-model", ""),
};
const probeModel = opt("probe-model", process.env.PROBE_MODEL || "");
const routingPath = opt('routing-config', '');
// 러너가 넘기는 배치 종류(new|recovery|closeout) — 한도 강등 정책의 재료(👤 2026-09-07). 없으면 new(가장 보수적).
const batchKind = ['new', 'recovery', 'closeout'].includes(opt('batch-kind', '')) ? opt('batch-kind', '') : 'new';
const routingConfig = routingPath ? JSON.parse(readFileSync(routingPath, 'utf8')) : {};
// 리뷰 꼬리 정책(👤 2026-09-07 「리뷰 횟수 최적화」): N차 리뷰부터 high 가 아닌 열린 Patch 를 ⏭️ Defer 로 닫는다(review-tail.mjs). 0 = 끔.
const deferTailFromRound = Number(routingConfig?.autonomy?.deferTailFromRound ?? 3);
// 5범주 경로 보호(👤 2026-09-07 「나」): 프로젝트가 autonomy.noDeferPaths 로 민감 경로 정규식을 더한다(엔진 기본은 review-tail.mjs).
const noDeferPaths = Array.isArray(routingConfig?.autonomy?.noDeferPaths) ? routingConfig.autonomy.noDeferPaths.map(String) : [];
const routingEnabled = routingConfig.modelPolicy?.enabled === true;
const modelStateDir = opt('model-state-dir', process.env.AUTO_BATCH_STATE_DIR || '');
if (routingEnabled && !modelStateDir) throw new Error('routing requires an explicit model-state-dir');
// (2026-09-02 #6/§8) 모델 스펙은 큐·설정 파일에서 온다 — `opus & git push origin HEAD:main` 같은 값이
// 워커 명령줄로 흘러가면 안 된다. 파싱 직후 허용 문자집합 밖이면 **실행 전에** 거부한다(exit 2 · 부작용 0).
for (const [k, v] of [...Object.entries(models), ["probe", probeModel]]) {
  if (!v) continue;
  try { assertSafeModel(v, `--${k}-model`); } catch (e) {
    console.error(`✖ 모델 스펙 거부 — --${k}-model 에 셸 메타문자 또는 허용되지 않은 문자가 있다: ${JSON.stringify(String(v))}`);
    console.error(`   허용 = 영문·숫자와 . _ - : / @ (공백·& | ; 등 금지). 큐·설정의 모델 값을 고친 뒤 재실행하세요. (${e?.code ?? "UNSAFE_ARGUMENT"})`);
    process.exit(2);
  }
}
const shownModel = (m) => shownSpec(m); // 종전 "cli-default" 문구 보존 · codex 는 "codex:default"
const qaCmd = opt("qa", "npm run qa");
const e2eCmd = opt("e2e", ""); // 배치 종료(전 스토리 완주) 후 1회 실행 — 프로젝트가 명령을 지정한 경우에만
// (2026-08-08) 배치 상태 전이 푸시 알림 — ntfy.sh, fire-and-forget. 미설정 = 무음.
function readNtfyTopicFile() {
  try {
    return readFileSync(join(homedir(), ".claude", "ntfy-topic.txt"), "utf8").trim();
  } catch {
    return "";
  }
}
const ntfyTopicRaw = opt("ntfy-topic", process.env.PIPELINE_NTFY_TOPIC || readNtfyTopicFile());
const ntfyTopic = ntfyTopicRaw === "off" ? "" : ntfyTopicRaw; // --ntfy-topic off = 무음
const dryRun = flag("dry-run");
const force = flag("force");
// (U9) 옵트인 커밋·푸시 — 기본 전부 꺼짐
const doCommit = flag("commit") || flag("push");
const doPush = flag("push");
const branchName = opt("branch", "");
const COMMIT_PATHS_DEFAULT = "src,tests,supabase,tools,public,.github,_bmad-output,package.json,package-lock.json,wrangler.jsonc,.env.example,.gitignore,index.html,vite.config.ts,tsconfig.json,tsconfig.app.json,tsconfig.node.json,eslint.config.js,components.json,CLAUDE.md,README.md";
const commitPaths = (opt("commit-paths", COMMIT_PATHS_DEFAULT) || "").split(",").map((s) => s.trim()).filter(Boolean);
if (doPush && !/^auto\//.test(branchName)) {
  console.error("✖ --push 는 --branch auto/<이름> 이 필수(main·기타 브랜치 푸시 금지). 예: --branch auto/2026-08-17");
  process.exit(2);
}
if (branchName && !/^auto\//.test(branchName)) {
  console.error("✖ --branch 는 auto/ 접두사만 허용(정본 main 은 사람 승인 머지로만 바뀐다).");
  process.exit(2);
}
// (N1 · 2026-09-02 2차 리뷰) 순차 경로는 **스토리마다 즉시 push** 했고 배치 e2e 는 전 스토리 처리 뒤에 돌았다 —
// 두 스토리가 각자 qa GREEN 으로 원격에 올라간 뒤 결합 e2e 가 RED 면 프로세스는 exit 1 인데 **원격에는 이미
// RED 조합이 남는다**. 통합 게이트(`--e2e`)가 있으면 스토리별 push 를 보류하고 전부 GREEN 뒤 **한 번만** 민다.
// `--defer-push` = 러너가 자기 통합 게이트를 따로 돌릴 때 쓰는 명시 스위치(엔진 e2e 가 없어도 보류).
const deferPushFlag = flag("defer-push");
const deferPush = doPush && (Boolean(e2eCmd) || deferPushFlag);
let pendingPush = false; // 보류 중인 커밋이 하나라도 있는가(배치 e2e GREEN 뒤 1회 push 의 조건)
const stageTimeoutMs = Number(opt("stage-timeout-min", "120")) * 60 * 1000;
const waitAuthMin = Number(opt("wait-auth-min", "0")); // 0 = 인증(exit 3)·한도(exit 5) 오류 시 즉시 중단. 인증·한도 대기 공용.
const authPollSec = Number(process.env.AUTH_POLL_SEC || "300"); // 대기 모드 폴링 간격

// v3 — 품질 루프·프로바이더 옵션(전부 미지정 = 종전 동작)
const autoRepair = Math.max(0, Number(opt("auto-repair", "0")) || 0); // 총 수리 시도 상한. 0 = 종전(qa RED 즉시 STOP)
const repairSameCause = Math.max(1, Number(opt("repair-same-cause", "3")) || 3);
// (F8/정책 10 · 2026-09-02 2차 리뷰) 기본값을 **on** 으로 올린다 — 종전 기본 `auto` 는 `--auto-repair 0`
// (=기본 직접 실행)에서 검사를 통째로 껐고, 그 경로에서 워커가 새로 만든 `.only`·skip·ts-ignore 가
// 아무 검사도 받지 않았다. `--integrity off` 는 남긴다(명시 옵트아웃) · `auto` = 종전 조건부 동작.
const integrityMode = opt("integrity", "on"); // on(기본) · auto(autoRepair>0 일 때만) · off
const integrityEnabled = integrityMode === "on" || (integrityMode === "auto" && autoRepair > 0);
const noCodex = flag("no-codex");
const providersOpt = (opt("providers", "") || "").split(",").map((s) => s.trim()).filter(Boolean);
const codexRoles = (opt("codex-roles", "review") || "").split(",").map((s) => s.trim()).filter(Boolean);
const codexNetwork = opt("codex-network", "off") === "on"; // 기본 닫힘 — 열면 workspace-write 세션이 push·외부 전송을 할 수 있다(옵트인)
const codexMax = Math.max(1, Number(opt("codex-max", "1")) || 1); // 머신 전역 codex 동시 실행 상한(같은 auth.json 동시 사용 금지 — 기본 1)
const codexCwdMarker = opt("codex-cwd-marker", "");
const codexBin = process.env.CODEX_BIN || "codex";

if (stories.length === 0) {
  console.error('✖ --stories 가 비어 있음. 예: --stories "11-1,11-2,11-3"');
  process.exit(2);
}

// permission-mode = acceptEdits (파일 편집만 자동 승인).
// ⚠️ 권한 우회(bypassPermissions)는 의도적으로 미지원 — 무인 bash가 프롬프트로 멈추면
//    사용자가 .claude/settings.json 에 필요한 명령(npm·node·claude 등) 허용 규칙을 직접 추가한다.
//    (블랭킷 권한 우회를 도구에 박지 않는다 = 프로젝트 유형 무관 전역 안전 정책.)
const permMode = "acceptEdits";
const claudeBin = process.env.CLAUDE_BIN || "claude"; // 테스트 스텁 오버라이드용

// pipeline-settings(nested 인스턴스 commit/push deny) 해석 — 전역 설치 대응:
// 프로젝트(.claude) 우선 → 전역(~/.claude) 폴백 → 둘 다 없으면 생략(경고, GUARD 프롬프트만으로 방어)
// (N2 2026-09-02) 해석 순서를 **명시 지정 → 프로젝트 → 전역** 으로 고정한다. 러너·워크트리 배선용으로
// `--pipeline-settings <경로>` 와 `PIPELINE_SETTINGS_PATH` 를 최우선에 둔다(둘 다 없으면 종전 2단 폴백 그대로).
// 명시 지정했는데 그 파일이 없으면 조용히 폴백하지 않는다 — 아래 fail-closed 검사가 그대로 STOP 시킨다.
const settingsOverride = opt("pipeline-settings", process.env.PIPELINE_SETTINGS_PATH || "");
const settingsPath = settingsOverride
  ? (existsSync(resolve(settingsOverride)) ? resolve(settingsOverride) : null)
  : ([resolve(".claude/pipeline-settings.json"), join(homedir(), ".claude", "pipeline-settings.json")]
      .find((p) => existsSync(p)) || null);

const artDir = resolve("_bmad-output/implementation-artifacts");
const logDir = resolve(artDir, "auto-pipeline-logs");
mkdirSync(logDir, { recursive: true });
const runLog = resolve(logDir, "run-summary.log");
const stateFile = resolve(logDir, "state.json");
const sprintStatusFile = resolve(artDir, "sprint-status.yaml");
const deferredWorkFile = resolve(artDir, "deferred-work.md");
// 이월 원장이 없으면 골격을 만든다 — 없다고 이월 항목을 조용히 버리면 「이관」이라 적은 줄이 거짓이 된다(Codex 교차리뷰 1차 M5)
const deferredWorkBase = () => (existsSync(deferredWorkFile) ? readFileSync(deferredWorkFile, "utf8") : "# Deferred Work\n\n");
const decisionsInboxFile = resolve(artDir, "DECISIONS-INBOX.md");
const exitInfoFile = resolve(logDir, "exit-info.json"); // 러너가 읽는 마지막 STOP 사유(프로바이더·종류) — 성공 종료 시 없음
const stamp = () => new Date().toISOString();
const today = () => stamp().slice(0, 10);
const note = (msg) => {
  console.log(msg);
  appendFileSync(runLog, `[${stamp()}] ${msg}\n`);
};
// 푸시 알림(화이트리스트 이벤트 전용: WAIT 진입·각종 STOP·qa RED·E2E RED·배치 완주).
// (M5 · 2026-09-02 3차 리뷰) 종전에는 `curl … https://ntfy.sh/${ntfyTopic}` **셸 문자열**이었다 —
// 토픽 값 한 줄이 명령 사슬이 될 수 있었고 curl 이 없는 머신에서는 알림이 조용히 증발했다.
// 이제 러너와 같은 `fetch` 경로를 쓴다(전송은 notify-push.mjs 자식 프로세스 · argv 분리 · 셸 없음).
// 제목은 헤더가 아니라 본문 첫 줄로 보낸다 — HTTP 헤더는 한글을 그대로 싣지 못한다(러너와 동일).
const NOTIFY_BIN = join(SKILL_DIR, "notify-push.mjs");
function push(title, body) {
  if (!ntfyTopic) return;
  try {
    const bodyFile = resolve(logDir, "ntfy-body.txt");
    writeFileSync(bodyFile, redactSecrets(`[auto-batch] ${title}\n${String(body ?? "")}`)); // 밖으로 나가는 본문은 마스킹(정책 2)
    spawnSafe(process.execPath, [NOTIFY_BIN, `https://ntfy.sh/${ntfyTopic}`, bodyFile], { timeout: 15000, encoding: "utf8" });
    note(`   🔔 push: ${title}`);
  } catch {
    /* 알림 실패·형식 거부는 무시 — fire-and-forget(배치에 영향 없음) */
  }
}

// ---- (U1) state.json: 완료 단계 기록/skip ----
function loadState() {
  try {
    const parsed = readRecord(readFileSync(stateFile, "utf8"));
    return parsed && typeof parsed.done === "object" && parsed.done !== null ? parsed : { done: {} };
  } catch {
    return { done: {} }; // 없거나 손상 → 빈 상태(전량 실행)로 안전 폴백
  }
}
const state = loadState();
const key = (story, stage) => `${story}::${stage}`;
const isDone = (story, stage) => Boolean(state.done[key(story, stage)]);
function markDone(story, stage) {
  if (dryRun) return;
  state.done[key(story, stage)] = stamp();
  if (!dryRun && stage !== 'qa') {
    state.workers ??= {};
    const spec = parseModelSpec(models[stage]);
    state.workers[key(story, stage)] = { model: models[stage], provider: spec.provider, at: stamp() };
    if (stage === 'review' && reviewResults[story]) {
      const fingerprint = codeFingerprint(), { result, readEvidence = [] } = reviewResults[story];
      state.reviews ??= {}; state.reviews[story] = { fingerprint, result: reviewResults[story] };
      // 다시 볼 파일을 다 읽은 유효한 검토만 그 기록을 지운다(2026-12-25)
      if (!/^not-run/.test(result) && reviewFingerprints[story] === fingerprint && rereviewOf(story).every((f) => readEvidence.includes(f))) delete state.rereview?.[story];
    }
  }
  if (stage === 'qa' && !dryRun) {
    const fp = codeFingerprint();
    // 지금 지문이 아닌 항목은 편성 판정 2칸만 남긴다 — 상세가 영구히 쌓이면 state.json 이 깃허브 100MB 한도를 넘어 체인 push 가 막힌다(2026-10-19)
    state.quality = compactQualityLedger(state.quality, fp);
    const current = qualityLog[story] ?? {};
    const { diff = '', ...summary } = current;
    state.quality[story] = {
      fingerprint: fp,
      // 검사기가 센 것을 쓴다 — 이월된 범위로 통과했으면 HEAD 대비 변경분에는 그 시험이 없다(2026-12-25).
      // 복사본으로 — policy 안의 같은 객체를 그대로 넣으면 deepRedact 가 [Circular] 로 바꿔 다음 회차 T2 가 거짓으로 막힌다
      result: deepRedact({ ...summary, testEvidence: current.testEvidence ? structuredClone(current.testEvidence) : newTestsFromDiff(diff) }),
    };
  }
  state.schema = "batch-24-multiag/state/1";
  writeFileAtomic(stateFile, JSON.stringify(state, null, 2));
}
function invalidate(story, ...downstream) {
  if (dryRun) return;
  for (const st of downstream) {
    delete state.done[key(story, st)];
    delete state.workers?.[key(story, st)];
  }
  if (downstream.includes('qa')) delete state.quality?.[story];
  if (downstream.includes('review')) delete state.reviews?.[story];
  state.schema = "batch-24-multiag/state/1";
  writeFileAtomic(stateFile, JSON.stringify(state, null, 2));
}

// ---- (U2) 사후조건: 스토리 산출물 확인 ----
// 스토리 파일 = artDir/{story}.md (전체 키 권장). 짧은 키는 prefix 매칭(최단 파일명 = 스토리 본문).
function findStoryFile(story) {
  const exact = join(artDir, `${story}.md`);
  if (existsSync(exact)) return exact;
  try {
    const cands = readdirSync(artDir).filter((f) => f.startsWith(story) && f.endsWith(".md"));
    if (cands.length === 0) return null;
    cands.sort((a, b) => a.length - b.length);
    return join(artDir, cands[0]);
  } catch {
    return null;
  }
}
// ---- (U1-b) 허수 완주 방지 — 기록이 「완료」인데 산출물이 없으면 기록을 믿지 않는다 ----
// 2026-08-30 실사고(👤 승인 (a)): 11-3·4-1 이 08-28 저녁 **5분 만에** create·dev·qa·review 를
//   전부 「완료」로 기록했는데 스토리에는 완료 Task 0 · 미완 7/33 이었다(개발 0줄). 그 뒤 모든
//   라운드가 3단계를 전부 skip 하고 로그 1개만 커밋한 뒤 **「완주」로 보고**했다 — 하루 상한 한
//   칸을 먹고, 스토리 md 를 안 만져 진전 기록이 없어 규칙 9 스트릭까지 쌓였다. 두 스토리가
//   며칠간 무진전이던 실제 원인이 에픽 순서 규칙이 아니라 이 거짓 기록이었다.
// 판정: 완료 체크박스 0 **이면서** 미완 1+ 면 「개발이 하나도 안 됐다」로 본다.
//   · 둘 다 0(체크박스를 안 쓰는 스토리)은 대상이 아니다 — 오탐을 만들지 않는다
//   · 미완 0(전부 완료)도 대상이 아니다
//   · dev 에만 적용한다 — dev 가 실제로 돌면 invalidate 가 qa·review 기록을 함께 지운다
function hasNoCompletedWork(story) {
  const file = findStoryFile(story);
  if (!file) return false; // 파일이 없으면 이 판정의 대상이 아니다(create 가 먼저다)
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return false; // 못 읽으면 판정하지 않는다 — 의심만으로 재실행하지 않는다
  }
  const doneN = (text.match(/^[ \t]*- \[x\] /gm) || []).length;
  const openN = (text.match(/^[ \t]*- \[ \] /gm) || []).length;
  return doneN === 0 && openN > 0;
}

// dev/review 는 스토리 파일 또는 부속 산출물({story}*-findings.md 등) 갱신을 인정.
// ⚠️ 시각 비교("단계 시작 이후")가 아닌 단계 전/후 mtime 스냅샷 비교 — 직전 단계(create)가
//    파일을 쓴 수 ms 뒤에 다음 단계가 빠르게 실패(401은 수 초 내 실패)하면 시각 비교는
//    허용오차 안에서 오판한다(v2 테스트 T3에서 실증된 결함).
function storyArtifactsMaxMtime(story) {
  try {
    let max = 0;
    for (const f of readdirSync(artDir)) {
      if (!f.startsWith(story) || !f.endsWith(".md")) continue;
      const m = statSync(join(artDir, f)).mtimeMs;
      if (m > max) max = m;
    }
    return max;
  } catch {
    return 0;
  }
}
function postconditionOk(stage, story, beforeMaxMtime) {
  if (stage === "create") return findStoryFile(story) !== null;
  // replan: md 가 전진했고 **실제로 계획이 바뀌었다**(결정 닫힘 · Task 증가 · 사람 질문 표식 · Replan 절) — 둘 다여야 한다.
  if (stage === "replan") {
    if (!(storyArtifactsMaxMtime(story) > beforeMaxMtime)) return false;
    const a = stageSnapshot ?? replanSignals(story), b = replanSignals(story);
    return b.openDecisions < a.openDecisions || b.openTasks > a.openTasks || (b.blocked && !a.blocked) || b.replanNotes > a.replanNotes;
  }
  // mockup: 판정 장부에 이 스토리 접두 항목이 늘었는가(파일만 있고 장부에 없으면 편성기가 못 본다)
  if (stage === "mockup") return mockupKeys(story).length > (stageSnapshot?.mockups ?? 0);
  // dev/review: 단계 실행 전 스냅샷보다 산출물 mtime이 실제로 전진했는지
  return storyArtifactsMaxMtime(story) > beforeMaxMtime;
}
let stageSnapshot = null; // 단계 실행 직전 스냅샷(replan/mockup 사후조건 재료) — runClaude 가 채운다
function replanSignals(story) {
  const file = findStoryFile(story);
  let text;
  try { text = file ? readFileSync(file, "utf8") : ""; } catch { text = ""; }
  const tasks = /## Tasks[^\n]*\n([\s\S]*?)(?=\n## |$)/.exec(text)?.[1] ?? "";
  return {
    openDecisions: countOpenFindings(text, "Decision"),
    openTasks: (tasks.match(/^[ \t]*- \[ \] /gm) ?? []).length,
    blocked: /^BLOCKED-ON-HUMAN:/m.test(text), // 줄머리(0열)만 — 편성기(story-ledger)와 같은 잣대
    replanNotes: (text.match(/^#{2,4} Replan /gm) ?? []).length,
  };
}
function mockupKeys(story) {
  try {
    const items = JSON.parse(readFileSync(resolve(mockupVerdicts), "utf8"))?.items ?? {};
    const prefix = `${mockupsDir}/story-${story.split("-").slice(0, 2).join("-")}-`;
    return Object.keys(items).filter((k) => k.startsWith(prefix));
  } catch { return []; }
}

// ---- (U3) 인증 오류 패턴 ----
// 2026-12-07 실사고: 로그인 기한 만료(「this login reached its time limit」 · 「sign-in may have ended」 · `claude auth login`/`claude setup-token` 안내)도 인증이다 — 「time limit」 이지만 사용량 한도가 아니다.
const AUTH_RE = /(\b401\b|unauthorized|failed to authenticate|invalid.{0,3}api.{0,3}key|invalid authentication|authentication.{0,3}(error|failed)|token.{0,30}expired|oauth.{0,20}(error|expired)|login reached its time limit|sign-?in may have ended|claude auth login|claude setup-token)/i;
// ---- (U8) 사용량 한도 패턴 — 인증(재로그인 필요)과 구분: 한도는 리셋 대기만으로 복구 ----
// "monthly spend limit"(월 지출 한도 — 2026-08-28 실측: 이 문구가 기존 패턴에 안 걸려 STOP 으로
// 오분류돼 차단기에 카운트됐다) 포함. 월 한도는 대기로 안 풀린다 — 모델 전환이 답(큐 모델 장부).
// 2026-09-04 실측 추가 — **모델별 한도** 문구는 어순이 반대라 종전 패턴에 안 걸렸다:
//   "You've reached your Fable 5 limit. Switch to another model, or manage usage credits at …"
// → `other` 로 오분류돼 exit 1 STOP · 사다리(fable→opus)가 돌지 않았고 같은 서명 2회로 밤 창이 통째로 차단됐다.
// 이 문구의 처방은 대기가 아니라 **모델 전환**이고, 그게 limit 갈래의 사다리다(spend 와 달리 다른 모델은 산다).
const LIMIT_RE = /(usage.?limit|rate.?limit|\b429\b|quota exceeded|limit (reached|exceeded|will reset)|reached your [^.\n]{0,40}limit|switch to another model|too many requests)/i;
// ---- (U8-b) **월 지출 한도**는 사용량 한도와 다른 갈래다 (2026-08-30 반복 종결) ----
// 2026-08-28 에 이 문구를 LIMIT_RE 에 **넣기만** 하고 같은 갈래로 묶었다. 그때 주석에는
// 「월 한도는 대기로 안 풀린다」고 정확히 적어 놓고 **대기하는 갈래에 분류**했다 — 진단은
// 맞았는데 처방이 반대로 들어갔고, 그날은 fable 만 걸려 사다리가 opus 로 넘겨 피해가 0이라
// 아무도 밟지 않았다. 2026-08-30 전 모델이 걸리자 처음으로 드러났다(수 시간 정지 · 슬롯마다 반복).
//   실측(2026-08-30 17:2x · 👤 사용량 화면 + 3모델 직접 프로브): 주간 모든 모델 57% · 세션 5% 로
//   **사용량은 여유**인데 opus·sonnet·fable 전부 「You've hit your monthly spend limit」.
//   → 사용량 지갑과 지출(크레딧) 지갑은 **다른 지갑**이고, 지출 한도는 **기다려도 안 풀린다**.
// 규율: SPEND_RE 는 LIMIT_RE 보다 **먼저** 판정한다(둘 다 걸리는 문구가 있다).
const SPEND_RE = /(spend(ing)?.?limit)/i;
// 오류 종류별 메시지·exit code (auth=재로그인 / limit=리셋 대기 / spend=사람이 설정을 바꿔야 함)
const KIND = {
  auth: { tag: "AUTH", what: "CLI 인증 오류(401/토큰 만료)", fix: "다른 터미널에서 CLI를 대화형으로 열어 재로그인하세요", exit: 3 },
  limit: { tag: "LIMIT", what: "사용량 한도 초과(usage/rate limit)", fix: "한도가 리셋되면 자동 복구됩니다 — 재로그인 불필요(급하면 요금제·한도 확인)", exit: 5 },
  spend: {
    tag: "SPEND",
    what: "월 지출 한도 초과(구독 몫 소진 — 사용량 한도가 아니다)",
    // ⚠️ 여기서 「기다리면 된다」고 말하면 안 된다 — 그 오안내가 2026-08-30 에 수 시간을 버렸다.
    fix: "기다려도 풀리지 않습니다. 사람이 claude.ai/settings/usage 에서 「사용 크레딧」을 켜거나 지출 한도를 올려야 합니다(👤 정책: 기본은 구독 한도까지만 · 크레딧 사용은 승인자 판단). 모델을 바꿔도 소용없습니다 — 계정 전체 지갑입니다",
    exit: 5,
  },
};
/** 실패 문구 분류 — (CLI 한도 줄) > auth > spend > limit 순. 순서가 규율이다(spend 가 limit 보다 먼저).
 *  CLI 한도 줄은 라우팅 경로(failureKind)와 같은 판정(model-policy planLimitKind)을 쓴다 — 2026-12-14 한도가 auth·other 로 새던 결함. */
function classifyFailure(out) {
  const plan = planLimitKind(out);
  if (plan) return plan;
  if (AUTH_RE.test(out)) return "auth";
  if (SPEND_RE.test(out)) return "spend";
  if (LIMIT_RE.test(out)) return "limit";
  return "other";
}

// ---- (P1) 프로바이더 능력 감지 — 게으르게, 요청됐을 때만 ----
const anyCodexSpec = () => Object.values(models).some((m) => parseModelSpec(m).provider === "codex");
const wantProviders = () => {
  const set = new Set(["claude"]);
  for (const p of providersOpt) set.add(p);
  if (anyCodexSpec()) set.add("codex");
  if (noCodex) set.delete("codex");
  return [...set];
};
let availabilityCache = null;
function providerAvailability() {
  if (availabilityCache) return availabilityCache;
  const want = wantProviders();
  availabilityCache = detectProviders({ want, env: process.env });
  if (noCodex) availabilityCache.codex = { wanted: true, available: false, version: "", reason: "--no-codex 지정(Claude 전용 강제)" };
  if (want.includes("codex") || noCodex) note(providersLine(availabilityCache));
  return availabilityCache;
}
let codexCwdCache = null;
function codexCwdInfo() {
  if (!codexCwdCache) codexCwdCache = inspectCwdForCodex(process.cwd(), { env: process.env, extraMarker: codexCwdMarker });
  return codexCwdCache;
}
/** 이 단계에서 한도 전환이 허용되는 프로바이더 목록 — codex 는 --codex-roles 의 역할일 때만 */
function allowedProvidersFor(stage) {
  const out = ["claude"];
  if (!noCodex && wantProviders().includes("codex") && codexRoles.includes(stage)) out.push("codex");
  return out;
}
const switchesUsed = {}; // story → 프로바이더 전환 횟수(**스토리당** 상한 1 — 두 벤더 왕복 금지 · 👤 2026-08-29 §5-3)
/** 프로바이더가 실제로 바뀐 전환만 센다 — 한도 사다리 · 가용성 폴백 · 빈 diff 전환 셋 다 같은 장부에 든다.
 *  dev 단계였다면 이어받기 금지(부분 산출물 폐기)까지 여기서 한다(👤 2026-08-29 §5-3). */
function countProviderSwitch(story, stage, nextSpec, why) {
  const from = parseModelSpec(models[stage]).provider;
  const to = (typeof nextSpec === "string" ? parseModelSpec(nextSpec) : nextSpec).provider;
  if (from === to) return false;
  switchesUsed[story] = (switchesUsed[story] ?? 0) + 1;
  note(`   (프로바이더 전환 ${switchesUsed[story]}회째 — ${from}→${to} · ${why} · 스토리당 상한 1)`);
  discardPartialWork(stage, story);
  return true;
}
const hash8 = (s) => createHash("sha1").update(String(s)).digest("hex").slice(0, 8);
const rel = (p) => p.replace(/\\/g, "/").replace(process.cwd().replace(/\\/g, "/") + "/", "");
/** 러너 소비용 STOP 부기 — 어느 프로바이더가 어떤 사유로 멈췄는지(F36: exit 5 만으로는 레인을 모른다) */
function writeExitInfo(info) {
  try { writeFileSync(exitInfoFile, JSON.stringify({ ...info, at: stamp() }, null, 2)); } catch { /* 부기 실패는 배치에 영향 없음 */ }
}

// ---- (U6/U7) 인증 프로브 + 재로그인 대기 ----
const sleepSync = (ms) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(1, ms));

/** 1콜로 인증·한도 상태 확인(--probe-model 지정 시 그 모델, 미지정 = CLI 기본 모델).
 *  "ok" | "auth"(401류) | "limit"(사용량 한도) | "other"(네트워크 등 — 배치를 막지 않음) */
function authProbe() {
  // 프로브 모델 = 명시값 > dev 모델 > CLI 기본. CLI 기본으로만 찌르면 "기본 모델만 한도이고
  // 배치 모델은 멀쩡한" 상황에서 영원히 미복구로 읽는다(2026-08-28 실사고: fable 만 월 한도,
  // dev=opus 는 정상인데 probe=limit 무한 대기).
  // v3: 프로브는 **claude 전용**이다 — dev 가 codex 스펙이면 claude 스펙을 가진 첫 단계 모델(없으면 CLI 기본)로
  //     찌른다("codex" 문자열이 `claude --model` 로 새면 안 된다). codex 인증은 능력 감지(login status)가 본다.
  const claudeModelOf = (m) => { const p = parseModelSpec(m); return p.provider === "claude" ? p.model : null; };
  const effectiveProbeModel = probeModel || claudeModelOf(models.dev) || claudeModelOf(models.review) || claudeModelOf(models.create) || "";
  // (F6/정책 8 · 2026-09-02 2차 리뷰) 종전에는 여기만 `${claudeBin} …` 문자열 + shell:true 였다 —
  // 공백이 든 `C:\Program Files\…\claude.cmd` 는 프로브가 아예 실행되지 않았고, CLAUDE_BIN 주입 경로도 남았다.
  // 실행파일과 argv 를 분리한다(.cmd 심은 spawn-safe 의 전용 cmd.exe 경로 · 메타문자는 실행 전에 거부).
  let res;
  try {
    const file = assertSafePath(claudeBin, "CLAUDE_BIN");
    const argvProbe = ["-p", ...(effectiveProbeModel ? ["--model", assertSafeModel(effectiveProbeModel, "probe 모델")] : [])];
    res = spawnSafe(file, argvProbe, { input: "ok", encoding: "utf8", maxBuffer: 1024 * 1024, timeout: 120000 });
  } catch (e) {
    note(`⚠ 인증 프로브를 실행하지 못했다(${e?.code ?? e?.message}) — 배치는 계속 진행(실패 시 단계에서 판정).`);
    return "other";
  }
  if (res.status === 0) return "ok";
  const out = `${res.stdout || ""}\n${res.stderr || ""}`;
  return classifyFailure(out); // (U8/U8-b) auth | spend | limit | other
}

/** (U7/U8) 복구 폴링 대기(kind: "auth"|"limit"). 복구되면 true, 시한 초과면 false. */
function waitForRecovery(kind, context) {
  if (waitAuthMin <= 0) return false;
  const k = KIND[kind];
  const deadline = Date.now() + waitAuthMin * 60 * 1000;
  note(`⏸ ${k.tag} WAIT — ${context}: ${k.what}. 최대 ${waitAuthMin}분 동안 ${authPollSec}초 간격으로 복구를 기다립니다.`);
  note(`   조치: ${k.fix} — 복구가 확인되면 멈춘 지점부터 자동 재개합니다.`);
  push(`${k.tag} WAIT`, `${context} — ${k.what}. 최대 ${waitAuthMin}분 대기. ${k.fix}`);
  while (Date.now() < deadline) {
    sleepSync(Math.min(authPollSec * 1000, deadline - Date.now()));
    const p = authProbe();
    if (p === "ok") {
      note(`▶ ${k.tag} RECOVERED — 복구 확인. 배치를 재개합니다.`);
      return true;
    }
    note(`   … 아직 미복구 상태(probe=${p}) (다음 확인까지 ${authPollSec}초)`);
  }
  return false;
}

/** 인증·한도 실패 공통 처리: 대기 모드면 복구 시 true(재시도), 아니면 안내 후 exit(3|5). */
function handleFailure(kind, context, logFile, pollable = true) {
  // (U8-b) 지출 한도는 **기다리지 않는다** — 사람이 설정을 바꿔야 풀리므로 폴링은 순수 낭비다.
  // 2026-08-30 실사고: 슬롯마다 30분씩 헛기다리고 STOP 하기를 반복했다.
  // v3(F3): 복구 프로브는 claude 전용이다 — codex 실패를 claude 프로브로 「복구됨」이라 오판하면 5회 헛돈다.
  //   codex 실패는 pollable=false 로 들어와 대기 없이 STOP 한다(러너가 다음 슬롯에 재시도 · 한도 = 레인 전환 신호).
  if (pollable && kind !== "spend" && waitForRecovery(kind, context)) return true;
  const k = KIND[kind];
  if (!pollable) note(`   (codex 는 프로브 대기 없이 STOP — Claude 프로브로 codex 복구를 판정할 수 없다 · 러너가 다음 슬롯에 재시도)`);
  note(`✖ ${k.tag} STOP — ${context}: ${k.what}로 배치를 중단합니다.`);
  note(`   조치: ① ${k.fix} → ② 같은 명령을 그대로 재실행하면 완료 단계는 자동 skip(이어하기).${logFile ? ` log=${logFile}` : ""}`);
  note(`   (다음부터 밤샘 무인 배치는 --wait-auth-min 480 처럼 대기 모드를 켜면 복구만으로 자동 재개됩니다.)`);
  push(`${k.tag} STOP`, `${context} — ${k.what}. ${k.fix} 후 같은 명령 재실행(이어하기).`);
  process.exit(k.exit);
}

// ---- (U9) 스토리 단위 커밋·푸시 (옵트인 · 하드 가드) ----
function git(args, opts = {}) {
  const res = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts });
  return { code: res.status ?? 1, out: `${res.stdout || ""}`, err: `${res.stderr || ""}` };
}
const headSha = () => { const r = git(["rev-parse", "HEAD"]); return r.code === 0 ? r.out.trim() : ""; };
const currentBranch = () => git(["rev-parse", "--abbrev-ref", "HEAD"]).out.trim();
const stashCount = () => git(["stash", "list"]).out.split("\n").filter((l) => l.trim()).length;
/** 워킹트리 지문 — 수리 워커의 사후조건(코드만 고쳐도 「일했다」 · F31) */
const treeFingerprint = () => createHash("sha1").update(git(["diff", "HEAD", "--"]).out + "\n" + git(["-c", "core.quotepath=false", "ls-files", "--others", "--exclude-standard"]).out).digest("hex");
// Content-based: committing the same code does not invalidate its QA; editing any code does.
function codeFingerprint() { return qualityFingerprint(process.cwd()); }

/** (정책 2) 로그·프롬프트에 실리는 모든 명령 출력의 자격증명 **값**을 가린다 — QA·Claude·Codex·repair 공용.
 *  이름(키)은 남긴다(무엇이 새려 했는지는 사람이 알아야 한다). 종전엔 codex 로그에만 걸려 있었다. */
const scrubLog = (t) => redactSecrets(t);
/** (#3 2차 방어 · N2 강화) 원격 ref 스냅샷 — **모든 remote** 의 heads 를 본다.
 *  origin 만 보면 워커가 `git remote add sneak … && git push sneak` 로 빠져나간다. 원격이 없으면 빈 문자열
 *  (비교는 항상 같음 = skip). 조회 실패도 비교 대상 아님(네트워크 없는 밤도 있다) — 다만 실패/성공이
 *  전후로 뒤바뀌면 그 자체가 변화로 잡히지 않게 실패는 그 remote 를 건너뛴다. */
function remoteHeads() {
  const names = git(["remote"]).out.split("\n").map((l) => l.trim()).filter(Boolean);
  if (!names.length) return "";
  const parts = [`remotes ${names.join(",")}`];
  for (const n of names) parts.push(...headsOf(n));
  return parts.join("\n");
}
function headsOf(n) {
  const r = git(["ls-remote", "--heads", n], { timeout: 20000 });
  if (r.code === 0) return r.out.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => `${n} ${l.replace(/\s+/, " ")}`);
  return [`${n} !unreachable`]; // (2026-12-16) 조회 실패 표식 — remoteMoved 가 「실행 전 실패」 remote 를 비교에서 뺀다
}
/** (2026-12-24 BarosOne 24-8 exit 6) 실행 **뒤** 조회가 한 번 실패하면 모든 갈래가 사라진 것처럼 보여 「자기 갈래 삭제」로 STOP 했다 — 못 읽은 원격만 다시 읽는다
 *  (먼저 읽힌 원격의 값은 그대로 둔다 — 다시 읽다 증거를 잃지 않게). 끝내 못 읽으면 종전대로 멈춘다(remoteMoved · 확인 못 한 채 넘어가지 않는다). */
const REMOTE_RETRY_SEC = (process.env.AUTO_REMOTE_RETRY_SEC ?? "5,15,40,120,300").split(",").map(Number).filter((n) => Number.isFinite(n) && n >= 0); // 합 8분
const unreachableOf = (snap) => snap.split("\n").filter((l) => l.endsWith(" !unreachable")).map((l) => l.split(" ")[0]);
function remoteHeadsAfter(before) {
  const was = new Set(unreachableOf(before));
  let snap = remoteHeads();
  for (const sec of REMOTE_RETRY_SEC) {
    const lost = unreachableOf(snap).filter((n) => !was.has(n));
    if (!lost.length) break;
    note(`   ⚠ 실행 뒤 원격 조회 실패(${lost.join(",")}) — ${sec}초 뒤 다시 읽는다`);
    sleepSync(sec * 1000);
    snap = [...snap.split("\n").filter((l) => !lost.some((n) => l === `${n} !unreachable`)), ...lost.flatMap(headsOf)].join("\n");
  }
  return snap;
}
/** (2026-11-11 깃러너) 원격 변화 중 **워커가 낸 것**만 가린다 — 종전엔 문자열 전체 비교라 다른 창·깃러너가
 *  main 이나 새 갈래를 올릴 때마다 워커가 STOP(exit 6)했다. 의심 = ① 원격 이름 목록 변화(sneak remote)
 *  ② 러너 자기 갈래(--branch · 현재 갈래)의 변화 ③ **새로 생긴** 원격 ref 가 이 클론에 이미 있는 커밋을 가리킴
 *  (워커는 로컬 커밋만 올릴 수 있다 · 다른 창의 새 갈래 커밋은 워커 실행 중엔 가져오지 않아 이 클론에 없다). */
function remoteMoved(before, after) {
  // (2026-12-17 BarosBid 1-8 exit 6) 참이면 **무엇이 바뀌었는지** 한 줄(어느 ref 가 어떤 값에서 어떤 값으로)을 돌려준다 — STOP 기록용.
  if (before === after) return "";
  const s7 = (x) => (x ? x.slice(0, 7) : "없음");
  const split = (s) => { const [head, ...rest] = s.split("\n"); const failed = new Set(rest.filter((l) => l.endsWith(" !unreachable")).map((l) => l.split(" ")[0])); return { head, failed, refs: new Map(rest.filter((l) => !l.endsWith(" !unreachable")).map((l) => { const [rem, sha, ref] = l.split(" "); return [`${rem} ${ref}`, sha]; })) }; };
  const a = split(before), b = split(after);
  if (a.head !== b.head) return `원격 이름 목록 ${a.head} → ${b.head}`;
  // (2026-12-16 BarosBid 2-15 exit 6) 실행 **전** 조회가 실패한 remote 는 비교할 기준이 없다 — 종전엔 전 목록이 비어 실행 뒤의
  //   모든 갈래가 「새 ref」가 되고, 이 클론에 있는 커밋을 가리키는 옛 갈래가 전부 「워커가 올린 것」으로 잡혀 STOP 했다.
  //   워커는 전 스냅샷 시점에 끼어들 수 없고, 로컬 커밋·reflog 변화는 localGitFingerprint 가 따로 잡는다.
  const unjudged = (k) => a.failed.has(k.slice(0, k.indexOf(" ")));
  const cur = currentBranch();
  const own = new Set([branchName, cur === "HEAD" ? "" : cur].filter(Boolean).map((x) => `refs/heads/${x}`));
  // (2026-11-11 낮) 실행 전부터 원격에 공개돼 있던 커밋은 워커가 만든 것이 아니다 — 다른 창이 main 위에 커밋 없이
  //   새 갈래만 만들면(예: auto/…-deploy-… = main 커밋 그대로) 이 클론에도 그 커밋이 있어 종전엔 STOP 했다(1-178 실사고).
  const known = [...new Set([...a.refs.values()])].filter((x) => git(["cat-file", "-e", `${x}^{commit}`]).code === 0);
  const workerMade = (sha) => git(["cat-file", "-e", `${sha}^{commit}`]).code === 0
    && git(["rev-list", "-n", "1", sha, ...(known.length ? ["--not", ...known] : [])]).out.trim() !== "";
  for (const [k, sha] of b.refs) {
    if (unjudged(k)) continue;
    const ref = k.slice(k.indexOf(" ") + 1);
    if (own.has(ref) && a.refs.get(k) !== sha) return `자기 갈래 ${k} ${s7(a.refs.get(k))} → ${s7(sha)}`;
    if (!a.refs.has(k) && workerMade(sha)) return `새 ref ${k} → ${s7(sha)}(이 클론에만 있는 커밋 · 실행 전 ref ${a.refs.size}개)`;
  }
  for (const k of a.refs.keys()) if (own.has(k.slice(k.indexOf(" ") + 1)) && !b.refs.has(k)) return b.failed.has(k.slice(0, k.indexOf(" "))) ? `자기 갈래 ${k} ${s7(a.refs.get(k))} → 확인 못 함(원격을 여러 번 다시 읽어도 응답이 없다 · 삭제로 본 것이 아님)` : `자기 갈래 ${k} ${s7(a.refs.get(k))} → 삭제`;
  return "";
}
/** (N2) 로컬 git 이동의 흔적 — HEAD reflog 엔트리 수 + 모든 로컬 ref.
 *  절대경로 git 우회로 `commit → reset` 을 해도 **reflog 는 자란다**(HEAD 값은 원상복구돼도 기록은 남는다).
 *  shim 을 지나친 조작을 사후에 반드시 알아채기 위한 두 번째 눈이다. 저장소가 아니면 빈 문자열. */
function localGitFingerprint() {
  // (2026-09-06) 정본은 providers/git-guard.mjs — 도구 네임스페이스(refs/codex/*)만 빼고 HEAD reflog·heads·tags·remotes·stash 는 그대로 본다.
  return localGitFingerprintFor(process.cwd());
}
/** git-guard 의 shim PATH 에 Windows 셸 고정을 더한 워커 env.
 *  Git for Windows 의 `Git\bin\bash.exe` 래퍼는 시작할 때 `/mingw64/bin:/usr/bin` 을 PATH 앞에 끼워 넣어 shim 을
 *  지나친다(2026-09-02 실측). PATH 순서를 지키는 `Git\usr\bin\bash.exe` 로 워커 셸을 못 박는다. */
function workerEnvWithGuard(guard) {
  // (H3 · 2026-09-02 3차 리뷰) 절대경로 git 은 shim 을 지나친다 — 그래서 **원격에 인증할 수단 자체**를 없앤다.
  //   GIT_CONFIG_* 로 credential.helper/core.askpass/http.proxy 무효화 · GIT_ASKPASS·SSH_AUTH_SOCK·
  //   GIT_SSH_COMMAND·GH_TOKEN·`*_TOKEN`/`*_SECRET`·프록시 제거 · SSH 는 BatchMode+IdentitiesOnly+없는 키.
  //   GIT_ALLOW_PROTOCOL=none · GIT_TERMINAL_PROMPT=0 은 그대로 유지된다(stripRemoteCredentials 가 다시 심는다).
  const stripped = stripRemoteCredentials(guard.env);
  const env = { ...stripped.env };
  if (stripped.removed.length) note(`   🔒 워커 env 에서 원격 인증 수단 ${stripped.removed.length}건 제거(${stripped.removed.slice(0, 6).join(", ")}${stripped.removed.length > 6 ? " …" : ""})`);
  if (process.platform === "win32" && guard.realGit) {
    let d = dirname(guard.realGit);
    for (let i = 0; i < 3 && d && d !== dirname(d); i++) {
      const bash = join(d, "usr", "bin", "bash.exe");
      if (existsSync(bash)) { env.SHELL = bash; env.CLAUDE_CODE_GIT_BASH_PATH = bash; break; }
      d = dirname(d);
    }
  }
  return env;
}
let treeWasClean = false; // ensureBranch 의 dirty 검사를 통과했을 때만 true — 벤더 전환 시 부분 산출물 폐기의 전제
/** 벤더 전환 시 부분 산출물 폐기(👤 2026-08-29 §5-3 「이어받기 금지」) — 시작 트리가 clean 이었을 때만 되돌린다.
 *  수동 실행(커밋 없음)은 사람의 변경이 섞여 있을 수 있어 건드리지 않는다(사유를 남긴다). */
function discardPartialWork(stage, story) {
  if (stage !== "dev") return;
  if (!treeWasClean) { note(`   (부분 산출물 폐기 생략 — 시작 트리 clean 검증 없음(수동 실행) · 다음 워커가 현재 트리 위에서 시작)`); return; }
  git(["checkout", "--", "."]);
  git(["clean", "-fdq", "-e", "_bmad-output/implementation-artifacts/auto-pipeline-logs"]);
  note(`   ↺ [${story}] 벤더 전환 — 이전 워커의 부분 산출물 폐기(HEAD 로 되돌림 · 이어받기 금지)`);
}
// 커밋 금지 경로(스테이징 후 검출 → 전체 unstage + STOP). auto-pipeline-logs/ 의 **추적 중인** .log 변경은 정식 산출물이라 허용 —
// 단 **새** 산출 로그는 commitStory 가 스테이징에서 뺀다(2026-10-28 러너 .git 10GB 실사고 · worktree-refresh.unstageNewLogArtifacts · 장부만 추적).
const DENY_PATH_RE = /(^|\/)(\.env(\..*)?$|.*\.local\.[^/]+$|scratch-[^/]*$|.*\.(pem|key|p12|pfx)$|.*secrets?\.(json|ya?ml)$)/i;
const DENY_LOG_RE = /\.log$/i;
// 스테이징 diff 추가 줄의 시크릿 패턴(값이 실제로 붙은 형태만 — 이름·정규식 정의는 통과)
const SECRET_RES = [
  /sb_secret_[A-Za-z0-9_-]{8,}/,
  // sb_publishable_ 는 공개 키(VITE_ 공개값)라 시크릿이 아니다 — 2026-08-17 밤샘 배치에서 스토리 문서의 뮤테이션 예시값에 오탐 STOP(1.5h 손실) → 제외
  // `env.X`·`process.env.X`·`import.meta.env.X` 는 값이 아니라 참조 — 2026-10-01 STOP 잔여물 보존 실패(38시간 정지) → 제외
  /(CLOUDFLARE_API_TOKEN|CF_API_TOKEN|OPENAI_API_KEY|SUPABASE_ACCESS_TOKEN|SUPABASE_SERVICE_ROLE_KEY|OUTBOX_DISPATCH_SECRET|AWS_SECRET_ACCESS_KEY)\s*[=:]\s*['"]?(?!(?:process\.|import\.meta\.)?env\.)(?=[A-Za-z0-9_\-/+.]*[0-9])[A-Za-z0-9_\-/+.]{16,}/,
  /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/,
  /sk-[A-Za-z0-9]{24,}/,
  /AKIA[0-9A-Z]{16}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];
// 엔진 자신의 로그(auto-pipeline-logs/)는 이전 배치의 마지막 줄이 미커밋으로 남는 것이 정상 — dirty 판정에서 제외
function trackedDirty() {
  return git(["status", "--porcelain", "--untracked-files=no"]).out
    .split("\n").filter((l) => l.trim() && !l.includes("auto-pipeline-logs/")).join("\n").trim();
}
/** (#4) 무인 커밋이 허용되는 자리인가 — detached HEAD(러너 워크트리 landing) 또는 `auto/*` 브랜치.
 *  main·일반 브랜치에 무인 배치가 직접 커밋하는 경로는 없다(정본은 사람 머지). */
const COMMIT_PLACE_MSG = "무인 커밋은 auto/* 또는 detached worktree 에서만";
function commitPlaceOk(cur) {
  return cur === "HEAD" || /^auto\//.test(cur) || (branchName && cur === branchName);
}
function ensureBranch() {
  if (dryRun) return;
  const dirty = trackedDirty();
  if (!doCommit) {
    // 수동(커밋 없음) 실행도 시작 트리가 clean 이면 벤더 전환 시 부분 산출물을 폐기한다(검증표 #2 보완).
    // 사람의 미커밋 변경이 섞여 있으면 종전대로 건드리지 않는다.
    treeWasClean = !dirty;
    return;
  }
  if (dirty) {
    note("✖ COMMIT GUARD STOP — --commit 은 시작 시점 작업 트리가 clean 이어야 한다(추적 파일 변경 존재 → 이전 작업이 스토리 커밋에 섞인다). 먼저 사람이 커밋/정리.");
    push("COMMIT GUARD STOP", "시작 시 작업 트리 dirty — 사람 정리 후 재실행");
    process.exit(6);
  }
  treeWasClean = true;
  const cur = git(["rev-parse", "--abbrev-ref", "HEAD"]).out.trim();
  if (!branchName) {
    // `--commit` 만 주면 종전에는 **현재 브랜치**(main 포함)에 그대로 커밋했다(codex-review-r1 #4).
    if (!commitPlaceOk(cur)) {
      note(`✖ COMMIT GUARD STOP — ${COMMIT_PLACE_MSG}. 현재 위치=${cur} · --branch auto/<이름> 을 주거나 러너의 detached 워크트리에서 실행하세요.`);
      push("COMMIT GUARD STOP", `${COMMIT_PLACE_MSG} — 현재 ${cur}`);
      process.exit(6);
    }
    note(`ℹ --commit: ${cur === "HEAD" ? "detached HEAD(워크트리 landing 모드)" : `현재 브랜치(${cur})`}에 스토리 단위 커밋(푸시 없음).`);
    return;
  }
  if (cur === branchName) { note(`ℹ 브랜치 ${branchName} (현재)`); return; }
  // 엔진 자기 로그(auto-pipeline-logs/) 의 미커밋 churn 이 브랜치 이동(switch/-C)을 통째로 막는다 —
  // 실사고: 이 실패로 워크트리가 낡은 커밋에 갇혀 옛 코드로 편성이 돌았다. 로그는 버려도 되는 churn.
  git(["checkout", "--", "_bmad-output/implementation-artifacts/auto-pipeline-logs"]);
  const exists = git(["rev-parse", "--verify", "--quiet", `refs/heads/${branchName}`]).code === 0;
  // 기존 브랜치 팁이 이미 HEAD 의 조상(=전부 머지됨)이면 낡은 팁을 버리고 HEAD 에서 다시 딴다 —
  // 실사고: 저녁에 main 으로 머지된 auto/<날짜> 의 낡은 로컬 팁을 그대로 switch 해, 밤 배치가
  // 그 뒤의 사람 확정 커밋이 없는 어제 트리 위에서 돌았다. 미머지 커밋이 있으면 종전대로 보존 전환.
  const mergedIn = exists && git(["merge-base", "--is-ancestor", branchName, "HEAD"]).code === 0;
  const r = exists && !mergedIn ? git(["switch", branchName]) : git(["switch", "-C", branchName]);
  if (r.code !== 0) { note(`✖ COMMIT GUARD STOP — 브랜치 전환 실패: ${r.err.trim()}`); process.exit(6); }
  note(`ℹ 브랜치 ${exists ? (mergedIn ? "재기점(HEAD)" : "전환") : "생성"}: ${branchName} (base=${cur})`);
}
/** (2026-09-03 👤 「무료 운영 안전장치 ②」) 엔진의 **유일한** push 경로 — ref 를 push 직전에 다시 검사한다.
 *  main·보호 이름·refspec(`HEAD:main`)·현재 브랜치 불일치 = 즉시 exit 6(밀지 않는다). 인자 파싱 시점의
 *  `--branch auto/…` 검사는 그 뒤의 브랜치 전환·설정 오류를 못 잡는다 — GitHub Free 는 서버가 main 을 보호하지
 *  못하므로(2026-09-03 실측 · 룰셋 API 403) 여기가 마지막 문이다. 반환값 = push 성공 여부. */
function enginePush(label) {
  const r = safeGitPush({ ref: branchName });
  if (r.verdict) {
    note(`✖ PUSH GUARD STOP — ${label}${r.verdict}. 정본 main 은 사람 승인 머지로만 바뀐다.`);
    push("PUSH GUARD STOP", `${label}${r.verdict}`);
    process.exit(6);
  }
  if (!r.ok) {
    note(`⚠ ${label}git push 실패(계속): ${r.out.trim().split("\n").slice(-1)[0]}`);
    push("PUSH FAILED", `${label}push 실패 — 아침에 사람 재시도`);
    return false;
  }
  return true;
}
function commitStory(story, stagesDone) {
  if (!doCommit) return null;
  if (dryRun) { note(`   (dry-run) commit [${story}] paths=${commitPaths.length} push=${doPush}`); return null; }
  const verified = finalizeManifest(story, null);
  if (verified?.completion?.verdict !== 'ready' || verified?.quality?.codeFingerprint !== codeFingerprint()) { holdStory(story); process.exit(1); }
  // (#4) 커밋 시점에도 자리를 다시 본다 — 시작 후 위치가 바뀌었으면(워커 조작·외부 개입) 커밋하지 않는다.
  const place = git(["rev-parse", "--abbrev-ref", "HEAD"]).out.trim();
  if (!commitPlaceOk(place)) {
    note(`✖ COMMIT GUARD STOP — [${story}] ${COMMIT_PLACE_MSG}. 커밋 시점 위치=${place} — 커밋·푸시 취소.`);
    push("COMMIT GUARD STOP", `[${story}] ${COMMIT_PLACE_MSG} — 현재 ${place}`);
    process.exit(6);
  }
  git(["reset", "-q"]);
  // 존재하지 않는 pathspec 이 하나라도 있으면 git add 전체가 중단되므로 실존 경로만 넘긴다
  const paths = commitPaths.filter((p) => existsSync(p));
  if (paths.length === 0) { note(`ℹ [${story}] 커밋 화이트리스트 경로가 하나도 없음 — 커밋 생략.`); return null; }
  const add = git(["add", "-A", "--", ...paths]);
  if (add.code !== 0) note(`⚠ [${story}] git add 경고: ${add.err.trim().split("\n")[0]}`);
  // (2026-10-28 러너 .git 10GB 실사고) 화이트리스트가 `_bmad-output` 전체를 담아 라운드마다 수 MB 의 새 .log/.json 이 스토리 커밋에 쓸려 왔다 —
  // 새 산출 로그(장부 제외)는 뺀다. 실패하면 종전대로 실린다(저장소가 붓는 문제일 뿐 커밋의 안전 검사와는 무관 · 경고만).
  const artifacts = unstageNewLogArtifacts({ cwd: process.cwd() });
  if (artifacts.failed) note(`⚠ [${story}] 산출 로그 unstage 실패(종전대로 커밋에 실림): ${artifacts.failed}`);
  else if (artifacts.dropped.length) note(`   ℹ [${story}] 산출 로그 ${artifacts.dropped.length}건은 커밋에서 제외(auto-pipeline-logs/ 새 파일 · 장부만 추적)`);
  const staged = git(["diff", "--cached", "--name-only"]).out.split("\n").map((l) => l.trim()).filter(Boolean);
  if (staged.length === 0) { note(`ℹ [${story}] 커밋할 변경 없음(스테이징 0).`); return null; }
  const denied = staged.filter((f) => DENY_PATH_RE.test(f) || (DENY_LOG_RE.test(f) && !f.includes("auto-pipeline-logs/")));
  if (denied.length) {
    git(["reset", "-q"]);
    note(`✖ COMMIT GUARD STOP — [${story}] 금지 경로가 스테이징됨: ${denied.join(", ")} (커밋·푸시 취소, 사람 확인 필요)`);
    push("COMMIT GUARD STOP", `[${story}] 금지 경로 ${denied.length}건 — 사람 확인 필요`);
    process.exit(6);
  }
  const diff = git(["diff", "--cached", "--unified=0"]).out;
  const added = diff.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  const hits = [];
  for (const line of added) for (const re of SECRET_RES) if (re.test(line)) { hits.push(line.slice(0, 80)); break; }
  if (hits.length) {
    git(["reset", "-q"]);
    note(`✖ SECRET STOP — [${story}] 스테이징 diff 에 시크릿 패턴 ${hits.length}건(첫 줄: ${hits[0].replace(/[A-Za-z0-9_-]{12,}/g, "***")}). 커밋·푸시 취소. 사람이 값 제거·키 폐기 여부 판단.`);
    push("SECRET STOP", `[${story}] 스테이징에 시크릿 패턴 — 커밋 취소, 사람 확인 필요`);
    process.exit(6);
  }
  const msg = `auto(${story}): ${stagesDone.join("+")} 완료 — qa GREEN · 리뷰 findings 는 스토리 파일 참조\n\n[auto-story-pipeline] 무인 배치 커밋(스토리 단위). 정본 반영은 사람 머지.\n\nCo-Authored-By: Claude Fable 5 <noreply@anthropic.com>`;
  const c = git(["commit", "-q", "-m", msg]);
  if (c.code !== 0) { note(`⚠ [${story}] git commit 실패: ${c.err.trim().split("\n")[0]} — 계속 진행(사람 확인)`); return null; }
  const sha = git(["rev-parse", "--short", "HEAD"]).out.trim();
  note(`   ✔ commit ${sha} (${staged.length} files)`);
  if (doPush && deferPush) {
    // (N1) 통합 게이트가 남아 있다 — 지금 밀면 RED 조합이 원격에 남는다. 커밋은 로컬 auto/* 에만 둔다.
    pendingPush = true;
    note(`   ⏸ push 보류 — 배치 ${e2eCmd ? "e2e" : "통합 게이트"} 통과 후 1회만 민다(로컬 ${branchName} 에는 커밋됨).`);
  } else if (doPush) {
    if (enginePush(`[${story}] `)) note(`   ✔ push origin/${branchName}`);
  }
  return sha;
}
/** (N1) 배치 통합 게이트 GREEN 뒤의 **단 한 번**의 push. RED 면 절대 불리지 않는다(호출부가 그 전에 exit 1). */
function pushDeferred() {
  if (!deferPush || !pendingPush || dryRun) return;
  if (enginePush("보류했던 ")) note(`   ✔ push origin/${branchName} (배치 게이트 GREEN 뒤 1회 · 스토리별 push 없음)`);
  pendingPush = false;
}

// ---- 단계별 프롬프트 (비대화형 + 가드레일 명시) ----
// GUARD는 프로젝트 중립 — 프로젝트 특화 제약(법정 보수성·보호 파일 등)은 실행 cwd의
// 프로젝트 CLAUDE.md가 nested 인스턴스에 자동 로드되어 주입된다(계층화 원칙, 2026-08-08).
const GUARD = "[비대화형] 승인/질문 없이 합리적 기본값으로 끝까지 진행하라. ⚠️ git commit·push 절대 금지. 프로젝트 CLAUDE.md에 명시된 절대 제약(보호 파일·보수성 규칙)을 최우선 준수하라. 임시 파일(diff 덤프·qa 로그 등)은 저장소 루트가 아니라 _bmad-output/implementation-artifacts/auto-pipeline-logs/ 아래에만 써라 — 루트 스크래치는 다음 배치를 dirty STOP 시킨다(실사고 반복). 끝나지 않는 명령(tail -f/-F·watch·dev 서버)을 백그라운드로 남기지 마라 — 로그는 명령이 끝난 뒤 tail -n 으로 읽어라(남은 고아 tail 이 러너 슬롯을 멈춘 실사고 2026-12-16).";
// 자율운전 문단 — dev/review 에 덧붙는다(guarded 에서는 빈 문자열 = 종전 프롬프트 바이트 동일).
// 결정은 「대기」가 아니라 「추천안 채택 + 근거 기록」이고, 사람은 인박스 「🔵 사후 확인」에서 되돌릴 수 있다.
const AUTO_DEV = FULL ? " [자율운전] 열린 [Review][Decision] 이 있으면 결정 대기로 멈추지 말고 ⭐/추천 표시가 있는 안을(없으면 되돌리기 가장 싼 안을) 채택해 구현하고, 그 줄을 `- [x] ~~원문~~ — ✅ AI 결정(YYYY-MM-DD · 선택 · 사후 확인)` 로 닫은 뒤 _bmad-output/implementation-artifacts/DECISIONS-INBOX.md 의 H1 바로 아래에 `## 🔵 사후 확인 — AI 결정 <스토리 짧은키> (<날짜>)` 절로 무엇/선택/근거/대안/되돌리는 방법을 적어라(사람이 사후 확인한다). 사람 게이트(「사람 게이트」·「승인자」·👤 표기) Task 는 그대로 두고 나머지를 전부 끝내라." : "";
const AUTO_REVIEW = FULL ? " [자율운전] Decision 을 남길 때는 각 Decision 에 ⭐추천안과 되돌리는 비용을 함께 적어라 — 다음 라운드(replan/dev)가 추천안을 채택하고 사람은 사후 확인한다." : "";
// 리뷰 정책 문단(👤 2026-09-07 「리뷰 횟수 최적화」 · 09-01 리뷰 라운드 중단 지침 ②③④ 의 집행판 — Codex 지시문(providers/codex.mjs)과 같은 4원칙).
// 종전 지시문은 「적대적으로」뿐이라 리뷰어가 매 라운드 취향·스타일 지적 10~20건을 만들었고(11-6 6차 · 11-7 11차), 심각도 표기가 없어
// 엔진이 high 와 low 를 구분하지 못했다(열린 Patch 100건 중 표기 5건 실측).
const REVIEW_POLICY = (s) => {
  let n = 1;
  try { const sf = findStoryFile(s); if (sf) n = countReviewRounds(readFileSync(sf, "utf8")).reviewsAll + 1; } catch { /* 스토리 없음 = 1차 */ }
  const tail = deferTailFromRound > 0
    ? `${deferTailFromRound}차부터 엔진이 high 가 아닌 Patch 를 자동 이월(⏭️ Defer · 이월 금지 5범주 제외)하고 done 을 허용한다 — ${n >= deferTailFromRound ? "지금이 그 라운드다: " : ""}정말 막아야 할 것만 high 로 낸다.`
    : "꼬리 이월 정책은 꺼져 있다.";
  const again = n >= 2 ? ' [재검토 규율] 앞선 라운드를 먼저 읽는다. 새로 내는 Patch 는 앞선 지적이 실제로 안 고쳐진 것 · 이번 수리가 만든 회귀 · high(이월 금지 5범주 포함)뿐이다 — 앞선 라운드에 없던 medium·low 는 Optional 로 적는다. 새 중대 결함(high)은 몇 차든 반드시 낸다.' : '';
  return `${again} [리뷰 정책 · 2026-09-07] 이 스토리는 ${n}차 리뷰다. ① 정확성·명시 요구사항(AC·Dev Notes 제약)에 영향을 주는 것만 \`- [ ] [Review][Patch][high|medium|low] <제목> [file:line] — <상세>\` 또는 \`- [ ] [Review][Decision] …\` 으로 낸다 — 심각도 표기는 필수(high = AC 실패·데이터 오염·사용자 차단 · 표기 없는 Patch 는 medium 으로 본다). ② 취향·스타일·과잉 방어·리팩터링 제안은 \`- [x] [Review][Optional] <제목> — ⏭️ optional(정확성·명시 요구사항 영향 없음)\` 로 적는다. ③ 이번 diff 가 만든 회귀가 아닌 기존 문제는 \`- [x] [Review][Defer] <제목> [file:line] — ⏭️ deferred, pre-existing\` 으로 분리한다. ④ 보안·권한 / 개인정보 / 데이터 손실·복구 / 결제·청구 / 외부 발송·배포 안전장치에 닿는 지적은 Patch/Decision 으로 내되 **심각도를 high 로 매기고 줄 끝에 \`[5범주]\` 표식을 붙인다**(엔진은 이 표식·해당 파일 경로·5범주 어휘 중 하나만 있어도 이월하지 않는다 — 에둘러 쓰지 말고 범주를 그대로 적어라). ⑤ 발견 0건이면 억지로 만들지 말고 \`- ✅ Clean review — 발견 0건\` 한 줄만 남긴다. ⑥ ${tail} ⑦ 이번 라운드 기록은 스토리 파일 Tasks 절 안에 **반드시 새 헤딩 \`### Review Findings — ${n}차 (${today()} · bmad-code-review)\`** 을 열고 그 아래에 적는다 — 엔진이 이 헤딩으로 라운드를 세고 꼬리 정책을 적용한다(헤딩 없이 기존 절에 덧붙이면 라운드가 0 으로 남아 상한·이월이 작동하지 않는다 · 2-25 실사고).`;
};
const prompts = {
  create: (s) => `/bmad-create-story ${s}\n\n${GUARD} 스토리 스펙(AC·파일 그라운딩)을 작성·저장하고 종료.`,
  dev: (s) => `/bmad-dev-story ${s}\n\n${GUARD} 구현 후 검증까지 자동 실행.${AUTO_DEV}${FULL ? ` [검사 관문] ${GATES_BRIEF.join(' ')}` : ''}`,
  review: (s, excluded = []) => `/bmad-code-review ${s}\n\n${GUARD} 다른 LLM 관점에서 적대적으로. findings 리포트만 작성(코드 자동수정·commit 금지).${REVIEW_POLICY(s)} ⚠️ 판정은 발견 0건·재오픈 불요 결론이어도 **반드시 스토리 파일의 Review Findings 절에 라운드 기록으로 기재**하라 — stdout 채팅 보고만 하고 파일을 안 쓰면 엔진이 산출물 부재(NO-OP exit 4)로 실패 처리한다(실사고 3회).${AUTO_REVIEW} ${foreignScopeBrief(excluded)}`,
  // replan — 시니어 개발 기획자 재계획(자율운전 · 2026-09-03). 스토리 md·인박스·sprint-status 만 쓴다(코드 0줄).
  replan: (s) => [
    `[REPLAN] 스토리 ${s} 재계획 — 너는 시니어 개발 기획자다. 결정이 필요한 항목은 스스로 판단해 기록하고(사람은 인박스에서 사후 확인한다) 스토리 파일(_bmad-output/implementation-artifacts/${s}*.md)을 갱신하라. 코드는 고치지 않는다.`,
    "",
    GUARD,
    "",
    "절차:",
    "1) 스토리 파일 · epics.md 의 해당 절 · 열린 [Review][Patch]/[Review][Decision] · Dev Agent Record · Status 를 읽는다.",
    "2) 열린 `- [ ] [Review][Decision]` 마다: ⭐/추천 표시가 있는 안을, 없으면 되돌리기 가장 싼 안을 고른다. 그 줄을 `- [x] ~~<원문>~~ — ✅ AI 결정(<YYYY-MM-DD> · <선택> · 사후 확인)` 로 바꾸고, _bmad-output/implementation-artifacts/DECISIONS-INBOX.md 의 H1 바로 아래에 `## 🔵 사후 확인 — AI 결정 <스토리 짧은키 예 2.16> (<날짜>)` 절을 추가해 결정마다 「무엇 / 선택 / 근거 / 대안 / 되돌리는 방법」을 적는다.",
    "3) 열린 `- [ ] [Review][Patch]` 가 있는데 Tasks/Subtasks 절에 미완 기계 Task 가 없으면, Tasks 절 끝에 `### 회수 라운드 <날짜>` 소제목과 각 Patch 를 고치는 구체적 `- [ ] ` Task 를 적는다(「사람 게이트」·「승인자」·👤 표기는 쓰지 않는다 — 그 표기는 사람만 풀 수 있다는 뜻이다).",
    "4) 「재투입 금지」·「마지막 구현 라운드」 표기나 아래 힌트가 있으면 같은 방법을 반복하지 말고 접근을 바꾼다(스토리를 더 작은 Task 로 쪼개기 · 단순화 · 다른 구현 경로) — `### Replan <날짜>` 절에 무엇을 왜 바꿨는지 적는다.",
    "5) 사람만 풀 수 있는 것(자격증명·시크릿 · 운영 DB 적용 · 외부 승인 · epics/PRD 가 답하지 않는 제품 범위)이 남은 일의 **전부**일 때만, 제목 바로 아래에 한 줄 `BLOCKED-ON-HUMAN: <정확한 질문 하나> — 풀리는 조건: <무엇이 풀리면 되는지>` 를 적고 Task 를 지어내지 않는다.",
    "6) Task 를 추가했으면 `Status: in-progress`, 남은 일이 리뷰뿐이면 `Status: review` 로 두고 sprint-status.yaml 의 같은 키도 맞춘다.",
    "7) 바꾼 것이 없으면 안 된다 — 위 2~5 중 하나는 반드시 파일에 남아야 한다(그렇지 않으면 엔진이 무변경으로 실패 처리한다).",
    replanHint ? `\n힌트(러너): ${replanHint}` : "",
  ].join("\n"),
  // mockup — AI 목업 초안(자율운전). 사람은 사후에 approved/rejected 만 정한다.
  mockup: (s) => [
    `[MOCKUP] 스토리 ${s} 새 화면 목업 초안 — /baro-design 스킬을 사용해 이 스토리의 AC 가 요구하는 새 화면마다 목업 HTML 을 만든다.`,
    "",
    GUARD,
    "",
    `- 파일: ${mockupsDir}/story-<에픽>-<번호>-<화면-slug>.html (확정 디자인 시스템 DESIGN.md·EXPERIENCE.md 준수 · 스토리 파일의 AC·Dev Notes 근거).`,
    `- 만든 파일마다 ${mockupVerdicts} 의 items 에 항목을 추가한다: { "verdict": "pending", "story": "<에픽>.<번호>", "note": "AI 초안(<날짜> · 사후 확인 — 사람이 approved/rejected 로 바꾼다)" } — 기존 항목은 보존하고 유효한 JSON 을 유지한다(이 장부에 없는 목업은 편성기가 보지 못한다).`,
    "- 스토리 파일 Dev Notes 에 목업 파일 경로를 한 줄 적는다.",
  ].join("\n"),
};

// ---- (P2) Codex 리뷰 재료 — 이번 라운드 diff 를 파일로 만든다(대상: 워킹트리 vs HEAD · 비면 baseline..HEAD) ----
// 미추적 파일을 unified diff 로 만든다(텍스트만 · 1MB 상한 · 바이너리 제외 · Windows `NUL` 함정 없음).
// 리뷰 diff 와 무결성 diff(#8) 가 같은 재료를 쓴다 — 새로 만든 테스트 파일의 `.only` 를 둘 다 본다.
const UNTRACKED_MAX_BYTES = 1024 * 1024;
function untrackedUnifiedDiff(p) {
  let buf;
  try {
    const st = statSync(p);
    if (!st.isFile() || st.size > UNTRACKED_MAX_BYTES) return "";
    buf = readFileSync(p);
  } catch { return ""; }
  if (buf.includes(0)) return ""; // 바이너리
  const lines = buf.toString("utf8").split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  if (lines.length === 0) return "";
  return [
    `diff --git a/${p} b/${p}`, "new file mode 100644", "--- /dev/null", `+++ b/${p}`,
    `@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`), "",
  ].join("\n");
}
const splitLines = (s) => String(s).split("\n").map((l) => l.trim()).filter(Boolean);
/** 민감 경로를 **pathspec 단계에서** 제외한 tracked diff — 이름 목록은 호출부가 준다(#1). */
// 엔진 장부(auto-pipeline-logs)는 리뷰 대상이 아니다 — 경로 단계에서 항상 뺀다. 종전엔 정지·재개 직후 장부 3파일만 달라져
// 「작업 트리 vs HEAD 가 비지 않음」이 되고, 리뷰어가 로그만 든 diff 를 받아 「구현 변경이 없다」는 Decision 을 남겨
// T7 STOP 이 연쇄했다(2026-09-26 22:4x 4-12·4-14·4-15 마감 재검수 실사고). 장부를 빼고 나서 비면 아래 baseline..HEAD 폴백이 탄다.
const LEDGER_DIR = "_bmad-output/implementation-artifacts/auto-pipeline-logs";
const isLedgerPath = (f) => String(f).replace(/\\/g, "/").includes("auto-pipeline-logs/");
function trackedDiffExcludingSensitive(names, ref) {
  const excl = [...names.filter(isSensitivePath).map((f) => `:(exclude,top)${f}`), `:(exclude,top)${LEDGER_DIR}`];
  const base = ref ? [ref] : ["HEAD"];
  return git(["diff", ...base, "--", ":(top)", ...excl]).out;
}
/** 커밋된 라운드(ownOnly 가 실제로 적용된 경우) 전용 — 범위 안 경로만 pathspec 으로 뽑는다(2026-11-12 7-23 후속).
 *  종전엔 baseline..HEAD 전체를 뽑은 뒤 본문 단계에서 빼서 표식 줄 수백 개 + 공용 기록 문서 본문(sprint-status 85KB·deferred-work 49KB —
 *  대부분 다른 스토리 변경)이 남아 덤프가 343KB → 검토자가 Read 로 못 열고 Bash 로만 봄 → 열람 근거 5/6. quotepath=false = 한글 경로 표기 보호. */
function trackedDiffForPaths(paths, ref) {
  const keep = paths.filter((f) => !isSensitivePath(f) && !isLedgerPath(f)).map((f) => `:(top,literal)${f}`);
  if (!keep.length) return "";
  return git(["-c", "core.quotepath=false", "diff", ref, "--", ...keep]).out;
}

// (2026-10-02 5-18·4-18 오귀속 실사고) 리뷰 범위 좁히기 — 「이 스토리 File List 밖 + 경로에 스토리 키 없음 + 다른 활성 스토리 File List 소유」만 뺀다.
// 순수 판정은 review-scope.mjs · 여기는 파일 읽기와 fail-open 만 한다(어떤 오류도 리뷰를 막지 않는다 — 종전 전체 범위 + 경고 1줄).
function scopeReviewFiles(story, storyFile, files, ownOnly = false) {
  const warn = (m) => note(`⚠ [${story}] review: ${m}`);
  try {
    const readStory = (key) => { const f = findStoryFile(key); return f ? { key: basename(f, ".md"), file: rel(f), text: readFileSync(f, "utf8") } : null; };
    const s = safeReviewScope({
      files, story, ownKey: storyFile ? basename(storyFile, ".md") : story,
      ownText: storyFile ? readFileSync(storyFile, "utf8") : null,
      sprintText: existsSync(sprintStatusFile) ? readFileSync(sprintStatusFile, "utf8") : null,
      readStory, ownOnly, rereview: state.rereview?.[story] ?? [],
    }, warn);
    if (s.fallback && s.fallback !== "오류") warn(`리뷰 범위를 좁히지 않았다(${s.fallback}) — 종전 전체 범위로 리뷰한다`);
    return s;
  } catch (e) {
    warn(`리뷰 범위 좁히기 실패(${e?.message ?? e}) — 종전 전체 범위로 리뷰한다`);
    return { kept: [...files], excludedByOwner: [], excludedOutside: [], owners: [], fallback: "오류" };
  }
}

function collectReviewDiff(story, storyFile, scoped) {
  let excludedByOwner = [], excludedOutside = [], owners = [], strict = false;
  // 이번 단계의 변경 파일 → 남길 집합(scoped=false 면 전부) · ownOnly = 커밋된 라운드(baseline..HEAD)는 자기 File List 로 한정(2026-11-12 7-23)
  const narrow = (list, ownOnly = false) => {
    if (!scoped || !list.length) return new Set(list);
    const s = scopeReviewFiles(story, storyFile, list, ownOnly);
    excludedByOwner = s.excludedByOwner; excludedOutside = s.excludedOutside ?? []; owners = s.owners; strict = Boolean(s.strict);
    return new Set(s.kept);
  };
  // 뺀 파일은 pathspec 이 아니라 diff 본문 단계에서 절째 들어낸다(파일 수가 많아도 명령줄 길이와 무관)
  const dropOwned = (diff) => {
    if (!excludedByOwner.length && !excludedOutside.length) return diff;
    const dropped = new Map(excludedByOwner.map((e) => [e.file.replace(/\\/g, "/"), e.owner]));
    const outside = new Set(excludedOutside.map((f) => f.replace(/\\/g, "/")));
    return dropFileSections(diff, (p) => dropped.has(p) || outside.has(p),
      (p) => dropped.has(p) ? `[리뷰 범위 밖 — 다른 활성 스토리(${dropped.get(p) ?? "?"}) 소유: ${p}]` : `[리뷰 범위 밖 — 이 스토리 File List 밖(커밋된 라운드): ${p}]`);
  };
  // 리뷰 diff 에 자격증명이 실리면 그대로 외부 벤더로 나간다 — gitignore·추적 여부와 무관하게 env·키·시크릿
  // 파일은 ① pathspec 제외 ② unified diff 에서 파일 섹션째 제거 ③ 최종 확정 후 값 마스킹, 셋을 모두 건다
  // (2026-09-02 codex-review-r1 #1: 종전에는 `git diff HEAD` 본문에 추적된 `.env.production` 이 그대로 실렸다).
  const allNames = splitLines(git(["-c", "core.quotepath=false", "diff", "--name-only", "HEAD", "--"]).out).filter((f) => !isLedgerPath(f));
  const untracked = splitLines(git(["-c", "core.quotepath=false", "ls-files", "--others", "--exclude-standard"]).out)
    .filter((f) => !f.includes("auto-pipeline-logs/") && !isSensitivePath(f));
  let keep = narrow([...allNames, ...untracked]);
  let names = allNames.filter((f) => keep.has(f));
  let diff = names.length ? dropOwned(trackedDiffExcludingSensitive(allNames)) : "";
  let files = names.filter((f) => !isSensitivePath(f));
  let untrackedDiff = "", untrackedFiles = [];
  for (const f of untracked) {
    if (!keep.has(f)) continue;
    const d = untrackedUnifiedDiff(f);
    if (d) { untrackedDiff += `\n${d}`; untrackedFiles.push(f); }
  }
  diff += untrackedDiff; files.push(...untrackedFiles);
  let targetRef = `워킹트리 vs HEAD(${headSha().slice(0, 7)})`;
  // (2026-12-17 BarosBid 2-5 R9 실사고) 구현이 STOP 보존 커밋으로 먼저 커밋되고 워킹트리엔 문서(_bmad-output/**)만 남으면
  // 종전엔 「워킹트리 vs HEAD」 문서 3개만 리뷰로 가 구현 5파일이 빠졌다(7·8차 같은 지적 반복) — 이때도 baseline 부터 워킹트리까지 본다.
  const docsOnly = files.length > 0 && files.every((f) => isSharedDocPath(f));
  if ((!diff.trim() || docsOnly) && storyFile) {
    // 이미 커밋된 라운드(재검수 등) — 스토리 frontmatter 의 baseline_commit 부터 HEAD 까지. 폴백 경로도 같은 규율이다
    // (종전에는 여기서 마스킹 **이후**에 원문 diff 로 덮어써 `sk-…`·URL 자격증명이 그대로 나갔다).
    // baseline_commit 이 없으면 그 스토리 파일을 처음 추가한 커밋의 부모를 쓴다 — 스토리 작업은 파일 등재 뒤에만 생기므로 그 부모..HEAD 가
    // 이 스토리의 변경 전부를 덮는다(2026-11-15 1-193 실사고: 기록 정리 스토리가 baseline 없이 만들어져 리뷰 대상 0 → exit 4 가 매 슬롯 반복).
    let base = /^baseline_commit:\s*([0-9a-f]{7,40})/m.exec(readFileSync(storyFile, "utf8"))?.[1];
    if (!base) {
      const added = splitLines(git(["log", "--diff-filter=A", "--format=%H", "--", storyFile]).out).pop();
      const parent = added ? git(["rev-parse", "--verify", "-q", `${added}^`]) : null;
      if (parent?.code === 0 && parent.out.trim()) {
        base = parent.out.trim();
        note(`⚠ [${story}] review: baseline_commit 없음 — 스토리 파일을 처음 추가한 커밋(${added.slice(0, 7)})의 부모 ${base.slice(0, 7)} 를 기준점으로 쓴다`);
      }
    }
    if (base && git(["cat-file", "-e", `${base}^{commit}`]).code === 0) {
      const range = docsOnly ? base : `${base}..HEAD`; // 문서만 남은 워킹트리 = baseline 부터 워킹트리까지(그 문서 변경도 함께)
      const first = { diff, files, excludedByOwner, excludedOutside, owners };
      excludedByOwner = []; excludedOutside = []; owners = []; // 이 단계의 범위로 다시 판정한다
      const committed = splitLines(git(["-c", "core.quotepath=false", "diff", "--name-only", range, "--"]).out).filter((f) => !isLedgerPath(f));
      keep = narrow(committed, true);
      names = committed.filter((f) => keep.has(f));
      // 범위 안 경로만 뽑는다 · 공용 기록 문서(sprint-status·deferred-work 등 · 자기 스토리 md 제외)는 baseline..HEAD 에
      // 다른 스토리 변경이 대부분이라 본문을 싣지 않고 표식만 — 필수 열람 대상도 아니다(isSharedDocPath · 직접 열어 확인).
      // 범위 안 본문이 비면(공용 문서만 남음 등) 종전 경로로 — 리뷰 대상 없음 STOP 을 새로 만들지 않는다.
      const own = storyFile ? rel(storyFile) : "";
      const scopedDiff = strict ? trackedDiffForPaths(names.filter((f) => !isSharedDocPath(f, own)), range) : "";
      if (scopedDiff.trim()) {
        const shared = names.filter((f) => isSharedDocPath(f, own));
        diff = scopedDiff;
        const marks = [
          ...shared.map((f) => `[공용 기록 문서 — 커밋된 라운드라 다른 스토리 변경이 섞여 본문 생략 · 필요하면 직접 열어 확인: ${f}]`),
          ...(excludedOutside.length || excludedByOwner.length ? [`[리뷰 범위 밖 — 커밋된 라운드: File List 밖 ${excludedOutside.length}건 · 다른 활성 스토리 소유 ${excludedByOwner.length}건 본문 생략]`] : []),
        ];
        if (marks.length) diff = `${marks.join("\n")}\n${diff}`;
      } else {
        diff = !scoped || names.length ? dropOwned(trackedDiffExcludingSensitive(committed, range)) : "";
      }
      files = names.filter((f) => !isSensitivePath(f));
      targetRef = `${base.slice(0, 7)}..HEAD`;
      if (docsOnly) {
        if (!diff.trim()) ({ diff, files, excludedByOwner, excludedOutside, owners } = first); // 넓혀도 비면 종전 문서 diff 그대로(새 STOP 금지)
        else {
          diff += untrackedDiff; files.push(...untrackedFiles.filter((f) => !files.includes(f)));
          targetRef = `${base.slice(0, 7)}..워킹트리(HEAD ${headSha().slice(0, 7)} + 미커밋 문서)`;
          note(`[${story}] review: 워킹트리에 문서만 남음 — 구현이 이미 커밋된 라운드로 보고 ${targetRef} 를 리뷰한다`);
        }
      }
    }
  }
  return { diff, files, targetRef, excludedByOwner, excludedOutside, owners };
}

function prepareReviewDiff(story) {
  const storyFile = findStoryFile(story);
  const diffFile = resolve(logDir, `codex-${hash8(story)}-review-diff.txt`);
  let r = collectReviewDiff(story, storyFile, true);
  if (!r.diff.trim() && (r.excludedByOwner.length || r.excludedOutside.length)) {
    // 좁힌 결과가 비면 리뷰 대상 없음 STOP(exit 4)·전환이 나므로 종전 전체 범위로 되돌린다(fail-open)
    note(`⚠ [${story}] review: 범위를 좁히자 리뷰 대상이 비었다(다른 활성 스토리 소유 ${r.excludedByOwner.length}건 · File List 밖 ${r.excludedOutside.length}건) — 종전 전체 범위로 리뷰한다`);
    r = collectReviewDiff(story, storyFile, false);
  }
  if (r.excludedByOwner.length) note(`[${story}] review: ${summarizeExcluded(r.excludedByOwner)}`);
  if (r.excludedOutside.length) note(`[${story}] review: 커밋된 라운드 — 이 스토리 File List 밖 ${r.excludedOutside.length}건 범위 제외(${r.excludedOutside.slice(0, 20).join(", ")}${r.excludedOutside.length > 20 ? ` 외 ${r.excludedOutside.length - 20}건` : ""})`);
  let { diff, files } = r;
  const { targetRef, excludedByOwner, owners } = r;
  files = files.filter((f) => !f.includes("auto-pipeline-logs/"));
  // 러너 엔진 사본(tools/auto/**)은 스토리 코드가 아니다 — 범위·diff 에서 빼고 표식만 남긴다(2026-10-06 열람 근거 미달 실사고).
  const tooling = files.filter(isRunnerToolingPath);
  if (tooling.length) {
    files = files.filter((f) => !isRunnerToolingPath(f));
    diff = dropFileSections(diff, isRunnerToolingPath, (p) => `[리뷰 범위 밖 — 러너 엔진 사본(핀 보호 · 스토리 무관): ${p}]`);
    note(`[${story}] review: 러너 엔진 사본 ${tooling.length}건 범위 제외(${tooling.join(", ")})`);
  }
  // (2026-12-25) 앞 검토 뒤에 고쳐진 파일은 이번 범위(HEAD 대비 · baseline 부터)에 없어도 필수 열람 목록에 넣는다. 지워진 파일은 열 수 없으니 목록에서만 뺀다(diff 에는 남는다)
  const again = rereviewOf(story), late = again.filter((f) => !files.includes(f));
  files = [...files.filter((f) => again.includes(f) || !(state.rereview?.[story] ?? []).includes(f)), ...late];
  if (late.length) diff = `${late.map((f) => `[앞 검토 뒤에 고쳐진 파일 — 이 diff 의 범위 밖 · 파일 전체를 직접 열어 확인: ${f}]`).join("\n")}\n${diff}`;
  diff = redactSecrets(stripSensitiveFileSections(diff));
  const MAX = 400_000;
  if (diff.length > MAX) diff = diff.slice(0, MAX) + `\n\n[… diff ${diff.length} bytes 중 ${MAX} 까지만 실음 — 나머지 파일은 직접 열어 확인하라: ${files.join(", ")}]\n`;
  diff = redactSecrets(diff); // 최종 확정본에 한 번 더(자름·표식 삽입 뒤 남은 값 0 을 보장)
  const empty = !diff.trim();
  writeFileSync(diffFile, diff || "(변경 없음)\n");
  return { diffFile, files, targetRef, empty, excludedByOwner, owners };
}
const reviewRoundOf = (md) => countReviewRounds(md).reviewsAll; // 모든 리뷰어 라운드(골격 앵커 제외 · RESET 무관) — 헤딩 번호가 이어진다

/** (#13) 인박스가 없을 때 만드는 안전한 기본 형식 — 사람이 읽는 단일 창구의 최소 골격.
 *  절 제목은 현행 관례(「결정 대기」·「사후 확인」)를 따른다 — 편성기·브리핑이 이 문자열을 본다. */
const INBOX_TEMPLATE = () => [
  "# 결정 인박스 (DECISIONS-INBOX)",
  "",
  `> 무인 배치가 ${today()} 에 자동 생성했다(파일이 없었다). 결정 대기의 **단일 창구**다 — 스토리 파일 안에만 있는 결정은 며칠씩 정체한다.`,
  "",
  ...(FULL ? ["## 🔵 사후 확인 (AI 결정 — 자율운전)", "", "(replan/dev 가 채택한 결정을 근거와 함께 등재한다 · 사람이 사후 확인하고 되돌릴 수 있다)", ""] : []),
  "## 🟠 결정 대기",
  "",
  "(아래에 배치가 등재한다)",
  "",
  "## 🔵 사후 확인 (무인 기본값으로 진행함)",
  "",
  "",
].join("\n");

/** Codex 리뷰 JSON → 스토리 파일·sprint-status·deferred-work 기재(bmad-code-review step-04 와 같은 자리·전이). */
const reviewResults = {}; // story → 매니페스트용 요약
const reviewFingerprints = {}; // story → 그 검토가 끝난 때의 코드 지문
/** (2026-12-25) 앞 검토가 무효가 될 때 남긴 「다음 검토가 꼭 볼 파일」(state.rereview) 가운데 지금 있는 것 — 다 읽은 유효한 검토가 끝나면 markDone('review') 가 지운다. */
const rereviewOf = (story) => (state.rereview?.[story] ?? []).filter((f) => statSync(resolve(f), { throwIfNoEntry: false })?.isFile());
/** 다시 볼 파일을 읽은 흔적인가 — 저장소에 같은 이름이 또 있으면 적힌 경로가 이 파일만 가리켜야 한다(`internal/index.ts` 대신 `public/index.ts` 를 읽고 통과하지 않게). */
function readAgainFor(file, ev) {
  const p = normPath(file), at = p.lastIndexOf('/'), dir = p.slice(0, Math.max(at, 0)), base = p.slice(at + 1), root = normPath(resolve('.')) + '/', roots = [root, root.replace(/^(\w):/, '/$1'), './'];
  const r = git(['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', `:(top,icase,glob)**/${base.replace(/[[\]*?\\]/g, '\\$&')}`]);
  if (r.code !== 0) return false;
  const others = r.out.split('\0').filter(Boolean).map(normPath).filter((q) => q !== p);
  if (!others.length) return readEvidenceFor(file, ev);
  const names = (t) => t === p || (p.endsWith(`/${t}`) && !others.some((q) => q === t || q.endsWith(`/${t}`)));
  return [...ev.commands, ...ev.filePaths].map(normPath).some((h) => {
    // 괄호는 경로에 쓰인다(`app/(shell)/page.tsx`) — 가르는 글자로 보지 않는다
    const words = h.split(/[\s'"`|;<>]+/).map((t) => t.slice((roots.find((r) => t.startsWith(r)) ?? '').length));
    return words.some(names) || (words.includes(base) && dir && words.some((t) => t === dir)); // 뒤쪽 = `cd src/internal; cat index.ts`
  });
}
/** (2026-12-25) 이번 실행의 검토가 지금 코드를 본 것이 아닌가 — 검토 뒤 QA 재검증의 자동 수리가 코드를 바꾸면 고치기 전 코드를 읽은 검토로 완료됐다.
 *  이번 실행이 건너뛴(저장된 기록이 유효했던) 검토도 같다 — 뒤 단계의 수리가 코드를 바꿀 수 있다.
 *  열린 지적이 남았거나 열람 근거가 없는 검토는 어차피 완료가 못 되니 종전 흐름(회수 대기 · STOP)에 그대로 쓴다. */
function staleReview(story) {
  const saved = !reviewResults[story] && stages.includes("review") && isDone(story, "review") ? state.reviews?.[story] : null;
  const r = reviewResults[story] ?? saved?.result;
  if (!r || /^not-run/.test(r.result) || (saved ? saved.fingerprint : reviewFingerprints[story]) === codeFingerprint()) return false;
  const sf = findStoryFile(story), text = sf ? readFileSync(sf, "utf8") : "";
  return countOpenFindings(text, "Patch") + countOpenFindings(text, "Decision") === 0;
}
function applyCodexReview(story, res, w) {
  const json = parseReviewJson(res.lastMessage) ?? parseReviewJson(res.events?.lastMessage ?? "");
  // (#12) 「파일을 하나도 안 읽고 clean」을 가려내려면 열람 증거 재료를 반드시 넘겨야 한다 — 안 넘기면
  // validateReviewRun 이 명령 개수만으로 통과시키고 경고만 남긴다(호출부 배선 누락).
  const ri = w.reviewInputs ?? {};
  // 공용 기록 문서(deferred-work·sprint-status 등 · isSharedDocPath)는 파일별 필수 열람에서 뺀다 — Claude 리뷰 required(2026-10-06)와 같은 규칙.
  // 종전엔 Codex 쪽만 넣어, 바뀐 것이 기록 문서뿐인 스토리는 「변경 구현 파일 0건 열람」으로 clean 이 거부됐다(2026-11-16 1-193 기록 정리 스토리 재현).
  const requiredImpl = (ri.changedFiles ?? []).filter((f) => !isSharedDocPath(f, ri.storyFile ?? ""));
  const v = validateReviewRun({ json, events: res.events, diffEmpty: false, storyFile: ri.storyFile ?? "", diffFile: ri.diffFile ?? "", changedFiles: requiredImpl });
  if (!v.ok) return { ok: false, why: v.why };
  for (const msg of v.warnings) note(`⚠ [${story}] Codex 리뷰: ${msg}`);
  const storyFile = findStoryFile(story);
  if (!storyFile) return { ok: false, why: "스토리 파일 없음" };
  const storyKey = basename(storyFile, ".md");
  const md = readFileSync(storyFile, "utf8");
  const r = renderReviewFindings({ story: storyKey, model: w.spec.model, date: today(), targetRef: w.targetRef, round: reviewRoundOf(md) + 1, result: json });
  // (👤 2026-09-07 리뷰 꼬리 정책) N차 이상이면 high 가 아닌 열린 Patch 를 ⏭️ Defer 로 닫는다(이월 금지 5범주 제외 · review-tail.mjs).
  // **삽입 전 렌더 블록**에 적용한다 — insertReviewFindings 는 Tasks 절 끝에 넣으므로 파일 순서상 마지막 리뷰가 아닐 수 있다(Codex 교차리뷰 1차 M3).
  // (2026-10-02) [다른 스토리 소관: …] 표식 지적은 이 스토리 몫이 아니다 — 꼬리 정책보다 먼저 닫고 소유 스토리 몫으로 deferred-work 에 이관한다
  const foreign = routeForeignFindings(r.block, { date: today(), ownerOf: (p) => ownerOfPath(ri.owners ?? [], p) });
  if (foreign.closed.length) note(`[${story}][CODEX][REVIEW] 다른 스토리 소관 ${foreign.closed.length}건 — 이 스토리 Patch 로 세지 않고 소유 스토리로 이관(${foreign.closed.map((c) => `${c.path}→${c.owner}`).join(", ")})`);
  const tail = applyReviewTailBlock(foreign.text, { round: reviewRoundOf(md) + 1, fromRound: deferTailFromRound, date: today(), story: storyKey, noDeferPaths });
  if (tail.applied) note(`[${story}][CODEX][REVIEW] 리뷰 꼬리 정책 — ${tail.why}`);
  let next = insertReviewFindings(md, tail.applied ? tail.text : foreign.text);
  // (F30) 이번 라운드 0건이어도 **이전 라운드의 열린 Patch/Decision** 이 남아 있으면 done 이 아니다
  let newStatus = r.newStatus;
  const openLeft = countOpenFindings(next, "Patch") + countOpenFindings(next, "Decision");
  const tasksLeft = openTaskCount(next); // (2026-12-16) Tasks 절 미완 체크칸(기계·단계 B 사람 게이트) — 남으면 done 아님(review 유지)
  if (newStatus === "done" && openLeft > 0) {
    newStatus = "in-progress";
    note(`[${story}][CODEX][REVIEW] 이번 라운드 0건 — 그러나 이전 라운드 열린 findings ${openLeft}건 잔존 ⇒ in-progress 유지(done 아님)`);
  } else if (newStatus === "done" && tasksLeft > 0) {
    newStatus = "review";
    note(`[${story}][CODEX][REVIEW] 리뷰는 통과 — 그러나 Tasks 절 미완 체크칸 ${tasksLeft}건(기계 Task·사람 게이트) ⇒ review 유지(done 아님)`);
  } else if (newStatus !== "done" && openLeft === 0 && tasksLeft === 0 && tail.applied) {
    newStatus = "done";
    note(`[${story}][CODEX][REVIEW] 꼬리 이월 뒤 열린 findings 0 ⇒ done(완주 게이트가 최종 판정)`);
  }
  // (2026-12-25) 앞 검토 뒤에 고쳐진 파일을 하나라도 안 읽은 「문제 없음」은 받지 않는다 — 구현 파일 미열람 clean 거부와 같은 자리(파일은 하나도 안 바뀐다)
  const ev = { commands: res.events?.commandList ?? [], filePaths: res.events?.filePaths ?? [] }, again = rereviewOf(story);
  const unread = newStatus === "in-progress" ? [] : again.filter((f) => !readAgainFor(f, ev));
  if (unread.length) return { ok: false, why: `앞 검토 뒤에 고쳐진 파일 ${unread.length}건을 읽은 기록 없이 「문제 없음」을 냈다 — 리뷰 무효(${unread.join(", ")})` };
  const st = setStoryStatus(next, newStatus);
  next = st.text;

  // ── (N8 · 2026-09-02 2차 리뷰) 트랜잭션형 적용 ────────────────────────────────────────
  // 종전에는 스토리·sprint 를 **먼저 쓰고** 인박스를 나중에 썼다. 인박스가 디렉터리이거나 쓰기 불가면
  // exit 4 로 멈추는데 스토리에는 이미 열린 Decision 과 바뀐 Status 가 남는다(부분 적용). 이제
  // ① 모든 결과 문자열을 메모리에서 만들고 ② `.tmp` 에 기록한 뒤 ③ **인박스를 먼저 확정**하고
  // ④ 나머지를 rename 한다. 어느 단계든 실패하면 **어떤 파일도 바뀌지 않는다**.
  const writes = []; // { path, text, label }  — 확정 순서(인박스 먼저)
  let sprintNote = "sprint-status 없음";
  let inboxCreated = false;
  if (r.decisions.length) {
    let base = INBOX_TEMPLATE();
    if (existsSync(decisionsInboxFile)) {
      try { base = readFileSync(decisionsInboxFile, "utf8"); } catch (e) {
        return { ok: false, why: `Decision ${r.decisions.length}건을 인박스(${rel(decisionsInboxFile)})에 등재하지 못했다: 기존 내용을 읽을 수 없다(${e?.code ?? e?.message}) — 단일 창구가 비면 사람이 결정을 못 본다(스토리·sprint 는 원상 유지)` };
      }
    } else inboxCreated = true;
    writes.push({ path: decisionsInboxFile, text: appendDecisionsInbox(base, { storyKey, date: today(), decisions: r.decisions, mode: FULL ? "post-hoc" : "wait" }), label: "인박스" });
  }
  // 확정 순서 = 인박스 → 이월 원장 → 스토리 → sprint — 원장 기록이 실패하면 지적은 열린 채 남아야 한다(Codex 2차 H2)
  const deferredAll = [...r.deferred, ...tail.deferred];
  if (deferredAll.length || foreign.closed.length) {
    let dw = deferredWorkBase();
    if (deferredAll.length) dw = appendDeferredWork(dw, `Deferred from: Codex code review of ${storyKey} (${today()} · codex exec${tail.applied ? ` · 리뷰 꼬리 정책 ${tail.deferred.length}건` : ""})`, deferredAll);
    if (foreign.closed.length) dw = appendForeignDeferred(dw, { storyKey, date: today(), source: "Codex code review", items: foreign.closed });
    writes.push({ path: deferredWorkFile, text: dw, label: "deferred-work" });
  }
  writes.push({ path: storyFile, text: next, label: "스토리" });
  if (existsSync(sprintStatusFile)) {
    const s = setSprintStatus(readFileSync(sprintStatusFile, "utf8"), storyKey, newStatus, today());
    if (s.changed) { writes.push({ path: sprintStatusFile, text: s.text, label: "sprint-status" }); sprintNote = `sprint-status ${storyKey}=${newStatus}`; }
    else sprintNote = `⚠ sprint-status 에 키 ${storyKey} 없음 — 스토리 파일만 갱신`;
  }
  const tmps = [];
  const cleanupTmps = () => { for (const t of tmps) { try { unlinkSync(t); } catch { /* 이미 없음 */ } } };
  try {
    for (const w2 of writes) {
      const tmp = `${w2.path}.auto-tmp-${process.pid}`;
      mkdirSync(dirname(w2.path), { recursive: true });
      writeFileSync(tmp, w2.text);
      tmps.push(tmp);
      w2.tmp = tmp;
    }
  } catch (e) {
    cleanupTmps();
    return { ok: false, why: `리뷰 결과를 임시 파일에 쓰지 못했다(${e?.code ?? e?.message}) — 원본 파일은 하나도 바뀌지 않았다` };
  }
  for (const w2 of writes) {
    try { renameSync(w2.tmp, w2.path); } catch (e) {
      cleanupTmps();
      // 인박스가 첫 확정 대상이라, 여기서 실패하면 스토리·sprint 는 **아직 원본 그대로**다.
      if (w2.label === "인박스") {
        return { ok: false, why: `Decision ${r.decisions.length}건을 인박스(${rel(w2.path)})에 등재하지 못했다: 확정(rename) 실패 ${e?.code ?? e?.message} — 단일 창구가 비면 사람이 결정을 못 본다(스토리·sprint 는 원상 유지)` };
      }
      return { ok: false, why: `${w2.label}(${rel(w2.path)}) 확정 실패: ${e?.code ?? e?.message}` };
    }
  }
  if (inboxCreated) note(`[${story}][CODEX][REVIEW] DECISIONS-INBOX.md 가 없어 기본 형식으로 생성했다: ${rel(decisionsInboxFile)}`);
  if (r.decisions.length) note(`[${story}][CODEX][REVIEW] 결정 대기 ${r.decisions.length}건 인박스 등재(단일 창구)`);
  const readEvidence = [...new Set([ri.storyFile, ri.diffFile, ...(ri.changedFiles ?? [])].filter(Boolean))]
    .filter((path) => (again.includes(path) ? readAgainFor : readEvidenceFor)(path, ev));
  reviewResults[story] = { provider: "codex", model: w.spec.model || "default", result: newStatus === "done" ? "clean" : "findings", counts: r.counts, status: newStatus, warnings: v.warnings, readEvidence };
  note(`[${story}][CODEX][REVIEW] 기재 완료 — decision ${r.counts.decision} · patch ${r.counts.patch}(high ${r.counts.high}${r.counts.promoted ? ` · 5범주 승격 ${r.counts.promoted}` : ""}) · defer ${r.counts.defer} · optional ${r.counts.optional} → status=${newStatus} · ${sprintNote}${st.changed ? "" : " · ⚠ 스토리 Status 줄 없음"}`);
  return { ok: true };
}

// ---- (P1) 워커 준비 — 프로바이더 분기는 여기서만 ----
function prepareWorker(stage, story, variant) {
  const role = variant?.role ?? stage; // dev | review | create | repair | replan | mockup
  const avoid = stage === "review" && stages.includes("dev") ? models.dev : null;
  if ((stage === "replan" || stage === "mockup") && parseModelSpec(models[stage]).provider === "codex") {
    note(`⇄ [${story}] ${stage}: codex 는 이 단계를 돌릴 수 없다(파일 쓰기·프로젝트 스킬 필요) → claude 기본 모델`);
    models[stage] = "";
  }
  const wantsCodex = parseModelSpec(models[stage]).provider === "codex";
  const resolved = routingEnabled ? { spec: parseModelSpec(models[stage]), fallback: false }
    : resolveWorkerSpec({ spec: models[stage], availability: wantsCodex ? providerAvailability() : {}, avoid, codexCwd: wantsCodex ? codexCwdInfo() : { ok: true } });
  if (resolved.fallback) {
    note(`⇄ [${story}] ${stage}: ${resolved.why}`);
    // (검증표 #2) 가용성 폴백도 **프로바이더 전환**이다 — 스토리당 1회 상한에 함께 센다(종전엔 한도 사다리만 셌다).
    countProviderSwitch(story, stage, resolved.spec, "가용성 폴백");
    models[stage] = formatModelSpec(resolved.spec);
  }
  const spec = resolved.spec;
  const devSpecForCross = parseModelSpec(knownDevModel(story) || models.dev);
  // 👤 2026-09-26 (나): codex 구현(sol) → codex 리뷰(astra)는 **모델**이 다르면 교차로 인정(설정 modelPolicy.codexDev 가 켜진 때만). claude 끼리는 종전대로 STOP.
  const codexCrossOk = spec.provider === 'codex' && devSpecForCross.provider === 'codex' && codexDevPolicy(routingConfig.modelPolicy?.codexDev).enabled
    && codexPairCross(formatModelSpec(spec), formatModelSpec(devSpecForCross));
  // 👤 2026-11-18 claudeCross: Claude 구현(dev 목록) → 지정 Claude 검토 모델(fable)만 교차로 인정(설정 modelPolicy.claudeCross 가 켜진 때만 · 같은 모델·목록 밖·기록 누락은 STOP).
  const claudeCrossOk = spec.provider === 'claude' && devSpecForCross.provider === 'claude'
    && claudePairCross(routingConfig.modelPolicy?.claudeCross, devSpecForCross.model, spec.model);
  if (!dryRun && role === 'review' && spec.provider === devSpecForCross.provider && !codexCrossOk && !claudeCrossOk) {
    note(`✖ REVIEW STOP — same-provider review forbidden (${spec.provider}${spec.provider === 'codex' ? `/${spec.model || 'default'} · 구현 ${devSpecForCross.model || 'default'}` : ''})`);
    writeExitInfo({ code: 1, kind: 'review', story, stage, why: 'same-provider-review' });
    process.exit(1);
  }
  const storyFile = findStoryFile(story);
  const storyRel = storyFile ? rel(storyFile) : `_bmad-output/implementation-artifacts/${story}.md`;
  const guardCommit = role === "dev" || role === "repair" || role === "replan" || role === "mockup"; // 워커가 HEAD 를 움직이면 안 된다(replan/mockup 도 사후 HEAD·브랜치·stash 검사)
  if (spec.provider === "codex") {
    const outFile = resolve(logDir, `codex-${hash8(story)}-${role}.last.txt`);
    let prompt, targetRef = "", schemaPath = null, reviewInputs = null;
    const transient = [outFile];
    if (role === "review") {
      const d = prepareReviewDiff(story);
      if (d.empty && !dryRun) {
        if (routingEnabled) {
          writeExitInfo({ code: 4, kind: 'review-target-missing', story, stage, why: 'A reviewable diff/baseline is required' });
          note(`✖ [${story}] review 대상 diff/baseline 없음 — 교차 리뷰를 생략하지 않는다`);
          process.exit(4);
        }
        // (F10/F18) 볼 diff 가 없는 Codex 리뷰는 「0건 → done」 거짓 완료를 만든다 — claude 리뷰(bmad-code-review 가 대상을 스스로 정한다)로 넘긴다
        try { unlinkSync(d.diffFile); } catch { /* 없음 */ }
        const alt = MODEL_LADDER.find((m) => m !== parseModelSpec(models.dev).model) ?? "";
        note(`⇄ [${story}] review: 리뷰 대상 diff 가 비어 Codex 리뷰 무의미 → claude/${alt || "cli-default"} 로 전환`);
        countProviderSwitch(story, "review", alt, "빈 diff"); // (검증표 #2) 이 전환도 스토리당 상한에 든다
        models.review = alt;
        return prepareWorker(stage, story, variant);
      }
      targetRef = d.targetRef;
      schemaPath = CODEX_REVIEW_SCHEMA;
      transient.push(d.diffFile);
      reviewInputs = { storyFile: storyRel, diffFile: rel(d.diffFile), changedFiles: d.files, excludedByOwner: d.excludedByOwner, owners: d.owners };
      const again = rereviewOf(story);
      prompt = codexReviewPrompt({ story, storyFile: storyRel, diffFile: rel(d.diffFile), changedFiles: d.files, targetRef, excludedByOwner: d.excludedByOwner,
        extraContext: again.length ? `앞 검토 뒤에 고쳐진 파일 ${again.length}건은 하나도 빠짐없이 직접 열어 읽는다(읽은 기록이 없는 clean 은 무효): ${again.join(", ")}` : "" });
    } else if (role === "repair") {
      prompt = codexRepairPrompt({ story, storyFile: storyRel, qaCmd, attempt: variant.attempt, maxAttempts: variant.maxAttempts, failure: variant.failure, integrity: variant.integrity ?? [], guard: GUARD });
    } else {
      prompt = codexDevPrompt({ story, storyFile: storyRel, sprintStatusFile: rel(sprintStatusFile), qaCmd, guard: GUARD });
    }
    // build*Command 는 **문자열이 아니라** `{ file, argv, display, sandbox }` 를 돌려준다(셸 결합 제거 · #6).
    // 실행에는 객체를 통째로 넘기고 로그에는 display 만 쓴다.
    const effort = routingEnabled ? MODEL_CATALOG[formatModelSpec(spec)]?.effort : null;
    const versions = loadCodexModelVersions();
    const usedFam = /^gpt-\d+(?:\.\d+)*-(sol|astra|terra)$/.exec(spec.model || '')?.[1];
    if (usedFam && versions.missing.includes(usedFam)) note(`[${story}][CODEX] 판 장부 못 읽음(${usedFam}) — 내장 최신값 ${versions.map[usedFam]} 사용 · 장부: ${versions.path}`);
    const built = buildCodexCommand({ bin: codexBin, role, cwd: process.cwd(), model: spec.model, modelVersions: versions.map, schemaPath, outFile, networkAccess: codexNetwork,
      reasoningEffort: effort ?? '' });
    return {
      provider: "codex", spec, role, prompt, cmd: built, display: built.display, targetRef, guardCommit, transient, reviewInputs,
      perm: `sandbox:${built.sandbox}`, stageLabel: role === "repair" ? "dev-repair" : stage,
      // (F17/F28) 머신 전역 슬롯 — 같은 auth.json 을 쓰는 codex 워커는 동시에 codexMax 개까지(기본 1)
      run: (env) => withCodexSlot({ max: codexMax, waitMs: stageTimeoutMs, staleMs: slotStaleMsFor(stageTimeoutMs), note: (m) => note(`[${story}]${m}`) }, () => runCodexWorker({ cmd: built, prompt, timeoutMs: stageTimeoutMs, outFile, env })),
      // (F21) 도구 출력 속 401/429 오판 방지 — 오류 이벤트 + stderr 우선
      classify: (_text, res) => classifyCodexFailure(codexFailureText(res)),
    };
  }
  const reviewDiff = role === "review" ? prepareReviewDiff(story) : null; // 지시문에 「범위 밖으로 뺀 파일」을 싣기 위해 먼저 만든다
  let prompt = role === "repair"
    ? codexRepairPrompt({ story, storyFile: storyRel, qaCmd, attempt: variant.attempt, maxAttempts: variant.maxAttempts, failure: variant.failure, integrity: variant.integrity ?? [], guard: GUARD })
    : prompts[stage](story, reviewDiff?.excludedByOwner ?? []);
  // --settings pipeline-settings.json = nested 인스턴스에만 commit/push/파괴 deny 적용
  // (사람의 settings.json은 deny-free → 대화형 커밋 자유). 엔진 no-commit 가드레일 이중 방어.
  // 👤 2026-11-29 위험 7 이상 구현(dev·repair)만 --effort high — 기준은 라우터와 같은 routedProfile(storyRisk) 하나.
  // 👤 2026-12-10 단, 경로 근거(민감 경로 flags · noDeferPaths) 또는 [5범주] 표식이 있을 때만 — 본문 낱말만으론 기본 노력.
  const effortProfile = routedProfile(story);
  const claudeEffort = claudeEffortFor({ role, risk: effortProfile.risk, ...effortProfile.effort, policy: routingConfig.modelPolicy?.claudeEffortByRisk });
  const built = buildClaudeCommand({ bin: claudeBin, model: spec.model, permMode, settingsPath, stream: role === "review", effort: claudeEffort });
  let claudeInputs = null;
  if (role === "review") {
    const d = reviewDiff;
    claudeInputs = { storyFile: storyRel, diffFile: rel(d.diffFile), changedFiles: d.files, excludedByOwner: d.excludedByOwner, owners: d.owners };
    prompt += "\n리뷰 전 아래 스토리·diff·변경 파일을 실제 Read 도구로 읽고, 열린 지적과 완료 상태를 스토리에 기록하라.\nREVIEW_INPUTS_JSON:" + JSON.stringify([...new Set([storyRel, rel(d.diffFile), ...d.files.filter((f) => !isSharedDocPath(f, storyRel))])]);
  }
  return {
    provider: "claude", spec, role, prompt, cmd: built, display: built.display, targetRef: "", guardCommit, transient: claudeInputs ? [resolve(claudeInputs.diffFile)] : [], reviewInputs: claudeInputs,
    perm: permMode, stageLabel: role === "repair" ? "dev-repair" : stage,
    run: (env) => runClaudeWorker({ cmd: built, prompt, timeoutMs: stageTimeoutMs, env }),
    classify: (text) => classifyFailure(text),
  };
}

// 반환: "ok" | "stop" (사유는 내부에서 note + exit) | "auth"|"limit"|"spend"(호출부 runStage 가 대기·사다리 판단)
function runClaude(stage, story, variant = null) {
  const w = prepareWorker(stage, story, variant);
  const model = w.spec.provider === "codex" ? formatModelSpec(w.spec) : w.spec.model;
  // ⚠️ 아래 두 줄(`→ [story] stage (…)` · `exit=`)은 현황판(dev-status)이 읽는 형식 — 바꾸지 않는다.
  note(`→ [${story}] ${w.stageLabel} (model=${shownModel(model)}, perm=${w.perm})`);
  const runId = w.provider === 'codex' ? ((a) => (a.indexOf('-m') >= 0 ? a[a.indexOf('-m') + 1] : 'default'))(w.cmd?.argv ?? []) : '';
  note(`[${story}][${w.provider.toUpperCase()}][${w.role.toUpperCase()}] start model=${shownModel(model)}${runId ? ` run=${runId}` : ''} cwd=${process.cwd()}${w.targetRef ? ` target=${w.targetRef}` : ""}`);
  if (dryRun) {
    note(`   (dry-run) ${w.display}  <<< ${w.prompt.split("\n")[0]}`);
    for (const f of w.transient) { try { unlinkSync(f); } catch { /* 없음 */ } }
    return "ok";
  }
  const beforeMaxMtime = storyArtifactsMaxMtime(story); // 사후조건용 전-스냅샷
  // 리뷰 꼬리 정책 가드 재료 — 리뷰 워커가 **새 라운드를 실제로 기재했을 때만** 적용한다(Codex 교차리뷰 1차 H1: exit 0 인데 아무것도 안 쓴 리뷰가 지난 라운드를 닫으면 안 된다)
  const storyTextBefore = w.role === "review" ? (() => { const sf = findStoryFile(story); return sf ? readFileSync(sf, "utf8") : ""; })() : "";
  const reviewRoundsBefore = w.role === "review" ? reviewRoundOf(storyTextBefore) : 0;
  stageSnapshot = stage === "replan" ? replanSignals(story) : stage === "mockup" ? { mockups: mockupKeys(story).length } : null;
  const headBefore = w.guardCommit ? headSha() : "";
  const branchBefore = w.guardCommit ? currentBranch() : "";
  const stashBefore = w.guardCommit ? stashCount() : 0;
  const fpBefore = w.role === "repair" ? treeFingerprint() : "";
  const remoteBefore = remoteHeads(); // (#3 2차 방어) 사후 비교로 push 를 되돌릴 수는 없지만, 일어난 사실은 반드시 안다
  if (remoteBefore.includes(" !unreachable")) note(`   ⚠ 실행 전 원격 조회 실패(${remoteBefore.split("\n").filter((l) => l.endsWith(" !unreachable")).map((l) => l.split(" ")[0]).join(",")}) — 그 원격은 이번 커밋 가드 비교에서 뺀다`);
  const localBefore = localGitFingerprint(); // (N2) 절대경로 git 우회의 흔적 — reflog 는 원상복구돼도 자란다
  // (#3) 워커 프로세스의 git 을 **실행 단계에서** 막는다 — PATH shim(읽기 전용 허용 목록) + GIT_ALLOW_PROTOCOL=none.
  //      사후 HEAD/브랜치/stash 비교는 아래에 2차 방어로 남는다(push·commit→reset 은 사후 비교로 안 잡힌다).
  // (N2 · 2026-09-02 2차 리뷰) 종전에는 shim 생성 실패를 **경고 후 계속**으로 넘겼다 — 차단이 필요한 바로
  // 그 순간에 차단이 없는 채로 워커가 돈다(fail-open). 이제 만들지 못하면 워커를 아예 띄우지 않는다.
  let guard = null;
  try { guard = createGitGuard({ baseEnv: process.env }); } catch (e) {
    note(`✖ COMMIT GUARD STOP — [${story}] ${w.stageLabel}: git 차단 shim 을 만들지 못했다(${e?.code ?? e?.message}). 차단 없이 워커를 실행하지 않는다(fail-closed) — git 설치·PATH·임시 폴더 권한을 확인하세요.`);
    push("GIT GUARD STOP", `[${story}] git 차단 shim 생성 실패 — 워커 미실행(사람 확인 필요)`);
    writeExitInfo({ code: 6, kind: "git-guard-init", provider: w.provider, story, stage, why: String(e?.code ?? e?.message ?? "GIT_GUARD_INIT_FAILED") });
    process.exit(6);
  }
  const workerEnv = guard ? workerEnvWithGuard(guard) : undefined;
  // (F19/필수 결정 3) codex 실행 동안 `.env*` 를 작업 루트 밖으로 — 배치 워크트리에도 실자격증명 사본이 있다.
  // 하나라도 못 옮기면 **실행하지 않는다**(fail-closed · exit 6). 복원 실패도 exit 6.
  // (N4/N5) 대상은 `.env*` 만이 아니라 **isSensitivePath 전부**(pem·auth.json·service-account*.json·*secret*…) —
  // diff 에서 뺀 파일을 Codex 가 작업 디렉터리에서 그냥 `cat` 하면 제외가 무의미하다. 탐색 실패도 fail-closed.
  let hold = { moved: [], holdDir: null };
  if (w.provider === "codex") {
    try { hold = hideSensitiveFiles(process.cwd()); } catch (e) {
      guard?.cleanup();
      note(`✖ COMMIT GUARD STOP — [${story}] ${w.stageLabel}: ${e?.message ?? e}`);
      push("ENV ISOLATION STOP", `[${story}] 민감 파일 격리 실패 — Codex 실행 중단(사람 확인 필요)`);
      writeExitInfo({ code: 6, kind: "env-isolation", provider: "codex", story, stage, why: String(e?.code ?? "ENV_ISOLATION_FAILED") });
      process.exit(6);
    }
  }
  if (hold.moved.length) note(`[${story}][CODEX][${w.role.toUpperCase()}] 민감 파일 격리 ${hold.moved.length}건(실행 동안만 · 종료 후 복원)`);
  let res, restoreFailure = null;
  try {
    res = w.run(workerEnv);
  } finally {
    if (hold.moved.length) {
      // finally 안에서 던지면 원 오류(워커 실패)를 가린다 — 사유만 담아 두고 아래에서 판정한다.
      try { restoreEnvFiles(process.cwd(), hold); } catch (e) { restoreFailure = e; }
    }
    guard?.cleanup();
  }
  if (restoreFailure) {
    note(`✖ COMMIT GUARD STOP — [${story}] ${w.stageLabel}: ${restoreFailure?.message ?? restoreFailure}`);
    push("ENV RESTORE STOP", `[${story}] .env 복원 실패 — 보관 폴더에서 사람이 되돌려야 한다`);
    writeExitInfo({ code: 6, kind: "env-restore", provider: w.provider, story, stage, why: String(restoreFailure?.code ?? "ENV_RESTORE_FAILED") });
    process.exit(6);
  }
  const logFile = resolve(logDir, `${story}-${w.stageLabel}${variant?.attempt ? `-${variant.attempt}` : ""}.log`);
  // (정책 2) 워커 출력에는 QA 로그·파일 내용이 섞여 들어온다 — 프로바이더를 가리지 않고 값 마스킹한다.
  // ⚠️ 로그 기록 실패가 **가드 검사를 건너뛰게 하면 안 된다**(2026-09-02 실측: 워커가 `git add -A` 로 엔진 로그를
  //   커밋에 쓸어 담고 `reset --hard` 하면 로그 폴더가 통째로 사라진다 → 종전 코드는 여기서 던져 exit 1 로 죽었고
  //   아래 git 가드는 아예 돌지 않았다 = 우회 성립). 폴더를 다시 만들고, 그래도 못 쓰면 경고만 남기고 계속한다.
  try {
    mkdirSync(logDir, { recursive: true });
    writeFileSync(logFile, `# ${w.display}\n# provider=${w.provider} role=${w.role}\n# prompt:\n${scrubLog(w.prompt)}\n\n## stdout\n${scrubLog(res.stdout || "")}\n\n## stderr\n${scrubLog(res.stderr || "")}\n${res.lastMessage ? `\n## last message\n${scrubLog(res.lastMessage)}\n` : ""}`);
  } catch (e) {
    note(`⚠ [${story}] 워커 로그를 쓰지 못했다(${e?.code ?? e?.message}) — 가드 검사는 그대로 진행한다.`);
  }
  for (const f of w.transient) { try { unlinkSync(f); } catch { /* 없음 */ } }
  const code = res.code;
  const timedOut = res.timedOut;
  note(`   exit=${code}${timedOut ? " (TIMEOUT)" : ""} log=${logFile}`);
  if (res.events?.usage) note(`[${story}][CODEX][${w.role.toUpperCase()}] usage in=${res.events.usage.input_tokens ?? "?"} out=${res.events.usage.output_tokens ?? "?"} cmds=${res.events.commands} files=${res.events.fileChanges}`);

  // (#3) ① 실행 단계 차단이 걸렸는가(shim 이 exit 86 + `[GIT-GUARD] blocked:` 를 남긴다) ② 원격 ref 가 움직였는가.
  //      둘 중 하나라도면 워커가 git 상태를 바꾸려 했다는 뜻이다 — 사람 게이트.
  //      ③ (N2) 로컬 reflog·ref 지문이 달라졌는가 — 절대경로 git 으로 `commit → reset` 을 해도 reflog 는 자란다.
  // 판정 정본 = providers/git-guard.mjs isGuardBlocked — shim 종료 코드 + **stderr 의 줄 시작** 프리픽스만 본다.
  // stdout 부분 문자열 검색은 2026-09-21 낮 오탐의 원인이었다(리뷰어가 옛 로그 파일을 읽어 출력하자 exit 0 인데 STOP).
  const guardBlocked = isGuardBlocked({ code, stderr: res.stderr }, guard);
  const localAfter = localGitFingerprint(); // 원격을 다시 읽는 동안(최대 8분) 다른 창이 낸 커밋이 섞이지 않게 먼저 뜬다(아래 2차 방어의 값도 같이)
  const [headAfter, branchAfter, stashAfter] = w.guardCommit ? [headSha(), currentBranch(), stashCount()] : [];
  const remoteAfter = remoteHeadsAfter(remoteBefore);
  const remoteChanged = remoteMoved(remoteBefore, remoteAfter);
  if (guardBlocked || remoteChanged || localBefore !== localAfter) {
    const why = [
      guardBlocked ? `워커가 금지된 git 명령을 실행하려다 차단됨(${guard.blockedPrefix} · exit ${guard.exitCode})` : "",
      remoteChanged ? `원격 ref 가 실행 전후로 달라졌다(push 의심 — 절대경로 git 우회 · ${remoteChanged})` : "",
      localBefore !== localAfter ? "로컬 reflog/ref 지문이 달라졌다(commit·reset·branch 우회 의심 — HEAD 가 원상복구돼도 reflog 는 남는다)" : "",
    ].filter(Boolean).join(" · ");
    note(`✖ COMMIT GUARD STOP — [${story}] ${w.stageLabel}: ${why}. 워커의 commit/push/stash/reset 은 금지다(엔진만 커밋한다) — **사람 확인 후 재개**. log=${logFile}`);
    push("COMMIT GUARD STOP", `[${story}] 워커 git 조작 차단 — 사람 확인 필요`);
    writeExitInfo({ code: 6, kind: "git-guard", provider: w.provider, story, stage, why });
    process.exit(6);
  }

  // (P6/F4) 워커 커밋 가드(2차 방어) — dev/repair 워커가 HEAD·브랜치·stash 를 움직였으면 즉시 STOP
  if (w.guardCommit && headBefore) {
    const moved = [];
    if (headAfter !== headBefore) moved.push(`HEAD ${headBefore.slice(0, 7)} → ${headAfter.slice(0, 7)}`);
    if (branchAfter !== branchBefore) moved.push(`브랜치 ${branchBefore} → ${branchAfter}`);
    if (stashAfter !== stashBefore) moved.push(`stash ${stashBefore} → ${stashAfter}`);
    if (moved.length) {
      note(`✖ COMMIT GUARD STOP — [${story}] ${w.stageLabel}: 워커(${w.provider})가 git 상태를 움직였다(${moved.join(" · ")}). 워커의 직접 commit/branch/stash 는 금지 — 사람 확인 필요. log=${logFile}`);
      push("COMMIT GUARD STOP", `[${story}] 워커 git 상태 변경 감지(${moved.join(" · ")}) — 사람 확인 필요`);
      process.exit(6);
    }
  }

  // (F31) 수리 워커는 코드만 고쳐도 일한 것이다 — 스토리 md mtime 또는 워킹트리 지문 변화 중 하나면 사후조건 충족
  let postOk = postconditionOk(stage, story, beforeMaxMtime) || (w.role === "repair" && treeFingerprint() !== fpBefore);
  // (P2) Codex 리뷰는 read-only 라 파일을 못 쓴다 — JSON 을 엔진이 기재한 것이 사후조건이다
  if (w.provider === "codex" && w.role === "review" && code === 0 && !timedOut) {
    const applied = applyCodexReview(story, res, w);
    if (!applied.ok) {
      note(`✖ NO-OP STOP — [${story}] ${stage}: Codex 리뷰 exit=0 이지만 ${applied.why}. 로그를 확인하세요: ${logFile}`);
      push("NO-OP STOP", `[${story}] ${stage} — Codex 리뷰 결과를 기재하지 못함. 로그 확인 필요.`);
      process.exit(4);
    }
    postOk = true;
  }

  if (code === 0 && w.provider === 'claude' && w.role === 'review') {
    // (👤 2026-09-07 리뷰 꼬리 정책) bmad-code-review 가 기재한 이번 라운드 블록에도 같은 규칙 — N차 이상이면 high 외 Patch 를 ⏭️ Defer 로 닫고,
    // 열린 findings 가 0 이 되면 리뷰어의 clean 전이와 같은 자리(Status·sprint)를 done 으로 맞춘다(완주 게이트 T1~T8 이 최종 판정).
    const sfTail = findStoryFile(story);
    let mdTail = sfTail ? readFileSync(sfTail, 'utf8') : '';
    // (2026-10-02 5-18·4-18 오귀속 실사고) [다른 스토리 소관: …] 표식 줄은 이 스토리의 열린 지적이 아니다 — 꼬리 정책보다 먼저 닫고 소유 스토리 몫으로 이관한다.
    // 쓰기 순서 = 이월 원장 → 스토리(원장 기록이 실패하면 줄은 열린 채 남는다 — 그래도 표식 줄은 계수에서 빠진다).
    let foreignClosed = 0;
    if (sfTail && postOk) {
      const foreign = routeForeignFindings(mdTail, { date: today(), ownerOf: (p) => ownerOfPath(w.reviewInputs?.owners ?? [], p) });
      if (foreign.closed.length) {
        try {
          writeFileSync(deferredWorkFile, appendForeignDeferred(deferredWorkBase(), { storyKey: basename(sfTail, '.md'), date: today(), source: 'bmad-code-review', items: foreign.closed }));
          writeFileSync(sfTail, foreign.text);
          mdTail = foreign.text; foreignClosed = foreign.closed.length;
          note(`[${story}][CLAUDE][REVIEW] 다른 스토리 소관 ${foreignClosed}건 — 이 스토리 Patch 로 세지 않고 소유 스토리로 이관(${foreign.closed.map((c) => `${c.path}→${c.owner}`).join(', ')})`);
        } catch (e) { note(`⚠ [${story}][CLAUDE][REVIEW] 다른 스토리 소관 이관 기록 실패(${e?.code ?? e?.message}) — 표식 줄은 열린 채 남는다(계수에서는 빠진다)`); }
      }
    }
    let tailApplied = false;
    if (sfTail && postOk && reviewRoundOf(mdTail) <= reviewRoundsBefore) note(`⚠ [${story}][CLAUDE][REVIEW] 이번 라운드 헤딩(### Review Findings — N차)이 새로 생기지 않았다 — 라운드 계수·꼬리 정책 미적용(리뷰 지시문 ⑦ 위반 · 다음 라운드에서 헤딩을 요구한다)`);
    if (sfTail && postOk && reviewRoundOf(mdTail) > reviewRoundsBefore) {
      // before 를 주면 이번에 새로 생긴 리뷰 헤딩을 블록으로 고른다 — 리뷰어가 Tasks 절에 끼워 넣어 파일 순서상 마지막이 아닐 수 있다(Codex 2차 M3)
      const tail = applyReviewTail(mdTail, { round: reviewRoundOf(mdTail), fromRound: deferTailFromRound, date: today(), story: basename(sfTail, '.md'), before: storyTextBefore, noDeferPaths });
      if (tail.applied) {
        tailApplied = true;
        let nextTail = tail.text;
        const openNow = countOpenFindings(nextTail, 'Patch') + countOpenFindings(nextTail, 'Decision');
        const tasksLeftTail = openTaskCount(nextTail); // (2026-12-16) 미완 체크칸이 남으면 done 아님
        const doneNow = openNow === 0 && tasksLeftTail === 0;
        if (doneNow) nextTail = setStoryStatus(nextTail, 'done').text;
        // 쓰기 순서 = 이월 원장 → 스토리 → sprint — 원장 기록이 실패하면 지적은 열린 채 남아야 한다(Codex 2차 H2)
        writeFileSync(deferredWorkFile, appendDeferredWork(deferredWorkBase(), `Deferred from: review-tail policy of ${basename(sfTail, '.md')} (${today()} · ${reviewRoundOf(mdTail)}차 · bmad-code-review)`, tail.deferred));
        writeFileSync(sfTail, nextTail);
        if (doneNow && existsSync(sprintStatusFile)) { const s = setSprintStatus(readFileSync(sprintStatusFile, 'utf8'), basename(sfTail, '.md'), 'done', today()); if (s.changed) writeFileSync(sprintStatusFile, s.text); }
        note(`[${story}][CLAUDE][REVIEW] 리뷰 꼬리 정책 — ${tail.why}${doneNow ? ' · 열린 findings 0 ⇒ done(완주 게이트가 최종 판정)' : openNow ? ` · 열린 findings ${openNow}건 잔존` : ` · 미완 체크칸 ${tasksLeftTail}건 ⇒ done 아님`}`);
      }
    }
    if (foreignClosed && !tailApplied && countOpenFindings(mdTail, 'Patch') + countOpenFindings(mdTail, 'Decision') === 0 && openTaskCount(mdTail) === 0) {
      // 남은 지적이 전부 다른 스토리 소관이었다 — 꼬리 정책과 같은 자리(Status·sprint)를 done 으로 맞춘다(완주 게이트가 최종 판정)
      const st = setStoryStatus(mdTail, 'done');
      if (st.changed) writeFileSync(sfTail, st.text);
      if (existsSync(sprintStatusFile)) { const s = setSprintStatus(readFileSync(sprintStatusFile, 'utf8'), basename(sfTail, '.md'), 'done', today()); if (s.changed) writeFileSync(sprintStatusFile, s.text); }
      note(`[${story}][CLAUDE][REVIEW] 다른 스토리 소관 이관 뒤 열린 findings 0 ⇒ done(완주 게이트가 최종 판정)`);
    }
    const required = [...new Set([w.reviewInputs.storyFile, w.reviewInputs.diffFile, ...w.reviewInputs.changedFiles.filter((f) => !isSharedDocPath(f, w.reviewInputs.storyFile))])]; // 공용 기록 문서는 diff 로 확인(2026-10-06)
    const normalizeRead = path => resolve(path).replace(/\\/g, '/').toLowerCase();
    const readEvidence = required.filter(path => (res.events?.filePaths ?? []).some(read => normalizeRead(read) === normalizeRead(path)));
    const text = readFileSync(findStoryFile(story), 'utf8');
    const counts = { patch: countOpenFindings(text, 'Patch'), decision: countOpenFindings(text, 'Decision'), high: (text.match(/^- \[ \](?!.*\[다른 스토리 소관:).*\[(?:high|critical)\]/gmi) ?? []).length };
    const verified = required.length > 1 && readEvidence.length === required.length;
    reviewResults[story] = { provider: 'claude', model: w.spec.model || 'cli-default', result: verified ? counts.patch + counts.decision ? 'findings' : 'clean' : 'not-run(missing read evidence)', counts, readEvidence };
    if (!verified) note(`[${story}][CLAUDE][REVIEW] 열람 근거 미달 ${readEvidence.length}/${required.length} — 완료 차단 · 읽지 않은 필수 파일: ${required.filter((p) => !readEvidence.includes(p)).join(', ') || '(필수 목록이 1건 이하)'}`);
  }
  if (w.role === "review" && reviewResults[story]) reviewFingerprints[story] = codeFingerprint();
  if (code === 0 && postOk) return "ok";
  if (code === 0 && !postOk) {
    // (U2) no-op 차단: CLI가 오류를 삼키고 exit 0 — 산출물 무변경이면 성공 아님
    note(`✖ NO-OP STOP — [${story}] ${stage}: exit=0 이지만 스토리 산출물이 갱신되지 않음. 로그를 확인하세요: ${logFile}`);
    push("NO-OP STOP", `[${story}] ${stage} — exit 0인데 산출물 무변경. 로그 확인 필요.`);
    process.exit(4);
  }
  if (code !== 0 && postOk) {
    // (U2) 작업 완료 후 비정상 종료(stream-idle 류) → 경고 후 계속
    note(`⚠ [${story}] ${stage}: 산출물은 완성됐으나 프로세스가 비정상 종료(exit=${code}). "작업 완료 후 비정상 종료"로 간주하고 계속.`);
    return "ok";
  }
  // code !== 0 && !postOk
  const combined = `${res.stdout || ""}\n${res.stderr || ""}`;
  // (2026-12-25 Baroos 1-282) 작업자 시간 상한 초과는 모델 장애·한도가 아니다 — 끊긴 작업 기록 속 글자로 분류하지 않고 그 스토리만의 일로 끝낸다.
  // 종전엔 transient 로 적어 제공자 전체를 1분 막았고, 그 사이 시작한 뒤 스토리 5건이 모델을 못 골라 바로 멈췄다.
  if (timedOut && routingEnabled) return "timeout"; // 라우팅을 끈 설정은 종전 그대로(아래 classify)
  {
    const kind = routingEnabled ? failureKind(w.provider === 'codex' ? codexFailureText(res) : combined) : w.classify(combined, res);
    // 한도면 CLI 가 알려 준 풀림 시각까지 그 모델을 보류한다(기본 15분마다 헛호출 대신) — 2026-12-14
    const retryAt = kind === 'limit' ? limitResetAt(combined) : null;
    if (routingEnabled) lastRoutingFailure = { detail: redactSecrets(w.provider === 'codex' ? codexFailureText(res) : combined).slice(-1500), ...(retryAt ? { retryAt } : {}) };
    // (U3/U7/U8/U8-b) 인증·지출 한도·사용량 한도 — 호출부(runStage)가 대기/중단 판단
    if (kind !== "other") return kind;
  }
  if (timedOut) {
    note(`✖ STOP — [${story}] ${stage} 타임아웃(${stageTimeoutMs / 60000}분 초과). 배치 중단. log=${logFile}`);
  } else {
    note(`✖ STOP — [${story}] ${stage} 실패(exit=${code}). 배치 중단. log=${logFile}`);
  }
  // 2026-08-28 진단 보강(2026-08-27 밤 2-3 실사고): 세션 stdout 이 「완료」 보고인데 스토리
  // 산출물 mtime 이 전진하지 않은 경우 — 보고가 실물과 다르다(거짓 완료 보고). 아침 분석이
  // 로그 대조 없이 원인을 즉시 알 수 있게 STOP 사유에 명시한다. 판정 자체는 종전(실측 우선).
  if (/완료|완주/.test((res.stdout || "").slice(-3000))) {
    note(`   ⚠ 보고·실물 불일치 — 세션 stdout 은 완료를 보고하나 스토리 산출물(md) mtime 미전진. 세션 보고를 신뢰하지 말고 파일 실물로 판단할 것.`);
  }
  note(escalationReport({
    story, stage, situation: `${w.provider} 워커가 ${timedOut ? "타임아웃" : `exit=${code}`}로 끝났고 스토리 산출물이 갱신되지 않았다`,
    cause: `분류 other(인증·한도 아님) — 로그 확인: ${logFile}`,
    tried: [`${w.provider} 워커 1회(모델 ${shownModel(model)})`],
    options: ["로그의 마지막 오류를 보고 같은 명령 재실행(완료 단계 자동 skip)", "스토리 스펙·환경(권한 allow 규칙·의존성)을 고친 뒤 재실행", `해당 단계 모델/프로바이더를 바꿔 재실행(--${stage}-model)`],
    recommendation: "로그 확인 후 같은 명령 재실행", risk: "낮음(산출물 무변경 · 커밋 0)",
  }));
  push("BATCH STOP", `[${story}] ${stage} ${timedOut ? "타임아웃" : `실패(exit=${code})`} — 로그 확인 필요.`);
  process.exit(1);
}

const workerTimeoutWhy = `작업자 시간 초과(${stageTimeoutMs / 60000}분)`; // exit-info 의 why — kind 는 worker-timeout
/** 단계 실행 + 인증·한도 오류 시 (U7/U8) 대기·자동 재시도. 성공 외에는 내부에서 exit. */
const MAX_AUTH_RETRY_PER_STAGE = 5; // 프로브만 통과하고 단계는 계속 실패하는 병리 케이스의 무한루프 방지

// 모델 품질 사다리(👤 2026-08-28 운영 원칙): 최상위 모델을 우선 쓰되, **그 모델만 한도**에 걸리면
// 대기하지 말고 차순위로 자동 전환해 계속 일한다(월 지출 한도는 대기로 안 풀린다 — 같은 날 실사고:
// fable 만 차단·opus 정상인데 배치 전체가 한도 대기로 공전). 전환은 그 단계·그 배치에 한정된다.
// 👤 2026-08-29 개정: AUTO_MODEL_LADDER 환경변수로 사다리를 좁힐 수 있다(예: "fable" 단일 =
// 타 모델 자동 강등 금지 — 정보 오류 사유. 한도 시 전환 대신 waitAuthMin 리셋 대기로 떨어진다).
// v3: 사다리 끝에서 **다른 프로바이더**로 넘어갈 수 있다(--codex-roles 의 역할 · 가용 · 전환 1회 상한).
const MODEL_LADDER = (process.env.AUTO_MODEL_LADDER || "fable,opus,sonnet")
  .split(",").map((s) => s.trim()).filter(Boolean);
// avoid = 교차검증 회피 대상(리뷰가 dev 와 같은 모델로 떨어지지 않게 건너뛴다 — 👤 2026-08-28:
// 같은 모델의 자기 검증은 같은 맹점을 공유한다).
function nextModelDown(model, avoid, ladder = MODEL_LADDER) {
  const r = nextWorkerDown({ current: model, avoid, ladder, availability: {}, allowedProviders: ["claude"] });
  return r ? formatModelSpec(r.next) : null;
}
/** v3 — 프로바이더까지 포함한 사다리. 반환 { spec, switched } 또는 null. 전환 횟수는 **스토리당** 1회(F33). */
// limitMode(👤 2026-09-07 · Sol-high 16차 H1): 한도 사다리는 정책 모드를 따른다 — 'floor' 는 sonnet 을 빼고(fable→opus 만),
// 'relax'(회수 dev)만 sonnet 까지. dev 의 한도 전환은 어떤 모드든 claude 안에서만이다(구현은 Claude 경계 · 라우팅 경로와 같은 불변식).
// null(한도가 아닌 사유 · 예: codex 인증 불가)이면 종전 그대로.
function nextWorkerSpec(stage, story, avoid, limitMode = null) {
  const allowed = limitMode && stage === "dev" ? ["claude"] : allowedProvidersFor(stage);
  const ladder = limitMode === "floor" ? MODEL_LADDER.filter((m) => m !== "sonnet") : MODEL_LADDER;
  const availability = allowed.includes("codex") ? providerAvailability() : {};
  const r = nextWorkerDown({ current: models[stage], avoid, ladder, availability, allowedProviders: allowed, switchesUsed: switchesUsed[story] ?? 0, maxSwitches: 1 });
  if (!r) return null;
  if (r.switched) switchesUsed[story] = (switchesUsed[story] ?? 0) + 1;
  return { spec: formatModelSpec(r.next), switched: r.switched };
}

// 교차검증 강제(👤 2026-08-28) — 같은 배치에서 dev 가 실제로 쓴 모델과 review 모델이 같아지면
// (장부가 같거나, dev 가 사다리로 강등돼 우연히 겹친 경우) review 를 「dev 와 다른 모델 중
// 최상위」로 바꾼다: dev=opus → review=fable(상위 교차 우선), fable 한도면 사다리가 sonnet(하위
// 교차)으로. sonnet 리뷰는 범위 고정 회수 diff 에는 충분하고, 신규 구현 리뷰가 sonnet 까지
// 떨어지는 조합은 이 순서상 발생하지 않는다(신규 dev=fable → review 는 opus 부터).
// v3: 프로바이더 차원까지 본다(codex↔codex 면 claude 최상위) — 자동으로 codex 로 옮기지는 않는다(비용은 편성기 몫).
function enforceCrossModel(stage) {
  if (stage !== "review" || !stages.includes("dev")) return;
  // 👤 2026-09-26 (나) codex 끼리라도 모델이 다르면(sol 구현 → astra 리뷰) 교차 — 설정 modelPolicy.codexDev 가 켜진 때만
  if (codexDevPolicy(routingConfig.modelPolicy?.codexDev).enabled && codexPairCross(models.dev, models.review)) return;
  const r = enforceCrossSpec({ dev: models.dev, review: models.review, ladder: MODEL_LADDER });
  if (r.changed) {
    const alt = formatModelSpec(r.review);
    note(`⇄ review 모델 교차검증 조정: dev 와 동일(${shownModel(models.dev)}) → ${shownModel(alt)} (같은 모델 자기 검증 방지)`);
    models.review = alt;
  }
}

function runStage(stage, story, variant = null) {
  if (routingEnabled) return runRoutedStage(stage, story, variant);
  enforceCrossModel(stage);
  for (let authRetry = 0; ; authRetry++) {
    const r = runClaude(stage, story, variant); // "ok" | "auth" | "limit" | "spend"
    if (r === "ok") return;
    const avoid = stage === "review" && stages.includes("dev") ? models.dev : null;
    // (U8-b) spend 는 사다리를 타지 않는다 — 계정 전체 지갑이라 어떤 모델로 바꿔도 같다.
    if (r === "limit") {
      // 👤 2026-09-07 「1 추천대로」: 한도 강등은 정책이 정한다 — review 는 block(사다리 없이 리셋 대기), 회수 dev 만 relax.
      const limitMode = limitDowngradeMode({ stage, batchKind, policy: routingConfig.modelPolicy?.limitDowngrade });
      if (limitMode === "block") note(`⏸ [${story}] ${stage}: ${shownModel(models[stage])} 한도 — 강등 금지 정책(${stage}·${batchKind}) · 사다리 없이 리셋 대기`);
      const down = limitMode === "block" ? null : nextWorkerSpec(stage, story, avoid, limitMode);
      if (down) {
        note(`↘ [${story}] ${stage}: ${shownModel(models[stage])} 한도 — ${shownModel(down.spec)} 로 자동 전환(${down.switched ? "프로바이더 전환 · 스토리당 1회" : "품질 사다리 차순위"} · 대기 없음)`);
        push("MODEL FALLBACK", `[${story}] ${stage} — ${shownModel(models[stage])} 한도로 ${shownModel(down.spec)} 전환(자동)`);
        if (down.switched) discardPartialWork(stage, story); // 이어받기 금지 — 다른 벤더는 처음부터
        models[stage] = down.spec;
        continue; // 전환 즉시 재시도(사다리는 최대 2단 + 프로바이더 전환 1회 — 재시도 상한 5 안에서 충분)
      }
    }
    // v3: codex 인증 오류는 밤에 사람이 풀 수 없다 — 다른 프로바이더가 있으면 그쪽으로(전환 1회 상한)
    if (r === "auth" && parseModelSpec(models[stage]).provider === "codex") {
      const down = nextWorkerSpec(stage, story, avoid);
      if (down) {
        note(`↘ [${story}] ${stage}: codex 인증 불가 — ${shownModel(down.spec)} 로 전환(대기 없음)`);
        if (down.switched) discardPartialWork(stage, story);
        models[stage] = down.spec;
        continue;
      }
    }
    const failedProvider = parseModelSpec(models[stage]).provider;
    // 대기 모드면 복구 후 같은 단계 재실행, 아니면 handleFailure가 exit(3|5)
    if (authRetry >= MAX_AUTH_RETRY_PER_STAGE) {
      note(`✖ ${KIND[r].tag} STOP — [${story}] ${stage}: 복구 후에도 ${MAX_AUTH_RETRY_PER_STAGE}회 연속 ${KIND[r].what}. 환경 점검 필요(재로그인 계정·CLAUDE_BIN·네트워크·한도). 배치 중단.`);
      push(`${KIND[r].tag} STOP`, `[${story}] ${stage} — ${MAX_AUTH_RETRY_PER_STAGE}회 연속 ${KIND[r].what}. 환경 점검 필요.`);
      writeExitInfo({ code: KIND[r].exit, kind: r, provider: failedProvider, story, stage, why: `${MAX_AUTH_RETRY_PER_STAGE}회 연속` });
      process.exit(KIND[r].exit);
    }
    writeExitInfo({ code: KIND[r].exit, kind: r, provider: failedProvider, story, stage, why: KIND[r].what });
    // (F3) codex 실패는 claude 프로브로 복구를 판정할 수 없다 — 대기 없이 STOP(pollable=false)
    handleFailure(r, `[${story}] ${stage}`, resolve(logDir, `${story}-${stage}.log`), failedProvider !== "codex");
    note(`↻ [${story}] ${stage} 재시도 (복구 후, ${authRetry + 1}/${MAX_AUTH_RETRY_PER_STAGE})`);
  }
}

let lastRoutingFailure = {};
function routedProfile(story) {
  const file = findStoryFile(story);
  const text = file ? readFileSync(file, 'utf8') : '';
  const files = parseFileList(text) ?? []; // null = File List 절 없음(새 backlog 스토리) → 미상으로 최대 위험/난도
  const unknown = !text.trim() || !files.length;
  const risk = storyRisk({ text, files });
  return { risk: Math.max(unknown ? 4 : 0, risk.score),
    difficulty: Math.max(unknown ? 8 : 0, storyDifficulty({ text, files }).score),
    // 👤 2026-12-10 노력 high 근거(경로·[5범주]) — 모델 배정(risk)은 그대로, 노력만 이 근거로 판정한다.
    effort: effortEvidence({ flags: risk.flags, files, text, noDeferPaths }) };
}
/** 구현자 모델 — 완주 판정(T6)이 읽는 것과 같은 기록만(runner-rules.implementerRecord). 옛 매니페스트·실행 일지로 대신하지 않는다: 그 기록으로는 검토를 돌려도 끝나지 않는다(2026-12-23 · BarosOne 21-1 12회 반복). */
const knownDevModel = (story) => { const w = implementerRecord(state, story); return w?.model || w?.provider || ''; }; // CLI 기본 모델이면 model 이 빈다 — 제공자만으로도 다른 쪽을 고른다
const reviewAvoid = (story) => knownDevModel(story) || (stages.includes('dev') ? models.dev : '');
function runRoutedStage(stage, story, variant) {
  const profile = routedProfile(story);
  const availability = dryRun ? {} : providerAvailability();
  const providers = Object.fromEntries(['claude', 'codex'].map((p) => [p, {
    ...routingConfig.providers?.[p],
    available: dryRun ? true : availability[p]?.available === true,
  }]));
  if (noCodex || (!dryRun && providers.codex.available && !codexCwdInfo().ok)) providers.codex.available = false;
  const router = new StageRouter({ stateDir: modelStateDir, providers, exhausted: routingConfig.exhaustedModels ?? [],
    claudeLadder: process.env.AUTO_MODEL_LADDER ? MODEL_LADDER : null, codexDev: routingConfig.modelPolicy?.codexDev ?? null,
    reviewMinTier: routingConfig.modelPolicy?.reviewMinTier, claudeCross: routingConfig.modelPolicy?.claudeCross ?? null }); // 👤 2026-10-21 reviewMinTier
  const attempted = [];
  // 👤 2026-10-11 「추천안 2」: modelPolicy.recoveryDevFloor=1 이면 회수 dev 는 처음부터 하한 sonnet(한도 완화와 같은 길) — 신규 dev·review 는 불변.
  let limitRelief = policyRelief({ stage, batchKind, policy: routingConfig.modelPolicy }); // 회수 dev 가 한도를 만나면 true — choose 의 품질 하한이 sonnet 까지 내려간다
  const avoid = stage === 'review' ? reviewAvoid(story) : ''; // 구현자 기록이 없으면 본문 루프가 이 단계를 부르지 않는다
  // 👤 2026-09-26 (나) modelPolicy.codexDev 가 이 위험도의 구현을 허용하면 dev 는 codex(sol) 우선 — 아니면 종전(해시 홀짝 · 고위험 fable).
  const codexDevHere = stage === 'dev' && codexDevAllowed(profile.risk, routingConfig.modelPolicy?.codexDev);
  const preferProvider = stage === 'dev' ? (codexDevHere ? 'codex' : preferredDevProvider(story)) : stage === 'review' && providerOf(avoid) === 'claude' ? 'codex' : 'claude';
  let preferred = flag('policy-assigned') ? models[stage] :
    stage === 'dev' && profile.risk >= 4 && !codexDevHere ? 'fable' : ['create', 'mockup', 'replan'].includes(stage) ? (models[stage] || 'fable') : '';
  let waited = false, timedOutProvider = '';
  for (;;) {
    const request = { role: stage, ...profile, preferred, preferProvider, avoid, attempted, limitRelief };
    const selected = router.choose(request);
    if (!selected) {
      if (timedOutProvider) {
        // 종료 번호는 종전 그대로 5(뒤 배치 계속 · 무작업이면 원장 환불 · 차단기에 안 셈) — 까닭만 구별되게 적는다.
        note(`⏸ [${story}] ${stage}: ${workerTimeoutWhy} — 이 작업만 보류(모델 차단 없음)`);
        writeExitInfo({ code: 5, kind: 'worker-timeout', provider: timedOutProvider, story, stage, models: attempted, why: workerTimeoutWhy });
        process.exit(5);
      }
      // 통신 장애의 짧은 차단뿐이면 풀릴 때까지 단계마다 한 번만 기다린다(2026-12-25). 이 단계에서 이미 실패한 모델이 있으면 기다리지 않는다 — 전환 상한에 걸려 헛기다림이 된다
      const freeAt = dryRun || waited || attempted.length ? null : router.transientFreeAt(request);
      if (freeAt) {
        waited = true;
        const waitMs = Math.max(0, freeAt - Date.now());
        note(`⏳ [${story}] ${stage}: 통신 장애로 모델이 잠깐 막힘 — ${Math.ceil(waitMs / 1000)}초 기다렸다 다시 고른다(1회)`);
        sleepSync(waitMs + 100);
        continue;
      }
      note(`⏸ [${story}] ${stage}: 품질·교차검증 기준을 만족하는 가용 모델 없음 — 대기 점유 없이 이 작업 보류`);
      writeExitInfo({ code: 5, kind: 'routing-blocked', story, stage, models: attempted, why: 'no eligible model; shared cooldown applies' });
      process.exit(5);
    }
    const previous = attempted.at(-1);
    if (previous && providerOf(previous) !== selected.provider) {
      if ((switchesUsed[story] ?? 0) >= 1) {
        attempted.push(selected.model);
        continue;
      }
      countProviderSwitch(story, stage, selected.model, '공유 모델 상태·품질 기준');
    }
    models[stage] = selected.model;
    note(`[MODEL-ROUTE] story=${story} stage=${stage} model=${selected.model} risk=${profile.risk} difficulty=${profile.difficulty}${previous ? ` from=${previous}` : ''}`);
    lastRoutingFailure = {};
    const requestStarted = Date.now();
    const result = runClaude(stage, story, variant);
    if (result === 'ok') {
      if (!dryRun) {
        router.record(selected.model, 'success', { role: stage, story, startedAt: requestStarted });
        state.workers ??= {};
        state.workers[key(story, stage)] = { model: selected.model, provider: selected.provider, at: stamp() };
        if (stage === 'review' && reviewResults[story]) {
          state.reviews ??= {};
          state.reviews[story] = { fingerprint: codeFingerprint(), result: reviewResults[story] };
        }
        state.schema = "batch-24-multiag/state/1";
  writeFileAtomic(stateFile, JSON.stringify(state, null, 2));
      }
      return;
    }
    if (result === 'timeout') {
      // 공유 모델 상태에는 적지 않고 이 단계에서만 그 제공자를 뺀다 — 같은 제공자의 다른 모델로 또 상한까지 돌리지 않게.
      // 다른 제공자로 한 번 넘기는 종전 길은 둔다(스토리당 전환 1회 상한 · 한쪽 CLI 가 멈춰 있을 때 그 스토리가 나아갈 유일한 길).
      providers[selected.provider].available = false;
      timedOutProvider = selected.provider;
      attempted.push(selected.model);
      preferred = '';
      continue;
    }
    // 「spend limit」 문구 ≠ 크레딧 지갑(2026-09-09 실측: Fable 주간 모델별 한도 100% 를 CLI 가 이 문구로 냈다). 슬롯 시작 스냅샷이
    // 그 모델의 플랜 한도를 증언하면 limit(모델 스코프 · 리셋 시각)로 기록해 사다리를 탄다 — spend 는 프로바이더 전체를 30분 막아 opus 까지 세운다.
    const spendAsLimit = result === 'spend' && !dryRun ? reclassifySpend(readUsageSnapshot(modelStateDir), selected.model) : null;
    if (spendAsLimit) {
      note(`↔ [${story}] ${stage}: ${selected.model} 「spend limit」 문구지만 사용량 실측은 ${spendAsLimit.reason} — 모델 한도(limit)로 기록(계정 지갑 차단 아님)`);
      router.record(selected.model, 'limit', { role: stage, story, retryAt: spendAsLimit.retryAt, ...lastRoutingFailure });
    } else router.record(selected.model, result, { role: stage, story, ...lastRoutingFailure });
    attempted.push(selected.model);
    if (result === 'limit' || spendAsLimit) {
      // 👤 2026-09-07 「1 추천대로」: 마감 재검수(review)는 한도에 다른 모델을 고르지 않는다(리셋 대기 · exit 5 = 날씨).
      // 회수 dev 는 품질 하한을 sonnet 까지 내려 계속한다(relax). 그 밖(신규 dev · create/replan/mockup)은 종전 하한 안에서만.
      const mode = limitDowngradeMode({ stage, batchKind, policy: routingConfig.modelPolicy?.limitDowngrade });
      if (mode === 'block') {
        note(`⏸ [${story}] ${stage}: ${selected.model} 사용량 한도 — 강등 금지 정책(${stage}·${batchKind}) · 다른 모델을 고르지 않고 리셋 대기`);
        writeExitInfo({ code: 5, kind: 'limit', provider: selected.provider, story, stage, why: `한도 — 강등 금지(${stage}·${batchKind})`, ...(lastRoutingFailure.retryAt ? { retryAt: lastRoutingFailure.retryAt } : {}) });
        process.exit(5);
      }
      if (mode === 'relax' && !limitRelief) {
        limitRelief = true;
        note(`↘ [${story}] ${stage}: ${selected.model} 사용량 한도 — 회수 dev 강등 허용(품질 하한 → sonnet · modelPolicy.limitDowngrade)`);
      }
    }
    // Keep Fable → Opus for planning/high-risk dev, bounded by the role's quality floor.
    preferred = selected.model === 'fable' ? 'opus' : '';
  }
}

/** (M5 · 2026-09-02 3차 리뷰) 설정에 적힌 자유형 명령 한 줄 → 실행파일 + argv.
 *  종전에는 qa·조건부 게이트·배치 e2e 가 전부 `spawnSync(cmd, { shell:true })` 였다 — 저장소 안 설정
 *  한 줄이 `npm run qa & git push …` 이면 두 번째 명령이 그대로 돌았다. 이제 셸을 거치지 않는다.
 *  형식이 규율을 벗어나면(셸 연산자·따옴표 불균형) **실행 전에** 멈춘다 — 없는 검사를 통과로 세지 않기 위해
 *  RED 가 아니라 fail-closed STOP(exit 6)이다(설정 오류를 코드 결함으로 오진하지 않는다). */
function planCommand(label, cmd) {
  try {
    return normalizeCommand(cmd);
  } catch (e) {
    note(`✖ COMMAND FORMAT STOP — ${label}: ${e?.message ?? e}`);
    note(`   형식: \`<실행파일> <인자>…\`(공백 구분 · 따옴표 허용). \`&&\`·\`|\`·\`;\`·리디렉션 같은 셸 연산자는 쓸 수 없다 — 사슬은 npm script 안에 두세요.`);
    push("COMMAND FORMAT STOP", `${label} 명령 형식 거부 — 셸 연산자·메타문자는 실행하지 않는다`);
    writeExitInfo({ code: 6, kind: "command-format", provider: "n/a", story: "", stage: label, why: String(e?.code ?? e?.message ?? "UNSAFE_COMMAND") });
    process.exit(6);
  }
}

// ---- (P4) 품질 루프 — 무결성 검사 → qa 게이트 → (RED 면 예산 안에서 수리 → 재검증) ----
const pkgScripts = (() => { try { return JSON.parse(readFileSync(resolve("package.json"), "utf8")).scripts ?? {}; } catch { return {}; } })();
const gates = detectGates(pkgScripts);
const qaChain = parseQaChain(pkgScripts.qa ?? "");
const qualityLog = {}; // story → { attempts, signatures, integrity, qaExit, failureKind, escalation }
function workingTreeChanges() {
  const changes = git(["diff", "--name-status", "HEAD", "--"]).out.split("\n").map((l) => l.trim()).filter(Boolean)
    .map((l) => { const [status, ...rest] = l.split(/\t/); return { status, path: rest[rest.length - 1] }; });
  let diff = git(["diff", "HEAD", "--"]).out;
  // (#8) 미추적 **신규** 파일은 종전에 이름만 changes 에 들어가고 내용은 어떤 검사도 받지 않았다 —
  // 수리 워커가 `tests/new.test.ts` 를 새로 만들며 `describe.only` 를 넣으면 qa 는 일부만 돌고 무결성도 통과했다.
  // 이제 미추적 파일 본문을 무결성 diff 에 넣는다(텍스트 · 1MB 상한 · 바이너리 제외 · 민감 경로 제외).
  for (const f of splitLines(git(["-c", "core.quotepath=false", "ls-files", "--others", "--exclude-standard"]).out)) {
    changes.push({ status: "A", path: f });
    if (f.includes("auto-pipeline-logs/") || isSensitivePath(f)) continue;
    const d = untrackedUnifiedDiff(f);
    if (d) diff += `\n${d}`;
  }
  return { changes, diff, files: changes.map((c) => c.path) };
}
// 시험 일꾼이 못 뜬 환경 실패의 재시도(2026-12-23 Baroos 9-8) — 설정 `quality.environmentRetries`(기본 2회 · 0~5) · `quality.environmentRetryWaitSec`(기본 60초).
const envSetting = (name, def, max) => { const n = Number(routingConfig.quality?.[name] ?? def); return Number.isFinite(n) ? Math.min(max, Math.max(0, n)) : def; };
const ENV_RETRIES = Math.floor(envSetting('environmentRetries', 2, 5));
const ENV_RETRY_WAIT_SEC = envSetting('environmentRetryWaitSec', 60, 1800);
const TIMEOUT_RETRIES = Math.floor(envSetting('timeoutRetries', 1, 3)); // 실패한 시험 없이 시간 제한에 끊긴 검사(2026-12-24 BarosOne 12-6) — 한 번이 길어 따로 센다
/** 못 돈 시험 파일 — 완료 원장(state.json)에 남겨 재개·수리·다른 작업 폴더에서도 이어진다. {base: 그때의 비교 기준 커밋, files: [{gate, file, project}]}.
 *  지워진 파일은 통과할 수 없으니 뺀다(시험 삭제는 무결성 검사가 따로 막는다). 비교 기준은 아래 unverified 한 곳에서 정한다(base 는 옛 기록을 이어받을 때만 읽는다). */
function unstartedOf(story) {
  return { files: (state.unstarted?.[story]?.files ?? []).filter((x) => existsSync(resolve(x.file))) };
}
function saveUnstarted(story, value) {
  state.unstarted ??= {};
  if (value) state.unstarted[story] = { base: value.base, files: value.files.filter((x, i, all) => all.findIndex((y) => y.gate === x.gate && y.file === x.file && y.project === x.project) === i) };
  else delete state.unstarted[story];
  writeFileAtomic(stateFile, JSON.stringify(state, null, 2));
}
// ---- (2026-12-25 BarosBid 1-17) 아직 통과 못 한 범위 — state.unverified[story] = { base, files, live } ----
// 검사에 실패한 코드가 「STOP 잔여물 보존」 커밋으로 들어가면 다음 회차의 HEAD 대비 변경분은 문서뿐이라 관문 0개로 통과했다.
// base = 연 때의 HEAD(통과할 때까지 안 바뀐다) · files = 그 스토리가 고친 파일(null = 제한 없이 전체) · live = 엔진이 도는 동안의 HEAD(정리되면 null).
// 지우는 자리는 그 범위로 한 검사가 통과한 runQualityLoop 한 곳뿐이다.
let scopeStory = ""; // 이번 실행이 지금 만지는 스토리
const legacyScope = new Set(); // 시작할 때 qa 미완료 · 기록 없음 = 옛 엔진이 남겼을 수 있는 상태(dev 도중 끊긴 것 포함)
const zPaths = (args) => { const r = git(args); if (r.code !== 0) throw new Error(r.err || `git ${args[0]} failed`); return r.out.split("\0").filter((p) => p && !generatedPath.test(p)); };
const treePaths = (since = "HEAD") => [...zPaths(["diff", "--no-renames", "--name-only", "-z", since, "--"]), ...zPaths(["ls-files", "--others", "--exclude-standard", "-z"])];
/** 검사기가 보는 파일인가(소스·시험·설정) */
const gatedPath = (p) => classifyRisk({ files: [p] }).category !== "docs";
/** 기록할 이름만 모은다 — 민감 이름(.env·키·자격증명)은 적지 않는다(state.json 은 커밋되고 증거 diff 에 실린다). 그 가운데 검사기가 보는 파일이 있으면
 *  이름 대신 null(좁히지 않음)로 둔다 — `src/id_rsaFormat.ts` 가 기록에서 빠져 다음 회차에 빈 검사로 통과했다(2026-12-25). */
const mergeFiles = (...lists) => {
  const all = lists.includes(null) ? null : [...new Set(lists.flat())].sort();
  return !all || all.some((p) => isSensitivePath(p) && gatedPath(p)) ? null : all.filter((p) => !isSensitivePath(p));
};
const commitFiles = (sha) => zPaths(["diff", "--no-renames", "--name-only", "-z", `${sha}^1`, sha, "--"]);
const saveState = () => writeFileAtomic(stateFile, JSON.stringify(state, null, 2));
const titles = (range) => git(["log", "--first-parent", "--format=%H %s", range]).out.split("\n").map((l) => [l.split(" ")[0], l.slice(l.indexOf(" ") + 1)]);
/** (2026-12-25) range 에서 이 스토리가 남긴 「STOP 잔여물 보존」 커밋(새것부터) — ⓐ 제목에 적힌 스토리 번호가 이 스토리 하나뿐(`1-1` 은 `1-17`·`11-1` 이 아니다 ·
 *  날짜는 번호가 아니다)이거나 ⓑ 그 커밋이 이 스토리 문서를 바꿨다(번호 없는 감시자 커밋 · 여러 스토리가 같이 적힌 제목은 이것으로만 가린다). 병렬이면 사이에 남의 착지가 섞인다. */
function ownStops(story, range) {
  const num = /^\d+-\d+/.exec(story)?.[0];
  const stops = titles(range).map(([sha, title]) => [sha, /STOP 잔여물 보존 — (.*?)(?: · 워커가 |$)/.exec(title)?.[1]]).filter(([, label]) => label != null);
  if (!stops.length) return [];
  const doc = findStoryFile(story);
  const touched = new Set(doc ? git(["log", "--first-parent", "--format=%H", range, "--", `:(top,literal)${rel(doc)}`]).out.split("\n") : []);
  const onlyMine = (label) => { const named = label.replace(/\d{4}-\d{2}-\d{2}/g, " ").match(/(?<![\d.-])\d+-\d+(?!\d)/g) ?? []; return named.length > 0 && named.every((n) => n === num); };
  return stops.filter(([sha, label]) => touched.has(sha) || onlyMine(label)).map(([sha]) => sha);
}
/** 옛 상태의 기준 — 마지막 완료 커밋 뒤, 이 스토리가 남긴 보존 커밋들에서 찾는다. 못 찾으면 null. */
function scopeFromStops(story) {
  const num = /^\d+-\d+/.exec(story)?.[0];
  const done = num ? new RegExp(`^auto\\(${num}(?!\\d)`) : null;
  const finished = titles("HEAD").find(([, title]) => (done ? done.test(title) : title.startsWith(`auto(${story})`)))?.[0];
  const hits = ownStops(story, finished ? `${finished}..HEAD` : "HEAD").map((sha) => ({ sha, files: commitFiles(sha) })).filter((h) => h.files.length); // 문서뿐인 보존(만들기 단계 등)은 검사할 것이 없다
  const base = hits.length ? git(["rev-parse", "--verify", "-q", `${hits.at(-1).sha}^1`]).out.trim() : "";
  return base ? { base, files: mergeFiles(...hits.map((h) => h.files)) } : null;
}
function firstScope(story, head, given) {
  if (given) return { base: given, files: null };
  const old = state.unstarted?.[story]?.base;
  if (old && (legacyScope.has(story) || unstartedOf(story).files.length)) return { base: old, files: null };
  const found = legacyScope.has(story) ? scopeFromStops(story) : null;
  if (found) note(`ℹ [${story}] 앞 회차에 통과 못 한 코드가 이미 커밋돼 있다 — 보존 커밋에서 찾은 ${found.base.slice(0, 7)} 부터 ${found.files ? `파일 ${found.files.length}개를` : "전체를"} 다시 검사한다`);
  else if (legacyScope.has(story) && isDone(story, "dev")) note(`ℹ [${story}] 검사를 통과한 기록이 없는데 이 스토리의 보존 커밋을 못 찾았다 — 지금 커밋부터 검사한다`);
  return found ?? { base: head, files: [] };
}
/** 범위를 열거나(코드를 쓰는 단계 · 검사 시작) 이어받는다. 돌려주는 것 = 검사에 쓸 {base, files} · 기준 커밋을 못 구하면 null(통과로 치지 않는다 · 호출부가 보류). */
function openScope(story) {
  const head = headSha();
  if (!head) return { base: "HEAD", files: null }; // 커밋이 없는 저장소 — 종전대로 검사기가 멈춘다
  const asked = opt("quality-base", ""), given = asked && git(["merge-base", asked, "HEAD"]).out.trim() && git(["rev-parse", "--verify", "-q", `${asked}^{commit}`]).out.trim();
  if (asked && !given) return null; // 없거나 지금 갈래와 이어지지 않는 커밋 — 저장하면 다음 회차까지 고착된다
  state.unverified ??= {};
  const rec = (state.unverified[story] ??= firstScope(story, head, given));
  if (given) rec.base = given; // 사람이 명시한 기준이 남은 기록보다 앞선다
  if (scopeStory !== story && rec.live && rec.live !== head && Array.isArray(rec.files)) {
    // 앞 실행이 정리하지 못하고 죽었다 — 남은 변경은 감시자·러너가 보존 커밋한다. 그 사이 남의 착지가 끼므로 내 것만 더한다. 내 것이 없거나 못 읽으면 좁히지 않는다
    try {
      if (git(["merge-base", "--is-ancestor", rec.live, "HEAD"]).code !== 0) throw new Error("live commit is not an ancestor");
      const mine = ownStops(story, `${rec.live}..HEAD`);
      rec.files = mine.length ? mergeFiles(rec.files, ...mine.map(commitFiles)) : null;
    } catch { rec.files = null; }
  }
  rec.live = head; scopeStory = story;
  saveState();
  const base = String(rec.base ?? "");
  const usable = git(["merge-base", "--is-ancestor", base, "HEAD"]).code === 0 ? base : git(["merge-base", base, "HEAD"]).out.trim();
  return usable ? { base: usable, files: rec.files } : null;
}
/** 지금 스토리가 고친 파일을 기록에 더한다. git 이 답하지 못하면 false(live 를 남겨 다음 실행이 커밋에서 찾는다). */
function gatherScope() {
  const rec = state.unverified?.[scopeStory];
  if (!rec) return false;
  try {
    // 이미 있던 엔진 사본을 워커가 고친 것은 적지 않는다 — 보존할 때 HEAD 로 되돌려지므로(worktree-refresh) 남기면 뒤의 엔진 설치가 이 스토리 변경으로 잡힌다. 새로 만든 파일은 적는다
    const engineCopy = (p) => isRunnerToolingPath(p) && git(["cat-file", "-e", `HEAD:${p}`]).code === 0;
    if (Array.isArray(rec.files)) rec.files = mergeFiles(rec.files, treePaths(rec.live ?? "HEAD").filter((p) => !engineCopy(p)));
    return true;
  } catch { return false; }
}
/** 이번에 바뀐 코드·시험을 다음 검토가 꼭 보게 남긴다(File List 밖이어도 · 민감 이름은 안 적는다). */
function keepForRereview(story) {
  state.rereview ??= {};
  state.rereview[story] = [...new Set([...(state.rereview[story] ?? []), ...treePaths().filter((p) => gatedPath(p) && !isSensitivePath(p) && !isRunnerToolingPath(p))])].sort();
}
/** 스토리를 떠날 때·프로세스가 끝날 때 — 이번 실행이 만진 스토리의 기록만 정리한다. 어떤 오류도 종료 코드를 바꾸지 않는다. */
function settleScope() {
  // 검토 뒤 수리가 끝내 통과하지 못하고 끝나도 다음 검토가 그 파일을 꼭 보게 남긴다(통과한 회차는 voidStaleReview 가 남긴다)
  try { if (scopeStory && staleReview(scopeStory)) keepForRereview(scopeStory); } catch { /* 종료 코드를 바꾸지 않는다 */ }
  try { if (gatherScope()) { state.unverified[scopeStory].live = null; saveState(); } } catch { /* live 가 남아 다음 실행이 이어받는다 */ }
  scopeStory = "";
}
if (!dryRun) process.on("exit", settleScope);
const BASE_MISSING = "quality-base-missing";
function holdBaseMissing(story) {
  const asked = opt("quality-base", "");
  note(asked ? `⏸ [${story}] --quality-base 로 준 커밋(${asked})이 이 저장소에 없거나 지금 갈래와 이어지지 않는다 — 통과로 치지 않고 이 스토리만 보류한다. 있는 커밋을 다시 준다`
    : `⏸ [${story}] 앞에서 통과 못 한 코드의 비교 기준 커밋(${String(state.unverified?.[story]?.base ?? "?").slice(0, 12)})이 이 저장소에 없다 — 무엇을 검사해야 하는지 알 수 없어 통과로 치지 않고 이 스토리만 보류한다. 사람이 그 스토리 코드를 확인한 뒤 state.json 의 unverified 에서 이 스토리의 base 를 있는 커밋으로 고쳐야 풀린다`);
  holdForLater(story, BASE_MISSING, "qa", "quality base commit missing");
}
/** 품질 루프 — true = 통과 · false = 보류(기준 커밋 없음 · 환경 실패 재시도 소진 — 코드 실패가 아니다 · 호출부가 이 스토리만 남긴다) · 코드 실패는 안에서 STOP(exit 1). */
const repaired = new Set(); // 이번 실행에서 자동 수리가 돈 스토리
function runQualityLoop(story) {
  if (dryRun) { note(`[${story}][QUALITY] dry-run — no commands or manifests`); return true; }
  let envTries = 0, timeoutTries = 0;
  const unstartedFile = resolve(logDir, `${story}-unstarted.json`), scopeFile = resolve(logDir, `${story}-scope.json`);
  const q = (qualityLog[story] ??= { attempts: 0, signatures: [], integrity: [], qaExit: null, failureKind: "unknown", escalation: null, security: { required: false, reasons: [] }, performance: { required: false, reasons: [] } });
  const scope = openScope(story);
  if (!scope) {
    holdBaseMissing(story);
    Object.assign(q, { qaExit: 1, failureKind: BASE_MISSING, policy: { verdict: "not-verified", gates: [], why: "quality base commit missing" } });
    holdStory(story); finalizeManifest(story, null);
    return false;
  }
  for (;;) {
    const integ = [];
    if (!dryRun) {
      const wt = workingTreeChanges();
      q.diff = wt.diff; // 완료 판정기(T2 새 테스트 계수)가 이번 변경분을 본다

    }
    let blocks = integ.filter((f) => f.level === "block");
    let failure;
    if (blocks.length === 0) {
      const policyFile = resolve(logDir, `${story}-quality.json`);
      note(`→ [${story}] qa-gate: batch-24-multiag scoped quality`);
      // 이전 실행의 보고서를 먼저 지운다 — 게이트가 보고서를 못 쓰고 죽으면 종전엔 어제의 docs/ready 보고서를 다시 읽어
      // `coverage::ready` 로 3회 수리 뒤 STOP 했다(2026-10-08 2-18·1-54·4-22). 지우지 못하면 수정 시각으로 신선도를 가른다.
      let staleMtime = null;
      try { unlinkSync(policyFile); } catch (e) { if (e?.code !== 'ENOENT') { try { staleMtime = statSync(policyFile).mtimeMs; } catch { /* gone */ } } }
      // 병렬 워크트리 간 qa 직렬 잠금(AUTO_QA_MUTEX · 러너가 넣는다 · runtime/qa-mutex.mjs) — 게이트 프로세스 **밖에서** 기다려 대기가 stage 타임아웃을 먹지 않는다.
      // 시한을 넘기면 qa 를 돌리지 않고 STOP(fail-closed · 잠금 없는 동시 qa 는 공유 개발 DB 를 어지럽혀 결과를 믿을 수 없다).
      // 검사기에 넘길 보조 파일은 잠그기 전에 쓴다 — 쓰다가 죽어도 잠금이 남지 않게(2026-12-25)
      // 못 돈 시험 파일이 남아 있으면 검사기에 넘긴다 — 그 파일들의 통과 줄이 있어야 ready 이고 캐시에도 들어간다(판정은 검사기 한 곳).
      // 기준점·파일은 통과 못 한 범위(unverified)의 것이다: 멈춘 뒤 변경이 보존 커밋되면 HEAD 기준 변경분이 비어 그 코드를 다시 보지 않는다.
      const pending = unstartedOf(story);
      if (pending.files.length) writeFileSync(unstartedFile, JSON.stringify(pending.files));
      gatherScope();
      const scopeFiles = state.unverified?.[story]?.files ?? null;
      if (scopeFiles) writeFileSync(scopeFile, JSON.stringify(scopeFiles));
      const mutex = process.env.AUTO_QA_MUTEX ? acquireQaMutex({ path: process.env.AUTO_QA_MUTEX, log: (m) => note(`[${story}][QUALITY] ${m}`) }) : null;
      if (mutex?.timedOut) {
        note(`✖ STOP — [${story}] qa 직렬 잠금을 시한 안에 얻지 못했다(${process.env.AUTO_QA_MUTEX}). 다른 워커의 qa 가 멈춘 것으로 본다 — 사람/감시자가 lock 을 확인할 것.`);
        holdStory(story); finalizeManifest(story, null);
        writeExitInfo({ code: 1, kind: "qa", provider: parseModelSpec(models.dev).provider, story, stage: "qa", why: "qa-mutex-timeout" });
        process.exit(1);
      }
      if (mutex?.waitedMs > 0) note(`[${story}][QUALITY] qa 잠금 ${Math.round(mutex.waitedMs / 1000)}s 대기 뒤 획득`);
      let policyRun;
      try { policyRun = spawnSync(process.execPath, [join(SKILL_DIR, 'quality-gates.mjs'), '--base', scope.base, '--out', policyFile, ...(scopeFiles ? ['--scope', scopeFile] : []), ...(pending.files.length ? ['--unstarted', unstartedFile] : [])], { encoding: 'utf8', timeout: stageTimeoutMs, windowsHide: true }); }
      finally { mutex?.release(); }
      let report = null;
      try { if (staleMtime === null || statSync(policyFile).mtimeMs !== staleMtime) report = JSON.parse(readFileSync(policyFile, 'utf8')); } catch { report = null; }
      const outcome = qualityRunOutcome({ status: policyRun.status, report, stderr: policyRun.stderr });
      q.policy = outcome.policy;
      note(`   qa exit=${policyRun.status} log=${policyFile}`);
      if (outcome.mismatch) note(`[${story}][QUALITY][MISMATCH] ${outcome.mismatch}`);
      const qa = { code: outcome.code, out: JSON.stringify(q.policy) + String(policyRun.stderr ?? '') };
      if (qa.code !== 0) note(`[${story}][QUALITY][DETAIL] ${JSON.stringify({ verdict: q.policy.verdict, why: q.policy.why, tests: q.policy.testEvidence, execution: q.policy.executedTests, gates: q.policy.gates.map(g => ({ name: g.name, result: g.result, output: g.output?.slice(-1000) })), coverage: q.policy.coverage, integrity: q.policy.integrity })}`);
      for (const gate of q.policy.gates ?? []) {
        if (gate.output != null) writeFileSync(resolve(logDir, `${story}-${gate.name}.log`), scrubLog(`# ${gate.command}\n${gate.output}`));
        if (['security', 'performance'].includes(gate.name)) {
          if (gate.result === 'required-missing') note(`[${story}][QUALITY] 프로젝트에 대응 스크립트 없음 — ${gate.name} required-missing · 완료 차단`);
          else if (gate.exit != null) note(`[${story}][QUALITY] ${gate.name === 'security' ? '보안' : '성능'} 트리거 1건 — 게이트 ${gate.command} 실행${gate.sharedCommand ? '(공유 결과)' : ''}`);
          if (gate.result === 'fail') note(`[${story}][QUALITY] ${gate.name} 게이트 RED(exit=${gate.exit})`);
        }
      }
      writeFileSync(resolve(logDir, `${story}-qa.log`), scrubLog(q.policy.gates.filter(g => ['typecheck', 'lint', 'unit'].includes(g.name)).map(g => `# ${g.command}\n${g.output ?? g.result}`).join('\n')));
      q.testEvidence = q.policy.testEvidence;
      q.integrity = q.policy.integrity ?? [];
      blocks = q.integrity.filter(f => f.level === "block");
      for (const f of q.integrity) note(`[${story}][INTEGRITY][${f.level.toUpperCase()}] ${f.rule} ${f.file} — ${f.detail}`);
      q.security = { required: q.policy.risk?.security ?? false, reasons: q.policy.risk?.reasons?.security ?? [], ...(q.policy.gates.find(g => g.name === 'security') ?? { result: 'not-required' }) };
      q.performance = { required: q.policy.risk?.performance ?? false, reasons: q.policy.risk?.reasons?.performance ?? [], ...(q.policy.gates.find(g => g.name === 'performance') ?? { result: 'not-required' }) };
      q.qaExit = q.policy?.gates?.filter(g => ['typecheck', 'lint', 'unit'].includes(g.name)).every(g => g.result === 'pass') && q.policy?.gates?.length ? 0 : qa.code;
      // (2026-12-23 Baroos 9-8) 시험 일꾼이 못 뜬 것뿐인 실패는 고칠 코드가 없다 — 수리 횟수·같은 원인 횟수(q.attempts·q.signatures)에 넣지 않고 같은 검사를
      // **통째로** 다시 한다. 못 돈 파일만 다시 돌리면 실행 증거(executedTests)·커버리지(LCOV)가 반쪽이 된다.
      const env = qa.code === 0 ? null : environmentFailure(q.policy);
      const unproven = q.policy.unproven ?? [];
      if (env) saveUnstarted(story, { base: q.policy.base ?? null, files: [...pending.files, ...env.flatMap((e) => e.files.map((f) => ({ gate: e.gate, file: rel(f), project: e.project })))] });
      else if (qa.code === 0 && state.unstarted?.[story]) saveUnstarted(story, null);
      // (2026-12-24 BarosOne 12-6 · 12-9) 실패한 시험 없이 시간 제한에만 끊긴 검사는 한 번 더 한다(PC 가 바쁜 탓이면 수리 없이 통과). 또 끊기면 종전대로 수리로 보낸다
      // — 그 스토리의 느린 시험이 원인일 수 있고(12-9), 워커가 시간 초과임을 알아야 그것을 찾는다.
      const late = qa.code === 0 || env ? null : timeoutOnlyFailure(q.policy);
      if (late && timeoutTries < TIMEOUT_RETRIES) {
        timeoutTries++; q.envRetries = (q.envRetries ?? 0) + 1;
        q.failureKind = "environment";
        note(`⏳ [${story}][QUALITY][ENV] 검사 시간 초과(${late.join(",")}) — 끊기기 전 실패한 시험 0 · 코드 실패로 세지 않는다 · ${ENV_RETRY_WAIT_SEC}초 뒤 같은 검사를 다시 한다(${timeoutTries}/${TIMEOUT_RETRIES})`);
        sleepSync(ENV_RETRY_WAIT_SEC * 1000);
        continue;
      }
      if (env || unproven.length) {
        const missing = (env ? unstartedOf(story).files : unproven).map((u) => u.file).join(", ");
        q.failureKind = "environment";
        if (env && envTries < ENV_RETRIES) {
          envTries++; q.envRetries = (q.envRetries ?? 0) + 1;
          note(`⏳ [${story}][QUALITY][ENV] 시험 일꾼이 뜨지 못함(시작 시간 초과) — 실패한 시험 0 · 코드 실패로 세지 않는다 · ${ENV_RETRY_WAIT_SEC}초 뒤 같은 검사를 다시 한다(${envTries}/${ENV_RETRIES}) · 못 돈 파일: ${missing}`);
          sleepSync(ENV_RETRY_WAIT_SEC * 1000);
          continue;
        }
        const why = env ? `시험 일꾼 시작 시간 초과 — 재시도 ${envTries}회 소진` : `다시 한 검사는 통과했지만 못 돌았던 파일의 통과 기록이 없음`;
        note(`⏸ [${story}][QUALITY][ENV] ${why} · 통과로 치지 않는다 · 수리하지 않는다(코드 실패 아님) · 못 돈 파일: ${missing}`);
        q.qaExit = 1; // 요약이 초록이어도 매니페스트에 통과로 남기지 않는다
        q.policy = { ...q.policy, verdict: "not-verified", why: `environment: ${why}` };
        holdStory(story);
        finalizeManifest(story, null);
        return false;
      }
      if (qa.code === 0) {
        // qa GREEN 이어도 트리거된 조건부 게이트가 남아 있다 — 실행하고, 실패면 품질 루프 RED 다.
        const cg = null; // conditional gates executed exactly once by quality-gates.mjs
        if (!cg) {
          note(`[${story}][QUALITY][PASS] qa GREEN${q.attempts ? ` (수리 ${q.attempts}회 후)` : ""}${q.policy?.gates?.length === 0 ? ' · 품질 관문 대상 없음(0개)' : ''}${integ.length ? ` · 무결성 경고 ${integ.length}건` : ""}`);
          delete state.unverified?.[story]; legacyScope.delete(story); scopeStory = ""; // 여기서만 지운다 — 호출부의 markDone(qa) 가 완료 기록과 함께 한 번에 적는다
          return true;
        }
        failure = cg;
        q.failureKind = failure.kind;
      } else {
        const failedGate = q.policy?.gates?.find(g => g.result === 'required-missing') ?? q.policy?.gates?.find(g => g.result !== 'pass');
        const classified = classifyQaFailure(failedGate?.output ?? qa.out);
        // failures = 실패한 시험의 자리(파일:줄)만(2026-12-25 BarosBid 7-1 — 종전엔 수리 워커가 진짜 FAIL 을 못 받았다). 출력에 찍힌 값은 싣지 않는다 — .env 를 못 보게 막은 Codex 로 새지 않게(값은 워커가 그 시험을 돌려 본다). 지시문이 6000자에서 자르므로 긴 칸(execution)보다 앞에 둔다.
        const kind = qualityFailureKind(q.policy, failedGate);
        failure = { kind, signature: `${kind}:${failedGate?.script ?? ''}:${classified.kind === 'unknown' ? (q.policy?.verdict ?? 'not-verified') : classified.signature}`, excerpt: JSON.stringify({ gate: failedGate?.result, ...(late ? { timeLimit: `검사 시간 초과(${late.join(",")}) — 끊기기 전 실패한 시험 0. 느리거나 멈춘 시험·준비 단계를 찾아 고친다. 시험을 지우거나 건너뛰거나 시간 제한(timeoutMs)을 바꾸지 않는다` } : {}), why: q.policy?.why, ...(classified.failures?.length ? { failures: classified.failures.map(scrubLog) } : {}), coverage: q.policy?.coverage, tests: q.policy?.testEvidence, execution: q.policy?.executedTests, integrity: q.policy?.integrity }) };
        q.failureKind = failure.kind;
      }
    } else {
      failure = { kind: "integrity", signature: "integrity:" + blocks.map((b) => `${b.rule}:${b.file}`).sort().join("|"), excerpt: blocks.map((b) => `${b.rule} ${b.file}${b.line ? ":" + b.line : ""} — ${b.detail}`).join("\n") };
      q.failureKind = "integrity";
    }
    q.signatures.push(failure.signature);
    note(`[${story}][QUALITY][FAIL] kind=${failure.kind} sig=${failure.signature}`);
    const d = repairDecision({ attempts: q.attempts, signatures: q.signatures, cfg: { totalRepairAttempts: autoRepair, sameRootCauseMaxRetries: repairSameCause } });
    if (!d.repair) {
      // 종전 STOP 문구 그대로(현황판·브리핑이 읽는다) + 에스컬레이션 6절
      const gateFail = failure.kind === "security" || failure.kind === "performance";
      const exitCode = gateFail ? (q[failure.kind]?.exit ?? 1) : (q.qaExit ?? 1);
      if (gateFail) note(`✖ STOP — [${story}] ${failure.kind} 게이트 RED(exit=${exitCode}). 거짓 PASS 차단 → 배치 중단. (사람 개입 필요)`);
      else if (blocks.length === 0) note(`✖ STOP — [${story}] qa RED(exit=${exitCode}). 거짓 PASS 차단 → 배치 중단. (사람 개입 필요)`);
      else note(`✖ STOP — [${story}] 테스트 무결성 차단 ${blocks.length}건(${blocks.map((b) => b.rule).join(", ")}). 거짓 PASS 차단 → 배치 중단. (사람 개입 필요)`);
      q.escalation = escalationReport({
        story, stage: gateFail ? failure.kind : blocks.length ? "integrity" : "qa",
        situation: gateFail ? `${failure.kind} 게이트 RED(exit ${exitCode}) — qa 는 GREEN 이지만 트리거된 조건부 게이트가 실패했다`
          : blocks.length ? `테스트 무결성 차단 ${blocks.length}건` : `qa 게이트 RED(exit ${exitCode}) · 분류 ${failure.kind}`,
        cause: failure.signature,
        tried: q.attempts ? q.signatures.slice(0, -1).map((s, i) => `자동 수리 ${i + 1}차 후 실패: ${s}`) : [autoRepair > 0 ? "자동 수리 예산 판정: " + d.why : "자동 수리 꺼짐(--auto-repair 0)"],
        options: ["로그의 첫 오류를 사람이 고친 뒤 같은 명령 재실행(dev 완료 기록은 유지 · qa 부터 재개)", "스토리 스펙이 틀렸다면 스토리 파일을 고치고 --force 로 dev 재실행", "테스트 자체가 틀렸다면 사유를 스토리 Dev Agent Record 에 적고 테스트 수정"],
        recommendation: d.why, risk: "중간(산출물은 워킹트리에 남음 · 커밋 0)",
      });
      note(q.escalation);
      push("QA RED", `[${story}] qa 게이트 RED — 사람 개입 필요.`);
      holdStory(story);
      finalizeManifest(story, null);
      writeExitInfo({ code: 1, kind: "qa", provider: parseModelSpec(models.dev).provider, story, stage: blocks.length ? "integrity" : "qa", why: failure.signature });
      process.exit(1);
    }
    q.attempts++;
    note(`[${story}][REPAIR] ${d.why} — kind=${failure.kind}`);
    runStage("dev", story, { role: "repair", attempt: q.attempts, maxAttempts: autoRepair, failure, integrity: integ });
    repaired.add(story);
    // 다시 검사하기 전에 적어 둔다 — 검사 도중 강제로 끊기면 종료 훅이 돌지 않는다
    if (staleReview(story)) { keepForRereview(story); saveState(); }
  }
}

function setVerifiedStoryStatus(story, status) {
  const sf = findStoryFile(story);
  if (sf) { const text = readFileSync(sf, 'utf8'); if (/^Status:\s*done\b/m.test(text) || status === 'done') writeFileSync(sf, text.replace(/^Status:\s*\S+/m, `Status: ${status}`)); }
  const sprint = resolve('_bmad-output/implementation-artifacts/sprint-status.yaml');
  if (existsSync(sprint)) {
    const escaped = story.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`^(  ${escaped}(?:-[^:\r\n]+)?:\\s*)(\\S+)`, 'gm');
    writeFileSync(sprint, readFileSync(sprint, 'utf8').replace(re, (match, prefix, old) => old === 'done' || status === 'done' ? prefix + status : match));
  }
}
function holdStory(story) { setVerifiedStoryStatus(story, 'review'); }
// (2026-12-09 BarosBid 2.1 실사고) 회수 dev + qa 통과 뒤 열린 Patch 0 인데 in-progress 로 남으면 편성기가 「사람 게이트만 남음」으로 뺀다 —
// 남은 기계 일이 재검수뿐이면 sprint-status·스토리 Status 를 review 로 올린다(판정 = story-ledger.recoveryReviewPromotion · BLOCKED·미완 Task·열린 지적이면 그대로).
function promoteRecoveryToReview(story) {
  const sf = findStoryFile(story);
  const sprint = resolve('_bmad-output/implementation-artifacts/sprint-status.yaml');
  if (!sf || !existsSync(sprint)) return;
  const text = readFileSync(sf, 'utf8');
  const escaped = story.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // 전체 키 줄이 있으면 그 줄만(짧은 키 접두사 매칭이 이웃 키 `2-1-a-extra` 를 바꾸지 않게) · 없으면 기존 짧은 키 관례.
  const exactRe = new RegExp(`^(  ${escaped}:[ \\t]*)in-progress\\b`, 'm');
  const prefixRe = new RegExp(`^(  ${escaped}(?:-[^:\\r\\n]+)?:[ \\t]*)in-progress\\b`, 'm');
  const yaml = readFileSync(sprint, 'utf8');
  const re = exactRe.test(yaml) ? exactRe : prefixRe;
  if (!re.test(yaml) || recoveryReviewPromotion(text, 'in-progress') !== 'review') return;
  // 스토리 문서 먼저 → sprint-status 나중: 중간 쓰기 실패 때 편성기가 읽는 sprint-status 는 in-progress 그대로(반쪽 승격이 STOP 보존 커밋에 실리지 않게).
  if (/^Status:[ \t]*in-progress\b/m.test(text)) writeFileSync(sf, setStoryStatus(text, 'review').text);
  writeFileSync(sprint, yaml.replace(re, (_, p) => `${p}review`));
  note(`↗ [${story}] 회수 dev·qa 통과 · 열린 Patch 0 — in-progress → review(재검수 대기 · 편성기가 사람 게이트로 빼지 않게)`);
}
// 완료 기록 삽입은 story-writes.appendCompletionNotes(줄 단위 헤딩 일치)가 소유한다 — 문자열 replace 는 finding 본문 속
// 같은 문구에 걸려 줄을 두 동강 냈다(2026-09-06 2-22 실사고).
const appendVerifiedNotes = (text, notes) => appendCompletionNotes(text, notes);
function promoteStory(story, manifest) {
  if (manifest.completion.verdict !== 'ready') throw new Error('completion not ready');
  setVerifiedStoryStatus(story, 'done');
  const sf = findStoryFile(story);
  if (sf) writeFileSync(sf, appendVerifiedNotes(readFileSync(sf, 'utf8'), renderCompletionNotes(manifest)));
}

// ---- (P5) 검증 매니페스트 ----
function finalizeManifest(story, commitSha) {
  if (dryRun) return null;
  try {
    const savedQuality = state.quality?.[story]?.fingerprint === codeFingerprint() ? state.quality[story].result : null;
    const q = qualityLog[story] ?? savedQuality ?? {};
    const workers = {};
    {
      for (const st of KNOWN_STAGES) {
        const actual = st === 'dev' ? implementerRecord(state, story) : state.workers?.[key(story, st)];
        if (actual && isDone(story, st)) {
          const spec = parseModelSpec(actual.model);
          workers[st] = { provider: actual.model ? spec.provider : actual.provider, model: spec.model, at: actual.at, provenance: actual.provenance ?? 'successful-worker' };
        }
      }
    }
    for (const st of stages) {
      if (workers[st] || (st === 'dev' && routingEnabled)) continue; // 구현자는 계획된 모델로 채우지 않는다
      const p = parseModelSpec(models[st]);
      workers[st] = { provider: p.provider, model: p.model || (p.provider === "codex" ? "default" : "cli-default") };
    }
    const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]).out.trim();
    const m = buildVerificationManifest({
      story, generatedAt: stamp(), branch, commit: commitSha ?? headSha().slice(0, 12),
      workers, gates, qa: { chain: qaChain, exit: q.qaExit ?? (!routingEnabled && isDone(story, "qa") ? 0 : null), failureKind: q.failureKind ?? "unknown" },
      integrity: q.integrity ?? [], repair: { attempts: q.attempts ?? 0, signatures: q.signatures ?? [], exhausted: Boolean(q.escalation) },
      review: (staleReview(story) ? null : reviewResults[story]) ?? (state.reviews?.[story]?.fingerprint === codeFingerprint()
        ? state.reviews[story].result
        : (stages.includes("review") ? { provider: workers.review?.provider ?? "claude", model: workers.review?.model ?? "", result: isDone(story, "review") ? "written-by-worker(스토리 파일 참조)" : "not-run" } : null)),
      security: q.security ?? { required: false, reasons: [] }, performance: q.performance ?? { required: false, reasons: [] },
      escalation: q.escalation ?? null, notes: [`stages=${stages.join(",")}`, `autoRepair=${autoRepair}`, `integrity=${integrityEnabled ? "on" : "off"}`],
    });
    // (완료 판정 강화) 매니페스트 **형태는 그대로 두고** `completion` 필드만 더한다 — 「없는 검사」를 통과로
    // 세지 않고 not-verified 로 남기는 판정기(completion-rules.mjs)를 여기 한 곳에서만 부른다.
    // 못 돈 시험이 남은 관문은 명령이 0 으로 끝났어도 통과로 적지 않는다(2026-12-23)
    const unrun = new Set(unstartedOf(story).files.map((u) => u.gate));
    const proven = (gate, result) => (result === 'pass' && unrun.has(gate) ? 'not-verified' : result);
    m.quality = q.policy ? { ...q.policy, gates: q.policy.gates?.map((g) => ({ ...g, result: proven(g.name, g.result) })) } : { verdict: 'not-verified' };
    // 👤 2026-11-18 claudeCross: 완료 판정(T6)은 매니페스트만 본다 — 이 검토가 어떤 예외 설정 아래에서 돌았는지를 함께 남긴다(꺼져 있으면 필드 자체가 없다 = 종전 형태).
    { const cc = claudeCrossPolicy(routingConfig.modelPolicy?.claudeCross); if (cc.enabled) m.reviewPolicy = { claudeCross: cc }; }
    m.codeFingerprint = codeFingerprint();
    m.scope = 'worker';
    for (const [check, gate] of Object.entries({ typecheck: 'typecheck', lint: 'lint', unit: 'unit', security: 'security', performance: 'performance', api: 'api', authorization: 'authorization' })) {
      const run = m.quality.gates?.find(g => g.name === gate);
      m.checks[check] = run?.result ?? (q.policy?.verdict === 'ready' ? 'not-required' : 'not-run');
    }
    m.checks.coverage = proven('coverage', q.policy?.coverage?.result ?? 'not-run');
    m.checks.integration = 'not-required'; // worker scope; landing has a separate mandatory gate
    const sf = findStoryFile(story);
    const storyText = sf ? readFileSync(sf, 'utf8') : '';
    const projected = storyText.replace(/^Status:\s*\S+/m, 'Status: done');
    const notes = renderCompletionNotes(m);
    const completedText = appendVerifiedNotes(projected, notes);
    m.completion = strengthenCompletion({ manifest: m, storyText: completedText, diff: q.diff ?? '', testEvidence: q.testEvidence ?? null });
    // (M2 · 3차 리뷰) T2 의 「정상·실패·경계」 판정 근거를 매니페스트에 **구조화**해 남긴다 — 판정 문장만
    // 남기면 다음 라운드가 근거를 다시 못 센다. `checks.unit` 은 pass/fail 문자열 계약이라 형을 바꾸지 않고
    // 옆에 `checks.unitKinds` 로 붙인다(readiness·현황판이 `String(checks.unit)` 으로 읽는다).
    m.checks.unitKinds = m.completion.evidence?.newTests?.kinds ?? null;
    writeFileSync(resolve(logDir, `${story}-verification.json`), JSON.stringify(m, null, 2) + "\n");
    return m;
  } catch (e) {
    note(`⚠ [${story}] 매니페스트 기록 실패(완료·커밋 차단): ${e?.message ?? e}`);
  }
}

// ---- (#7) 이 스토리에서 **Claude 로 resolve 되는 단계**가 하나라도 있는지 ----
// 종전에는 실행할 단계가 있으면 무조건 `claude -p` 프로브를 먼저 찔렀다. dev·review 가 전부 codex 면
// Claude 로그인이 만료됐다는 이유만으로 배치가 exit 3(또는 한도 대기)로 서 버린다(codex-review-r1 #7).
// codex 스펙이라도 **불가해서 claude 로 폴백될 단계**는 claude 가 필요하다 — 그때는 종전대로 프로브한다.
function storyNeedsClaude(story) {
  for (const stage of stages) {
    const willRun = stage === "create" ? !findStoryFile(story) : (!isDone(story, stage) || force);
    if (!willRun) continue;
    if (parseModelSpec(models[stage]).provider !== "codex") return true;
    const r = resolveWorkerSpec({ spec: models[stage], availability: providerAvailability(), avoid: null, codexCwd: codexCwdInfo() });
    if (r.spec.provider === "claude") return true;
  }
  return false;
}

// ---- (U6) 이 스토리에서 실제 실행될 단계가 있는지 (전량 skip이면 프로브 생략) ----
function storyNeedsWork(story) {
  for (const stage of stages) {
    if (stage === "create") {
      if (!findStoryFile(story)) return true;
    } else if (!isDone(story, stage) || force) {
      return true;
    }
    if (stage === "dev" && !isDone(story, "qa")) return true; // qa 게이트 재실행 필요
  }
  return false;
}

// ---- 메인 루프 (순차 = 의존성 순서) ----
// (U4) append — 이전 배치 기록 보존. 배치 경계는 구분선으로.
const modelsShown = Object.fromEntries(Object.entries(models).map(([k, v]) => [k, shownModel(v)]));
appendFileSync(runLog, `\n${"=".repeat(70)}\n[${stamp()}] BATCH START stories=[${stories.join(", ")}] stages=[${stages.join(", ")}] models=${JSON.stringify(modelsShown)} perm=${permMode} dryRun=${dryRun} force=${force} waitAuthMin=${waitAuthMin} e2e=${e2eCmd || "-"} ntfy=${ntfyTopic ? "on" : "off"} commit=${doCommit} branch=${branchName || "-"} push=${doPush} autoRepair=${autoRepair} integrity=${integrityEnabled ? "on" : "off"} codexRoles=${codexRoles.join(",") || "-"} autonomy=${autonomy}\n`);
note(`=== auto-story-pipeline v2: ${stories.length} 스토리 × [${stages.join(", ")}] ===`);
if (opt("qa", "")) planCommand("qa 게이트(--qa)", qaCmd);
// (N2 · 2026-09-02 2차 리뷰) 종전에는 경고만 남기고 계속했다 — nested 인스턴스의 commit/push deny 가
// 통째로 빠진 채 무인 배치가 돌았다는 뜻이다(fail-open). 이제 없으면 시작하지 않는다.
if (!settingsPath) {
  note(`✖ SETTINGS STOP — pipeline-settings.json 미발견(${settingsOverride ? `명시 지정 ${settingsOverride}` : "프로젝트 .claude/·전역 ~/.claude/ 모두"}). nested 워커의 commit/push deny 설정 없이는 배치를 시작하지 않는다(fail-closed).`);
  note(`   조치: ① 프로젝트 \`.claude/pipeline-settings.json\`(워크트리에서 돌리려면 **커밋돼 있어야 한다**) ② 전역 \`~/.claude/pipeline-settings.json\` ③ \`--pipeline-settings <경로>\` 또는 \`PIPELINE_SETTINGS_PATH\` — 셋 중 하나에 deny 규칙(Bash(git commit…)·Bash(git push…) 등)을 두고 다시 실행하세요.`);
  push("SETTINGS STOP", "pipeline-settings.json 미발견 — nested deny 없이 배치를 시작하지 않는다");
  writeExitInfo({ code: 6, kind: "settings-missing", provider: "n/a", story: stories[0] ?? "", stage: "startup", why: "pipeline-settings.json not found" });
  process.exit(6);
}
// (H3 · 3차 리뷰) 워커 env 에서 자격증명을 지워도 **원격 URL 에 토큰이 박혀 있으면** 무의미하다
// (`https://x:ghp_…@github.com/…` 는 env 없이도 push 가 된다). 워커를 띄우기 **전에** 잡고 멈춘다.
// URL 값은 로그에 남기지 않는다(원격 이름만) — 로그가 토큰의 새 유출 경로가 되면 안 된다.
{
  const credRemotes = findCredentialRemotes(git(["remote", "-v"]).out);
  if (credRemotes.length) {
    note(`✖ REMOTE CREDENTIAL STOP — 원격 URL 에 자격증명이 박혀 있다(${credRemotes.join(", ")}). 워커 env 에서 인증 수단을 지워도 이 URL 하나로 push 가 되므로 배치를 시작하지 않는다(fail-closed).`);
    note(`   조치: \`git remote set-url ${credRemotes[0]} https://호스트/소유자/저장소.git\` 로 토큰을 빼고, 자격증명은 credential helper 에 두세요.`);
    push("REMOTE CREDENTIAL STOP", `원격 URL 에 자격증명(${credRemotes.join(", ")}) — 배치 미시작`);
    writeExitInfo({ code: 6, kind: "remote-credential", provider: "n/a", story: stories[0] ?? "", stage: "startup", why: `remote url embeds credentials: ${credRemotes.join(",")}` });
    process.exit(6);
  }
}
if (wantProviders().includes("codex") || noCodex) providerAvailability(); // (P1) 요청됐을 때만 감지 · 한 줄 기록
try { unlinkSync(exitInfoFile); } catch { /* 이전 배치 부기 없음 */ } // 러너가 낡은 STOP 사유를 읽지 않게

ensureBranch();

const recoveryPendingStories = []; // (2026-09-10 · 동결 예외) 회수 대기 — 마감 재검수(review 전용)가 지적을 남긴 스토리. exit 1 로 세면 러너가 뒤 배치를 전부 세운다(09-10 새벽 3슬롯 연속 실사고)
const reviewPendingStories = []; // (👤 2026-09-07 · 동결 예외) 리뷰 대기 — 남은 스토리까지 돌린 뒤 한 번에 exit 8(Codex 리뷰 P2-4: 뒤 스토리가 편성만 되고 안 돈 채 사라지지 않게)
const heldStories = []; // (2026-12-23) 보류한 스토리 [{story, kind, stage, why}] — 끝에서 exit 1 로 나간다
const holdForLater = (story, kind, stage, why) => { heldStories.push({ story, kind, stage, why }); };
/** 시험 일꾼이 끝내 못 떠 검사를 못 마침 — 코드 실패도 한도도 아니다. */
const holdEnvironment = (story) => { if (!heldStories.some((h) => h.story === story)) holdForLater(story, ENV_STOP, 'qa', 'test worker start timeout'); }; // 기준 커밋 없음은 검사 루프가 이미 보류했다
const HOLD_WHY = { [ENV_STOP]: "시험 일꾼 시작 실패 — 검사를 못 마침", [BASE_MISSING]: "비교 기준 커밋이 없어 검사를 못 함" };
/** (2026-12-23) 보류한 스토리의 변경이 작업 트리에 남았는가(엔진 로그·실행 폴더 표식 제외) — 남은 채 다음 스토리로 가면 그 스토리 커밋에 검토 안 된 코드가 실린다.
 *  병렬 작업 폴더는 스토리가 하나라 멈춰도 다른 스토리에 닿지 않는다. git 이 답하지 못하면 남은 것으로 본다. */
const leftoverChanges = () => { const r = git(["status", "--porcelain"]); return r.code !== 0 || r.out.split("\n").some((l) => l.trim() && !l.includes("auto-pipeline-logs/") && !l.endsWith(".auto-batch-worktree")); };
const stopHere = (story) => {
  const rest = stories.slice(stories.indexOf(story) + 1);
  if (!rest.length || !leftoverChanges()) return false;
  note(`⏹ [${story}] 보류한 변경이 작업 트리에 남아 배치를 여기서 멈춘다 — 다음 스토리 커밋에 섞이지 않게(안 돈 스토리: ${rest.join(", ")})`);
  return true;
};
const reviewVoided = new Set(); // (2026-12-25) 검토 뒤에 코드가 바뀌어 그 검토를 무효로 한 스토리
/** 완료 판정 직전 한 곳에서 부른다 — 단계 순서(검토 뒤 QA 수리 · 검토 뒤 dev)와 상관없다. */
function voidStaleReview(story) {
  if (dryRun || !staleReview(story)) return;
  note(`[${story}] 검토 뒤에 코드가 바뀌었다 — 앞의 검토는 고치기 전 코드를 본 것이라 무효 · 다음 편성의 마감 재검수가 새 코드를 본다`);
  keepForRereview(story);
  invalidate(story, 'review'); delete reviewResults[story]; reviewVoided.add(story);
}
for (const story of stories) {
  note(`──────── STORY ${story} ────────`);
  settleScope(); // 앞 스토리의 범위 기록을 정리하고 넘어간다
  if (!isDone(story, "qa") && !state.unverified?.[story]) legacyScope.add(story);

  // ---- (U6) 스토리 경계 인증·한도 프로브 — 만료를 스토리 중간이 아닌 경계에서 감지 ----
  if (routingEnabled) {
    note(`↷ [${story}] 별도 유료 프로브 생략 — 실제 다음 단계가 공유 상태를 확인하고 한도·인증을 판정한다`);
  } else if (!dryRun && storyNeedsWork(story) && !storyNeedsClaude(story)) {
    note(`↷ [${story}] Claude 인증 프로브 생략 — 이 스토리의 남은 단계가 전부 codex 다(실제 실행할 프로바이더만 검사).`);
  } else if (!dryRun && storyNeedsWork(story)) {
    for (;;) {
      const p = authProbe(); // "ok" | "auth" | "limit" | "other"
      if (p === "ok") break;
      if (p === "other") {
        note(`⚠ [${story}] 프로브가 비인증·비한도 사유로 실패 — 배치는 계속 진행(실패 시 단계에서 판정).`);
        break;
      }
      // 프로브 경로에도 품질 사다리를 적용한다(2026-08-28 잔여 봉합: runStage 만 고치고 이 경로를
      // 빠뜨려, dev=fable 큐가 스토리 경계 프로브에서 30분 한도 대기로 빠졌다). 프로브는 dev 모델을
      // 찌르므로(effectiveProbeModel) dev 를 강등하면 다음 프로브가 그 모델로 재판정한다.
      // (U8-b) spend 는 여기서도 사다리를 안 탄다 — 아래 handleFailure 가 즉시 안내하고 멈춘다.
      if (p === "limit") {
        // v3: dev 가 codex 스펙이면 프로브는 다른 claude 단계 모델을 찔렀다 — 그 경우 강등 대상은 dev 가 아니다(그대로 대기 경로).
        // 프로브 강등도 같은 정책이다(Sol-high 16차 H1) — 회수 dev 만 sonnet 까지, 그 외는 fable→opus 만.
        const probeMode = limitDowngradeMode({ stage: "dev", batchKind, policy: routingConfig.modelPolicy?.limitDowngrade });
        const probeLadder = probeMode === "relax" ? MODEL_LADDER : MODEL_LADDER.filter((m) => m !== "sonnet");
        const down = parseModelSpec(models.dev).provider === "claude" ? nextModelDown(models.dev, null, probeLadder) : null;
        if (down) {
          note(`↘ [${story}] 경계 프로브 한도 — dev 모델 사다리 강등 ${shownModel(models.dev)} → ${shownModel(down)} (대기 없음)`);
          push("MODEL FALLBACK", `[${story}] 경계 프로브 — dev ${shownModel(models.dev)} 한도로 ${shownModel(down)} 전환(자동)`);
          models.dev = down;
          continue;
        }
      }
      writeExitInfo({ code: KIND[p].exit, kind: p, provider: "claude", story, stage: "probe", why: KIND[p].what });
      handleFailure(p, `[${story}] 시작 전 프로브`, null); // 대기 모드면 복구 후 재프로브
    }
  }

  for (const stage of stages) {
    // ---- (U1) skip 판정 ----
    if (stage === "create") {
      // create: 유효한 스토리 파일이 이미 있으면 항상 skip(--force 로도 재실행 불가 — dev가 갱신한
      // 스펙·Dev Notes 보호). 재생성하려면 스토리 파일을 직접 삭제 후 실행.
      if (findStoryFile(story)) {
        note(`↷ [${story}] create skip — 스토리 파일이 이미 존재 (--force 무시, 재생성=파일 삭제 후).`);
        if (!isDone(story, "create")) markDone(story, "create");
        continue;
      }
    } else if (isDone(story, stage) && !force && stage === "dev" && hasNoCompletedWork(story)) {
      // (U1-b) 허수 완주 방지 — 기록을 믿지 않고 실제로 돌린다(👤 2026-08-30 승인 (a)).
      note(`⚠ [${story}] dev 완료 기록을 무시한다 — 스토리에 완료 Task 0건 · 미완 1건 이상(허수 완주 방지). 실제로 실행한다.`);
      invalidate(story, "dev", "qa", "review");
    } else if (isDone(story, stage) && !force && stage === "dev" && routingEnabled && !implementerRecord(state, story)) {
      note(`⚠ [${story}] dev 완료 기록을 무시한다 — 구현자 증거가 없다(복원된 기록은 증거가 아니다). 다시 구현해 기록을 새로 만든다.`);
      invalidate(story, "dev", "qa", "review");
    } else if (isDone(story, stage) && !force && stage === 'review' && (state.reviews?.[story]?.fingerprint !== codeFingerprint() || state.unverified?.[story])) {
      note(`⚠ [${story}] review 완료 기록을 무시한다 — ${state.unverified?.[story] ? '검사를 통과 못 한 코드가 남아 있다(다시 검토하고 QA 를 다시 연다)' : '현재 코드와 일치하는 교차 리뷰 근거가 없다'}`);
      invalidate(story, 'review');
    } else if (isDone(story, stage) && !force) {
      note(`↷ [${story}] ${stage} skip — state.json 완료 기록 (재실행=--force).`);
      // dev가 skip이면 qa도 이미 통과한 기록이 있을 때만 skip (아래 qa 블록에서 판정)
      if (stage === "dev" && (!isDone(story, "qa") || (state.quality?.[story]?.fingerprint !== codeFingerprint()))) {
        if (!runQualityLoop(story)) { holdEnvironment(story); break; } // RED 면 내부에서 STOP(exit 1) — 수리 예산이 있으면 그 안에서만 재시도
        markDone(story, "qa");
      }
      continue;
    }

    // (2026-12-23) 구현자 기록 누락은 사용량 한도가 아니다 — 이 스토리만 보류한다(exit 1 · 차단기가 센다). 추측하거나 일지에서 되살리지 않는다.
    if (stage === 'review' && !dryRun && routingEnabled && !implementerRecord(state, story)) {
      note(`⏸ [${story}] review: 실제 구현자 모델 기록이 없어 교차 제공자 리뷰를 증명할 수 없다 — 이 스토리만 보류(기다려도 풀리지 않는다 · 한도 아님)`);
      holdForLater(story, 'provenance-missing', 'review', 'missing implementation provenance');
      break;
    }

    if (stage === "dev" && !dryRun && !openScope(story)) { holdBaseMissing(story); break; } // 코드를 쓰기 전에 연다 — 도중에 끊겨도 다음 회차가 검사한다
    // ---- 실행 전 하위 단계 기록 무효화 (재실행 정합) ----
    if (stage === "create") invalidate(story, "dev", "qa", "review");
    // 계획·화면이 바뀌면 구현부터 다시 — 단 **이번 실행에 dev 가 없으면**(마감 재검수 replan→review) dev 완료·구현자 기록을 남긴다:
    // 지우면 리뷰가 깨끗해도 T6(workers.dev.provider) 증명 재료가 없어 COMPLETION STOP 이 된다(2026-09-26 1-43 실사고).
    if (stage === "replan" || stage === "mockup") invalidate(story, ...(stages.includes("dev") ? ["dev", "qa", "review"] : ["qa", "review"]));
    if (stage === "dev") invalidate(story, "qa", "review");

    runStage(stage, story); // 실패 시 내부에서 exit (인증 오류는 대기 모드 시 자동 재시도)
    if (!dryRun) holdStory(story);
    markDone(story, stage);
    if (stage === 'review' && !dryRun && (state.quality?.[story]?.fingerprint !== codeFingerprint() || state.unverified?.[story])) {
      note(`[${story}] review 이후 코드 또는 QA 근거 변경 — QA 재검증`);
      if (!runQualityLoop(story)) { holdEnvironment(story); break; }
      markDone(story, 'qa');
    }
    // replan 이 「남은 일은 전부 사람 몫」(BLOCKED-ON-HUMAN)이라고 선언했으면 dev/review 를 돌리지 않는다 —
    // 돌려 봐야 산출물이 없어 NO-OP exit 4 로 차단기만 누적한다. 커밋은 아래에서 그대로 한다(표식이 원장에 남아야 편성기가 뺀다).
    if (stage === "replan" && replanSignals(story).blocked) {
      note(`↷ [${story}] replan 이 사람 질문(BLOCKED-ON-HUMAN)을 남겼다 — 남은 단계(${stages.slice(stages.indexOf(stage) + 1).join(",") || "없음"})는 건너뛴다.`);
      break;
    }

    // dev 직후 qa 게이트 (stages에 dev가 있을 때만)
    if (stage === "dev") {
      if (!runQualityLoop(story)) { holdEnvironment(story); break; } // qa RED → (예산 안 수리) → 그래도 RED 면 STOP(exit 1)
      markDone(story, "qa");
    }
  }
  if (heldStories.some((h) => h.story === story)) { if (stopHere(story)) break; continue; } // 이 스토리만 남긴다 — 산출물·상태는 그대로 · 아래에서 한 번에 exit 1
  voidStaleReview(story);
  const final = finalizeManifest(story, null);
  if (!dryRun && (final?.completion?.verdict !== 'ready' || final?.quality?.codeFingerprint !== codeFingerprint())) {
    holdStory(story);
    const voided = reviewVoided.has(story); // 검토는 돌았지만 옛 코드를 봤다 = 검토 단계가 없던 것과 같다
    const reviewPending = final?.quality?.codeFingerprint === codeFingerprint() && reviewPendingOnly(final?.completion?.criteria, { hasReviewStage: stages.includes('review') && !voided });
    if (!(voided && reviewPending) && !doCommit && !(stages.includes('dev') && stages.includes('review'))) { note(`↷ [${story}] 요청 단계 완료 · completion=${final?.completion?.verdict ?? 'not-verified'} · done/commit/push 없음`); continue; }
    // (👤 2026-09-07 · 동결 예외) 회수(dev 전용) 배치는 review 단계가 없어 T6 를 채울 수 없다 — 이건 고장이 아니라 다음 편성(마감 재검수)의 몫.
    // STOP(exit 1)로 세면 차단기가 낮 창을 잠근다(09-07 실사고 · 3-8 2회 + 2-26 2회). exit 8 「리뷰 대기」로 나가고 러너가 구분한다. done/commit/push 없음은 불변.
    if (reviewPending) {
      note(`⏳ [${story}] 리뷰 대기(exit ${REVIEW_PENDING_EXIT}) — ${voided ? '검토 뒤에 코드가 바뀌어' : '이 배치엔 review 단계가 없어'} T6(교차 검토)만 미충족 · 다음 편성이 마감 재검수를 연다 · done/commit/push 없음 · 차단기 미계수(잔여물은 러너의 STOP 보존 커밋)`);
      promoteRecoveryToReview(story);
      reviewPendingStories.push(story);
      if (voided && stopHere(story)) break; // 수리한 코드가 다음 스토리 커밋에 섞이지 않게(2026-12-25)
      continue;
    }
    // (2026-09-10 · 동결 예외) 마감 재검수(review 전용) 배치가 지적을 남겨 스토리를 in-progress 로 내린 것은 검토의 정상 산출 — 다음 편성(회수 dev)의 몫.
    // STOP(exit 1)로 세면 러너가 「앞 배치가 멈췄다」며 남은 배치를 전부 세운다(09-10 05:12·07:0x·07:1x 3슬롯 연속 · 12배치 미실행). exit 8 로 나가고 러너가 계속 돈다. done/commit/push 없음은 불변.
    if (final?.quality?.codeFingerprint === codeFingerprint() && recoveryPendingOnly(final?.completion?.criteria, { stages })) {
      note(`⏳ [${story}] 회수 대기(exit ${REVIEW_PENDING_EXIT}) — 마감 재검수가 지적을 남겨 in-progress 로 내려갔다 · 다음 편성이 회수(dev)를 연다 · done/commit/push 없음 · 차단기 미계수(잔여물은 러너의 STOP 보존 커밋)`);
      recoveryPendingStories.push(story);
      // 검토 전용 회차에서 자동 수리가 돌았으면 그 코드가 남는다 — 지적 기록만 남은 보통의 회수 대기는 종전대로 이어 간다
      if ((voided || (!stages.includes('dev') && repaired.has(story))) && stopHere(story)) break;
      continue;
    }
    note(`✖ COMPLETION STOP — [${story}] ${final?.completion?.verdict ?? 'not-verified'} · done/commit/push blocked · ${JSON.stringify(final?.completion?.criteria?.filter(c => c.result !== 'pass'))}`);
    writeExitInfo({ code: 1, kind: 'qa', story, stage: 'completion', why: final?.completion?.verdict ?? 'not-verified' });
    process.exit(1);
  }
  if (!dryRun) promoteStory(story, final);
  const sha = commitStory(story, stages);
  if (sha) finalizeManifest(story, sha);
  note(`✔ [${story}] 완료 (review 상태까지).${doCommit ? ` 스토리 커밋${doPush ? "+푸시(" + branchName + ")" : ""} 수행 — 정본 main 반영은 사람 머지.` : " 커밋/푸시는 사람 게이트 — 미실행."}`);
}

// (👤 2026-09-07 · 동결 예외) 리뷰 대기 스토리가 있으면 e2e·push 전에 exit 8 — 이 배치 산출물의 push 는 다음 편성(마감 재검수) 뒤 러너 몫(STOP 잔여물 보존과 같은 경로).
// (2026-12-23) 보류한 스토리는 대기(8)보다 앞선다 — 러너가 스토리 단위 STOP 으로 기록한다(환경 정지는 차단기가 따로 센다). why 문구는 감시자가 읽는 열쇠라 그대로 둔다.
if (heldStories.length) {
  const first = heldStories.find((h) => h.kind !== ENV_STOP) ?? heldStories[0];
  note(`✖ HOLD STOP — ${heldStories.map((h) => `${h.story}(${HOLD_WHY[h.kind] ?? "구현자 기록 누락"})`).join(", ")} · exit 1 · 사용량 한도가 아니다`);
  writeExitInfo({ code: 1, ...first });
  process.exit(1);
}
if (reviewPendingStories.length || recoveryPendingStories.length) {
  const pending = [...reviewPendingStories, ...recoveryPendingStories];
  note(`⏳ 리뷰 대기 ${reviewPendingStories.length}건 · 회수 대기 ${recoveryPendingStories.length}건(${pending.join(", ")}) — exit ${REVIEW_PENDING_EXIT} · done/commit/push 없음 · 러너는 고장으로 세지 않는다`);
  writeExitInfo({ code: REVIEW_PENDING_EXIT, kind: reviewPendingStories.length ? 'review-pending' : 'recovery-pending', story: pending.join('+'), stage: 'completion', why: reviewPendingStories.length ? `T6 only — ${reviewPendingStories.some((s) => reviewVoided.has(s)) ? 'code changed after review' : 'no review stage in this batch'}` : 'closeout review left findings — next plan opens recovery' });
  process.exit(REVIEW_PENDING_EXIT);
}

// ---- (2026-08-08) 배치 종료 e2e 스모크 — 프로젝트가 --e2e 로 명령을 지정한 경우에만, 전 스토리 완주 후 1회 ----
if (e2eCmd) {
  note(`→ batch-e2e (전 스토리 완주 후 1회): ${e2eCmd}`);
  if (dryRun) {
    note(`   (dry-run) skip e2e`);
  } else {
    const e2ePlan = planCommand("배치 e2e(--e2e)", e2eCmd);
    const res = spawnSafe(e2ePlan.file, e2ePlan.argv, {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: stageTimeoutMs,
    });
    const e2eLog = resolve(logDir, "batch-e2e.log");
    // (정책 2/N3) 종전에 이 로그만 stdout/stderr 를 **원문** 기록했다 — e2e 가 토큰·DB URL 을 찍으면 그대로 남는다.
    writeFileSync(e2eLog, `# ${e2eCmd}\n\n## stdout\n${scrubLog(res.stdout || "")}\n\n## stderr\n${scrubLog(res.stderr || "")}\n`);
    note(`   e2e exit=${res.status} log=${e2eLog}`);
    if ((res.status ?? 1) !== 0) {
      note(`✖ E2E RED — 스토리 산출물은 완료됐지만 배치 종료 e2e 스모크가 실패. 커밋 전 원인 확인 필요. log=${e2eLog}`);
      // (N1) 보류했던 push 는 **하지 않는다** — 로컬 auto/* 에만 커밋이 남고 원격은 불변이다.
      if (pendingPush) note(`   ⛔ 보류했던 push 를 취소한다(원격 불변 · 로컬 ${branchName} 의 커밋은 사람이 확인 후 처리).`);
      push("E2E RED", `스토리 ${stories.length}건 산출물은 완료 — 단 e2e 스모크 RED. push 0건(원격 불변).`);
      process.exit(1);
    }
    note(`   ✅ e2e 스모크 통과`);
    pushDeferred(); // (N1) 전 스토리 + 배치 e2e 가 GREEN 인 지금, 한 번만 민다
  }
}
// `--defer-push` 만 켜고 `--e2e` 가 없으면(러너가 자기 통합 게이트를 돌리는 편성) 여기서 밀지 않는다 —
// 러너가 게이트 GREEN 뒤에 직접 push 한다. 그 사실을 로그에 남겨 「push 가 왜 없나」를 아침에 헤매지 않게 한다.
if (deferPush && pendingPush && !e2eCmd) {
  note(`ℹ --defer-push: 스토리 커밋은 로컬 ${branchName} 에만 있다 — 통합 게이트 GREEN 뒤 러너가 push 한다(엔진 push 0건).`);
}

note(`=== 배치 완료: ${stories.length} 스토리. ${doCommit ? `스토리 단위 커밋${doPush ? "+푸시(" + branchName + ")" : ""} 수행 — main 머지는 사람 승인.` : "커밋/푸시 안 함 — diff·리뷰 리포트 검토 후 수동 진행하세요."} ===`);
push("BATCH DONE", `${stories.length} 스토리 완료${e2eCmd && !dryRun ? " + e2e 스모크 통과" : ""} — diff·리뷰 검토 후 커밋은 수동.`);
process.exit(0);
