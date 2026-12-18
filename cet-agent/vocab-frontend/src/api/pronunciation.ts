export type Exercise = {
  id: string
  kind: string
  title: string
  text: string
  display: string
  context: string
  tip: string
  reference_available: boolean
}
export type Metric = {
  code: string
  label: string
  state: string
  value: number | null
  unit: string
  detail: string
}
export type Finding = {
  issue_code: string
  state: string
  start_s: number
  end_s: number
  evidence: string
  suggestion: string
}
export type Measurement = {
  score?: {
    version: string
    label: string
    total: number | null
    status: string
    scale_max: number
    reason: string
    scope: string
    method: string
    reference_label: string
    comparison_key: string
    unassessed: string[]
    missing?: string[]
    components: {
      code: string
      label: string
      value: number | null
      weight: number
      detail: string
      observed?: number | null
      expected?: number | null
      error?: number | null
      unit?: string
    }[]
  }
  version: string
  exercise_id: string
  comparison_key: string
  duration_s: number
  summary: string
  selection: { start_s: number; end_s: number }
  quality: { warnings: string[]; valid_frames: number; total_frames: number; octave_jumps: number }
  alignment?: { status: string; message: string }
  words: { text: string; start_s: number; end_s: number }[]
  syllables: {
    label: string
    start_s: number
    end_s: number
    duration_s: number
    energy_dbfs: number
  }[]
  metrics: Metric[]
  findings: Finding[]
  chart: {
    time_s: number[]
    semitones: (number | null)[]
    f0_hz: (number | null)[]
    energy_dbfs: number[]
    intensity_db?: (number | null)[]
    hnr_db?: (number | null)[]
    waveform: number[][]
  }
  features: {
    median_f0_hz: number
    pitch_range_st: number
    ending_delta_st: number | null
    word_rate_per_minute: number | null
    f0_p10_hz?: number | null
    f0_p90_hz?: number | null
    voiced_percent?: number | null
    intensity_range_db?: number | null
    hnr_median_db?: number | null
    utterance_ms?: number | null
    pause_ms?: number | null
    pause_percent?: number | null
    intensity_frames?: number
    hnr_frames?: number
  }
  algorithm?: { praat?: string; step_s?: number; pitch_floor?: number; pitch_ceiling?: number }
  visuals?: {
    coverage_percent: number
    contour_mae_st: number | null
    paired_bins: number
    comparison_note: string
    regions: {
      label: string
      median_f0_hz: number | null
      valid_frames: number
      total_frames: number
    }[]
    deviations: { label: string; value: number | null; paired_bins: number }[]
    dimensions: { label: string; unit: string; value: number | null; reference: number | null }[]
  }
  trace: {
    id: string
    status: string
    started_at: number
    finished_at?: number
    skill_version?: string
    message?: string
    validation?: string
    harness_version?: string
  }[]
  reference?: { label: string; result: Measurement; audio_url: string }
}
export type PronunciationLesson = {
  model: string
  anchor: string
  title: string
  primary: string
  observation: string
  advice: { summary: string; steps: string[]; focus: string }
  axes: {
    code: string
    label: string
    cue: string
    note: string
    clips: { start_s: number; end_s: number; location?: string }[]
  }[]
}
export type Practice = {
  lesson?: PronunciationLesson
  id: string
  exercise_id: string
  created_at: number
  status: string
  result?: Measurement
  trace?: Measurement['trace']
  error?: string
  audio_url: string
  is_reference: boolean
  observations?: {
    score_total?: number | null
    score_key?: string
    comparison_key: string
    contour_mae_st: number | null
    coverage_percent: number
    pitch_range_st: number | null
    duration_s: number
  }
}
export type Memory = {
  enabled: boolean
  goal?: string
  patterns: Record<string, number>
  facts: { practice_id: string; exercise_id: string; summary: string }[]
}
export type CoachMessage = {
  id?: string
  question: string
  answer: string
  source: string
  created?: number
  trace?: Measurement['trace']
}
export type Conversation = {
  id: string
  title: string
  exercise: string
  practice: string
  created: number
  updated: number
  messages?: CoachMessage[]
}

export async function speechApi<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch('/api/pronunciation' + path, { credentials: 'same-origin', ...init })
  if (!response.ok) {
    let message = '请求未完成，请重试。'
    try {
      const body = await response.json()
      message = typeof body.detail === 'string' ? body.detail : '输入格式不正确，请检查录音与选区。'
    } catch {
      /* Keep the actionable fallback. */
    }
    throw new Error(message)
  }
  return response.status === 204 ? (undefined as T) : response.json()
}
