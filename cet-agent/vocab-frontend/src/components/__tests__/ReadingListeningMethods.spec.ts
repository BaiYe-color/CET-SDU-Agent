import { describe, expect, it } from 'vitest'
import { coachReview, readingReview } from '@/utils/readingMethod'
import { listeningDiagnosis, listeningPreview, listeningReview, listeningRetry } from '@/utils/listeningMethod'
import type { QuestionEvidence } from '@/api/listeningPractice'

const reading = { category: '阅读', id: 'reading-evidence' } as const
const listening = { category: '听力', id: 'listening-turn' } as const
const answer = {
  q_no: 46, user_answer: 'A', answer: 'B', is_correct: false,
  explanation_zh: '研究只涉及部分班级。', evidence: 'Some students may improve after tutoring.',
}
const question = {
  q_no: 46, stem: 'What does the study suggest?', passage_index: 2,
  options: { A: 'All students must improve.', B: 'Some students may improve.' },
}
const exercise = {
  exercise_type: 'careful_reading' as const, questions: [question],
  content: { passages: [{ label: 'One', text: 'Wrong passage.' }, { label: 'Two', text: answer.evidence }], word_bank: [] },
}

describe('reading method feedback', () => {
  it('contrasts the submitted option with the correct passage and keeps the original explanation', () => {
    const review = readingReview(reading, exercise, answer, { q_no: 47, cause: 'unresolved' })
    expect(review.text).toContain('All students must')
    expect(review.text).toContain(answer.evidence)
    expect(review.text).toContain(answer.explanation_zh)
    expect(review.text).not.toContain('仍未选对')
    expect(review.question).toContain('may')
    expect(review.question).toContain('must')
    const changed = readingReview({ ...reading, id: 'bili-tian-grammar' }, exercise, answer,
      { q_no: 46, cause: 'reported_vocabulary', unknown_words: ['tutoring'] })
    expect(changed.question).not.toBe(review.question)
    expect(changed.text).toContain('你标出的「tutoring」')
    expect(answer.user_answer).toBe('A')
  })

  it('does not turn a foreign quote into source evidence', () => {
    const result = readingReview(reading, exercise, { ...answer, evidence: 'Wrong passage.' })
    expect(result.text).not.toContain('Wrong passage.')
    expect(result.text).toContain('候选句')
    expect(result.text).not.toContain('原文依据')
  })

  it('compares the submitted paragraph with the matched paragraph by label', () => {
    const result = readingReview({ ...reading, id: 'reading-match' }, {
      exercise_type: 'paragraph_matching',
      questions: [{ ...question, options: null, stem: 'Residents approved a tunnel.' }],
      content: { word_bank: [], passages: [
        { label: '[B]', text: 'Residents approved a tunnel.' },
        { label: '[A]', text: 'Residents discussed a railway.' },
      ] },
    }, { ...answer, explanation_zh: '', evidence: '' })
    expect(result.text).toContain('[A]')
    expect(result.text).toContain('[B]')
    expect(result.text).toContain('Residents')
    expect(result.text).toContain('tunnel')
  })

  it('fills only this gap with the two submitted word bank entries', () => {
    const result = readingReview({ ...reading, id: 'bili-liu-bank' }, {
      exercise_type: 'banked_cloze', questions: [{ ...question, q_no: 26, options: null }],
      content: { word_bank: ['growth', 'grow'], passages: [{ label: '', text: 'They can [26] food locally.' }] },
    }, { ...answer, q_no: 26, explanation_zh: '', evidence: '' })
    expect(result.text).toContain('can growth food')
    expect(result.text).toContain('can grow food')
    expect(result.text).toContain('情态动词')
  })

  it('keeps both result conditions when a matching question repeats a topic phrase', () => {
    const result = coachReview({ ...reading, id: 'bili-helen-pair' }, {
      question: 'The yellow light made driving safer and accidents reduced.', key: 'K', options: { K: '' },
      focus: ['yellow light', 'safer', 'accidents reduced'], trap: '双条件',
      target: 'accidents reduced', words: ['decreasing accidents'], right: 0, context: null,
      proof: 'K.3', explain: '两项结果都需要证据。',
    }, { 'K.3': 'The yellow light improved safety, decreasing accidents.' },
    { answer: 'K', pair: 0, evidence: ['K.3'] })
    expect(result.question).toContain('safer')
    expect(result.question).toContain('decreasing accidents')
    expect(result.question).not.toContain('「yellow」和「light」')
  })

  it('recovers the missing antecedent and the learner’s actual paraphrase', () => {
    const result = coachReview(reading, {
      question: 'Which design inspired the light?', key: 'B', options: { A: '', B: '' },
      target: 'inspired', words: ['looked like', 'was adapted from'], right: 1, context: 'B.1',
      proof: 'B.2', explain: '核对来源方向。',
    }, { 'B.1': 'The first light appeared.', 'B.2': 'It was adapted from railway signals.' },
    { answer: 'A', pair: 0, evidence: ['B.2'] })
    expect(result.text).toContain('The first light appeared.')
    expect(result.text).toContain('looked like')
    expect(result.text).toContain('was adapted from')
  })
})

