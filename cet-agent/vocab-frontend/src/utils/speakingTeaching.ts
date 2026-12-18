import { methodFor } from '@/composables/teaching'
import { focusText, lessonLine } from './verbalTeaching'

const weak = /^(a|an|the|and|of|to|for|at|in|on|from|with|can|as|or)$/i
const functionWord = /^(i|me|my|you|your|he|him|his|she|her|we|us|our|they|them|their|it|its|this|that|these|those|what|where|when|why|how|who|which|do|does|did|is|are|was|were|am|be|been|has|have|had|should|will|would|could|may|might|please|just|so|very|well|oh|uh|um|there|then|but|if|because|by|about|i'm|i'd|i'll|you're|it's|that's)$/i
const endings: Record<string, string> = {
  have: 'v', give: 'v', leave: 'v', love: 'v', of: 'v', live: 'v',
  bowl: 'l', call: 'l', tell: 'l', all: 'l', feel: 'l', will: 'l',
  take: 'k', like: 'k', make: 'k', pick: 'k', look: 'k', check: 'k', book: 'k', back: 'k',
  write: 't', it: 't', get: 't', put: 't', out: 't', wait: 't', want: 't', at: 't', what: 't', right: 't', that: 't', not: 't',
  send: 'd', need: 'd', find: 'd', good: 'd', could: 'd', would: 'd', read: 'd', and: 'd',
  turn: 'n', can: 'n', in: 'n', on: 'n', an: 'n', when: 'n', open: 'n', done: 'n',
  come: 'm', from: 'm', some: 'm', time: 'm', up: 'p', help: 'p', keep: 'p', stop: 'p',
  is: 'z', was: 'z', has: 'z', this: 's', us: 's', miss: 's', pass: 's',
}
const vowel = /^(a|an|and|as|at|about|are|all|any|another|away|again|after|around|off|on|of|over|out|our|only|or|i|i'm|i'll|i'd|i've|it|it's|its|is|in|into|if|up|us|under|every|even|email|end|everyone|else|hour|honor|apple|ice|old|order|example|english)$/i

function phrases(text: string) {
  return text.replaceAll('’', "'").match(/[a-z]+(?:'[a-z]+)*(?:[ \t]+[a-z]+(?:'[a-z]+)*)*/gi)
    ?.map(group => group.split(/\s+/)) || []
}

function linking(groups: string[][], after: boolean, replay: boolean) {
  const phase = after ? 'after' : 'before'
  const action = replay ? '对照原声听' : after ? '重说时核对' : '试读'
  for (const words of groups) {
    for (let i = 1; i < words.length; i++) {
      const sound = endings[words[i - 1].toLowerCase()]
      if (!sound || !vowel.test(words[i])) continue
      const pair = words[i - 1] + '‿' + words[i]
      return lessonLine(phase, `${action}“${pair}”，让 /${sound}/ 直接接后面的元音。`,
        weak.test(words[i]) ? `${words[i]} 可以短读，别漏掉。` : '中间别多加一拍。',
        `${after ? '核对' : '试读'}“${pair}”时，/${sound}/ 后面要多加一拍吗？`)
    }
  }
  const words = groups.find(row => row.length > 1 && row.some(w => weak.test(w)))
  if (words) {
    const i = words.findIndex(w => weak.test(w))
    const span = words.slice(Math.max(0, i - 1), i + 2).join(' ')
    return lessonLine(phase, `${action}“${span}”，不强调时可轻读 ${words[i]}。`,
      '保留这个词的音节。', `${after ? '再听或读' : '读'}“${span}”时，${words[i]} 读轻后还听得清吗？`)
  }
  const row = groups.find(words => words.length > 1)
  if (!row) {
    const word = groups[0][0]
    return lessonLine(phase, `${action}“${word}”的收尾。`, '单个词不用连读。', `“${word}”单独出现时，有相邻的词可连读吗？`)
  }
  const span = row.slice(0, 2).join(' ')
  return lessonLine(phase, `${action}“${span}”的词间过渡。`, '按意思决定是否停顿。', `${after ? '再读' : '试读'}“${span}”，中间停顿会拆开意思吗？`)
}

export function speakingCue(text: string, source: 'prompt' | 'transcript' | 'recording', previous = '') {
  const method = methodFor('口语')
  if (!method || !['口语', '综合'].includes(method.category)) return ''
  const groups = phrases(text)
  if (!groups.length) return ''
  const after = source !== 'prompt'
  const phase = after ? 'after' : 'before'
  const replay = source === 'recording'
  const focus = focusText(method, phase)
  const link = method.id === 'bili-gavin-link' || (method.category === '口语' &&
    method.id !== 'speaking-focus' && /连读|弱读|轻读|音节|辅音|元音/.test(focus))
  if (link) return linking(groups, after, replay)
  const known = new Set(phrases(previous).flat().map(w => w.toLowerCase()))
  const words = groups.flat()
  const content = words.filter(w => !weak.test(w) && !functionWord.test(w))
  const contrast = words.find(w => /^(no|not|never|only|instead|.+n't)$/i.test(w))
  const key = contrast || content.filter(w => !known.has(w.toLowerCase())).at(-1) || content.at(-1) || words.at(-1)!
  const row = groups.find(group => group.includes(key))!
  const index = row.indexOf(key)
  const span = row.slice(Math.max(0, index - 2), index + 2).join(' ')
  if (method.category === '综合') {
    return lessonLine(phase, `${after ? '核对' : '抓住'}“${span}”里的 ${key}。`,
      after ? '看它是否回应了上文。' : '围绕它补一个具体细节。',
      after ? `去掉 ${key}，对方还听得出原意吗？` : `“${span}”里的 ${key} 提供了什么信息？`)
  }
  const action = replay ? '对照录音听' : after ? '重说时试着突出' : '试着突出'
  const note = row.length > 1 ? `“${span}”中别逐词停顿。` : '保留自然的收尾。'
  return lessonLine(phase, `${action} ${key}${replay ? ' 是否突出' : ''}。`, note,
    `${after ? '核对这句' : '想一想'}，重读 ${key} 能让听者抓住你想强调的信息吗？`)
}
