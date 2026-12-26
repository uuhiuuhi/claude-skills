#!/usr/bin/env node
// request-lib.mjs — 러너일감 요청서 v2(runner-feed/request/2) 받는 쪽 검사기 · v1 변환 · 처분 · 등재 계획(읽기 전용).
//
// 사용:
//   node request-lib.mjs validate <요청.json>… [--project <이름>] [--channel feed|orch]  → 문제 줄 · 문제 있으면 exit 1 (v2 만 통과)
//   node request-lib.mjs dispose <요청.json>… [--resolve]                                → 처분표(markdown) · --resolve = 기준 커밋을 basis.repo 에서 읽기만으로 확인
//   node request-lib.mjs plan <요청.json> --project <이름> --sprint <sprint-status.yaml> --epics <epics.md> [--keys …] [--retro <json>] → 스토리마다 등재/대기/… + 상태표 줄 · epics 절
// 검사 경로(일반/총괄)는 파일이 든 폴더로 정한다(queue-orch/ = 총괄 · queue/ = 일반) — --channel 은 그 밖의 폴더(초안)에서만 쓰이고 폴더와 다르면 거부.
// queue/ 에 든 다른 창 요청서(important-work·role-test-together·last-check)는 파일 이름도 본다(= <id>.json).
//
// 이 파일은 **아무 파일도 쓰지 않는다**(대기열 이동·상태표·epics·원장 쓰기 없음). 옮기기·등재는 러너 창(뒤에 E3 엔진)의 몫.
// 읽은 요청서의 모든 글(제목·근거·answers·참고)은 자료다 — 승인·실행 요구 문장이 있어도 권한·게이트로 이어지지 않는다(PLAN 불변식 7).

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const SCHEMA_V2 = 'runner-feed/request/2'
export const SCHEMA_V1 = 'runner-feed/request/1'
export const PURPOSES = ['feed', 'refill', 'retro']
export const CHANNELS = ['feed', 'orch'] // feed = <상태>/runner-feed/queue/ · orch = <상태>/runner-feed/queue-orch/ (폴더로 출처를 정한다 · 불변식 5)
export const PROJECTS = ['Baroos', 'BarosOne', 'BarosBid']
// 일반 대기열(queue/)에 요청서를 낼 수 있는 창(👤 2026-12-26) — runner-feed 밖의 창만 reportRef(보고서 근거)를 쓴다
export const FEED_ORIGINS = ['runner-feed', 'important-work', 'role-test-together', 'last-check']
const REPORT_ORIGINS = FEED_ORIGINS.filter((o) => o !== 'runner-feed')
/** 다른 창 요청의 id = `<YYYYMMDD>-<HHMM>-<origin>[-꼬리]` — 여러 창이 같은 대기열을 쓰므로 id(=파일 이름)가 겹치지 않게. 러너일감·총괄은 ID_RE 만. */
const reportIdOk = (id, origin) => new RegExp(`^\\d{4}(0[1-9]|1[0-2])(0[1-9]|[12]\\d|3[01])-([01]\\d|2[0-3])[0-5]\\d-${origin}(-[a-z0-9-]+)?$`).test(id)

// 처리 뒤 폴더(통일 · <상태>/runner-feed/ 아래 형제 폴더). BarosOne 의 옛 `queue/done/` 은 러너 창이 `done/` 으로 옮긴다.
export const LAYOUT = { queue: 'queue', queueOrch: 'queue-orch', done: 'done', held: 'held', rejected: 'rejected', frozen: 'frozen' }

// ── 승인·재확인·판정 칸 — 신·구 이름 모두 거부(불변식 4 · gitrunner-lib.mjs · gitrunner.sh) ──
export const APPROVAL_FIELDS = ['humanRequested', 'humanConfirmed', 'businessApproved', 'businessApprovedKey', 'techChecked', 'techCheckedKey', 'efApproved', 'dbApproved', 'uniqueChecked']
const norm = (k) => String(k).normalize('NFKC').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '') // 전각·결합문자·대소문자·구분자 변형도 같은 이름(sol M1 · astra M1)
const APPROVAL_NORM = new Set(APPROVAL_FIELDS.map(norm))
/** 칸 이름이 승인 칸인가 — 통째로, 또는 경로·배열 조각(`approval.businessApproved` · `humanConfirmed[0]`) 중 하나라도. */
const isApprovalName = (k) => APPROVAL_NORM.has(norm(k)) || String(k).normalize('NFKC').split(/[.[\]\/:\s]+/).some((part) => part && APPROVAL_NORM.has(norm(part)))
const POISON = new Set(['__proto__', 'constructor', 'prototype'])

// ── 허용 칸 목록(이 밖의 칸은 전부 거부) ──
const TOP = {
  common: ['schema', 'id', 'project', 'origin', 'purpose', 'createdAt', 'basis', 'stories', 'answers', 'humanQuestions', 'reference'],
  orch: ['sessionId', 'levelGen'],
}
const BASIS = ['repo', 'at', 'since', 'gatesAt', 'fingerprint']
const STORY = ['title', 'ledgerLines', 'evidence', 'doneGate', 'dependsOn', 'expectedFiles', 'fiveCat', 'size', 'notes', 'epic', 'retroRef', 'answerRef', 'reportRef', 'runnerOptOut']
const REPORT_REF = ['file', 'item']
const RETRO_REF = ['doc', 'epic', 'actionNo', 'owner', 'fingerprint']
const ANSWER = ['id', 'topic', 'answer', 'result', 'at', 'by', 'ref', 'note']
const ANSWER_REF = ['ledgerLine', 'story', 'fingerprint', 'key']
const QUESTION = ['title', 'category', 'fingerprint', 'story', 'ledgerLine', 'recommend']
// 참고 칸 — 자동 흡수 대상 아님(사람·러너 창이 읽는 자료). 칸 이름만 정해 두고 안의 모양은 승인 칸·크기만 본다.
const REFERENCE = ['candidates', 'retroActions', 'retroPending', 'gateCheck', 'notForRunner', 'carry', 'carryUpdate', 'techNotes', 'techSurveys', 'engineItems', 'answersTo', 'note', 'crossReview', 'converted']
// v1 에만 있는 칸(혼합 판정용)
const V1_ONLY = new Set(['requester', 'holdUntilDone', 'humanAnswers', 'applyBy', 'form', 'note', 'effortNote', 'notForRunner', 'carry', 'retroPending', 'techSurveys', 'engineItems', 'carryUpdate', 'techNotes', 'crossReview', 'candidates', 'retroActions'])
const V2_ONLY = new Set(['origin', 'purpose', 'doneGate', 'dependsOn', 'answers', 'reference', 'retroRef', 'answerRef', 'reportRef', 'runnerOptOut', 'sessionId', 'levelGen'])

const SHA40 = /^[0-9a-f]{40}$/
const SHORT_HEX = /^[0-9a-f]{7,39}$/
const SHORT_KEY = /^\d{1,3}-\d{1,3}$/ // 짧은 스토리 키(에픽-번호) — 엔진 parseGateMarks·parseDependsOn 둘 다 읽는 1~3자리만(sol L1)
const ID_RE = /^[A-Za-z0-9._-]{1,80}$/
const MAX_BYTES = 512 * 1024
const MAX_STR = 4000

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const isStr = (v, max = MAX_STR) => typeof v === 'string' && v.trim().length > 0 && v.length <= max
const isIso = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v))

export const fingerprint = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 16)

/** 어느 깊이든 승인 칸 이름·위험 이름이 있으면 그 경로들. */
export function forbiddenKeys(v, path = '$', out = [], depth = 0) {
  if (depth > 40) { out.push(`${path} (너무 깊다 — 40단 초과)`); return out }
  if (Array.isArray(v)) v.forEach((x, i) => forbiddenKeys(x, `${path}[${i}]`, out, depth + 1))
  else if (isObj(v)) for (const k of Object.keys(v)) {
    if (isApprovalName(k)) out.push(`${path}.${k}`)
    else if (POISON.has(k)) out.push(`${path}.${k}`)
    forbiddenKeys(v[k], `${path}.${k}`, out, depth + 1)
  }
  return out
}

