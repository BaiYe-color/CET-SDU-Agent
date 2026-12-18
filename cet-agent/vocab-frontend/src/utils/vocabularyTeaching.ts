import { methodFor } from '@/composables/teaching'
import { focusText, lessonLine, type Phase } from './verbalTeaching'

type Exercise = 'meaning' | 'spelling'
type Prompt = {
  text: string
  exercise: Exercise
  index?: number
  peer?: string
  blank?: number
  prefix?: string
}
type Review = {
  word: string
  meaning: string
  example?: string
  exercise?: Exercise
  index?: number
  peer?: string
  attempt?: string
  assisted?: boolean
  missed?: number
}

function approach(phase: Phase) {
  const method = methodFor('词汇')
  if (!method) return
  if (method.category === '综合') return 'general'
  if (method.category !== '词汇') return
  if (method.id === 'bili-bage-affixes') return 'form'
  if (method.id === 'bili-liu-words') return 'group'
  if (method.id === 'vocab-recall') return 'recall'
  const focus = focusText(method, phase)
  if (/词根|词缀|前缀|后缀|构词|词性|词形/.test(focus)) return 'form'
  if (/拼写|字母|分组|打乱|拼读|默写/.test(focus)) return 'group'
  return 'recall'
}

const parts = {
  n: '名词', v: '动词', vt: '及物动词', vi: '不及物动词', adj: '形容词', a: '形容词',
  adv: '副词', ad: '副词', prep: '介词', conj: '连词', pron: '代词',
}

function meaningOf(text: string) {
  const tag = text.match(/\b(vt|vi|v|n|adj|adv|ad|a|prep|conj|pron)\./i)?.[1]?.toLowerCase()
  const part = tag ? parts[tag as keyof typeof parts] : ''
  const gloss = text.match(/[\u3400-\u9fff]{1,16}/)?.[0]
  return { part, gloss }
}

function edge(word: string, gloss = '') {
  const suffix = word.match(/[a-z]{2}(ization|ation|ition|sion|tion|ment|ness|ance|ence|able|ible|ful|less|ous|ive|ity|ize|ise|ly|ing|ed)$/i)?.[1]
  if (/^mis[a-z]{3}/i.test(word) && /误|错/.test(gloss)) return '词首 mis-'
  if (/^re[a-z]{3}/i.test(word) && /重新|再次|再度/.test(gloss)) return '词首 re-'
  if (/^un[a-z]{3}/i.test(word) && /^(不|未|无)/.test(gloss)) return '词首 un-'
  return suffix ? `词尾 -${suffix}` : ''
}

function group(index?: number) {
  return index == null ? '单独' : `第 ${Math.floor(index / 5) + 1} 组第 ${index % 5 + 1} 词`
}

export function vocabularyPrompt({ text, exercise, blank, prefix, index, peer }: Prompt) {
  const method = approach('before')
  if (!method || (!text && blank == null)) return ''
  const meaning = exercise === 'meaning'
  const { gloss, part } = meaningOf(text)
  const clue = meaning ? text : gloss
  const target = clue ? `“${clue}”` : '题面词义'
  const position = blank != null ? `第 ${blank + 1} 格` : prefix ? `${prefix} 后的部分` : '完整拼写'
  if (method === 'form') {
    if (meaning) {
      const feature = edge(text)
      const point = feature ? `留意 ${text} 的${feature}。` : `把 ${text} 放进短语判断词性。`
      return lessonLine('before', point, '用整词的用法验证。', `${target}在短语里能作什么成分？`)
    }
    const point = part ? `题面把${target}标为${part}。` : `从${target}判断要用哪种词性。`
    return lessonLine('before', point, '选好词形再核对词尾。', `表达${target}时，哪种词尾合适？`)
  }
  if (method === 'group') {
    if (peer && meaning) return lessonLine('before', `把 ${text} 和 ${peer} 换个顺序。`,
      `单独回忆 ${text} 的意思。`, `不借助 ${peer}，还能认出 ${text} 吗？`)
    const task = meaning ? '认义' : '拼写'
    return lessonLine('before', `${group(index)}，凭${target}${task}。`,
      meaning ? '别借用上一个词的顺序。' : `先默拼整词，再写${position}。`,
      meaning ? `离开词表顺序，还能说出${target}的意思吗？` : `只看${target}，能独立写出${position}吗？`)
  }
  if (method === 'recall') {
    return lessonLine('before', `想一个含${target}的常用搭配。`,
      meaning ? '连同前后的词一起解释。' : '从整组表达里找回要写的词。',
      meaning ? `把${target}放回熟悉的短语，哪个相邻词能帮你定意？` : `表达${target}时，目标词通常和什么词一起出现？`)
  }
  return lessonLine('before', meaning ? `用自己的话解释${target}。` : `凭${target}回忆${position}。`,
    meaning ? '想想它还可能有哪些用法。' : '写完再按发音核对。',
    meaning ? `${target}最容易和哪个词混淆？` : `从${target}想到的词，哪部分最容易写错？`)
}

