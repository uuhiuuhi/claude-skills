You are an independent reviewer (different vendor from the author, Claude Fable). Review the draft skill in this folder: SKILL.md (the procedure) and DIAGNOSIS.md (evidence-based diagnosis of past runs). Evidence folders the author used (read-only, read as needed): C:/Projects/jng-os/_bmad-output/planning-artifacts/briefs/ (attendance-admin-easy-2026-11-29, inquiry-talk-2026-11-17, reports-menu-2026-11-25, inspection-residency-simplify-2026-11-29, helpdesk-upgrade-2026-11-19). Global rules: C:/Users/user/.claude/CLAUDE.md. BMad skills: C:/Users/user/.claude/skills/bmad-*/ and C:/Projects/jng-os/.claude/skills/.

Goal of the skill: a reusable "important work" procedure (research → verify → party → plan+cross-vendor review → mockups cross-scored → decisions/handoff → implementation via BMad workflow) for a non-developer CEO's projects. User requirement: implementation after the pipeline MUST follow BMad workflow.

Report ONLY findings that affect correctness, feasibility, or the stated goals (no style nits). For each: severity (high/medium/low), location (file + section), problem, concrete fix. Then answer the author's open questions briefly:
1) Does step 0 (proceed on assumptions instead of waiting for staff answers) actually reduce rework?
2) Does splitting research (sol=external precedents, opus=our code) lose the cross-check that the step-2 verification must replace?
3) Fable as judge instead of reviewer — blind spots with astra as single reviewer?
4) Caps: plan review 2 rounds, mockup scoring 1 round, "high ≥3 ⇒ upsize" — right?
5) Is bmad-check-implementation-readiness too heavy for a single feature area? Need a scoping rule?
6) Conflict with project rules (BaroOS staff requests skip correct-course) — is "project rule wins" enough?
7) Do static-HTML screenshots at 375/1366/1920 catch mobile issues (sticky input, keyboard), or add real-device check?
8) Were gstack skills (plan-ceo-review, design-shotgun) rightly excluded?
9) How to define the "follow-up fix stories" metric to separate method failures from new requirements?
Write your answer in Korean. Keep it under 120 lines.
