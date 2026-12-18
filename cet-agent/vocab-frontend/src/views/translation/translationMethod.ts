import { globalStyle, methodFor } from '@/composables/teaching'

type Correction = { kind: string; quote: string; reason: string; suggestion: string }
type Material = {
  zh: string
  term?: boolean
  context?: string
  focus?: string[]
  answer?: string
  changes?: Correction[]
}

const order = /只有|才能|才可|才会|之后|以后|之前|以前|随后|接着|首先|然后|先|再|后[，才就]|是否|直到|如果|一旦|请|通常/
const qualifier = /仅限|只有|至少|至多|不超过|不得|不能|不再|尚未|并非|不是|没有|可以|有些|一些|部分|通常|往往|可能|逐渐|逐步|悄然|迅速|大幅|显著|有助于|超过|大约|近年来|近年|今年|去年/
const background = /随着|伴随|与此同时|同时|在[^，。]{1,16}(?:时|下|中)[，,]|只有|之后|以前|才|而|但/
const numbers = /(?:[0-9０-９]{1,3}(?:[,，][0-9０-９]{3})+(?![0-9０-９])|[0-9０-９]+)(?:[.．][0-9０-９]+)?[％%]?/g
const normalize = (s: string) => s.normalize('NFKC').replaceAll(',', '')

