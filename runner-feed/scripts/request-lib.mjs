#!/usr/bin/env node
// request-lib.mjs — 러너일감 요청서 v2(runner-feed/request/2) 받는 쪽 검사기 · v1 변환 · 처분 · 등재 계획(읽기 전용).
//
// 사용:
//   node request-lib.mjs validate <요청.json> [--channel feed|orch] [--project <이름>]   → 문제 줄 · 문제 있으면 exit 1
//   node request-lib.mjs dispose <요청.json>… [--resolve]                                → 처분표(markdown) · --resolve = 짧은 기준 커밋을 basis.repo 에서 읽기만으로 확인
//   node request-lib.mjs plan <요청.json> --sprint <sprint-status.yaml> [--keys 1-290,1-291]  → 스토리마다 등재/대기/불가 + 상태표 줄 · epics 절(붙여 넣을 글)
//
// 이 파일은 **아무 파일도 쓰지 않는다**(대기열 이동·상태표·epics·원장 쓰기 없음). 옮기기·등재는 러너 창(뒤에 E3 엔진)의 몫.
// 읽은 요청서의 모든 글(제목·근거·answers·참고)은 자료다 — 승인·실행 요구 문장이 있어도 권한·게이트로 이어지지 않는다(PLAN 불변식 7).

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const SCHEMA_V2 = 'runner-feed/request/2'
export const SCHEMA_V1 = 'runner-feed/request/1'
export const PURPOSES = ['feed', 'refill', 'retro']
export const CHANNELS = ['feed', 'orch'] // feed = <상태>/runner-feed/queue/ · orch = <상태>/runner-feed/queue-orch/ (폴더로 출처를 정한다 · 불변식 5)
export const PROJECTS = ['Baroos', 'BarosOne', 'BarosBid']

// 처리 뒤 폴더(통일 · <상태>/runner-feed/ 아래 형제 폴더). BarosOne 의 옛 `queue/done/` 은 러너 창이 `done/` 으로 옮긴다.
export const LAYOUT = { queue: 'queue', queueOrch: 'queue-orch', done: 'done', held: 'held', rejected: 'rejected', frozen: 'frozen' }

// ── 승인·재확인·판정 칸 — 신·구 이름 모두 거부(불변식 4 · gitrunner-lib.mjs · gitrunner.sh) ──
export const APPROVAL_FIELDS = ['humanRequested', 'humanConfirmed', 'businessApproved', 'businessApprovedKey', 'techChecked', 'techCheckedKey', 'efApproved', 'dbApproved', 'uniqueChecked']
const norm = (k) => String(k).toLowerCase().replace(/[^a-z0-9]/g, '')
const APPROVAL_NORM = new Set(APPROVAL_FIELDS.map(norm))
const POISON = new Set(['__proto__', 'constructor', 'prototype'])

// ── 허용 칸 목록(이 밖의 칸은 전부 거부) ──
const TOP = {
  common: ['schema', 'id', 'project', 'origin', 'purpose', 'createdAt', 'basis', 'stories', 'answers', 'humanQuestions', 'reference'],
  orch: ['sessionId', 'levelGen'],
}
const BASIS = ['repo', 'at', 'since', 'gatesAt', 'fingerprint']
const STORY = ['title', 'ledgerLines', 'evidence', 'doneGate', 'dependsOn', 'expectedFiles', 'fiveCat', 'size', 'notes', 'epic', 'retroRef', 'answerRef']
const RETRO_REF = ['doc', 'actionNo', 'owner', 'fingerprint']
const ANSWER = ['id', 'topic', 'answer', 'result', 'at', 'by', 'ref', 'note']
const ANSWER_REF = ['ledgerLine', 'story', 'fingerprint', 'key']
const QUESTION = ['title', 'category', 'fingerprint', 'story', 'ledgerLine', 'recommend']
// 참고 칸 — 자동 흡수 대상 아님(사람·러너 창이 읽는 자료). 칸 이름만 정해 두고 안의 모양은 승인 칸·크기만 본다.
const REFERENCE = ['candidates', 'retroActions', 'retroPending', 'gateCheck', 'notForRunner', 'carry', 'carryUpdate', 'techNotes', 'techSurveys', 'engineItems', 'answersTo', 'note', 'crossReview', 'converted']
// v1 에만 있는 칸(혼합 판정용)
const V1_ONLY = new Set(['requester', 'holdUntilDone', 'humanAnswers', 'applyBy', 'form', 'note', 'effortNote', 'notForRunner', 'carry', 'retroPending', 'techSurveys', 'engineItems', 'carryUpdate', 'techNotes', 'crossReview', 'candidates', 'retroActions'])
const V2_ONLY = new Set(['origin', 'purpose', 'doneGate', 'dependsOn', 'answers', 'reference', 'retroRef', 'answerRef', 'sessionId', 'levelGen'])