const item = {
  id: 8, q_no: 8, stem: 'Which day was confirmed?',
  options: { A: 'On Monday.', B: 'On Friday.', C: 'On Saturday.', D: 'On Sunday.' }, answer: null,
}
const row = { q_no: 8, answer: 'B' as const, user_answer: 'A' as const, is_correct: false }
const transcript = 'The concert was on Monday, but it is now on Friday.'
const located: QuestionEvidence = {
  q_no: 8, origin: 'generated', reason: '活动改期。',
  spans: [{ sentence_id: 1, text: transcript, start: 0, end: transcript.length, audio: { kind: 'speech' } }],
}

describe('listening method feedback', () => {
  it('uses only visible options during prediction and keeps hidden text out of feedback', () => {
    const method = { ...listening, id: 'bili-roy-predict' }
    const preview = listeningPreview(method, [item])
    expect(preview).toContain('时间')
    expect(preview).not.toContain('Friday')
    expect(preview).not.toContain(item.stem)
    const result = listeningReview(listening, item, row, '', located)!
    expect(result.text).toContain('Monday')
    expect(result.text).toContain('Friday')
    expect(result.text).not.toContain('concert')
    expect(result.text).not.toContain('「but」')
    expect(listeningReview(method, item, { ...row, answer: null })).toBeUndefined()
    expect(listeningReview(method, item, { ...row, q_no: 10 })).toBeUndefined()
  })

  it('uses the located turn and updates the check when switching skills', () => {
    const result = listeningReview(listening, item, row, transcript, located)!
    expect(result.text).toContain('「but」')
    expect(result.question).toContain('「Monday」')
    expect(result.question).toContain('「Friday」')
    const update = listeningReview({ ...listening, id: 'bili-roy-predict' }, item, row, transcript, located)!
    expect(update.question).toContain('时间')
    expect(update.question).not.toBe(result.question)
    const stale = listeningReview(listening, item, row, 'Separate recording.', located)!
    expect(stale.text).not.toContain('「but」')
  })

  it('distinguishes reported vocabulary from a skipped diagnosis and keeps retry evidence separate', () => {
    const state = { cause: 'vocabulary', unknown_words: ['concert'], question: item }
    expect(listeningDiagnosis(state)).toContain('concert')
    expect(listeningDiagnosis({ ...state, cause: 'skipped' })).toBe('')
    const retry = listeningRetry(listening, { ...row, transcript, evidence: transcript, explanation: '改期',
      play_count: 1, script_viewed: false })
    expect(retry).toContain('「but」')
    expect(retry).toContain('你选了 A')
  })
})
