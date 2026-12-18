import type { AnalysisEntry, QuestionDto } from '@/api/listening'
import type { Attempt, CoachState, CoachTaskResult, QuestionEvidence } from '@/api/listeningPractice'
import { contrast, excerpt, overlap, reviewSource, type QuestionReview, type ReviewMethod } from './readingListeningReview'

const turningPoint = /\b(?:but|however|instead|actually|used to|originally|finally|rather than|in fact|decided|agreed|yet|though|no longer)\b/i
const detail = /\b(?:not|never|only|before|after|until|except|from|to|by|less|more|\w+n['’]t)\b|\b\d+(?:[.:]\d+)?%?/i
const prediction = [
  { label: '时间', pattern: /\b(?:\d{1,2}:\d\d|today|tomorrow|yesterday|morning|afternoon|evening|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|hours?|minutes?|days?|weeks?)\b/i },
  { label: '数量和单位', pattern: /\d|\b(?:more|less|fewer|half|twice|percent|dollars?)\b/i },
  { label: '地点', pattern: /^(?:at|in|near|outside|inside|on)\s/i },
  { label: '原因', pattern: /^because\b|\bdue to\b/i },
]

function listenFor(options: string[]) {
  return prediction.find(item => options.filter(option => item.pattern.test(option.trim())).length >= 2)?.label
}

export function listeningPreview(method: ReviewMethod, questions: QuestionDto[]) {
  if (method.id !== 'bili-roy-predict') return ''
  for (const q of questions) {
    const focus = listenFor(Object.values(q.options))
    if (focus) return `第 ${q.q_no} 题有多个选项涉及${focus}，它们各对应哪个动作？`
  }
  return ''
}

function turnContrast(line: string, selected: string, answer: string) {
  const turn = /\b(?:but|however|instead|actually|finally|rather than|in fact|yet)\b/i.exec(line)
  if (!turn || !selected) return ''
  const before = line.slice(0, turn.index)
  const after = line.slice(turn.index + turn[0].length)
  const earlier = overlap(before, selected).find(word => !overlap(before, answer).includes(word))
  const later = overlap(after, answer).find(word => !overlap(after, selected).includes(word))
  if (!earlier || !later) return ''
  return `所选项的「${earlier}」出现在「${turn[0]}」之前，正确项的「${later}」在它之后。题干要核对的是哪一次表态？`
}

function listeningCheck(id: string, line: string, answer: string, selected: string, stem: string, candidate = false) {
  const turn = line.match(turningPoint)?.[0]
  const anchor = turn || line.match(detail)?.[0] || overlap(line, answer)[0] || overlap(line, selected)[0]
  const target = excerpt(answer, 70)
  const phrase = `${candidate ? '候选复听片段' : ''}「${line ? excerpt(line, 66, anchor) : target}」`
  switch (id) {
    case 'listening-turn':
      if (turn) return `以「${turn}」为界，前后分别是谁的说法？「${target}」对应的是提议、回应还是最后的决定？`
      return `「${target}」是谁提出或确认的？复听时把说话人和回应配在一起。`
    case 'bili-roy-predict': {
      const focus = listenFor([answer, selected])
      return focus ? `两项都涉及${focus}。把「${target}」配回录音中的具体动作，发生在计划中还是实际执行时？`
        : `「${target}」对应哪个动作？检查相似选项指的是同一人、同一阶段吗？`
    }
    case 'bili-kaoya-context':
      return `连读${phrase}里的动作和对象，哪种词义与后文的回应或结果相符？`
    case 'bili-kaoya-synonyms':
      return line ? `把${phrase}和「${target}」并排读。哪些词换了说法，人物、动作和程度保留下来了吗？`
        : `用另一种说法复述「${target}」，复听时找相同动作和对象。`
    case 'bili-ruisi-shadow':
      return `把${phrase}听写成一行，再看笔记能否还原人物、动作和${anchor ? `「${anchor}」所在的意群` : '结果'}。`
    case 'bili-yixiao-repeat':
      return anchor ? `把「${anchor}」和前后词连起来复听。省去它，句意会怎样变？`
        : `遮住${phrase}复听一次，哪处声音和你写下的词不一致？`
  }
  if (turn) return `「${turn}」前后，哪一处能支持「${target}」？`
  if (stem) return `「${excerpt(stem, 85)}」问的是哪件事？哪句录音支持「${target}」？`
  return `哪句录音能支持「${target}」里的动作或条件？`
}

export function listeningReview(method: ReviewMethod, q: QuestionDto, row: Attempt['questions'][number],
                                transcript = '', located?: QuestionEvidence, entry?: AnalysisEntry): QuestionReview | undefined {
  if (q.q_no !== row.q_no || !row.answer || !q.options[row.answer] || row.is_correct == null) return
  const answer = q.options[row.answer]
  const selected = row.is_correct ? '' : q.options[row.user_answer]
  const contrastText = contrast(selected, answer)
  const stem = transcript ? q.stem : ''
  const spans = transcript && located?.q_no === q.q_no ? located.spans.filter(span =>
    span.start >= 0 && span.end > span.start && transcript.slice(span.start, span.end) === span.text) : []
  const analysis = entry?.q_no === q.q_no ? entry : undefined
  const source = spans.length ? { line: spans.map(span => span.text).join(' … '), verified: true }
    : reviewSource(transcript, analysis?.evidence || '', stem, answer)
  const turn = method.id === 'listening-turn' ? turnContrast(source.line, selected, answer) : ''
  const question = turn || listeningCheck(method.id, source.line, answer, selected, stem, !source.verified && !!source.line)
  const repeatsPhrase = ['bili-kaoya-synonyms', 'bili-kaoya-context', 'bili-ruisi-shadow'].includes(method.id)
  const quote = source.line && !spans.length && !repeatsPhrase
    ? `${source.verified ? '原文依据' : '候选复听句'}「${excerpt(source.line, 135, source.line.match(turningPoint)?.[0])}」` : ''
  const reason = selected && transcript ? analysis?.distractors?.[row.user_answer] : ''
  return { question, text: [turn ? '' : contrastText, quote, reason, question].filter(Boolean).join(' ') }
}

export function listeningDiagnosis(state: Pick<CoachState, 'question' | 'cause' | 'unknown_words'>) {
  const index = `第 ${state.question.q_no} 题`
  switch (state.cause) {
    case 'vocabulary': return state.unknown_words.length ? `回听${index}中「${state.unknown_words.slice(0, 3).join('、')}」前后的搭配，再用自己的话复述。` : ''
    case 'audio_text_gap': return `遮住文字复听${index}，如果有看懂却没听清的词，把它和前后词连起来读。`
    case 'replay_helped': return `对照${index}两次选择，第二遍有哪些信息让你改选？`
    case 'comprehension': return `把${index}的原句和所选项各改写成一句话，哪一处动作、时间或对象对不上？`
    default: return ''
  }
}

export function listeningRetry(method: ReviewMethod, result: CoachTaskResult) {
  const line = result.evidence && result.transcript?.includes(result.evidence) ? result.evidence : ''
  if (!line) return ''
  const check = listeningCheck(method.id, line, `选项 ${result.answer}`, '', '')
  return result.is_correct ? check : `你选了 ${result.user_answer}。${check}`
}