/** 원문 글자에서 칸 이름을 모두 훑는다 — JSON.parse 가 덮어쓴 **중복 칸**·escape 로 적은 이름도 잡는다(sol M1). */
export function rawForbiddenKeys(text) {
  const out = []
  for (const m of String(text ?? '').matchAll(/"((?:[^"\\]|\\.){1,200})"\s*:/g)) {
    let k
    try { k = JSON.parse(`"${m[1]}"`) } catch { continue }
    if (isApprovalName(k) || POISON.has(k)) out.push(k)
  }
  return [...new Set(out)]
}
/** 칸 이름 중복(같은 객체 안) — JSON.parse 는 뒤 값만 남겨 앞 값을 아무도 검사하지 않는다. 원문을 훑어 찾는다. */
export function duplicateKeys(text) {
  const dups = new Set()
  const stack = []
  const s = String(text ?? '')
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === '"') {
      let j = i + 1
      while (j < s.length && s[j] !== '"') j += s[j] === '\\' ? 2 : 1
      const top = stack[stack.length - 1]
      if (top && top.type === '{' && top.expectKey) {
        let name
        try { name = JSON.parse(s.slice(i, j + 1)) } catch { name = s.slice(i + 1, j) }
        if (top.keys.has(name)) dups.add(name)
        top.keys.add(name)
        top.expectKey = false
      }
      i = j
    } else if (c === '{') stack.push({ type: '{', keys: new Set(), expectKey: true })
    else if (c === '[') stack.push({ type: '[' })
    else if (c === '}' || c === ']') stack.pop()
    else if (c === ',' && stack[stack.length - 1]?.type === '{') stack[stack.length - 1].expectKey = true
  }
  return [...dups]
}

// 줄바꿈으로 읽히는 모든 글자 — JS 정규식 m 플래그·편성기 epicSection/parseDependsOn 이 줄 끝으로 본다(astra H5)
const LINE_BREAK = /[\r\n\u2028\u2029\u0085\u000b\u000c]/
const LINE_BREAK_G = /[\r\n\u2028\u2029\u0085\u000b\u000c]+/g
/** 상태표·epics 에 들어갈 글에 쓰면 안 되는 문구 — 편성기가 「⏸」·「이연 확정」 이 든 epics 절을 통째로 뺀다(plan-queue 규칙 1). */
const BAD_TEXT = [[/⏸/, '「⏸」 기호(일반 ⏸ 문구 금지 — 선행은 dependsOn/doneGate 칸으로)'], [/이연\s*확정/, '「이연 확정」 문구(편성기가 그 절을 영구 제외)'], [LINE_BREAK, '줄바꿈(\\r·\\n·U+2028·U+2029·U+0085 등)']]
const badText = (s, allowNewline = false) => BAD_TEXT.filter(([re, why]) => !(allowNewline && why === '줄바꿈') && re.test(String(s ?? ''))).map(([, why]) => why)

/** 프로젝트 안 상대 경로인가 — 절대 경로 · 드라이브 · 역슬래시 · `.`/`..`/빈 조각 거부(feed-scan 회고 문서 경로와 같은 규칙). */
const isRelPath = (p) => isStr(p, 300) && !p.includes('\\') && !/^\s*[A-Za-z]:/.test(p) && !p.split('/').some((x) => ['', '.', '..'].includes(x.trim()))

const unknownKeys = (o, allowed, where, bad) => { for (const k of Object.keys(o)) if (!allowed.includes(k)) bad.push(`${where}: 모르는 칸 ${k}`) }
const keyList = (v, where, bad) => {
  if (v === undefined) return []
  if (!Array.isArray(v) || v.some((k) => typeof k !== 'string' || !SHORT_KEY.test(k))) { bad.push(`${where}: 짧은 스토리 키(에픽-번호, 예 2-62) 배열이어야 한다`); return [] }
  return v
}

/**
 * v2 요청서 검사. @param {object} opts.channel 'feed'(일반 대기열) | 'orch'(총괄 전용 대기열) · opts.project 기대 프로젝트 이름
 * @returns {{ok:boolean, errors:string[], manual:boolean}}  manual = 스토리 0(답·질문만) → 자동 흡수 대상 아님
 */