const SHA40 = /^[0-9a-f]{40}$/
const SHORT_HEX = /^[0-9a-f]{7,39}$/
const SHORT_KEY = /^\d+-\d+$/ // 짧은 스토리 키(에픽-번호)
const ID_RE = /^[A-Za-z0-9._-]{1,80}$/
const MAX_BYTES = 512 * 1024
const MAX_STR = 4000

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const isStr = (v, max = MAX_STR) => typeof v === 'string' && v.trim().length > 0 && v.length <= max
const isIso = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v))

export const fingerprint = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 16)

/** 어느 깊이든 승인 칸 이름·위험 이름이 있으면 그 경로들. */
export function forbiddenKeys(v, path = '$', out = []) {
  if (Array.isArray(v)) v.forEach((x, i) => forbiddenKeys(x, `${path}[${i}]`, out))
  else if (isObj(v)) for (const k of Object.keys(v)) {
    if (APPROVAL_NORM.has(norm(k))) out.push(`${path}.${k}`)
    else if (POISON.has(k)) out.push(`${path}.${k}`)
    forbiddenKeys(v[k], `${path}.${k}`, out)
  }
  return out
}

/** 상태표·epics 에 들어갈 글에 쓰면 안 되는 문구 — 편성기가 「⏸」·「이연 확정」 이 든 epics 절을 통째로 뺀다(plan-queue 규칙 1). */
const BAD_TEXT = [[/⏸/, '「⏸」 기호(일반 ⏸ 문구 금지 — 선행은 dependsOn/doneGate 칸으로)'], [/이연\s*확정/, '「이연 확정」 문구(편성기가 그 절을 영구 제외)'], [/[\r\n]/, '줄바꿈']]
const badText = (s, allowNewline = false) => BAD_TEXT.filter(([re, why]) => !(allowNewline && why === '줄바꿈') && re.test(String(s ?? ''))).map(([, why]) => why)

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
  if (!ID_RE.test(String(req.id ?? ''))) bad.push('id 는 영문·숫자·.-_ 1~80자')
  if (!isStr(req.project, 40)) bad.push('project 필수')
  else if (project && req.project !== project) bad.push(`project 불일치: ${req.project} ≠ ${project}`)
  if (!isIso(req.createdAt)) bad.push('createdAt 은 ISO 시각')
  if (!PURPOSES.includes(req.purpose)) bad.push(`purpose 는 ${PURPOSES.join('/')} 중 하나`)

  // 출처 = 폴더(불변식 5) — 자기 신고(origin)는 폴더와 맞을 때만 받는다
  if (channel === 'orch') {
    if (req.origin !== 'orchestrator') bad.push('총괄 대기열 요청은 origin:"orchestrator" 필수')
    if (!/^[A-Za-z0-9_-]{6,100}$/.test(String(req.sessionId ?? ''))) bad.push('총괄 요청은 sessionId(세션 id) 필수')
    if (!Number.isInteger(req.levelGen) || req.levelGen < 0) bad.push('총괄 요청은 levelGen(읽은 권한 단계 세대 · 0 이상 정수) 필수')
    if (req.purpose === 'retro') bad.push('총괄은 retro 목적 요청을 낼 수 없다(회고 조치는 러너일감 경로만)')
    if (req.answers !== undefined) bad.push('총괄은 answers(사람 답)를 낼 수 없다 — 사람 답은 러너일감 창만')
  } else if (req.origin !== 'runner-feed') bad.push('일반 대기열 요청은 origin:"runner-feed" 만')

  // 기준(basis) — 작업 트리 기준 금지 · 40자리 커밋
  const b = req.basis
  if (!isObj(b)) bad.push('basis 필수(객체)')
  else {
    unknownKeys(b, BASIS, 'basis', bad)
    if (!SHA40.test(String(b.at ?? ''))) bad.push('basis.at 은 40자리 커밋 번호(작업 트리·짧은 번호 금지)')
    if (b.since != null && !SHA40.test(String(b.since))) bad.push('basis.since 는 40자리 커밋 번호 또는 null')
    if (b.repo != null && !isStr(b.repo, 300)) bad.push('basis.repo 는 경로 글자')
    if (b.gatesAt != null && !isIso(b.gatesAt)) bad.push('basis.gatesAt 은 ISO 시각(현재 사람 게이트를 읽은 때)')
    if (b.fingerprint != null && !/^[0-9a-f]{16,64}$/.test(String(b.fingerprint))) bad.push('basis.fingerprint 는 16~64자리 소문자 16진수')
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
      if (!ID_RE.test(String(a.id ?? ''))) bad.push(`${w}: id 필수`)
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
    stories.forEach((s, i) => {
      const w = `stories[${i}]`
      if (!isObj(s)) { bad.push(`${w}: 객체여야 한다`); return }
      unknownKeys(s, STORY, w, bad)
      const v1s = Object.keys(s).filter((k) => V1_ONLY.has(k))
      if (v1s.length) bad.push(`${w}: v1 칸 섞임(혼합): ${v1s.join(', ')}`)
      if (!isStr(s.title, 200)) bad.push(`${w}: title 필수(200자 이하)`)
      if (!isStr(s.evidence)) bad.push(`${w}: evidence(근거) 필수`)
      for (const k of ['title', 'evidence', 'fiveCat', 'notes']) for (const why of badText(s[k], k !== 'title')) bad.push(`${w}.${k}: ${why}`)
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
      // 근거 종류(원장 줄 · 회고 조치 · 사람 답) — 목적과 맞아야 한다(목적 섞임 = 거부)
      const hasLedger = Array.isArray(lines) && lines.length > 0
      if (s.retroRef !== undefined) {
        const r = s.retroRef
        if (!isObj(r)) bad.push(`${w}: retroRef 는 객체`)
        else {
          unknownKeys(r, RETRO_REF, `${w}.retroRef`, bad)
          if (!isStr(r.doc, 300)) bad.push(`${w}.retroRef: doc(회고 문서 경로) 필수`)
          if (!Number.isInteger(r.actionNo) || r.actionNo < 1) bad.push(`${w}.retroRef: actionNo(조치 번호) 필수`)
          if (r.owner !== 'runner') bad.push(`${w}.retroRef: owner 는 runner 만(사람 담당 조치는 humanQuestions 로)`)
          if (!/^[0-9a-f]{16}$/.test(String(r.fingerprint ?? ''))) bad.push(`${w}.retroRef: fingerprint(16자리) 필수`)
        }
      }
      if (s.answerRef !== undefined && !answerIds.has(s.answerRef)) bad.push(`${w}: answerRef 가 answers[].id 에 없다`)
      if (req.purpose === 'retro') {
        if (s.retroRef === undefined) bad.push(`${w}: retro 목적 스토리는 retroRef 필수(목적 섞임)`)
        if (s.answerRef !== undefined) bad.push(`${w}: retro 목적 스토리에 answerRef 금지(목적 섞임)`)
      } else {
        if (s.retroRef !== undefined) bad.push(`${w}: retroRef 는 retro 목적 요청에만(목적 섞임)`)
        if (!hasLedger && s.answerRef === undefined) bad.push(`${w}: 근거 원장 줄(ledgerLines) 또는 answerRef 필수`)
        if (channel === 'orch' && !hasLedger) bad.push(`${w}: 총괄 요청 스토리는 근거 원장 줄 필수`)
      }
    })
  }
  const nStories = Array.isArray(stories) ? stories.length : 0
  const nOther = (Array.isArray(req.answers) ? req.answers.length : 0) + (Array.isArray(req.humanQuestions) ? req.humanQuestions.length : 0)
  if (Array.isArray(stories) && nStories === 0 && nOther === 0) bad.push('빈 요청 — stories·answers·humanQuestions 가 모두 비었다')
  if (channel === 'orch' && Array.isArray(stories) && nStories === 0) bad.push('총괄 요청은 스토리 1건 이상')
  if (req.purpose === 'retro' && nStories === 0) bad.push('retro 목적 요청은 스토리 1건 이상')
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
const isV1Shape = (r) => r?.schema === SCHEMA_V1 || r?.form === SCHEMA_V1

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
    const s = String(sha ?? '').trim()
    if (SHA40.test(s)) return s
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
    const extra = Object.keys(s).filter((k) => !V1_STORY_KNOWN.has(k))
    if (extra.length) { reasons.push(`stories[${i}] 양식 밖 칸 — 사람이 볼 것: ${extra.join(', ')}`); continue }
    const out = { title: cleanText(s.title, notes), ledgerLines: Array.isArray(s.ledgerLines) ? s.ledgerLines : [], evidence: cleanText(s.evidence, notes) }
    const hold = (Array.isArray(s.holdUntilDone) ? s.holdUntilDone : []).map(String)
    if (hold.length) { out.doneGate = hold; notes.add('holdUntilDone → doneGate(v1 뜻 「선행 done 뒤」 그대로 — 실제 done 까지 등재 안 함)') }
    if (Array.isArray(s.expectedFiles)) out.expectedFiles = s.expectedFiles.map((f) => cleanText(f, notes))
    if (s.fiveCat !== undefined) out.fiveCat = s.fiveCat == null ? null : cleanText(s.fiveCat, notes)
    if (s.size) out.size = s.size
    const n = [s.notes, s.note, s.effortNote].filter(Boolean).map((x) => cleanText(x, notes)).join(' · ')
    if (n) out.notes = n.slice(0, 2000)
    if (!out.ledgerLines.length) {
      // 원장 줄 없는 스토리 = 사람 답 근거 — 근거 글에 답의 지문·키가 있으면 그 답에 잇는다
      const hit = answers.find((a) => (a.ref?.fingerprint && s.evidence?.includes(a.ref.fingerprint)) || (a.ref?.key && s.evidence?.includes(a.ref.key)))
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

// ── 받는 쪽 등재 계획(doneGate · dependsOn) ────────────────────────────────────
const shortOf = (key) => String(key ?? '').split('-').slice(0, 2).join('-')
/** 상태표에서 짧은 키 → 상태(엔진 parseSprint 와 같은 줄 모양 · 같은 키가 두 번이면 뒤 줄). */
export function sprintStatuses(sprintText) {
  const m = new Map()
  for (const line of String(sprintText ?? '').split('\n')) {
    const r = /^ {2}(\d+-\d+[^:]*): *(backlog|ready-for-dev|in-progress|review|done)\b/.exec(line)
    if (r) m.set(shortOf(r[1]), r[2])
  }
  return m
}

/**
 * 스토리 1건의 등재 판정(두 모드 공통 — 편성기를 바꾸지 않는다 · PLAN 10절 #8):
 *  - doneGate 선행이 상태표에서 **done** 이 아니면 등재하지 않고 대기(wait) — full 모드가 review 를 선행 충족으로 보는 것과 무관하게.
 *  - dependsOn 은 등재하면서 상태표 주석 `⏸선행(…)` 로 적는다 → 편성기 ① 규칙(guarded = done · full = review/done)이 그대로 판단.
 *  - 상태표에 없는 선행 키 = invalid(영원히 안 풀리는 선행을 만들지 않는다).
 */
export function gateDecision(story, sprintText) {
  const st = sprintStatuses(sprintText)
  const dg = story.doneGate ?? []
  const dp = story.dependsOn ?? []
  const unknown = [...dg, ...dp].filter((k) => !st.has(k))
  if (unknown.length) return { action: 'invalid', unknown, waitOn: [] }
  const waitOn = dg.filter((k) => st.get(k) !== 'done')
  if (waitOn.length) return { action: 'wait', waitOn, unknown: [] }
  return { action: 'register', waitOn: [], unknown: [], dependsOn: dp }
}

const dotted = (k) => k.replace('-', '.')
/** 상태표 줄(고정 표기). dependsOn 이 있으면 편성기 표식 `⏸선행(a·b)` 만 쓴다 — 그 밖의 ⏸ 문구는 쓰지 않는다. */
export const feedTag = (reqId, n) => `러너일감 ${reqId}#${n}` // n = 요청서 안 스토리 순번(1부터) — 다시 처리할 때 이미 등재한 스토리를 가린다
export function renderStatusRow(key, story, reqId, n = 1) {
  const dp = story.dependsOn ?? []
  const tags = [...(dp.length ? [`⏸선행(${dp.map(dotted).join('·')})`] : []), feedTag(reqId, n)]
  return `  ${key}: backlog  # ${tags.join(' · ')}`
}

/** epics 절(고정 표기) — ⏸·「이연 확정」 없음 · 선행은 `선행:` 줄(스토리 문서로 옮겨져도 편성기 ① 과 같은 뜻). */
export function renderEpicSection(key, story, reqId, i = 1) {
  const [e, n] = key.split('-')
  const lines = [`### Story ${e}.${n}: ${story.title}`, '', `- 출처: ${feedTag(reqId, i)}`, `- 근거: ${story.evidence}`]
  if (story.ledgerLines?.length) lines.push(`- 원장 줄: ${story.ledgerLines.map((x) => 'L' + x).join(', ')}`)
  if (story.retroRef) lines.push(`- 회고 조치: ${story.retroRef.doc} #${story.retroRef.actionNo} (지문 ${story.retroRef.fingerprint})`)
  if (story.doneGate?.length) lines.push(`- 완료 확인한 앞 스토리: ${story.doneGate.map(dotted).join(', ')}`)
  if (story.dependsOn?.length) lines.push(`- 선행: ${story.dependsOn.map(dotted).join(', ')}`)
  if (story.expectedFiles?.length) lines.push(`- 예상 File List: ${story.expectedFiles.map((f) => '`' + f + '`').join(', ')}`)
  if (story.fiveCat) lines.push(`- 5범주: ${story.fiveCat}`)
  if (story.notes) lines.push(`- 메모: ${story.notes.replace(/[\r\n]+/g, ' ')}`)
  return lines.join('\n') + '\n'
}

/** 다음 빈 번호로 키 배정(에픽 안 최대 번호 + 1 · 슬러그 = 제목 앞부분). */
export function assignKeys(stories, sprintText, explicit = []) {
  const used = new Map()
  for (const line of String(sprintText ?? '').split('\n')) {
    const r = /^ {2}(\d+)-(\d+)/.exec(line)
    if (r) used.set(Number(r[1]), Math.max(used.get(Number(r[1])) ?? 0, Number(r[2])))
  }
  const slug = (t) => String(t).replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).slice(0, 4).join('-').slice(0, 30) || 'feed'
  return stories.map((s, i) => {
    if (explicit[i]) return explicit[i]
    if (!s.epic) return null
    const next = (used.get(s.epic) ?? 0) + 1
    used.set(s.epic, next)
    return `${s.epic}-${next}-${slug(s.title)}`
  })
}

