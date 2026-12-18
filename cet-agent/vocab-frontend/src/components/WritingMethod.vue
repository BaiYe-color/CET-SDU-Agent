<script setup lang="ts">
import { computed } from 'vue'
import { globalStyle, methodFor } from '@/composables/teaching'
import type { Upgrade } from '@/utils/writingUpgrade'

type Evidence = { quote: string; category: string; polarity: 'supports' | 'limits' }

const props = defineProps<{
  topic?: string
  text?: string
  checked?: boolean
  evidence?: Evidence[]
  upgrade?: Upgrade | null
  original?: string
  target?: string
  slot?: string
  role?: string
  values?: Record<string, string>
}>()

const method = computed(() => methodFor('写作'))
const frame = /\b(?:one (?:important |possible )?reason is that|this is because|for example|for instance|in my opinion|I (?:believe|think|suggest) that|as a result|in conclusion|we should|it is important to|due to the fact that|because|therefore|however)\b|例如|比如|因为|因此|我认为/i
const scope = /\b(?:everyone|everybody|every|all|always|never|nobody|must|only|some|most|may|might)\b|所有人|一定|必然|从不|可能|有些|部分/i
const example = /\b(?:for example|for instance|such as|take .{1,36} for example)\b|例如|比如/i
const reason = /\b(?:because|since|reason|lead[s]? to|allow[s]?|enable[s]?|help[s]?|so that|therefore|as a result)\b|因为|有助于|从而|因此/i