export function validate(req, { channel = 'feed', project = null } = {}) {
  const bad = []
  if (!CHANNELS.includes(channel)) return { ok: false, errors: [`검사 경로를 모른다: ${channel}`], manual: false }
  if (!isObj(req)) return { ok: false, errors: ['요청서가 JSON 객체가 아니다'], manual: false }
  let size = 0
  try { size = Buffer.byteLength(JSON.stringify(req)) } catch { bad.push('JSON 으로 다시 쓸 수 없다') }
  if (size > MAX_BYTES) bad.push(`요청서가 너무 크다(${size} > ${MAX_BYTES} 바이트)`)
  for (const p of forbiddenKeys(req)) bad.push(`승인·판정 칸 금지: ${p}`)
  if (req.schema !== SCHEMA_V2) bad.push(`schema 는 ${SCHEMA_V2}`)
  const v1Mixed = Object.keys(req).filter((k) => V1_ONLY.has(k))
  if (v1Mixed.length) bad.push(`v1 칸 섞임(혼합): ${v1Mixed.join(', ')} — v1 은 변환해서 다시 낸다`)
  unknownKeys(req, [...TOP.common, ...(channel === 'orch' ? TOP.orch : [])], '요청서', bad)
  if (typeof req.id !== 'string' || !ID_RE.test(req.id)) bad.push('id 는 영문·숫자·.-_ 1~80자(글자)')
  else if (channel === 'feed' && REPORT_ORIGINS.includes(req.origin) && !reportIdOk(req.id, req.origin)) bad.push(`id 는 <YYYYMMDD>-<HHMM>-${req.origin} 또는 그 뒤에 -<소문자·숫자·하이픈 꼬리>(${req.id})`)
  if (!PROJECTS.includes(req.project)) bad.push(`project 는 ${PROJECTS.join('/')} 중 하나(${String(req.project ?? '없음').slice(0, 40)})`)
  else if (project && req.project !== project) bad.push(`project 불일치: ${req.project} ≠ ${project}`)
  if (!isIso(req.createdAt)) bad.push('createdAt 은 ISO 시각')
  if (!PURPOSES.includes(req.purpose)) bad.push(`purpose 는 ${PURPOSES.join('/')} 중 하나`)

  // 출처 = 폴더(불변식 5) — 자기 신고(origin)는 폴더와 맞을 때만 받는다
  if (channel === 'orch') {
    if (req.origin !== 'orchestrator') bad.push('총괄 대기열 요청은 origin:"orchestrator" 필수')
    if (typeof req.sessionId !== 'string' || !/^[A-Za-z0-9_-]{6,100}$/.test(req.sessionId)) bad.push('총괄 요청은 sessionId(세션 id) 필수')
    if (!Number.isInteger(req.levelGen) || req.levelGen < 0) bad.push('총괄 요청은 levelGen(읽은 권한 단계 세대 · 0 이상 정수) 필수')
    if (req.purpose === 'retro') bad.push('총괄은 retro 목적 요청을 낼 수 없다(회고 조치는 러너일감 경로만)')
    if (req.answers !== undefined) bad.push('총괄은 answers(사람 답)를 낼 수 없다 — 사람 답은 일반 대기열만')
  } else if (!FEED_ORIGINS.includes(req.origin)) bad.push(`일반 대기열 요청의 origin 은 ${FEED_ORIGINS.join('/')} 중 하나만`)
  else if (req.purpose === 'retro' && req.origin !== 'runner-feed') bad.push('retro 목적 요청은 origin:"runner-feed" 만(회고 조치는 러너일감 경로만)')
  else if (req.purpose === 'refill' && req.origin !== 'runner-feed') bad.push('refill 목적 요청은 origin:"runner-feed" 만(다른 창의 요청서는 feed)')

  // 기준(basis) — 작업 트리 기준 금지 · 40자리 커밋
  const b = req.basis
  if (!isObj(b)) bad.push('basis 필수(객체)')
  else {
    unknownKeys(b, BASIS, 'basis', bad)
    if (typeof b.at !== 'string' || !SHA40.test(b.at)) bad.push('basis.at 은 40자리 커밋 번호(작업 트리·짧은 번호 금지)')
    if (b.since != null && (typeof b.since !== 'string' || !SHA40.test(b.since))) bad.push('basis.since 는 40자리 커밋 번호 또는 null')
    if (b.repo != null && !isStr(b.repo, 300)) bad.push('basis.repo 는 경로 글자')
    if (b.gatesAt != null && !isIso(b.gatesAt)) bad.push('basis.gatesAt 은 ISO 시각(현재 사람 게이트를 읽은 때)')
    if (b.fingerprint != null && (typeof b.fingerprint !== 'string' || !/^[0-9a-f]{16,64}$/.test(b.fingerprint))) bad.push('basis.fingerprint 는 16~64자리 소문자 16진수')
    if (channel === 'orch' && b.fingerprint == null) bad.push('총괄 요청은 basis.fingerprint(근거 지문) 필수')
  }

  // 답(answers) — 정식 칸 · 자동 흡수 대상 아님
  const answerIds = new Set()
  if (req.answers !== undefined) {
    if (!Array.isArray(req.answers)) bad.push('answers 는 배열')
    else req.answers.forEach((a, i) => {
      const w = `answers[${i}]`
      if (!isObj(a)) { bad.push(`${w}: 객체여야 한다`); return }
      unknownKeys(a, ANSWER, w, bad)
      if (typeof a.id !== 'string' || !ID_RE.test(a.id)) bad.push(`${w}: id 필수(글자)`)
      else if (answerIds.has(a.id)) bad.push(`${w}: id 중복 ${a.id}`)
      else answerIds.add(a.id)
      if (!isStr(a.topic, 500)) bad.push(`${w}: topic 필수`)
      if (!isStr(a.answer)) bad.push(`${w}: answer 필수`)
      for (const k of ['result', 'at', 'by', 'note']) if (a[k] != null && !isStr(a[k])) bad.push(`${w}: ${k} 는 글자`)
      if (a.ref != null) { if (!isObj(a.ref)) bad.push(`${w}: ref 는 객체`); else unknownKeys(a.ref, ANSWER_REF, `${w}.ref`, bad) }
    })
  }
  if (req.humanQuestions !== undefined) {
    if (!Array.isArray(req.humanQuestions)) bad.push('humanQuestions 는 배열')
    else req.humanQuestions.forEach((q, i) => {
      const w = `humanQuestions[${i}]`
      if (!isObj(q)) { bad.push(`${w}: 객체여야 한다`); return }
      unknownKeys(q, QUESTION, w, bad)
      if (!isStr(q.title, 1000)) bad.push(`${w}: title 필수`)
    })
  }
  if (req.reference !== undefined) { if (!isObj(req.reference)) bad.push('reference 는 객체'); else unknownKeys(req.reference, REFERENCE, 'reference', bad) }

  // 스토리
  const stories = req.stories
  if (!Array.isArray(stories)) bad.push('stories 는 배열(비어도 칸은 있어야 한다)')
  else {
    if (stories.length > 30) bad.push('stories 는 한 요청서에 30건까지')
    const reportSeen = new Map() // 보고서 항목(file·item) → 먼저 쓴 스토리 순번
    stories.forEach((s, i) => {
      const w = `stories[${i}]`
      if (!isObj(s)) { bad.push(`${w}: 객체여야 한다`); return }
      unknownKeys(s, STORY, w, bad)
      const v1s = Object.keys(s).filter((k) => V1_ONLY.has(k))
      if (v1s.length) bad.push(`${w}: v1 칸 섞임(혼합): ${v1s.join(', ')}`)
      if (!isStr(s.title, 200)) bad.push(`${w}: title 필수(200자 이하)`)
      if (!isStr(s.evidence)) bad.push(`${w}: evidence(근거) 필수`)
      for (const k of ['title', 'evidence', 'fiveCat', 'notes']) for (const why of badText(s[k])) bad.push(`${w}.${k}: ${why}`) // epics 절에 한 줄로 들어간다 — 줄바꿈이면 새 절로 읽힐 수 있다(sol H4)
      if (s.expectedFiles !== undefined && (!Array.isArray(s.expectedFiles) || s.expectedFiles.some((f) => !isStr(f, 300) || badText(f).length))) bad.push(`${w}: expectedFiles 는 경로 글자 배열(줄바꿈·⏸ 없음)`)
      if (s.fiveCat != null && !isStr(s.fiveCat, 300)) bad.push(`${w}: fiveCat 은 글자 또는 null`)
      if (s.size != null && !['S', 'M'].includes(s.size)) bad.push(`${w}: size 는 S 또는 M`)
      if (s.notes != null && !isStr(s.notes, 2000)) bad.push(`${w}: notes 는 2000자 이하 글자`)
      if (s.epic != null && !(Number.isInteger(s.epic) && s.epic > 0)) bad.push(`${w}: epic 은 양의 정수`)
      const lines = s.ledgerLines ?? []
      if (!Array.isArray(lines) || lines.some((n) => !Number.isInteger(n) || n < 1)) bad.push(`${w}: ledgerLines 는 1 이상 정수 배열`)
      else if (lines.length > 15) bad.push(`${w}: ledgerLines 는 스토리당 15줄까지`)
      const dg = keyList(s.doneGate, `${w}.doneGate`, bad)
      const dp = keyList(s.dependsOn, `${w}.dependsOn`, bad)
      const both = dg.filter((k) => dp.includes(k))
      if (both.length) bad.push(`${w}: 같은 선행을 doneGate·dependsOn 에 함께 적었다(${both.join(', ')}) — 하나만`)
      // 근거 종류(원장 줄 · 회고 조치 · 사람 답 · 보고서 항목) — 목적과 맞아야 한다(목적 섞임 = 거부)
      const hasLedger = Array.isArray(lines) && lines.length > 0
      if (s.retroRef !== undefined) {
        const r = s.retroRef
        if (!isObj(r)) bad.push(`${w}: retroRef 는 객체`)
        else {
          unknownKeys(r, RETRO_REF, `${w}.retroRef`, bad)
          if (!isStr(r.doc, 300) || badText(r.doc).length) bad.push(`${w}.retroRef: doc(회고 문서 경로 · 한 줄 · ⏸ 없음) 필수`)
          if (!Number.isInteger(r.epic) || r.epic < 1) bad.push(`${w}.retroRef: epic(에픽 번호) 필수`)
          if (!Number.isInteger(r.actionNo) || r.actionNo < 1) bad.push(`${w}.retroRef: actionNo(조치 번호) 필수`)
          if (r.owner !== 'runner') bad.push(`${w}.retroRef: owner 는 runner 만(사람 담당 조치는 humanQuestions 로)`)
          if (typeof r.fingerprint !== 'string' || !/^[0-9a-f]{16}$/.test(r.fingerprint)) bad.push(`${w}.retroRef: fingerprint(16자리) 필수`)
        }
      }
      if (s.answerRef !== undefined && (typeof s.answerRef !== 'string' || !answerIds.has(s.answerRef))) bad.push(`${w}: answerRef 가 answers[].id 에 없다`)
      // 총괄(orch)도 쓸 수 없다 — 총괄 근거는 원장 줄만
      const reportOk = channel === 'feed' && REPORT_ORIGINS.includes(req.origin)
      if (s.reportRef !== undefined) {
        const r = s.reportRef
        if (!reportOk) bad.push(`${w}: reportRef 는 origin 이 ${REPORT_ORIGINS.join('/')} 인 일반 대기열 요청에만`)
        if (!isObj(r)) bad.push(`${w}: reportRef 는 객체`)
        else {
          unknownKeys(r, REPORT_REF, `${w}.reportRef`, bad)
          if (!isRelPath(r.file) || badText(r.file).length || r.file.includes('—')) bad.push(`${w}.reportRef: file(프로젝트 안 상대 경로 · 절대 경로·..·역슬래시·긴 줄표(—) 금지 · 한 줄 · ⏸ 없음) 필수`)
          if (!isStr(r.item, 300) || badText(r.item).length) bad.push(`${w}.reportRef: item(항목 번호·행 번호·제목 · 한 줄 · ⏸ 없음) 필수`)
          if (reportOk && typeof r.file === 'string' && typeof r.item === 'string') {
            const rk = JSON.stringify([r.file.trim(), r.item.trim()])
            if (reportSeen.has(rk)) bad.push(`${w}: 같은 보고서 항목(reportRef)을 stories[${reportSeen.get(rk)}] 가 이미 썼다 — 한 항목은 스토리 하나로`)
            else reportSeen.set(rk, i)
          }
        }
      }
      if (s.runnerOptOut !== undefined) {
        if (s.runnerOptOut !== true) bad.push(`${w}: runnerOptOut 은 true 만(아니면 칸을 뺀다)`)
        if (channel !== 'feed' || req.origin !== 'important-work') bad.push(`${w}: runnerOptOut 은 origin:"important-work" 요청에만`)
      }
      if (req.purpose === 'retro') {
        if (s.retroRef === undefined) bad.push(`${w}: retro 목적 스토리는 retroRef 필수(목적 섞임)`)
        if (s.answerRef !== undefined) bad.push(`${w}: retro 목적 스토리에 answerRef 금지(목적 섞임)`)
        if (s.reportRef !== undefined) bad.push(`${w}: retro 목적 스토리에 reportRef 금지(목적 섞임)`)
      } else {
        if (s.retroRef !== undefined) bad.push(`${w}: retroRef 는 retro 목적 요청에만(목적 섞임)`)
        if (!hasLedger && s.answerRef === undefined && !(reportOk && s.reportRef !== undefined)) bad.push(`${w}: 근거 원장 줄(ledgerLines) 또는 answerRef ${reportOk ? '또는 reportRef ' : ''}필수`)
        if (channel === 'orch' && !hasLedger) bad.push(`${w}: 총괄 요청 스토리는 근거 원장 줄 필수`)
      }
    })
  }
  const nStories = Array.isArray(stories) ? stories.length : 0
  const nOther = (Array.isArray(req.answers) ? req.answers.length : 0) + (Array.isArray(req.humanQuestions) ? req.humanQuestions.length : 0)
  if (Array.isArray(stories) && nStories === 0 && nOther === 0) bad.push('빈 요청 — stories·answers·humanQuestions 가 모두 비었다')
  if (channel === 'orch' && Array.isArray(stories) && nStories === 0) bad.push('총괄 요청은 스토리 1건 이상')
  if (req.purpose === 'retro' && nStories === 0) bad.push('retro 목적 요청은 스토리 1건 이상')
  // retro 요청서 = 회고 문서 1개당 1장 — 받는 쪽 plan 은 문서 한 개씩만 재검사한다(둘 이상이면 다른 쪽이 invalid 로 보류된다 · sol)
  const retroDocs = req.purpose === 'retro' && Array.isArray(stories) ? [...new Set(stories.map((s) => (isObj(s) && isObj(s.retroRef) ? s.retroRef.doc : null)).filter((d) => typeof d === 'string'))] : []
  if (retroDocs.length > 1) bad.push(`retro 목적 요청서는 회고 문서 1개당 1장(문서 ${retroDocs.length}개가 섞였다 — 문서별로 나눠 낸다)`)
  return { ok: bad.length === 0, errors: bad, manual: bad.length === 0 && nStories === 0 }
}

