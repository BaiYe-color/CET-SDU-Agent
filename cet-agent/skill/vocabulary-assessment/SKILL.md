---
name: vocabulary-assessment
description: Estimate recognition within the current CET word list using auditable stratified sampling and owner-private evidence.
---

# Current-list vocabulary check

Sample 18 distinct targets from the current CET catalogue, grouped by spelling length
terciles and the learner's initial verification status. Sample each non-empty group at
least once. Length balances form diversity. It is not a calibrated difficulty measure.
Freeze this partition across up to three batches within a day. Draw later batches from
unused targets, recomputing population weights from all unique targets in the series.
Reject continuations with a different owner, book, memory revision, catalogue, or method.

Use four dictionary choices and an explicit unknown option. Keep future questions and
answer keys private. Randomly recheck up to six newly recognized words in the reverse
direction with new distractors. Each word contributes one observation. A repeated request
returns the original response. An unknown skips the guessing model and reduces the
attempted share. A failed reverse check counts against the original success.

Estimate the recognition share among attempts by weighted likelihood. Give each target
its stratum population divided by the cumulative stratum sample size. Normalize those
weights to the Kish effective sample size. For conditional recognition probability p, the
likelihood terms are .25 + .75p for a single pass, .0625 + .9375p for a double pass,
and a constant times 1 - p for failure in either direction. Multiply the fitted proportion
by the attempted share and eligible catalogue size. Independent guessing and stable
recognition are simplifying assumptions. Practice effects, question ambiguity and partial
knowledge can violate them. Use products of two approximate 97.5% profile likelihood
ranges as a model reference range. Never describe this as guaranteed sampling coverage.

If the lower bound includes zero or at least three reverse checks perform at or below
chance, report only counts and offer another batch. Do not assign zero vocabulary.
Skipping a word requires successful checks in both directions. A failed or skipped audit
revokes that word alone. A high estimate never promotes an unverified word.

Owner-private memory keeps estimate and verified words separately with source IDs. Respect
enabled and skip_verified settings, and clear generations: a test begun before clear/disable
cannot repopulate memory afterward. Disabling memory deletes verified records and hides old
estimates; re-enabling starts fresh. Disabling only skipping preserves evidence and restores
the filtered words. Clear permanently removes the memory projection. Never
write assessment results to the shared legacy Review table or expose them to another owner.

New sessions are limited to six per owner per hour and one active session per owner/book.
Idempotent retries do not consume quota. Active sessions expire after twenty-four hours;
results and verification observations expire after thirty days. Retain at most twenty
sessions per owner, with global caps of two thousand sessions and one thousand stored owners.
Anonymous reads do not create preference records. Capacity errors reject new writes without
revealing another owner's state. API responses containing private data disable caching.

All chat modes receive the current owner's enabled summary in runtime context. For vocabulary
selection, use only the explicit verified skip set, never expand it to the estimated count.
Explain estimates as current CET catalogue word entries, with their interval and actual
sample size. This is not the official syllabus count, word-family size or a VST/LexTALE score.

Research context (format inspiration, not calibration or reused questions):
- Nation/Beglar, Vocabulary Size Test specifications:
  https://www.wgtn.ac.nz/lals/resources/paul-nations-resources/vocabulary-tests/the-vocabulary-size-test/Vocabulary-Size-Test-information-and-specifications.pdf
- LexTALE overview: https://lextale.com/whatislextale.html

The code computes estimates, intervals and memory facts. A language model may explain those
facts and suggest practice; it cannot supply scores, fill missing observations or change filters.