function excerpt(value: string, focus = '', size = 68) {
  const text = value.trim()
  if (text.length <= size) return `「${text}」`
  const at = Math.max(0, text.indexOf(focus))
  let start = Math.min(text.length - size, Math.max(0, at - Math.floor(size / 3)))
  let end = start + size
  if (start && /[a-z]/i.test(text[start])) start -= text.slice(0, start).match(/[a-z'’-]{1,18}$/i)?.[0].length || 0
  if (end < text.length && /[a-z]/i.test(text[end - 1])) end += text.slice(end).match(/^[a-z'’-]{1,18}/i)?.[0].length || 0
  return `「${start ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}」`
}

function task(topic: string) {
  const request = topic.replace(/^(?:directions[:：]\s*)?(?:for this part,\s*you are allowed [^.!?]{1,40} to\s+)?(?:write|compose)\s+(?:(?:an?|the)\s+)?(?:short\s+)?(?:essay|composition)\s+(?:of\s+[\d–—\- ]+words\s+)?(?:on\s+)?/i, '')
    .split(/\byou should write at least\b|字数要求/i)[0].trim() || topic
  return excerpt(request, '', 76)
}

function taskAdvice(topic: string, functions: boolean) {
  if (/\b(?:preference|prefer|agree or disagree|which (?:one|option)|whether .{1,70} or|should .{1,70} or)\b|选择|更倾向/i.test(topic))
    return functions ? '立场句要让读者看出你选哪一方。理由句用同一个标准比较两种选择，例子要能显示差别。'
      : '判断两种选择时，用同一个标准比较结果。哪种情境下，一种选择比另一种更合适？'
  if (/\b(?:propos\w+|suggestions?|recommend\w*|solutions?)\b|建议|措施/i.test(topic))
    return functions ? '建议句写谁能采取什么行动，解释句写这个行动怎样解决题目里的问题。两句的对象要对得上。'
      : '谁能采取这项措施？把原有困难与改变后的结果放在一起，让读者看出措施怎样起作用。'
  if (/\b(?:why|reasons?)\b|原因|为何/i.test(topic))
    return functions ? '理由句回答题目里的“为什么”。例子中的具体动作要能说明这个原因，不能只重复立场。'
      : '题目要解释原因。先找一个具体困难，说明它怎样改变当事人的选择和结果。'
  return ''
}

function practical(topic: string) {
  if (/\b(?:write|draft|compose|post|prepare)\b[^.?!]{0,45}\b(?:notice|announcement|advertisement)\b|(?:通知|启事|公告)写作|写[^。]{0,8}(?:通知|启事|公告)/i.test(topic))
    return '收件人需要知道谁能参加、何时何地、怎样报名。题目没给的细节别当成已知事实，理由句留给确实需要解释的安排。'
  if (/\b(?:write|draft|compose|send)\b[^.?!]{0,45}\b(?:letter|e-?mail|invitation)\b|写[^。]{0,8}(?:邮件|书信|邀请函|一封信)/i.test(topic))
    return '开头点明写给谁、为何写信，结尾说清希望对方怎样回应。理由要解释这项请求或建议。'
  return ''
}

function argument(line: string, previous: string, next: string) {
  const split = line.split(/\bbecause\b|因为/i)
  const clean = (s: string) => s.toLowerCase().replace(/[\s,，。.!！?？]+/g, '')
  if (split.length === 2 && clean(split[0]).length >= 5 && clean(split[0]) === clean(split[1]))
    return `前后两处都在说${excerpt(split[0])}。后半句没有补出原因，可以改写成谁遇到什么困难、哪项行动解决了它。`
  const bound = line.match(/\b(?:everyone|everybody|every|all|always|never|nobody|must|only)\b|所有人|一定|必然|从不/i)?.[0]
  if (bound)
    return `“${bound}”需要多大范围的证据？单个例子能说明一种情况，若结论只适用于某类人或某种条件，就把限制写进主张。`
  if (/\b(?:important|useful|beneficial|good|necessary)\b|重要|有用|有益/i.test(line) && !reason.test(line) && !(next && reason.test(next)))
    return '这是一句价值判断。具体到题目中的对象，哪项困难会减轻，谁的做法会改变？把这种变化写成理由，例子才能证实它。'
  if (example.test(line))
    return previous
      ? `这个例子能解释上句${excerpt(previous, '', 40)}里的哪项变化？写清当事人做了什么、结果怎样。`
      : '这个例子具体支持哪一条理由？点明行动带来的变化，再把变化连回主张。'
  if (reason.test(line)) {
    if (next && example.test(next)) return `下句${excerpt(next, '', 42)}给出了例子。核对例子里的行动能否带来理由句所说的结果。`
    return '把理由拆成原来的困难、采取的行动和可观察的变化。哪一环能说明这个行动为什么有效？'
  }
  if (next && reason.test(next)) return `接着读${excerpt(next, '', 46)}。这句话需要解释前一句所说的变化怎样发生，避免把主张换词重说。`
  return '把这句话接到题目上，指出谁遇到什么困难、哪项行动改变了处境。例子要能看出这个变化。'
}

function functionSentence(line: string, previous: string) {
  const phrase = line.match(frame)?.[0]
  if (!phrase) return '这句话要表态、给理由，还是举例？保留能表达这一用途的句式，把对象和具体动作写成题目里的内容。'
  if (line.replace(/[.!?\s]+$/, '').toLowerCase().endsWith(phrase.toLowerCase()) && /because$|that$/i.test(phrase))
    return `“${phrase}”后的内容还没写完。这个位置需要交代谁做什么，才能说明原因或表达判断。`
  if (example.test(phrase))
    return `遮住“${phrase}”，${previous ? '对照上句' + excerpt(previous, '', 38) + '，' : ''}例子里的哪个动作能证明前面的理由？`
  if (/because of/i.test(line)) return 'because of 后面接名词性成分。理由若要写成完整的主谓结构，检查是否需要换成连词。'
  if (/because|that$/i.test(phrase))
    return `“${phrase}”后要有完整的主语和谓语。去掉句框，余下的内容能否独立说明谁做了什么？`
  if (/therefore|result|conclusion|因此/i.test(phrase))
    return `“${phrase}”引出结论。把结论里的对象和程度放回前文，检查有没有把个别情况推到所有人身上。`
  if (/however/i.test(phrase)) return `“${phrase}”提示转折。前后说的是同一对象吗？指出后句具体改变了前句的哪一项判断。`
  return `“${phrase}”负责引出立场或行动。遮住句框，余下的内容能否看出针对谁、主张做什么？`
}

function changeAdvice(before: string, after: string, text: string, functions: boolean) {
  const original = before.trim()
  const revised = after.trim()
  if (/^because$/i.test(revised))
    return functions ? 'because 后接完整的原因分句。核对从句有自己的主语和谓语，主句仍能独立表达结果。'
      : '把 because 后的原因和前面的结果分开读。原因里具体是哪项行动带来了这个结果？'
  if (/^(?:although|though|despite)$/i.test(revised))
    return '让步部分要承认一个真实限制。主句为何在这个限制下仍成立？两部分的语气和逻辑要接得上。'
  if (/^to$/i.test(revised) && /order to/i.test(original)) return '缩短目的短语后，核对主句的行动者和 to 后动作的执行者是否一致。目的不能当成已实现的结果。'
  if (/^(?:get|learn|improve|start|gain|acquire|make|do)\b/i.test(original) && !/\s/.test(revised))
    return functions ? `把“${revised}”和后面的宾语连读。它说明的是一项做法，还是做法带来的收获？例句要补上另一端。`
      : `换成“${revised}”后，动作更具体了吗？若这句用来举例，指出谁在什么情境下做了这件事、产生了什么结果。`
  const bound = text.match(scope)?.[0]
  if (bound) return `改写前后，“${bound}”限定的对象或语气是否保留？用原有事实能支持的范围核对两种说法。`
  if (functions && frame.test(revised) && revised.split(/\s+/).length > 4) return functionSentence(revised, '')
  return functions ? '把两种说法分别放回同一句，看它们是否还承担相同的作用。表达变简洁后，句子的主语和动作仍要能对应。'
    : '这处改动会改变原来的主张吗？比较两种表达中动作的执行者、对象和程度，别让措辞比证据更强。'
}

const related: Record<string, [string, string]> = {
  mechanism: ['reason', '这项行动怎样带来理由中提到的好处？'],
  rebuttal: ['assumption', '反驳要回应对方的具体假设，指出它在哪种条件下不成立。'],
  concession: ['assumption', '明确承认的是对方观点的哪一部分，避免把整条结论也接受下来。'],
  badResult: ['badAction', '结果要能由前面的做法引起，别在结果里另换一个原因。'],
  goodAction: ['badAction', '两组人面对的任务应当相同，只改变做法才便于比较。'],
  goodResult: ['badResult', '用同一种结果衡量两组做法，这样读者才能看出差异。'],
  lesson: ['goodResult', '结论的范围以例子里的群体和实际结果为限。'],
  goal: ['practice', '写出这项行动能带来的具体变化，避免把行动本身当成结果。'],
}

const note = computed(() => {
  const selected = method.value
  if (!selected) return
  const topic = props.topic?.trim() || ''
  const text = props.text?.trim() || ''
  const original = props.original?.trim() || ''
  if (!topic && !text && !original && !props.role) return selected.category === '写作' ? selected.profile?.before : undefined
  const style = globalStyle.value?.id || selected.id
  const profile = selected.profile
  const custom = selected.category !== '综合' && !['writing-argument', 'bili-shi-functions'].includes(selected.id)
  const prompt = props.checked ? profile?.after : profile?.before
  const focus = custom ? [selected.title, profile?.principle, prompt].join(' ') : ''
  const categories = /用词|搭配|词汇|措辞/.test(focus) ? ['vocabulary', 'expression']
    : /语法|时态|主谓/.test(focus) ? ['grammar'] : ['task', 'content', 'coherence']
  const verified = props.evidence?.filter(e => e.quote?.trim() && text.includes(e.quote) && categories.includes(e.category)) || []
  const evidence = verified.find(e => e.polarity === 'limits') || verified[0]
  const functions = selected.id === 'bili-shi-functions' || /句框|功能句/.test(focus)
  const sentences = text.split(/(?<=[.!?])\s+|(?<=[。！？])|\n+/).map(s => s.trim()).filter(Boolean)
  const chosen = evidence ? sentences.find(s => s.includes(evidence.quote))
    : sentences.find(s => functions ? frame.test(s) : scope.test(s) || example.test(s)) || sentences.find(s => reason.test(s))
  const line = chosen || evidence?.quote || sentences[0] || ''
  const index = sentences.indexOf(line)
  const previous = sentences[index - 1] || ''
  const next = index < 0 ? '' : sentences[index + 1] || ''
  const marker = (evidence?.quote || line).match(functions ? frame : scope)?.[0]
  const changes = props.upgrade?.changes.filter(c => c.before.trim() && text.includes(c.before)
    && c.after.trim() && props.upgrade?.upgraded.includes(c.after)) || []
  const change = changes.find(c => (functions ? frame : scope).test(c.before + ' ' + c.after)) || changes[0]
  const link = props.slot && related[props.slot]
  const genre = practical(topic)
  let anchor = topic ? `题目${task(topic)}` : ''
  let advice = ''
  if (original) {
    anchor = `原句${excerpt(original, props.target)}` + (text ? `，你的改写${excerpt(text)}` : '')
    const bound = original.match(scope)?.[0]
    if (props.target === '') advice = '新增的细节说明了谁在什么情境下做了这件事？修饰成分要紧挨它要说明的动作。'
    else if (bound) advice = `原句的“${bound}”限定了语气或范围。替换后，能否读出同样强弱的判断？`
    else if (props.target) advice = text ? changeAdvice(props.target, text, original, functions)
      : `圈出“${props.target}”前后与它搭配的词。替换后，原来的动作、对象和语气都应保留。`
    else advice = functions ? functionSentence(original, '') : '把改写放回原句，核对动作的执行者、对象和结果。改变句式时，原意和逻辑关系要保留。'
  } else if (props.slot && props.role) {
    anchor += (anchor ? '，' : '') + `${props.role}${text ? excerpt(text) : ''}`
    if (link && props.values?.[link[0]]) anchor += `，对照${excerpt(props.values[link[0]], '', 36)}`
    advice = genre || (link && link[1]) || (props.slot === 'reason'
      ? '理由句要交代谁的处境发生变化。把它接在“因为”后面，读者能知道这种变化怎样发生吗？'
      : functions ? functionSentence(text, '') : argument(text, '', ''))
  } else if (change) {
    anchor = `原文${excerpt(change.before)}，改为${excerpt(change.after)}`
    advice = changeAdvice(change.before, change.after, text, functions)
  } else if (line) {
    const label = evidence ? (evidence.polarity === 'limits' ? '评审指出' : '评审肯定') : '原文'
    anchor += (anchor ? '，' : '') + label + excerpt(evidence?.quote || line, marker)
    if (props.upgrade !== undefined && !topic && !frame.test(line) && text.split(/\s+/).length <= 4 && !/[。.!?！？]$/.test(text))
      advice = functions ? '这个短语放在句子里要承担什么作用？若要说明原因，检查前后还缺哪一个主语或动作。'
        : '这个短语说的是行动、条件，还是结果？如果只说了好处，还需要指出谁采取什么行动才会得到它。'
    else advice = genre || (functions ? functionSentence(line, previous) : argument(line, previous, next))
  } else {
    advice = genre || taskAdvice(topic, functions) || (functions ? '题目要求表态、解释还是提出建议？开头先回应这项任务，再决定理由句和例句各写什么。'
      : '题目要你对哪件事作判断？把主张限定到题目中的对象，给出一条能说明行动怎样改变结果的理由。')
  }
  if (custom || (selected.category === '综合' && !selected.id.startsWith('style-'))) {
    advice = prompt || selected.summary
    const bound = line.match(scope)?.[0]
    if (bound && /语气|范围|程度|限定/.test(focus)) advice += ` 这里的“${bound}”限制了哪一部分？`
  } else if (!line && !original && !props.slot && !genre && !taskAdvice(topic, functions) && prompt) advice = prompt
  if (style === 'style-socratic') return `${anchor}。${advice.includes('？') ? advice.split('？')[0] + '？' : '这句话里的哪处表达能支撑你的判断？' + advice}`
  if (style === 'style-exam') return `${anchor}。${advice.split(/(?<=[。！？])/).filter(Boolean).at(-1)}`
  if (style === 'style-guided' && prompt && prompt !== advice) return `${anchor}。${advice} ${prompt}`
  return `${anchor}。${advice}`
})
</script>

<template>
  <p v-if="method && note" class="writing-method"><strong>{{ method.title }}</strong> {{ note }}</p>
</template>

<style scoped>
.writing-method { margin: 10px 0; padding: 3px 0 3px 12px; border-inline-start: 3px solid var(--cet-brand); color: var(--cet-text); font: 400 15px/1.65 var(--cet-font); overflow-wrap: anywhere; }
.writing-method strong { color: var(--cet-brand-deep); font-weight: 600; margin-inline-end: 6px; }
</style>