/** 요청서 1건 → 스토리마다 { action, key, row, section } · 답은 등재하지 않음(manual). */
export function absorbPlan(req, sprintText, { keys = [] } = {}) {
  const ks = assignKeys(req.stories ?? [], sprintText, keys)
  const text = String(sprintText ?? '')
  const stories = (req.stories ?? []).map((s, i) => {
    // 멱등: 같은 요청·같은 순번 꼬리표가 상태표에 이미 있으면 다시 등재하지 않는다(일부만 대기로 남은 요청을 다시 처리할 때)
    const tag = feedTag(req.id, i + 1)
    const done = text.split('\n').find((l) => /^ {2}\d+-\d+/.test(l) && l.includes('#') && l.slice(l.indexOf('#')).split(' · ').some((x) => x.replace(/^#\s*/, '').trim() === tag))
    if (done) return { i, title: s.title, action: 'already', key: /^ {2}([^:]+):/.exec(done)[1] }
    const d = gateDecision(s, sprintText)
    const manual = !(s.ledgerLines?.length) && !!s.answerRef // 사람 답 근거 = 러너 창 손 반영(자동 흡수 대상 아님)
    const recheck = s.retroRef ? 'retro' : 'ledger' // 흡수 직전 재검사 종류(11절 N10)
    if (d.action !== 'register') return { i, title: s.title, ...d, manual, recheck }
    if (!ks[i]) return { i, title: s.title, action: 'need-key', manual, recheck }
    return { i, title: s.title, action: 'register', key: ks[i], manual, recheck, row: renderStatusRow(ks[i], s, req.id, i + 1), section: renderEpicSection(ks[i], s, req.id, i + 1) }
  })
  return { stories, answers: (req.answers ?? []).map((a) => ({ id: a.id, topic: a.topic, action: 'manual' })) }
}

// ── 회고 조치 재검사(원장 줄이 없는 근거 · 11절 N10) ──────────────────────────
export const retroFingerprint = ({ epic, actionNo, action, owner }) => fingerprint(`${epic}|${actionNo}|${String(action ?? '').trim()}|${String(owner ?? '').trim()}`)
/** @param actions 지금 회고 문서에서 읽은 조치 [{epic, actionNo, action, owner}] — 실제 존재 ∧ 담당 runner ∧ 지문 같음 ∧ 처리 이력상 미요청 */
export function recheckRetroRef(ref, actions = [], { requested = new Set() } = {}) {
  const hit = actions.find((a) => a.actionNo === ref.actionNo)
  if (!hit) return { ok: false, why: '회고 문서에 그 조치 행이 없다' }
  if (hit.owner !== 'runner') return { ok: false, why: `담당이 runner 가 아니다(${hit.owner})` }
  if (retroFingerprint(hit) !== ref.fingerprint) return { ok: false, why: '조치 내용이 바뀌었다(지문 다름)' }
  if (requested.has(`${ref.doc}#${ref.actionNo}#${ref.fingerprint}`)) return { ok: false, why: '이미 요청한 조치' }
  return { ok: true }
}

// ── 명령줄 ───────────────────────────────────────────────────────────────────
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, ''))
export function gitResolve(repo, short) {
  try { return execFileSync('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', `${short}^{commit}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return null }
}
const DISP_KO = { accept: '받음(등재 대상)', manual: '받음(답·질문만 — 자동 흡수 아님)', hold: '보류 → held/', reject: '거부 → rejected/' }

function main(argv) {
  const [cmd, ...rest] = argv
  const flag = (n) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : null }
  const files = rest.filter((a, i) => !a.startsWith('--') && !(i > 0 && ['--channel', '--project', '--sprint', '--keys'].includes(rest[i - 1])))
  if (cmd === 'validate') {
    const v = validate(readJson(files[0]), { channel: flag('--channel') ?? 'feed', project: flag('--project') })
    for (const e of v.errors) console.log(e)
    if (v.ok) console.log(v.manual ? '통과 — 답·질문만(자동 흡수 대상 아님)' : '통과')
    return v.ok ? 0 : 1
  }
  if (cmd === 'dispose') {
    console.log('| 파일 | 처분 | 이유 · 변환 메모 |\n|---|---|---|')
    for (const f of files) {
      let r
      try { r = dispose(readJson(f), { channel: flag('--channel') ?? 'feed', resolveCommit: rest.includes('--resolve') ? gitResolve : null, fileTime: statSync(f).mtime.toISOString() }) } catch (e) { r = { disposition: 'reject', reasons: [`읽기 실패: ${e.message}`] } }
      const why = [...(r.reasons ?? []), ...(r.notes ?? []).map((n) => `메모: ${n}`)].join(' · ').replace(/\|/g, '/')
      console.log(`| ${f.split(/[\\/]/).pop()} | ${DISP_KO[r.disposition]}${r.converted ? ' · v1 변환' : ''} | ${why || '-'} |`)
    }
    return 0
  }
  if (cmd === 'plan') {
    const req = readJson(files[0])
    const v = validate(req, { channel: flag('--channel') ?? 'feed' })
    if (!v.ok) { for (const e of v.errors) console.log(e); return 1 }
    const sprint = readFileSync(flag('--sprint'), 'utf8')
    const p = absorbPlan(req, sprint, { keys: (flag('--keys') ?? '').split(',').filter(Boolean) })
    for (const s of p.stories) {
      console.log(`## [${s.i}] ${s.title} — ${s.action}${s.manual ? ' · 사람 답 근거(러너 창 손 반영)' : ''}${s.waitOn?.length ? ` · 대기: ${s.waitOn.join(', ')} done` : ''}${s.unknown?.length ? ` · 상태표에 없는 선행: ${s.unknown.join(', ')}` : ''}`)
      if (s.row) console.log('\n상태표:\n```\n' + s.row + '\n```\nepics:\n```\n' + s.section + '```\n')
    }
    for (const a of p.answers) console.log(`- 답 ${a.id} ${a.topic} — 러너 창이 결정 창구에 「답 받음」으로 기록(자동 흡수 아님)`)
    return 0
  }
  console.error('사용: node request-lib.mjs validate|dispose|plan …')
  return 2
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)))