// ── v1 → v2 변환 ─────────────────────────────────────────────────────────────
const V1_TOP_KNOWN = new Set(['schema', 'form', 'id', 'project', 'createdAt', 'requester', 'basis', 'stories', 'candidates', 'notForRunner', 'carry', 'retroActions', 'retroPending', 'humanQuestions', 'humanAnswers', 'applyBy', 'crossReview', 'note', 'techSurveys', 'engineItems', 'carryUpdate', 'techNotes'])
const V1_STORY_KNOWN = new Set(['title', 'ledgerLines', 'evidence', 'holdUntilDone', 'expectedFiles', 'fiveCat', 'size', 'notes', 'note', 'effortNote'])
const V1_REF_KEYS = ['candidates', 'notForRunner', 'carry', 'retroActions', 'retroPending', 'crossReview', 'note', 'techSurveys', 'engineItems', 'carryUpdate', 'techNotes']
const canonProject = (p) => PROJECTS.find((x) => x.toLowerCase() === String(p ?? '').toLowerCase()) ?? null
const cleanText = (s, notes) => {
  let t = String(s ?? '')
  const n = (t.match(/⏸/g) ?? []).length
  if (n) { t = t.replace(/⏸\s*/g, ''); notes.add('⏸ 기호 제거(일반 ⏸ 문구 금지)') }
  if (/이연\s*확정/.test(t)) { t = t.replace(/이연\s*확정/g, '이연(확정)'); notes.add('「이연 확정」 → 「이연(확정)」') }
  return t
}
// form 은 schema 가 없을 때만 v1 별칭(둘이 다르면 v1 아님 → 모르는 양식 · sol M3)
const isV1Shape = (r) => r?.schema === SCHEMA_V1 ? (r.form === undefined || r.form === SCHEMA_V1) : (r?.schema === undefined && r?.form === SCHEMA_V1)

/**
 * v1 요청서를 v2 로 옮긴다(원본은 건드리지 않음 · 새 객체).
 * @param {object} opts.resolveCommit (repo, short) => 40자리 | null — 짧은 기준 커밋 확인(읽기만)
 * @param {string} opts.fileTime createdAt 이 없을 때 쓸 파일 시각(ISO)
 * @returns {{status:'converted'|'hold'|'reject', request?:object, reasons:string[], notes:string[]}}
 */
