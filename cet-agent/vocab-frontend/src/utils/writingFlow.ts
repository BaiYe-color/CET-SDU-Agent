export type WritingFlow = { completed: string[]; waiting: string[]; route: 'pending' | 'fusion' | 'review' | 'invalid'; metrics?: Record<string, WritingNodeMetric[]> }
export const newWritingFlow = (): WritingFlow => ({ completed: [], waiting: [], route: 'pending' })
const experts = ['language_evidence', 'task_content_evidence', 'coherence_evidence']

// The API emits completed-node updates. Waiting means scheduled, not a fabricated start event.
export function advanceWritingFlow(previous: WritingFlow, node: string, data: any = {}): WritingFlow {
  const flow: WritingFlow = { ...previous, completed: [...new Set([...previous.completed, node])], waiting: previous.waiting.filter(id => id !== node) }
  flow.metrics = { ...previous.metrics, [node]: writingNodeMetrics(node, data) }
  const next = (ids: string[]) => { flow.waiting = ids }
  if (node === 'precheck') {
    if (data.precheck?.eligible === false) { flow.route = 'invalid'; next(['invalid']) }
    else next(['calibrate'])
  } else if (node === 'calibrate') next(['strict_rater', 'lenient_rater'])
  else if (['strict_rater', 'lenient_rater'].includes(node)) {
    if (['strict_rater', 'lenient_rater'].every(id => flow.completed.includes(id))) next(['reliability_gate'])
  } else if (node === 'reliability_gate') {
    if (data.reliability?.stable) { flow.route = 'fusion'; next(['fuse']) }
    else if (!flow.completed.includes('additional_scoring')) next(['additional_scoring'])
    else { flow.route = 'review'; next(['dispatch_review']) }
  } else if (node === 'additional_scoring') {
    flow.completed = flow.completed.filter(id => id !== 'reliability_gate'); delete flow.metrics.reliability_gate; next(['reliability_gate'])
  } else if (node === 'dispatch_review') { flow.route = 'review'; next(experts) }
  else if (experts.includes(node)) {
    if (experts.every(id => flow.completed.includes(id))) next(['critic'])
  } else if (node === 'critic') next(['chief_examiner'])
  else if (['chief_examiner', 'fuse'].includes(node)) next(['score_dimensions'])
  else if (['score_dimensions', 'invalid'].includes(node)) next([])
  return flow
}
export interface WritingNodeMetric { label: string; value: string; kind: 'score' | 'evidence' | 'measurement' }
const numeric = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const validScore = (value: unknown): value is number => numeric(value) && value >= 1 && value <= 15
export const isWritingScore = (value: unknown): value is number => validScore(value) && Number.isInteger(value)

/** Keep the event's own measurements; evidence agents have no independent grade. */
export function writingNodeMetrics(node: string, data: any): WritingNodeMetric[] {
  if (!data || typeof data !== 'object') return []
  const score = (label: string, value: number): WritingNodeMetric => ({ label, value: `${value} / 15`, kind: 'score' })
  const ratings = (rows: unknown, prefix: string, extra = false): WritingNodeMetric[] => {
    if (!Array.isArray(rows)) return []
    const unique = new Map<number, WritingNodeMetric>()
    for (const row of rows) {
      if (!row || !validScore(row.score) || !Number.isInteger(row.pass_index) || row.pass_index < 1 || row.pass_index > 5 || (extra && row.pass_index < 4)) continue
      unique.set(row.pass_index, score(`${prefix}${row.pass_index}`, row.score))
    }
    return [...unique.entries()].sort(([a], [b]) => a - b).map(([, value]) => value)
  }
  if (node === 'strict_rater') return ratings(data.strict_results, '评审 ')
  if (node === 'lenient_rater') return ratings(data.lenient_results, '评审 ')
  if (node === 'additional_scoring') return [...ratings(data.strict_results, '严格 ', true), ...ratings(data.lenient_results, '宽松 ', true)]
  if (node === 'reliability_gate') {
    const report = data.reliability
    const result: WritingNodeMetric[] = []
    if (validScore(report?.strict?.median)) result.push(score('严格中位数', report.strict.median))
    if (validScore(report?.lenient?.median)) result.push(score('宽松中位数', report.lenient.median))
    if (numeric(report?.median_gap) && report.median_gap >= 0) result.push({ label: '组间分差', value: String(report.median_gap), kind: 'measurement' })
    return result
  }
  if (['fuse', 'chief_examiner', 'score_dimensions'].includes(node) && data.final_result?.route !== 'invalid') {
    const final = data.final_result
    if (node !== 'score_dimensions') return isWritingScore(final?.score) ? [score(node === 'fuse' ? '融合分' : '裁决分', final.score)] : []
    const dimensions: Record<string, string> = { content_relevance: '内容', structure_logic: '结构', vocabulary_richness: '词汇', grammar_accuracy: '语法', coherence: '连贯' }
    return Object.entries(dimensions).flatMap(([code, label]) => isWritingScore(final?.dimensions?.[code]) ? [score(label, final.dimensions[code])] : [])
  }
  if (['language_evidence', 'task_content_evidence', 'coherence_evidence'].includes(node)) {
    const findings = data[node]?.findings
    return Array.isArray(findings) ? [{ label: '证据', value: `${findings.length} 条`, kind: 'evidence' }] : []
  }
  if (node === 'critic' && data.critic) {
    const fields = ['disagreement_sources', 'strict_overreach', 'lenient_overreach', 'missed_evidence']
    const arrays = fields.map(field => data.critic[field]).filter(Array.isArray)
    return arrays.length ? [{ label: '复核发现', value: `${arrays.reduce((sum, rows) => sum + rows.length, 0)} 条`, kind: 'evidence' }] : []
  }
  if (node === 'precheck' && numeric(data.precheck?.word_count)) return [{ label: '正文', value: `${data.precheck.word_count} 词`, kind: 'measurement' }]
  return []
}