function excerpt(text: string, key = '', width = 48) {
  if (text.length <= width) return `「${text}」`
  let start = Math.min(text.length - width, Math.max(0, text.indexOf(key) - Math.floor(width / 3)))
  let end = start + width
  if (start && /[a-z]/i.test(text[start])) start -= text.slice(0, start).match(/[a-z'’-]{1,18}$/i)?.[0].length || 0
  if (end < text.length && /[a-z]/i.test(text[end - 1])) end += text.slice(end).match(/^[a-z'’-]{1,18}/i)?.[0].length || 0
  return `「${start ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}」`
}

function joinAdvice(source: string, en = '') {
  const inverted = en.match(/\b(?:whether|if)\s+(?:do|does|did|is|are|will|can)\s+(?:the|he|she|they|you|we|I)\b/i)?.[0]
  if (inverted && source.includes('是否'))
    return `译文里的“${inverted}”值得核对。转述“是否”时，从句一般让主语在谓语前，避免沿用直接问句的倒装。`
  if (/是否/.test(source)) return '“是否”把询问和被问的内容连在一起。谁在问、谁做后面的动作？英文间接问句用陈述语序。'
  if (/只有|才|直到|一旦|如果/.test(source)) return '哪件事是另一件事的前提？合句后仍要能看出条件没满足时，后面的动作能否发生。'
  if (/随着|同时/.test(source)) return '把背景变化和主要动作分开，再确认后一个动作由谁完成。前后换了主语，就把新主语明确写出。'
  if (order.test(source)) return '照实际发生的顺序读两段动作。若后半句换了人，要写出新的主语，别让前一个人接着做第二件事。'
  if (/既.{1,40}又|不仅|不但/.test(source)) return '并列的两项各有什么动作和对象？共用主语时，两边的动词形式要平行，程度词各管各的动作。'
  return '以动作划分意群，先找每个动作对应的人或事物。只有共用同一个主语时，才考虑省去后一处重复的主语。'
}

function reorderAdvice(source: string, en: string) {
  if (/只有|才|如果|之前|之后|直到/.test(source)) return '这里要保留条件或先后。主句写发生的事，把限制放回对应动作旁，别把先决条件写成同时发生。'
  const signal = source.match(/随着|伴随/)?.[0]
  if (signal) {
    if (!en) return `“${signal}”交代背景。把这部分暂时拿开，剩下的主句要说清谁发生了什么变化。两件事是同步变化，还是一件事伴着另一种状态？`
    if (/\bbecause\b/i.test(en) && !/因为|由于|因此|造成|导致/.test(source))
      return `“${signal}”交代变化背景。译文中的 because 表达原因，核对中文是否真的建立了因果关系。`
    if (/\bwith\b/i.test(en)) return '核对 with 后的名词和状态是否搭配，另找主句的完整谓语。背景变化和主要消息各由哪一部分承担？'
    return `“${signal}”引出背景。若两者同步变化，背景可用 as 引出完整分句，主句保留主要动作。`
  }
  if (/的/.test(source)) return '找出“的”后面被修饰的名词。把长修饰语暂时拿掉，剩下的主语和谓语能说清主要事实吗？放回时让修饰语紧邻这个名词。'
  return '把时间、地点或伴随状态移开，找主句报告的事件。移回修饰语时，检查它限定的是哪个动作。'
}

function meaningAdvice(source: string, bound: string, en: string) {
  if (/只有.+才/.test(source)) return '“只有”后面是必要条件，“才”后面是受限的结果。只读英文，条件未满足时结果还能发生吗？'
  const times = source.match(/(?:去|今|明)年(?:[一二三四五六七八九十\d]{1,2}月)?|\d{4}年/g)
  if (times && times.length > 1 && times[0] !== times[1])
    return `“${times[0]}”和“${times[1]}”各限定哪个动作？按发生先后读译文，核对每个时间和相应的谓语。`
  if (/悄然|迅速|大幅|显著/.test(bound)) return `“${bound}”补充了变化的方式或程度。用熟词说清变化后，哪个词还能体现这层意思？`
  if (/逐渐|逐步/.test(bound)) return `“${bound}”说明变化有一个过程。哪个动作正在发生？别把渐进的变化写成已经完成的事实。`
  if (/近年|去年|今年/.test(bound)) return `“${bound}”限定哪个动作？回译时区分过去已经完成的事和延续到现在的变化。`
  if (/仅限|只有|有些|一些|部分/.test(bound)) {
    const full = en.match(/\b(?:all|every|everyone)\b/i)?.[0]
    return `“${bound}”限定了范围。${full ? '译文中的“' + full + '”是否把范围扩大到了全体？' : '原文限定的是哪些人、时间或条件？'}`
  }
  if (/不能|不得|没有|不再|尚未|并非|不是/.test(bound)) return `“${bound}”否定的是哪个动作？换序后，否定词还要落在同一件事上。`
  if (/可以|可能|有助于|通常|往往/.test(bound)) {
    const strong = en.match(/\b(?:must|always|will|certainly)\b/i)?.[0]
    return `“${bound}”限定了语气。${strong ? '译文中的“' + strong + '”有原文依据吗？' : '回译时检查许可、可能性或通常情况有没有变为保证。'}`
  }
  if (bound) return `“${bound}”限定哪一件事？把这个条件连同主语、动作一起回译，核对时间、数量和程度。`
  if (order.test(source)) return joinAdvice(source, en)
  return '找出谁做了什么、动作涉及谁。若中文省去执行者，先从上下文核实。没有依据时可保留被动表达。'
}

export function translationMethod(input: Material) {
  const method = methodFor('翻译')
  const zh = input.zh.trim()
  if (!method || !zh) return
  const en = input.answer?.trim() || ''
  const profile = method.profile
  const style = globalStyle.value?.id || method.id
  const prompt = en ? profile?.after : profile?.before
  const paraphrase = method.id === 'bili-liu-paraphrase'
  const reorder = method.id === 'bili-fangyi-reorder'
  const join = method.id === 'bili-laowai-translation'
  const priority = paraphrase ? '用词' : reorder ? '语法' : join ? '误译' : '漏译'
  const valid = en && Array.isArray(input.changes) ? input.changes.filter(c =>
    typeof c?.quote === 'string' && typeof c.reason === 'string' && typeof c.suggestion === 'string'
    && (c.quote.trim() ? en.includes(c.quote) : c.quote === '' && c.kind === '漏译')) : []
  const issue = valid.find(c => c.kind === priority) || valid.find(c => c.kind !== '优化') || valid[0]
  const digits = new Set((en.match(numbers) || []).map(normalize))
  const missing = en && zh.match(numbers)?.find(n => !digits.has(normalize(n)))
  const terms = input.focus?.filter(t => t && zh.includes(t)) || []
  const sentences = zh.split(/[。！？；\n]+/).map(s => s.trim()).filter(Boolean)
  const cited = issue?.reason.match(/[“「『"]([^”」』"]{2,32})[”」』"]/)?.[1]
  const quoted = issue && [cited, ...terms, ...(zh.match(new RegExp(qualifier, 'g')) || [])]
    .find(part => part && issue.reason.includes(part) && sentences.filter(s => s.includes(part)).length === 1)
  const cue = reorder ? background : join ? order : qualifier
  const key = quoted || (paraphrase && terms[0]) || (method.id === 'translation-core' && missing) || zh.match(cue)?.[0] || terms[0]
  const source = (key && sentences.find(s => s.includes(key))) || sentences[0] || zh
  const focus = terms.find(t => source.includes(t))
  const bound = (paraphrase && focus?.match(qualifier)?.[0]) || source.match(qualifier)?.[0] || ''
  const linked = sentences.length <= 1 || !!quoted
  const evidence = sentences.length <= 1 ? en : quoted ? issue?.quote || '' : ''
  const clauses = source.split(/，|,(?!\d)/).map(s => s.trim()).filter(Boolean)
  const clauseIndex = clauses.findIndex(c => cue.test(c))
  const pair = Math.max(0, Math.min(clauses.length - 2, clauseIndex))
  let anchor = `原文${excerpt(source, key)}`
  let advice = ''
  if (input.term) {
    anchor = `词语${excerpt(zh)}`
    if (input.context?.includes(zh) && input.context !== zh) anchor += `，语境${excerpt(input.context, zh, 32)}`
    advice = paraphrase ? '这个词在句中指什么人、事物或动作？换成熟词解释，保留能把它与同类事物区分开的特征。'
      : reorder ? '先确定中心词，再把修饰成分放在它旁边。词序改变后，指的还是原来的事物吗？'
        : join ? '把这个词连同上下文的动作一起读，核对它是动作的发出者、对象，还是条件。'
          : '把这个短语放回原文，核对中心词和限定成分。短语只需表达本义和搭配，不必补成完整句。'
  } else if (paraphrase) {
    const phrase = focus || clauses.find(c => qualifier.test(c)) || clauses[0] || source
    advice = `把${excerpt(phrase, bound, 24)}换成熟悉的动作来解释。${bound ? meaningAdvice(source, bound, evidence) : '从英文能否找回动作的对象和原来的程度？专名、期限和数字要单独保留。'}`
  } else if (reorder || join) {
    if (clauses.length > 1) anchor = `原文${excerpt(clauses[pair], key, 36)}和${excerpt(clauses[pair + 1], key, 36)}`
    advice = reorder ? reorderAdvice(source, evidence) : joinAdvice(source, evidence)
  } else if (missing && !issue && method.id === 'translation-core') {
    advice = `译文中没找到与“${missing}”相同的数字。若用了英文拼写或换算单位，核对数值以及它限定的对象。`
  } else {
    advice = !bound && !order.test(source) && !/\d{4}年/.test(source) && prompt && method.id === 'translation-core'
      ? prompt : meaningAdvice(source, bound, evidence)
  }
  let comparison = ''
  if (issue?.quote.trim()) {
    comparison = `${issue.kind === '优化' ? '可选润色' : '批改引文'}${excerpt(issue.quote)}`
    if (issue.suggestion.trim()) comparison += `，建议${excerpt(issue.suggestion)}`
  } else if (issue?.kind === '漏译') {
    comparison = `批改建议补入${excerpt(issue.suggestion)}`
  } else if (en) {
    const cueEn = reorder ? /\b(?:as|with|because|when|after)\b/i : join ? /\b(?:after|before|then|until|whether|if)\b/i : /\b(?:some|only|all|may|can|must|will|not|never)\b/i
    comparison = '译文片段' + excerpt(en, en.match(cueEn)?.[0], 62)
  }
  const custom = !join && !paraphrase && !reorder && method.id !== 'translation-core' && !method.id.startsWith('style-')
  if (custom) {
    advice = prompt || method.summary
    if (bound && /范围|语气|条件|程度/.test(advice)) advice += ` 原文中的“${bound}”限定了什么？`
  }
  if (style === 'style-socratic') {
    const question = advice.match(/[^。！？]*？/)?.[0]
    advice = question || (en ? '从译文能还原原文的哪些限制？' : '这个动作受什么条件限制？') + advice
  } else if (style === 'style-exam') {
    advice = advice.match(/[^。！？]*？/)?.[0] || advice.split(/(?<=[。！？])/).filter(Boolean).at(-1) || advice
  } else if (style === 'style-guided' && prompt && prompt !== advice) {
    advice += ' ' + prompt
  }
  const text = linked && comparison ? `${anchor}，${comparison}。${advice}` : `${anchor}。${advice}`
  return { title: method.title, text: !linked && comparison ? `${text} 全段${comparison}。` : text }
}