function phraseFor(example: string, word: string) {
  const base = word.toLowerCase()
  const forms = new Set([base, base + 's', base + 'es', base + 'ed', base + 'ing'])
  if (base.endsWith('e')) {
    forms.add(base + 'd')
    forms.add(base.slice(0, -1) + 'ing')
  } else if (/[^aeiou]y$/.test(base)) {
    forms.add(base.slice(0, -1) + 'ies')
    forms.add(base.slice(0, -1) + 'ied')
  }
  for (const clause of example.split(/[^a-zA-Z'’ \t-]+/)) {
    const words = clause.trim().split(/\s+/)
    const i = words.findIndex(token => forms.has(token.toLowerCase()))
    if (i < 0 || words.length < 2) continue
    const start = i === words.length - 1 ? Math.max(0, i - 2) : Math.max(0, i - 1)
    return words.slice(start, i + 4).join(' ')
  }
  return ''
}

function spellingPoint({ word, attempt, missed }: Review) {
  const entered = attempt?.trim().toLowerCase()
  const expected = word.toLowerCase()
  if (entered && entered !== expected && /^[a-z'-]+$/.test(entered)) {
    let start = 0
    while (start < expected.length && expected[start] === entered[start]) start++
    let end = 0
    while (end < Math.min(expected.length, entered.length) - start &&
      expected.at(-1 - end) === entered.at(-1 - end)) end++
    const a = entered.slice(start, entered.length - end)
    const b = expected.slice(start, expected.length - end)
    if (a.length + b.length <= 7) {
      if (a && b) return `第 ${start + 1} 位起写的是 ${a}，目标词这里是 ${b}。`
      if (b) return `对照 ${word}，第 ${start + 1} 位起少了 ${b}。`
      return `对照 ${word}，第 ${start + 1} 位起多了 ${a}。`
    }
    return `和 ${word} 的拼写从第 ${start + 1} 位开始不同。`
  }
  if (missed != null && word[missed]) return `刚才重试的是 ${word} 的第 ${missed + 1} 个字符 ${word[missed]}。`
  return ''
}

export function vocabularyReview(data: Review) {
  const method = approach('after')
  if (!method || !data.word) return ''
  const { word, meaning, example, exercise, index, assisted, peer } = data
  const { part, gloss } = meaningOf(meaning)
  const pair = gloss ? `${word}（${gloss}）` : word
  const phrase = example && phraseFor(example, word)
  const spelling = exercise === 'spelling' ? spellingPoint(data) : ''
  if (method === 'form') {
    const feature = edge(word, gloss)
    const form = feature ? `${word} 的${feature}` : word
    const point = part ? `词表将 ${word} 标为${part}。` : `结合整词意思看 ${form}。`
    const check = phrase ? `在“${phrase}”里核对${feature || '它的句法作用'}。`
      : feature ? `用“${gloss || word}”检验${feature}提示的含义。` : `按“${gloss || word}”的意思记整词，别硬拆。`
    const question = feature ? `${form} 与整词的用法相符吗？` : `${word} 在${phrase ? `“${phrase}”` : '短语'}里能作什么成分？`
    return lessonLine('after', point, check, question)
  }
  if (method === 'group') {
    if (peer) return lessonLine('after', `这次认的是 ${pair}。`, `和 ${peer} 调换顺序再认。`,
      `把 ${word} 和 ${peer} 的顺序对调，还能独立认出吗？`)
    const task = exercise === 'meaning' ? '认义' : exercise === 'spelling' ? (assisted ? '借助提示拼写' : '独立拼写') : '回忆'
    const point = spelling || `${group(index)}，${task}时留意 ${pair}。`
    const question = spelling ? `上次写的和 ${word} 从哪一位开始不同？` : `打乱顺序，${gloss ? `只看“${gloss}”` : `遮住 ${word}`}还能独立拼出吗？`
    return lessonLine('after', point, assisted ? '下次撤去提示再拼。' : '打乱顺序，只重练拿不准的部分。', question)
  }
  if (method === 'recall') {
    if (phrase) return lessonLine('after', `连着记“${phrase}”。`, '从相邻词回忆句中的词形。', `“${phrase}”里，哪个词最能提示 ${word}？`)
    const partner = part?.includes('动词') ? '动作涉及的人或事物' : part === '名词' ? '与它搭配的动词' : '它常带的相邻词'
    return lessonLine('after', `把 ${pair} 放进一个熟悉的短语。`, `一起回忆${partner}。`, `回想 ${pair}，能同时说出${partner}吗？`)
  }
  return lessonLine('after', spelling || `对照词表核对 ${pair}。`,
    phrase ? `在“${phrase}”里复核词义。` : '把认义和拼写分开核对。',
    spelling ? `与 ${word} 相比，哪几个字母不同？` : `换个语境，${word} 还能这样用吗？`)
}
