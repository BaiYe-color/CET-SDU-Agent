import type { TimedExam } from '@/api/timedExam'

type Identity = { account_id?: string | number; user_id?: string | number; owner_id?: string | number }
type Slice = { node: Text; start: number; end: number }
type Segment = { key: string; start: number; end: number }
export type Stroke = Segment[]
export type InkRange = { range: Range; stroke: Stroke }

function fingerprint(text: string) {
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
  return (hash >>> 0).toString(36)
}

export function inkKey(exam: TimedExam & Identity) {
  const owner = JSON.stringify([exam.account_id, exam.user_id, exam.owner_id])
  const paper = encodeURIComponent(exam.paper?.id || '')
  return ['cet-exam:ink:v1', fingerprint(owner), exam.level, exam.source, paper, encodeURIComponent(exam.id), exam.started_at].join(':')
}

export function loadInk(key: string): Stroke[] {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(key) || '[]')
    if (!Array.isArray(rows)) return []
    return rows.filter(row => Array.isArray(row) && row.length && row.every(s =>
      typeof s?.key === 'string' && Number.isSafeInteger(s.start) && Number.isSafeInteger(s.end)
      && s.start >= 0 && s.start < s.end
    ))
  } catch {
    return []
  }
}

export const inkTargets = [
  '[data-ink]', '.reading-paper .instructions', '.reading-passage > p', '.passage-heading',
  '.question-block > h3', '.option-row > span', '.word-bank > span', '.answer-bank > button'
].join(',')

export function textSlices(root: HTMLElement) {
  const slices = new Map<string, Slice>()
  function include(el: HTMLElement, id: string, offset = 0) {
    let index = 0
    const cloze = id.startsWith('passage-banked_cloze-')
    for (const child of el.childNodes) {
      if (child instanceof Element && child.matches('.cloze-blank')) index++
      if (child.nodeType !== Node.TEXT_NODE || !child.textContent) continue
      const node = child as Text
      let start = offset
      function add(end: number) {
        if (end <= start) return
        const key = `${id}:${index}:${fingerprint(node.data.slice(start, end))}`
        slices.set(key, { node, start, end })
      }
      if (cloze) {
        for (const match of node.data.matchAll(/_*\[(?:2[6-9]|3[0-5])\]_*|__+(?:2[6-9]|3[0-5])__+/g)) {
          add(match.index!)
          index++
          start = match.index! + match[0].length
        }
      }
      add(node.length)
    }
  }

  root.querySelectorAll<HTMLElement>('[data-ink]').forEach(el => include(el, el.dataset.ink!))
  root.querySelectorAll<HTMLElement>('[data-ink-section]').forEach(paper => {
    const type = paper.dataset.inkSection
    const offset = Number(paper.dataset.inkOffset || 0)
    paper.querySelectorAll<HTMLElement>('.instructions, .passage-heading').forEach(el =>
      include(el, type + '-' + el.className))
    paper.querySelectorAll<HTMLElement>('.reading-passage > p').forEach((el, i) =>
      include(el, `passage-${type}-${i + offset}`))
    paper.querySelectorAll<HTMLElement>('.word-bank > span, .answer-bank > button').forEach((el, i) =>
      include(el, 'bank-' + i))
  })
  root.querySelectorAll<HTMLElement>('.question-block > h3').forEach(el => {
    const prefix = el.textContent?.match(/^(\d+)\.\s/)
    if (prefix) include(el, 'stem-' + prefix[1], prefix[0].length)
  })
  root.querySelectorAll<HTMLElement>('.option-row').forEach(row => {
    const no = row.querySelector('input')?.name.match(/^[lr]-(\d+)$/)?.[1]
    const letter = row.querySelector('b')?.textContent
    const option = row.querySelector('span')
    if (no && letter && option) include(option, `option-${no}-${letter}`)
  })
  return slices
}

export function captureStroke(root: HTMLElement, range: Range): Stroke {
  const stroke: Stroke = []
  if (range.collapsed || !root.contains(range.commonAncestorContainer)) return stroke
  for (const [key, slice] of textSlices(root)) {
    const { node } = slice
    if (!range.intersectsNode(node) || node.parentElement?.closest('details:not([open])')) continue
    let start = Math.max(slice.start, range.startContainer === node ? range.startOffset : 0)
    let end = Math.min(slice.end, range.endContainer === node ? range.endOffset : node.length)
    while (start < end && /\s/.test(node.data.charAt(start))) start++
    while (end > start && /\s/.test(node.data.charAt(end - 1))) end--
    if (start < end) stroke.push({ key, start: start - slice.start, end: end - slice.start })
  }
  return stroke
}

export function inkRanges(root: HTMLElement, strokes: Stroke[]) {
  const ranges: InkRange[] = []
  if (!strokes.length) return ranges
  const slices = textSlices(root)
  for (const stroke of strokes) {
    for (const { key, start, end } of stroke) {
      const slice = slices.get(key)
      if (!slice || end > slice.end - slice.start || slice.node.parentElement?.closest('details:not([open])')) continue
      const range = document.createRange()
      range.setStart(slice.node, start + slice.start)
      range.setEnd(slice.node, end + slice.start)
      ranges.push({ range, stroke })
    }
  }
  return ranges
}
