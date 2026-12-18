import type { Skill } from '@/views/skillMarketData'
import { subtitleSentences } from './listeningSubtitles'

export type ReviewMethod = Pick<Skill, 'id' | 'category' | 'profile'>
export type QuestionReview = { text: string; question: string }

const common = /^(?:about|after|also|and|are|because|been|before|can|could|does|did|for|from|has|have|her|him|his|how|into|its|may|might|not|one|our|passage|she|should|some|that|the|their|them|then|there|these|they|this|those|was|were|what|when|where|which|who|why|will|with|would|you|your)$/i
const words = (text: string) => text.match(/[a-z]+(?:['’-][a-z]+)*|\d+(?:[.:]\d+)?%?/gi) || []
const terms = (text: string) => [...new Set(words(text.toLowerCase())
  .filter(word => (word.length > 2 || /^\d/.test(word)) && !common.test(word)))]

export function overlap(first: string, second: string) {
  const matches = new Set(terms(second))
  return words(first).filter(word => matches.delete(word.toLowerCase()))
}

export function excerpt(text: string, size = 140, anchor = '') {
  const line = text.trim().replace(/\s+/g, ' ')
  if (line.length <= size) return line
  const index = line.toLowerCase().indexOf(anchor.toLowerCase())
  const start = Math.max(0, Math.min(line.length - size, index - Math.floor(size / 3)))
  return (start ? '…' : '') + line.slice(start, start + size) + (start + size < line.length ? '…' : '')
}

export function reviewSource(passage: string, quote: string, stem: string, answer: string) {
  const exact = quote.trim().replace(/\s+/g, ' ')
  if (exact.length >= 5 && passage.replace(/\s+/g, ' ').includes(exact)) return { line: exact, verified: true }
  const focus = terms(stem)
  const target = terms(answer)
  let best = 0
  let line = ''
  for (const part of subtitleSentences(passage)) {
    const words = new Set(terms(part.text))
    const hits = target.filter(word => words.has(word))
    const matches = focus.filter(word => words.has(word))
    const unique = new Set([...hits, ...matches])
    if (unique.size < 2 && ![...unique].some(word => word.length >= 7 || /\d/.test(word))) continue
    const score = hits.length * 2 + matches.length
    if (score > best) {
      best = score
      line = part.text
    } else if (score === best) {
      line = ''
    }
  }
  return { line, verified: false }
}

export function contrast(selected: string, correct: string) {
  if (!selected || selected === correct) return ''
  const left = selected.split(/\s+/)
  const right = correct.split(/\s+/)
  while (left.length > 1 && right.length > 1 && left[0] === right[0]) {
    left.shift()
    right.shift()
  }
  while (left.length > 1 && right.length > 1 && left.at(-1) === right.at(-1)) {
    left.pop()
    right.pop()
  }
  return `你选的「${excerpt(left.join(' '), 65)}」和答案中的「${excerpt(right.join(' '), 65)}」有何区别？`
}
