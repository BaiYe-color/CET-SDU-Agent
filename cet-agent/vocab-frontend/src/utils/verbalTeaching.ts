import { globalStyle } from '@/composables/teaching'
import type { Skill } from '@/views/skillMarketData'

export type Phase = 'before' | 'after'

export function focusText(method: Skill, phase: Phase) {
  return method.profile?.[phase] || (phase === 'before' ? method.steps[0] : method.steps.at(-1)) || ''
}

export function lessonLine(phase: Phase, point: string, practice: string, question: string) {
  const style = globalStyle.value
  if (style?.category === '综合') {
    const focus = focusText(style, phase)
    if (style.id === 'style-socratic' || (style.visibility !== 'builtin' && /追问|反问|提问|[?？]/.test(focus))) return question
    if (style.id === 'style-exam' || (style.visibility !== 'builtin' && /简短|简洁|速讲|精简|限时/.test(focus))) return point
    return point + question
  }
  return point + practice
}
