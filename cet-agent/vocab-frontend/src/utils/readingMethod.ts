import { contrast, excerpt, overlap, reviewSource, type QuestionReview, type ReviewMethod } from './readingListeningReview'

type ReadingMaterial = {
  exercise_type: 'careful_reading' | 'paragraph_matching' | 'banked_cloze'
  questions: { q_no: number; stem: string; passage_index: number; options: Record<string, string> | null }[]
  content: { passages: { label: string; text: string }[]; word_bank: string[] }
}

type ReadingAnswer = {
  q_no: number
  answer: string
  user_answer: string
  is_correct: boolean
  evidence: string
  explanation_zh: string
}

export type ReadingObservation = { q_no: number; cause?: string; unknown_words?: string[] }

const limits = /\b(?:may|might|could|must|always|never|only|all|some|many|most|few|every|unless|if|no|not|cannot|likely|possibly|usually)\b|\b\w+n['’]t\b/gi
const numbers = /\b(?:by|to|from|of|over|under|nearly|about)?\s*\d+(?:[.,]\d+)?%?|\b(?:half|twice|fewer|more|less|percent|proportion|number|rate|share)\b/gi
const relation = /\b(?:but|yet|although|though|however|despite|while|whereas|instead|rather than|even if|in fact)\b/gi
const timing = /\b(?:initially|originally|before|after|during|since|nowadays|finally|keep|continue|because|therefore|as a result)\b/gi

function signals(text: string, pattern: RegExp) {
  return [...new Set(text.match(pattern)?.map(word => word.trim()) || [])].slice(0, 3).join('、')
}

function readingCheck(id: string, stem: string, line: string, correct: string, chosen: string) {
  const target = excerpt(stem, 90)
  const scope = signals(line, limits)
  const picked = signals(chosen, limits)
  const quantity = signals(line, numbers)
  const turn = signals(line, relation)
  const order = signals(stem + ' ' + line, timing)
  switch (id) {
    case 'bili-liang-rephrase':
      return quantity ? `「${quantity}」分别量的是什么？对照选项核实比较对象、基数和变化方向。`
        : `把「${excerpt(correct || stem, 75)}」的主客体互换，原文还支持这个方向吗？`
    case 'bili-tian-grammar': {
      const link = signals(line, /\b(?:that|which|what|whose|who|where|if|because|although|when|while)\b/gi)
      return link ? `从「${link}」划出从句。暂时遮住它，余下的谓语还有主语吗？`
        : `给「${excerpt(line || stem, 70)}」里的动作各找一个主语，哪个动作直接回答题干？`
    }
    case 'bili-liang-locate':
      return turn ? `以「${turn}」为界，哪一侧是作者在本题要说明的判断？`
        : `把「${excerpt(correct || stem, 75)}」拆成对象和判断，原句支持两者吗？`
    case 'bili-sander-evidence':
      return order ? `题干和回读句里的「${order}」分别限定哪个动作？分清动机、决定和后果。`
        : `「${target}」问的是哪个动作或结论？找出原文对它的另一种说法。`
    case 'bili-laowai-evidence': {
      const pronoun = signals(line, /\b(?:it|its|they|their|them|these|those|this|such)\b/gi)
      return pronoun ? `把「${pronoun}」换成前文的具体对象，和选项指的是同一群人或事物吗？`
        : quantity ? `「${quantity}」的单位和所属群体是什么？` : `删去哪几个词，就无法从原文推出「${excerpt(correct || stem, 70)}」？`
    }
    case 'bili-laowai-match':
      return /\b(?:basis|inspired|adapted from|based on|borrowed|derived from)\b/i.test(stem + ' ' + line)
        ? '原型和新事物分别是什么？把被动句改成主动句，核实借鉴方向。'
        : `「${target}」中哪个动作能排除只提到同一主题的段落？`
    case 'reading-match':
    case 'bili-helen-pair': {
      const same = overlap(stem, line)
      if (same.length > 1) return `从「${same[0]}」读到「${same.at(-1)}」，能核实题干里完整的动作和结果吗？`
      if (same.length) return `「${same[0]}」只能定位。找到另一处动作或结果的改写了吗？`
      return `「${target}」里的对象和动作，在原文中分别换成了什么说法？`
    }
  }
  if (scope && picked && scope.toLowerCase() !== picked.toLowerCase()) {
    return `原句有「${scope}」，你选的表述有「${picked}」。两处限定的范围和语气相同吗？`
  }
  if (scope) return `原句中的「${scope}」限定了哪一部分？把它删去，结论会变强还是变弱？`
  if (picked) return `你选的表述含「${picked}」，原文哪处能支持这个限定？`
  if (turn) return `「${turn}」前后的判断有何变化？哪一个回答了题干？`
  return `原文中哪一处直接支持「${excerpt(correct || stem, 75)}」？`
}

function clozeReview(id: string, passage: string, row: ReadingAnswer, bank: string[]) {
  const word = (key: string) => bank[key.toUpperCase().charCodeAt(0) - 65] || ''
  const answer = word(row.answer)
  const selected = word(row.user_answer)
  const marker = `[${row.q_no}]`
  const index = passage.indexOf(marker)
  if (!answer || index < 0) return `第 ${row.q_no} 空要求什么词性？用空前、空后的搭配检验「${answer || row.answer}」。`
  const left = passage.slice(0, index).trim().split(/\s+/).slice(-4).join(' ')
  const right = passage.slice(index + marker.length).trim().split(/\s+/).slice(0, 4).join(' ')
  const phrase = (term: string) => [left, term, right].filter(Boolean).join(' ')
  const clue = signals(phrase(answer), limits)
  let check = '句中已有完整的谓语吗？再看空后接的词，核对搭配。'
  if (id === 'bili-tian-grammar') check = `给「${phrase(answer)}」找主语和谓语，「${answer}」本身能作谓语吗？`
  else if (id === 'reading-evidence' && clue) check = `「${clue}」限定了什么？把「${answer}」放回去，句子的范围变了吗？`
  else if (/\b(?:can|could|must|may|might|should|will|would)$/i.test(left)) check = '空前是情态动词，后面的动词原形在哪里？'
  else if (/\b(?:has|have|had)$/i.test(left)) check = '这里的 have 是实义动词还是完成时助动词？哪种词形能接上后文？'
  else if (id === 'bili-liu-bank' && right) check = `空后紧跟「${right.split(/\s+/)[0]}」，「${answer}」和它是什么搭配？句中还缺谓语吗？`
  const before = !row.is_correct && selected ? `你填的是「${phrase(selected)}」。` : ''
  return `${before}回填答案得「${phrase(answer)}」。${check}`
}

function observationNote(probe: ReadingObservation | undefined, row: ReadingAnswer) {
  if (!probe || probe.q_no !== row.q_no || row.is_correct) return ''
  switch (probe.cause) {
    case 'reported_vocabulary':
      return probe.unknown_words?.length ? `把你标出的「${probe.unknown_words.slice(0, 3).join('、')}」放回原句，核对它们和前后词的搭配。` : ''
    case 'evidence_helped': return '给出依据后你答对了。遮住依据，从题干的动作重新定位一次。'
    case 'retry_helped': return '你已找到依据，重答时改对了。说出让你改选的那处表达。'
    case 'unresolved': return '看到依据后仍未选对。分别复述原句和所选项，说出两者相差的一个条件。'
    default: return ''
  }
}

export function readingReview(method: ReviewMethod, exercise: ReadingMaterial, row: ReadingAnswer, probe?: ReadingObservation): QuestionReview {
  const q = exercise.questions.find(item => item.q_no === row.q_no)
  const fallback = { text: row.explanation_zh, question: '题干里的哪个限定词能排除干扰项？' }
  if (!q || !row.answer) return fallback
  const { passages, word_bank } = exercise.content
  const note = observationNote(probe, row)
  const original = row.explanation_zh || ''
  if (exercise.exercise_type === 'banked_cloze') {
    const check = clozeReview(method.id, passages[0]?.text || '', row, word_bank)
    return { text: [check, note, original].filter(Boolean).join(' '), question: `第 ${row.q_no} 空左右的词对所填词形有什么要求？` }
  }
  const matching = exercise.exercise_type === 'paragraph_matching'
  const label = (key: string) => key.replace(/[[\]]/g, '').trim().toUpperCase()
  const paragraph = (key: string) => passages.find(item => label(item.label) === label(key))?.text || ''
  const passage = matching ? paragraph(row.answer) : passages[q.passage_index - 1]?.text || ''
  const answer = q.options?.[row.answer.toUpperCase()] || ''
  const selected = row.is_correct ? '' : q.options?.[row.user_answer.toUpperCase()] || ''
  const { line, verified } = reviewSource(passage, row.evidence || '', q.stem, answer)
  const cue = readingCheck(method.id, q.stem, line, answer, selected)
  const location = matching ? `[${label(row.answer)}] ` : ''
  const quote = line ? `${location}${verified ? '原文依据' : '回读候选句'}「${excerpt(line)}」` : ''
  let compare = contrast(selected, answer)
  if (matching && !row.is_correct) {
    const wrong = paragraph(row.user_answer)
    const repeated = overlap(q.stem, wrong)
    const shared = repeated.slice(0, 2)
    const distinct = overlap(q.stem, passage).filter(word => !repeated.includes(word)).slice(0, 2)
    const hint = shared.length ? `也出现「${shared.join('、')}」` : '和题干的关系需要复核'
    compare = `你选的 [${label(row.user_answer)}] ${hint}。${distinct.length ? `再查 [${label(row.answer)}] 中的「${distinct.join('、')}」。` : ''}`
  }
  const target = !matching && !compare && answer ? `${row.answer}「${excerpt(answer, 90)}」` : ''
  return { text: [compare || target, quote, cue, note, original].filter(Boolean).join(' '), question: cue }
}

type CoachItem = {
  question: string; key: string; options: Record<string, string>; target: string; words: string[]; right: number
  proof: string; context: string | null; explain: string; focus?: string[]; trap?: string
}

export function coachReview(method: ReviewMethod, q: CoachItem, lines: Record<string, string>,
                            state: { answer: string; pair: number; evidence: string[] }): QuestionReview {
  const missing = [q.context, q.proof].filter((id): id is string => !!id && !state.evidence.includes(id))
  const line = lines[q.proof]
  const correct = q.options[q.key] || ''
  const selected = state.answer === q.key ? '' : q.options[state.answer] || ''
  let check = readingCheck(method.id, q.question, line, correct, selected)
  if (q.focus && q.focus.length >= 2 && ['reading-match', 'bili-helen-pair', 'bili-laowai-match'].includes(method.id)) {
    const last = q.focus.at(-1)
    if (q.trap === '双条件' && q.target === last) {
      check = `「${q.words[q.right]}」对应「${last}」。另一个结果「${q.focus.at(-2)}」由哪一处原文支持？`
    } else if (q.trap === '顺序') {
      check = `对照「${last}」和「${q.words[q.right]}」，「${q.focus[0]}」出现时，哪个动作必须在先？`
    } else if (method.id !== 'bili-laowai-match') {
      check = `「${q.focus[0]}」和「${last}」之间是什么关系？用原句里的「${q.words[q.right]}」复述一次。`
    }
  }
  const pair = q.words[state.pair]
  const correction = pair && state.pair !== q.right
    ? `你配的是「${pair}」，原句把「${q.target}」写成「${q.words[q.right]}」。` : ''
  const quote = missing.length ? missing[0] : q.proof
  const focus = quote === q.context ? `把这句的对象代回下一句。${check}` : check
  const extra = state.evidence.find(id => id !== q.context && id !== q.proof)
  const evidence = extra && !missing.length
    ? `你还选了 ${extra}。去掉这句后，${q.proof} 的「${q.words[q.right]}」还能支持判断吗？`
    : `${missing.length && state.evidence.length ? '漏选了' : '回读'} ${quote}「${excerpt(lines[quote], 155, q.words[q.right])}」`
  return { text: [correction || contrast(selected, correct), evidence, focus, q.explain].filter(Boolean).join(' '), question: check }
}