export function migrateV1(v1, { resolveCommit = null, fileTime = null } = {}) {
  const reasons = []
  const notes = new Set()
  if (!isObj(v1) || !isV1Shape(v1)) return { status: 'reject', reasons: ['v1 요청서가 아니다(schema/form 이 runner-feed/request/1 아님)'], notes: [] }
  const forb = forbiddenKeys(v1)
  if (forb.length) return { status: 'reject', reasons: forb.map((p) => `승인·판정 칸 금지: ${p}`), notes: [] }
  for (const k of ['stories', 'humanAnswers', 'humanQuestions']) {
    if (v1[k] !== undefined && (!Array.isArray(v1[k]) || v1[k].some((x) => !isObj(x)))) return { status: 'hold', reasons: [`${k} 가 객체 배열이 아니다 — 자료를 잃지 않게 원본 그대로 보류(astra M6)`], notes: [] }
  }
  const v2keys = Object.keys(v1).filter((k) => V2_ONLY.has(k))
  const v2storyKeys = (Array.isArray(v1.stories) ? v1.stories : []).flatMap((s) => (isObj(s) ? Object.keys(s).filter((k) => V2_ONLY.has(k)) : []))
  if (v2keys.length || v2storyKeys.length) return { status: 'reject', reasons: [`v1·v2 칸 혼합: ${[...v2keys, ...v2storyKeys].join(', ')}`], notes: [] }
  const unknown = Object.keys(v1).filter((k) => !V1_TOP_KNOWN.has(k))
  if (unknown.length) return { status: 'hold', reasons: [`v1 양식 밖 칸 — 사람이 볼 것: ${unknown.join(', ')}`], notes: [] }
  if (v1.form && !v1.schema) notes.add('form → schema(칸 이름 오기)')
  if (v1.requester != null && v1.requester !== 'runner-feed') return { status: 'reject', reasons: [`requester 가 runner-feed 가 아니다: ${v1.requester}`], notes: [] }
  if (v1.requester == null) notes.add('requester 없음 → 일반 대기열이라 runner-feed 로 봄')

  // 기준 커밋
  const b = isObj(v1.basis) ? v1.basis : null
  const fix = (sha, what) => {
    if (typeof sha !== 'string') return null
    const s = sha.trim()
    if (SHA40.test(s)) {
      if (!resolveCommit || !b?.repo) return s // 확인 수단이 없으면 모양만(처분표에 --resolve 권장)
      return resolveCommit(b.repo, s) === s ? s : null // 러너 클론에 실제로 있는 커밋만(sol M2)
    }
    if (SHORT_HEX.test(s) && resolveCommit && b?.repo) {
      const full = resolveCommit(b.repo, s)
      if (full && SHA40.test(full)) { notes.add(`${what} 짧은 번호 ${s} → ${full.slice(0, 12)}… (러너 클론에서 읽기만으로 확인)`); return full }
    }
    return null
  }
  let at = null
  if (!b) reasons.push('기준 불명: basis 칸 없음')
  else if (/working-tree|작업\s*트리/i.test(String(b.at ?? ''))) reasons.push(`기준 불명: 작업 트리가 섞인 기준(${String(b.at).slice(0, 60)})`)
  else if (!(at = fix(b.at, 'basis.at'))) reasons.push(`기준 불명: basis.at 을 40자리 커밋으로 확인 못 함(${String(b.at ?? '없음').slice(0, 40)})`)
  let since = null
  if (b?.since != null) { since = fix(b.since, 'basis.since'); if (!since) notes.add(`basis.since(${String(b.since).slice(0, 20)}) 확인 못 해 뺌`) }

  const createdAt = isIso(v1.createdAt) ? v1.createdAt : (isIso(fileTime) ? fileTime : null)
  if (!isIso(v1.createdAt)) { if (createdAt) notes.add('createdAt 없음/형식 다름 → 파일 시각'); else reasons.push('createdAt 없음') }
  const project = canonProject(v1.project)
  if (!project) reasons.push(`project 이름을 모른다: ${v1.project}`)
  else if (project !== v1.project) notes.add(`project ${v1.project} → ${project}`)

  // 사람 답
  const answers = (Array.isArray(v1.humanAnswers) ? v1.humanAnswers : []).map((a, i) => {
    const ref = {}
    if (Number.isInteger(a.line)) ref.ledgerLine = a.line
    if (a.story) ref.story = String(a.story)
    if (a.fingerprint) ref.fingerprint = String(a.fingerprint)
    if (a.key) ref.key = String(a.key)
    const topic = String(a.topic ?? a.key ?? (a.story ? `스토리 ${a.story}` : Number.isInteger(a.line) ? `원장 L${a.line}` : `답 ${i + 1}`))
    const note = [a.applyNote, a.left].filter(Boolean).join(' · ')
    const out = { id: `a${i + 1}`, topic, answer: String(a.answer ?? '') }
    if (a.result) out.result = String(a.result)
    if (a.on || a.at) out.at = String(a.on ?? a.at)
    if (a.by) out.by = String(a.by)
    if (Object.keys(ref).length) out.ref = ref
    if (note) out.note = note
    const extra = Object.keys(a).filter((k) => !['line', 'story', 'fingerprint', 'key', 'topic', 'answer', 'result', 'applyNote', 'left', 'on', 'at', 'by'].includes(k))
    if (extra.length) notes.add(`답 칸 ${extra.join(', ')} 뺌`)
    return out
  })

  // 스토리
  const stories = []
  for (const [i, s] of (Array.isArray(v1.stories) ? v1.stories : []).entries()) {
    if (!isObj(s)) { reasons.push(`stories[${i}] 가 객체가 아니다`); continue }
    const extra = Object.keys(s).filter((k) => !V1_STORY_KNOWN.has(k))
    if (extra.length) { reasons.push(`stories[${i}] 양식 밖 칸 — 사람이 볼 것: ${extra.join(', ')}`); continue }
    const out = { title: cleanText(s.title, notes), ledgerLines: Array.isArray(s.ledgerLines) ? s.ledgerLines : [], evidence: cleanText(s.evidence, notes) }
    if (s.holdUntilDone !== undefined && (!Array.isArray(s.holdUntilDone) || s.holdUntilDone.some((k) => typeof k !== 'string' || !SHORT_KEY.test(k)))) {
      reasons.push(`stories[${i}] holdUntilDone 이 짧은 키 배열이 아니다 — 완료 조건을 잃지 않게 보류(sol H2)`); continue
    }
    const hold = s.holdUntilDone ?? []
    if (hold.length) { out.doneGate = hold; notes.add('holdUntilDone → doneGate(v1 뜻 「선행 done 뒤」 그대로 — 실제 done 까지 등재 안 함)') }
    if (Array.isArray(s.expectedFiles)) out.expectedFiles = s.expectedFiles.map((f) => cleanText(f, notes))
    if (s.fiveCat !== undefined) out.fiveCat = s.fiveCat == null ? null : cleanText(s.fiveCat, notes)
    if (s.size) out.size = s.size
    const n = [s.notes, s.note, s.effortNote].filter(Boolean).map((x) => cleanText(x, notes)).join(' · ')
    if (n) out.notes = n.slice(0, 2000)
    if (!out.ledgerLines.length) {
      // 원장 줄 없는 스토리 = 사람 답 근거 — 근거 글에 답의 지문·키가 있으면 그 답에 잇는다
      const ev = String(s.evidence ?? '')
      const tok = (x) => new RegExp(`(?<![\\p{L}\\p{N}])${String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u').test(ev)
      const byFp = answers.filter((a) => a.ref?.fingerprint && tok(a.ref.fingerprint))
      const hits = byFp.length ? byFp : answers.filter((a) => a.ref?.key && tok(a.ref.key)) // 지문 우선 · 키는 완전한 토큰만(Q1 ≠ Q11 · astra M5)
      const hit = hits.length === 1 ? hits[0] : null
      if (hits.length > 1) { reasons.push(`stories[${i}] 근거가 사람 답 여러 개에 맞는다(${hits.map((a) => a.id).join(', ')}) — 사람이 볼 것`); continue }
      if (hit) { out.answerRef = hit.id; notes.add(`stories[${i}] 원장 줄 없음 → 사람 답 ${hit.id}(${hit.topic}) 근거로 이음`) }
      else reasons.push(`stories[${i}] 근거 없음: 원장 줄도, 이을 사람 답도 없다`)
    }
    stories.push(out)
  }

  const humanQuestions = (Array.isArray(v1.humanQuestions) ? v1.humanQuestions : []).map((q) => {
    const o = {}
    for (const k of QUESTION) if (q?.[k] != null) o[k] = q[k]
    const extra = Object.keys(q ?? {}).filter((k) => !QUESTION.includes(k))
    if (extra.length) notes.add(`질문 칸 ${extra.join(', ')} 뺌`)
    return o
  })

  const reference = {}
  for (const k of V1_REF_KEYS) if (v1[k] !== undefined && !(Array.isArray(v1[k]) && v1[k].length === 0)) reference[k] = v1[k]
  if (b?.answersTo) reference.answersTo = b.answersTo
  const basisExtra = b ? Object.keys(b).filter((k) => !['repo', 'at', 'since', 'answersTo'].includes(k)) : []
  if (basisExtra.length) notes.add(`basis 칸 ${basisExtra.join(', ')} 뺌`)
  if (v1.applyBy) notes.add('applyBy 뺌(받는 쪽은 대기열·feed-mode 로 정함)')

  if (reasons.length) return { status: 'hold', reasons, notes: [...notes] }
  const req = {
    schema: SCHEMA_V2, id: String(v1.id ?? ''), project, origin: 'runner-feed', purpose: 'feed', createdAt,
    basis: { ...(b.repo ? { repo: b.repo } : {}), at, ...(since ? { since } : {}) },
    stories,
    ...(answers.length ? { answers } : {}),
    ...(humanQuestions.length ? { humanQuestions } : {}),
    reference: { ...reference, converted: { from: SCHEMA_V1, notes: [...notes] } },
  }
  return { status: 'converted', request: req, reasons: [], notes: [...notes] }
}

// ── 처분(대기열에 들어온 요청 1건) ────────────────────────────────────────────
/**
 * 처분 = accept(받음 · 스토리 있음) · manual(받음 · 답·질문만 — 자동 흡수 대상 아님) · hold(보류 → held/) · reject(거부 → rejected/)
 * v1 은 변환이 성공하면 converted:true 와 함께 accept/manual. 실제 이동은 러너 창(뒤에 E3)이 한다.
 */
export function dispose(req, { channel = 'feed', resolveCommit = null, fileTime = null, project = null } = {}) {
  if (!isObj(req)) return { disposition: 'reject', reasons: ['JSON 객체가 아니다'] }
  if (req.schema === SCHEMA_V2) {
    const v = validate(req, { channel, project })
    if (!v.ok) return { disposition: 'reject', reasons: v.errors }
    if (resolveCommit && req.basis.repo) {
      // 확인 수단이 있으면 v2 기준 커밋도 러너 클론에 실제로 있는지 본다(astra M8 · 없으면 근거 재검사 대상으로 보류)
      if (resolveCommit(req.basis.repo, req.basis.at) !== req.basis.at) return { disposition: 'hold', reasons: [`기준 커밋 ${req.basis.at.slice(0, 12)} 이 러너 클론에 없다 — 근거 다시 확인`] }
      if (req.basis.since && resolveCommit(req.basis.repo, req.basis.since) !== req.basis.since) return { disposition: 'hold', reasons: [`지난번 커밋 ${req.basis.since.slice(0, 12)} 이 러너 클론에 없다`] }
    }
    return { disposition: v.manual ? 'manual' : 'accept', reasons: [], request: req }
  }
  if (isV1Shape(req)) {
    if (channel === 'orch') return { disposition: 'reject', reasons: ['총괄 대기열은 v2 만'] }
    const m = migrateV1(req, { resolveCommit, fileTime })
    if (m.status !== 'converted') return { disposition: m.status, reasons: m.reasons, notes: m.notes }
    const v = validate(m.request, { channel, project })
    if (!v.ok) return { disposition: 'hold', reasons: ['변환 뒤 검사 실패', ...v.errors], notes: m.notes, request: m.request }
    return { disposition: v.manual ? 'manual' : 'accept', converted: true, reasons: [], notes: m.notes, request: m.request }
  }
  return { disposition: 'reject', reasons: [`모르는 양식(schema=${req.schema ?? '없음'})`] }
}

/** 원문 글자로 처분 — 원문 훑기(중복 칸 · escape 로 적은 승인 칸)까지 본다. CLI·러너 창은 이것을 쓴다. */
export function disposeText(text, opts = {}) {
  const raw = String(text ?? '').replace(/^\uFEFF/, '')
  let req
  try { req = JSON.parse(raw) } catch (e) { return { disposition: 'reject', reasons: [`JSON 아님: ${e.message}`] } }
  const forb = rawForbiddenKeys(raw)
  const dups = duplicateKeys(raw)
  const pre = [...forb.map((k) => `승인·판정 칸 금지(원문): ${k}`), ...dups.map((k) => `같은 칸 이름 중복(원문): ${k} — 앞 값이 검사를 피한다`)]
  if (pre.length) return { disposition: 'reject', reasons: pre }
  return dispose(req, opts)
}

// ── 받는 쪽 등재 계획(doneGate · dependsOn) ────────────────────────────────────
const shortOf = (key) => String(key ?? '').split('-').slice(0, 2).join('-')
/**
 * 상태표 → 짧은 키마다 상태 목록. 상태 글자는 **정확히** 본다(`done-pending` 은 done 아님 · sol H3).
 * 같은 짧은 키에 줄이 여럿이면(슬러그만 다른 중복) 모두 모아 둔다 — 하나라도 done 이 아니면 done 아님.
 */
export const lfLines = (text) => String(text ?? '').replace(/\r\n?/g, '\n').split('\n') // CRLF 상태표도 같은 판정(astra H2)
export const ENGINE_STATUSES = ['backlog', 'ready-for-dev', 'in-progress', 'review', 'done'] // 편성기 parseSprint 가 읽는 값
export function sprintStatuses(sprintText) {
  const m = new Map()
  for (const line of lfLines(sprintText)) {
    // 느슨하게 찾고(들여쓰기·콜론 앞 공백 변형도) 엄격하게 읽는다 — 정식 모양이 아니면 '?' = 해석 모호(done 아님 · astra H3)
    const loose = /^\s*(\d+-\d+[^:]*?)\s*:(.*)$/.exec(line)
    if (!loose) continue
    const exact = /^ {2}(\d+-\d+[^:\s]*): *([a-z-]+)(?: +#.*)?\s*$/.exec(line)
    const k = shortOf(loose[1].trim())
    m.set(k, [...(m.get(k) ?? []), exact && ENGINE_STATUSES.includes(exact[2]) ? exact[2] : '?'])
  }
  return m
}
export const isDone = (sts) => !!sts?.length && sts.every((s) => s === 'done')

/**
 * 스토리 1건의 등재 판정(두 모드 공통 — 편성기를 바꾸지 않는다 · PLAN 10절 #8):
 *  - doneGate 선행이 상태표에서 **정확히 done** 이 아니면 등재하지 않고 대기(wait) — full 모드가 review 를 선행 충족으로 보는 것과 무관.
 *  - dependsOn 은 등재하면서 상태표 주석 `⏸선행(…)` 로 적는다 → 편성기 ① 규칙(guarded = done · full = review/done)이 그대로 판단.
 *  - 상태표에 없는 선행 키 = invalid(영원히 안 풀리는 선행을 만들지 않는다).
 */
export function gateDecision(story, sprintText) {
  const st = sprintStatuses(sprintText)
  const dg = story.doneGate ?? []
  const dp = story.dependsOn ?? []
  const unknown = [...dg, ...dp].filter((k) => !st.has(k))
  if (unknown.length) return { action: 'invalid', unknown, waitOn: [], why: `상태표에 없는 선행: ${unknown.join(', ')}` }
  // dependsOn 은 편성기가 짧은 키 하나만 done/review 여도 충족으로 본다 → 같은 짧은 키 줄이 여럿이거나 모호한 줄이면 정리 전까지 등재 안 함(astra M2)
  const ambiguous = dp.filter((k) => st.get(k).length > 1 || st.get(k).includes('?'))
  if (ambiguous.length) return { action: 'invalid', unknown: [], waitOn: [], why: `dependsOn 선행 ${ambiguous.join(', ')} 의 상태표 줄이 여럿이거나 해석이 모호하다 — 정리 뒤 다시` }
  const waitOn = dg.filter((k) => !isDone(st.get(k)))
  if (waitOn.length) return { action: 'wait', waitOn, unknown: [] }
  return { action: 'register', waitOn: [], unknown: [], dependsOn: dp }
}

const dotted = (k) => k.replace('-', '.')
/** 등재 글에 넣는 값을 안전한 한 줄로(검사기가 막지만 한 번 더 · sol H4). */
const oneLine = (s) => String(s ?? '').replace(LINE_BREAK_G, ' ').replace(/⏸/g, '').replace(/이연\s*확정/g, '이연(확정)').trim()
/** 스토리 내용 지문 — 같은 요청 id·순번이라도 내용이 다르면 다른 일감이다(sol H6). */
const canon = (v) => Array.isArray(v) ? v.map(canon) : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v
/** 지문 = 스토리 칸 전체(칸 순서 무관) + 이어진 사람 답 — 메모·5범주·예상 파일 하나만 바뀌어도 다른 일감(astra M3). */
export const storyFingerprint = (s, answer = null) => fingerprint(JSON.stringify(canon({ ...s, ...(answer ? { answerBody: answer } : {}) }))).slice(0, 8)
/** 멱등 꼬리표 = 요청 id · 순번 · 내용 지문. */
export const feedTag = (reqId, n, story, answer = null) => `러너일감 ${reqId}#${n}:${storyFingerprint(story, answer)}`

/** 편성기(story-ledger parseSprint optOut)가 편성 제외로 읽는 상태표 주석 — runnerOptOut 스토리에만. */
const OPT_OUT_MARK = '⏸ 러너 편성 제외(대화형 창 전담)'
/** 상태표 줄(고정 표기). dependsOn 이 있으면 편성기 표식 `⏸선행(a·b)` · runnerOptOut 이면 OPT_OUT_MARK 만 쓴다 — 그 밖의 ⏸ 문구는 쓰지 않는다. */
export function renderStatusRow(key, story, reqId, n = 1, answer = null) {
  const dp = story.dependsOn ?? []
  const tags = [...(dp.length ? [`⏸선행(${dp.map(dotted).join('·')})`] : []), ...(story.runnerOptOut === true ? [OPT_OUT_MARK] : []), feedTag(reqId, n, story, answer)]
  return `  ${key}: backlog  # ${tags.join(' · ')}`
}

/** epics 절의 보고서 근거 줄 — 중복 등재 비교(reportedIn)도 이 글자 그대로 쓴다. */
const reportLine = (r) => `- 보고서 근거: ${oneLine(r.file)} — ${oneLine(r.item)}`
/** 같은 보고서 근거 줄(줄 전체 일치)이 epics 에 이미 있으면 { story: '1.9' | null } · 없으면 null. 요청 id 가 달라도 잡는다. */
function reportedIn(epicsText, ref) {
  const want = reportLine(ref)
  let story = null
  for (const line of lfLines(String(epicsText).replace(/^\uFEFF/, ''))) {
    if (/^#{1,3}\s/.test(line)) story = /^### Story (\d+\.\d+):/.exec(line)?.[1] ?? null
    else if (line.trimEnd() === want) return { story }
  }
  return null
}

/** epics 절(고정 표기) — ⏸·「이연 확정」 없음 · 모든 값 한 줄 · 선행은 `선행:` 줄(스토리 문서로 옮겨져도 편성기 ① 과 같은 뜻). */
export function renderEpicSection(key, story, reqId, n = 1, answer = null) {
  const [e, num] = key.split('-')
  // 편성기 epicSection 은 제목 줄을 뺀 본문만 본다 — 제목에만 있는 목업 표식(「새 화면」·UX-DR-…)이 사라지지 않게 본문에 제목을 한 번 더(astra H6)
  const lines = [`### Story ${e}.${num}: ${oneLine(story.title)}`, '', `- 제목: ${oneLine(story.title)}`, `- 출처: ${feedTag(reqId, n, story, answer)}`, `- 근거: ${oneLine(story.evidence)}`]
  if (story.ledgerLines?.length) lines.push(`- 원장 줄: ${story.ledgerLines.map((x) => 'L' + x).join(', ')}`)
  if (story.reportRef) lines.push(reportLine(story.reportRef))
  if (story.retroRef) lines.push(`- 회고 조치: ${oneLine(story.retroRef.doc)} 에픽 ${story.retroRef.epic} #${story.retroRef.actionNo} (지문 ${story.retroRef.fingerprint})`)
  if (story.doneGate?.length) lines.push(`- 완료 확인한 앞 스토리: ${story.doneGate.map(dotted).join(', ')}`)
  if (story.dependsOn?.length) lines.push(`- 선행: ${story.dependsOn.map(dotted).join(', ')}`)
  if (story.expectedFiles?.length) lines.push(`- 예상 File List: ${story.expectedFiles.map((f) => '`' + oneLine(f).replace(/`/g, '') + '`').join(', ')}`)
  if (story.fiveCat) lines.push(`- 5범주: ${oneLine(story.fiveCat)}`)
  if (story.notes) lines.push(`- 메모: ${oneLine(story.notes)}`)
  return lines.join('\n') + '\n'
}

/** 만든 글이 편성기에 다르게 읽힐 모양인지 마지막 확인(제목 줄 1개 · 다른 `#` 줄 없음 · ⏸/이연 확정 없음 · 상태표 줄 모양). */
function renderedSafe(row, section, key) {
  const lines = section.trimEnd().split('\n')
  if (!new RegExp(`^### Story ${key.split('-')[0]}\\.${key.split('-')[1]}: \\S`).test(lines[0])) return '절 제목 모양이 다르다'
  if (lines.slice(1).some((l) => /^\s*#/.test(l))) return '절 본문에 제목(#) 줄이 생겼다'
  if (/⏸|이연\s*확정/.test(section)) return '절에 ⏸/이연 확정이 들어갔다'
  if (/[\u2028\u2029\u0085\u000b\u000c\r]/.test(section + row)) return '줄바꿈 글자가 남았다'
  // 선행 라벨 줄은 우리가 쓴 `- 선행:` 하나뿐이어야 한다(편성기 parseDependsOn 의 줄머리 라벨 · 메모에 숨긴 depends-on 금지)
  if (lines.filter((l) => /^[ \t>*+_-]*(?:선행(?:\s*(?:조건|스토리))?|depends[-\s]?on)[*_]{0,2}\s*[:：]/i.test(l)).some((l) => !/^- 선행: [\d., ]+$/.test(l))) return '선행 라벨 줄이 끼어들었다'
  if (!/^ {2}\d+-\d+[^:\s]*: backlog {2}# (⏸선행\([\d.·]+\) · )?(⏸ 러너 편성 제외\(대화형 창 전담\) · )?러너일감 [A-Za-z0-9._-]+#\d+:[0-9a-f]{8}$/.test(row)) return '상태표 줄 모양이 다르다'
  return null
}

const KEY_RE = /^(\d{1,3})-(\d{1,3})(-[\p{L}\p{N}-]{1,60})?$/u
/**
 * 키 배정 — 기존 상태표 · 지정 키 · 자동 배정의 짧은 키를 **한 집합**에서 검사(sol H5). 에픽 안 최대 번호 + 1 부터 빈 번호.
 * @returns {(string|null|{error:string})[]}
 */
export function assignKeys(stories, sprintText, explicit = [], epicsText = '') {
  const used = new Set()
  const max = new Map()
  const take = (e, n) => { used.add(`${e}-${n}`); max.set(e, Math.max(max.get(e) ?? 0, n)) }
  for (const line of lfLines(sprintText)) {
    const r = /^\s*(\d+)-(\d+)/.exec(line)
    if (r) take(Number(r[1]), Number(r[2]))
  }
  for (const line of lfLines(epicsText)) { // epics 에만 있는 번호도 쓰인 번호(astra M4)
    const r = /^### Story (\d+)\.(\d+):/.exec(line)
    if (r) take(Number(r[1]), Number(r[2]))
  }
  const out = stories.map((s, i) => {
    const k = explicit[i]
    if (!k) return null
    const m = KEY_RE.exec(k)
    if (!m) return { error: `지정 키 모양이 다르다: ${k}` }
    const sk = `${Number(m[1])}-${Number(m[2])}`
    if (used.has(sk)) return { error: `지정 키 ${k} 의 번호 ${sk} 가 이미 쓰였다` }
    used.add(sk)
    max.set(Number(m[1]), Math.max(max.get(Number(m[1])) ?? 0, Number(m[2])))
    return k
  })
  const slug = (t) => String(t).replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).slice(0, 4).join('-').slice(0, 30) || 'feed'
  return out.map((k, i) => {
    if (k !== null) return k
    const s = stories[i]
    if (!s.epic) return null
    let next = (max.get(s.epic) ?? 0) + 1
    while (used.has(`${s.epic}-${next}`)) next++
    const key = `${s.epic}-${next}-${slug(s.title)}`
    if (!KEY_RE.test(key)) return { error: `자동 배정 키 ${s.epic}-${next} 가 1~3자리를 넘는다 — 다른 에픽을 지정` } // astra L1
    used.add(`${s.epic}-${next}`)
    max.set(s.epic, next)
    return key
  })
}

/**
 * 요청서 1건 → 스토리마다 { action, key, row, section } · 답은 등재하지 않음(manual).
 * action = register · wait(doneGate 미완료) · already(같은 꼬리표가 이미 상태표에) · conflict(같은 요청 id·순번인데 내용 지문 다름 · 같은 보고서 항목이 이미 epics 에 있음)
 *        · invalid · need-key · need-recheck(회고 조치 — 재검사 자료 없이 등재 못 함)
 * @param opts.retro { actions: 지금 회고 문서에서 읽은 조치[], doc: 그 문서 경로, requested: Set } — retro 목적 재검사(11절 N10)
 */
export function absorbPlan(req, sprintText, { keys = [], retro = null, epicsText = null } = {}) {
  const text = lfLines(sprintText).join('\n')
  const tagsInSprint = new Map() // 'id#n' → [{ fp, key }] — 주석 어디에 있든 독립 표식으로(뒤에 다른 주석이 붙어도 · astra H2)
  for (const l of text.split('\n')) {
    const r = /^\s*(\d+-\d+[^:]*?)\s*:[^#]*#(.*)$/.exec(l)
    if (!r) continue
    for (const m of r[2].matchAll(/러너일감 ([A-Za-z0-9._-]+)#(\d+):([0-9a-f]{8})(?![0-9a-f])/g)) {
      const id = `${m[1]}#${m[2]}`
      tagsInSprint.set(id, [...(tagsInSprint.get(id) ?? []), { fp: m[3], key: r[1].trim() }])
    }
  }
  const ks = assignKeys(req.stories ?? [], text, keys, epicsText ?? '')
  const answerOf = (s) => (s.answerRef ? (req.answers ?? []).find((a) => a.id === s.answerRef) ?? null : null)
  const retroUsed = new Set() // 한 계획 안에서 같은 회고 조치를 두 번 등재하지 않게(astra H8)
  const stories = (req.stories ?? []).map((s, i) => {
    const base = { i, title: s.title, manual: !(s.ledgerLines?.length) && (!!s.answerRef || !!s.reportRef) } // 사람 답·보고서 근거 = 러너 창 손 반영(자동 흡수 대상 아님)
    const fp = storyFingerprint(s, answerOf(s))
    const seen = tagsInSprint.get(`${req.id}#${i + 1}`)
    if (seen) {
      if (seen.length > 1) return { ...base, action: 'conflict', key: seen[0].key, why: `같은 꼬리표가 상태표 ${seen.length}줄에 있다(${seen.map((x) => x.key).join(', ')}) — 정리 뒤 다시` }
      if (seen[0].fp !== fp) return { ...base, action: 'conflict', key: seen[0].key, why: '같은 요청 id·순번이 다른 내용으로 이미 등재됨 — 보류' }
      if (epicsText != null && !epicsText.includes(feedTag(req.id, i + 1, s, answerOf(s)))) return { ...base, action: 'conflict', key: seen[0].key, why: '상태표엔 꼬리표가 있는데 epics 절이 없다 — 복구 대상' }
      return { ...base, action: 'already', key: seen[0].key }
    }
    // 꼬리표는 요청 id 가 다르면 못 막는다 — 같은 보고서 항목이 epics 에 있으면 선행 대기와 무관하게 중복
    const dup = s.reportRef && epicsText != null ? reportedIn(epicsText, s.reportRef) : null
    if (dup) {
      const at = dup.story ? `(스토리 ${dup.story})` : ''
      // 같은 요청의 epics 절만 먼저 들어가고 상태표 줄이 빠진 경우(반만 등재) — 중복이 아니라 복구 대상(sol 12-26)
      if (epicsText.includes(feedTag(req.id, i + 1, s, answerOf(s)))) return { ...base, action: 'conflict', why: `epics 절은 있는데 상태표 줄이 없다 — 복구 대상${at}` }
      return { ...base, action: 'conflict', why: `같은 보고서 항목이 이미 등재됨 — 중복${at}` }
    }
    const d = gateDecision(s, text)
    if (d.action !== 'register') return { ...base, ...d }
    if (s.retroRef) {
      if (!retro) return { ...base, action: 'need-recheck', why: '회고 조치 재검사 자료(문서의 조치 목록) 없이 등재하지 않는다' }
      if (!retro.doc || !Array.isArray(retro.actions) || !(retro.requested instanceof Set)) return { ...base, action: 'need-recheck', why: '회고 재검사 자료가 모자라다 — doc · actions(지금 열린 조치) · requested(처리 이력) 모두 필요' }
      const rc = recheckRetroRef(s.retroRef, retro.actions, { doc: retro.doc, requested: retro.requested })
      if (!rc.ok) return { ...base, action: 'invalid', why: `회고 재검사 실패: ${rc.why}` }
      const rid = `${s.retroRef.doc}#${s.retroRef.epic}#${s.retroRef.actionNo}`
      if (retroUsed.has(rid)) return { ...base, action: 'invalid', why: '같은 회고 조치를 이 요청서에서 두 번 등재하려 한다' }
      retroUsed.add(rid)
    }
    const k = ks[i]
    if (k && typeof k === 'object') return { ...base, action: 'invalid', why: k.error }
    if (!k) return { ...base, action: 'need-key' }
    const row = renderStatusRow(k, s, req.id, i + 1, answerOf(s))
    const section = renderEpicSection(k, s, req.id, i + 1, answerOf(s))
    const bad = renderedSafe(row, section, k)
    if (bad) return { ...base, action: 'invalid', why: `등재 글 확인 실패: ${bad}` }
    return { ...base, action: 'register', key: k, row, section }
  })
  return { stories, answers: (req.answers ?? []).map((a) => ({ id: a.id, topic: a.topic, action: 'manual' })) }
}

// ── 회고 조치 재검사(원장 줄이 없는 근거 · 11절 N10) ──────────────────────────
const oneSpace = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()
/** 지문 = 에픽 · 조치 번호 · 조치 글 · 담당 + **근거 칸**(작업 대상을 정하는 칸 — 조치 글이 같아도 근거가 다른 대상을 가리키면 다른 조치 · sol M133). 공백은 정규화. 근거 칸이 없는 옛 자료는 앞 네 칸만. */
export const retroFingerprint = ({ epic, actionNo, action, owner, evidence }) => fingerprint(`${epic}|${actionNo}|${oneSpace(action)}|${oneSpace(owner)}${oneSpace(evidence) ? `|${oneSpace(evidence)}` : ''}`)
/**
 * @param actions 지금 회고 문서에서 읽은 조치 [{epic, actionNo, action, owner}]
 * @param opts.doc 그 조치 목록을 읽은 문서 경로(ref.doc 와 같아야 함) · opts.requested 처리 이력 'doc#epic#no#지문'
 * 통과 = 같은 문서 ∧ (에픽·조치 번호) 행 실제 존재 ∧ 담당 runner ∧ 지문 같음 ∧ 처리 이력상 미요청
 */
export function recheckRetroRef(ref, actions = [], { doc = null, requested = null } = {}) {
  if (!doc || !(requested instanceof Set)) return { ok: false, why: '재검사 자료 모자람(doc · requested 필수)' }
  if (doc !== ref.doc) return { ok: false, why: `다른 문서다(${doc} ≠ ${ref.doc})` }
  const hit = actions.find((a) => a.epic === ref.epic && a.actionNo === ref.actionNo)
  if (!hit) return { ok: false, why: '회고 문서에 그 조치 행(에픽·번호)이 없다' }
  if ((hit.status ?? 'open') !== 'open') return { ok: false, why: `닫힌 조치다(${hit.status})` }
  if (hit.owner !== 'runner') return { ok: false, why: `담당이 runner 가 아니다(${hit.owner})` }
  if (retroFingerprint(hit) !== ref.fingerprint) return { ok: false, why: '조치 내용이 바뀌었다(지문 다름)' }
  if (requested.has(`${ref.doc}#${ref.epic}#${ref.actionNo}#${ref.fingerprint}`)) return { ok: false, why: '이미 요청한 조치' }
  return { ok: true }
}

// ── 명령줄 ───────────────────────────────────────────────────────────────────
export function gitResolve(repo, short) {
  try {
    const git = (...a) => execFileSync('git', ['--no-optional-locks', '-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    if (resolve(git('rev-parse', '--show-toplevel')).toLowerCase() !== resolve(repo).toLowerCase()) return null // 상위 폴더 저장소를 잘못 집지 않게
    return git('rev-parse', '--verify', '--quiet', `${short}^{commit}`) || null
  } catch { return null }
}
/**
 * 검사 경로 = **파일이 들어 있는 폴더**(불변식 5 · sol H1): `queue-orch/` = orch · `queue/` = feed.
 * 그 밖의 폴더(초안·done/ 등)는 --channel 을 따르고, 없으면 feed. 옵션이 폴더와 다르면 거부.
 */
export function channelOf(file, opt = null) {
  const folder = basename(dirname(resolve(file)))
  const f = folder.toLowerCase() // Windows 는 QUEUE 와 queue 가 같은 폴더(astra H1)
  const byFolder = f === LAYOUT.queueOrch ? 'orch' : f === LAYOUT.queue ? 'feed' : null
  if (byFolder && opt && opt !== byFolder) return { error: `--channel ${opt} 이 폴더(${folder}/ = ${byFolder})와 다르다` }
  return { channel: byFolder ?? opt ?? 'feed' }
}
/** 일반 대기열(queue/)에 든 다른 창 요청서는 파일 이름 = `<id>.json` — 어긋나면 사유 글자, 아니면 null(러너일감 요청·다른 폴더의 초안은 보지 않는다). */
export function queueNameError(file, text) {
  if (basename(dirname(resolve(file))).toLowerCase() !== LAYOUT.queue) return null
  let req
  try { req = JSON.parse(String(text ?? '').replace(/^\uFEFF/, '')) } catch { return null } // JSON 오류는 disposeText 가 알린다
  if (!isObj(req) || !REPORT_ORIGINS.includes(req.origin) || typeof req.id !== 'string') return null
  const name = basename(resolve(file))
  return name === `${req.id}.json` ? null : `대기열 파일 이름은 <id>.json 이어야 한다: ${name} ≠ ${req.id}.json`
}
/** 파일 1건 처분 = 글자 검사(disposeText) + 대기열 파일 이름. 이름이 어긋나면 보류·받음보다 거부가 먼저다. */
function disposeFile(file, opts) {
  const text = readFileSync(file, 'utf8')
  const r = disposeText(text, opts)
  const bad = queueNameError(file, text)
  return bad ? { disposition: 'reject', reasons: [...(r.disposition === 'reject' ? r.reasons : []), bad] } : r
}
const DISP_KO = { accept: '받음(등재 대상)', manual: '받음(답·질문만 — 자동 흡수 아님)', hold: '보류 → held/', reject: '거부 → rejected/' }

function main(argv) {
  const [cmd, ...rest] = argv
  const VAL = ['--channel', '--project', '--sprint', '--epics', '--keys', '--retro']
  const flag = (n) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : null }
  const files = rest.filter((a, i) => !a.startsWith('--') && !(i > 0 && VAL.includes(rest[i - 1])))
  const chan = (f) => channelOf(f, flag('--channel'))
  if (cmd === 'validate' || cmd === 'dispose') {
    if (cmd === 'dispose') console.log('| 파일 | 처분 | 이유 · 변환 메모 |\n|---|---|---|')
    let bad = 0
    for (const f of files) {
      const c = chan(f)
      let r
      if (c.error) r = { disposition: 'reject', reasons: [c.error] }
      else {
        try { r = disposeFile(f, { channel: c.channel, project: flag('--project'), resolveCommit: rest.includes('--resolve') ? gitResolve : null, fileTime: statSync(f).mtime.toISOString() }) } catch (e) { r = { disposition: 'reject', reasons: [`읽기 실패: ${e.message}`] } }
      }
      if (cmd === 'validate') {
        // validate = v2 만 통과(v1 은 dispose 로 처분)
        const ok = (r.disposition === 'accept' || r.disposition === 'manual') && !r.converted
        if (r.converted) console.log(`${f}: v1 요청서 — v2 로 다시 낸다(dispose 참고)`)
        for (const e of r.reasons ?? []) console.log(e)
        if (ok) console.log(r.disposition === 'manual' ? '통과 — 답·질문만(자동 흡수 대상 아님)' : '통과')
        if (!ok) bad++
      } else {
        const why = [...(r.reasons ?? []), ...(r.notes ?? []).map((n) => `메모: ${n}`)].join(' · ').replace(/\|/g, '/')
        console.log(`| ${basename(f)} | ${DISP_KO[r.disposition]}${r.converted ? ' · v1 변환' : ''} | ${why || '-'} |`)
      }
    }
    return cmd === 'validate' && bad ? 1 : 0
  }
  if (cmd === 'plan') {
    const f = files[0]
    const c = chan(f)
    if (c.error) { console.log(c.error); return 1 }
    if (!flag('--project') || !flag('--sprint') || !flag('--epics')) { console.log('plan 은 --project <이 상태표의 프로젝트> · --sprint · --epics 필수(다른 프로젝트 요청 등재 방지 · epics 번호·꼬리표 대조)'); return 2 }
    const d = disposeFile(f, { channel: c.channel, project: flag('--project') })
    if (!(d.disposition === 'accept' || d.disposition === 'manual') || d.converted) { for (const e of d.reasons ?? []) console.log(e); if (d.converted) console.log('v1 요청서 — dispose 로 처분 뒤 v2 로'); return 1 }
    const sprint = readFileSync(flag('--sprint'), 'utf8')
    const retro = flag('--retro') ? JSON.parse(readFileSync(flag('--retro'), 'utf8')) : null // { doc, actions:[…], requested:[…] }
    const keys = flag('--keys') ? flag('--keys').split(',').map((k) => k.trim() || null) : [] // 빈 자리는 null 로 둬 순번이 밀리지 않게(astra L2)
    if (keys.length > (d.request.stories ?? []).length) { console.log(`--keys 가 스토리 수(${d.request.stories.length})보다 많다`); return 2 }
    const p = absorbPlan(d.request, sprint, { epicsText: readFileSync(flag('--epics'), 'utf8').replace(/\r\n?/g, '\n'), keys, retro: retro ? { ...retro, requested: Array.isArray(retro.requested) ? new Set(retro.requested) : null } : null })
    console.log(`요청서 ${d.request.id} · 출처 ${d.request.origin}\n`)
    for (const s of p.stories) {
      console.log(`## [${s.i}] ${s.title} — ${s.action}${s.manual ? ` · ${d.request.stories[s.i].answerRef ? '사람 답' : '보고서'} 근거(러너 창 손 반영)` : ''}${s.waitOn?.length ? ` · 대기: ${s.waitOn.join(', ')} done` : ''}${s.why ? ` · ${s.why}` : ''}${s.key ? ` · ${s.key}` : ''}`)
      if (s.row) console.log('\n상태표:\n```\n' + s.row + '\n```\nepics:\n```\n' + s.section + '```\n')
    }
    for (const a of p.answers) console.log(`- 답 ${a.id} ${a.topic} — 러너 창이 결정 창구에 「답 받음」으로 기록(자동 흡수 아님)`)
    return 0
  }
  console.error('사용: node request-lib.mjs validate|dispose|plan …')
  return 2
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)))
