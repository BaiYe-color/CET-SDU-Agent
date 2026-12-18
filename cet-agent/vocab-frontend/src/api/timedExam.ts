import type { RetrievalSource } from '@/utils/retrieval'
export type ExamLevel = 'cet4' | 'cet6'
export type ExamPhase = 'ready' | 'writing' | 'listening' | 'transition' | 'reading' | 'completed'

export type PaperSource = 'real' | 'ai'
export interface PastPaper {
  id: string
  year: number
  month: number
  set_no: number
  title: string
  available: boolean
  reason?: string
}

export interface ReadingClock {
  focus: string
  since: string
  spent_ms: Record<string, number>
}

export interface ExamQuestion {
  id: string
  q_no: number
  passage_index: number
  stem: string
  options: Record<string, string> | null
}

export interface ReadingSection {
  id: string
  type: 'banked_cloze' | 'paragraph_matching' | 'careful_reading'
  title: string
  instruction: string
  content: {
    passages: Array<{ label: string; title?: string; text: string }>
    word_bank?: string[]
  }
  questions: ExamQuestion[]
  preview_only: boolean
}

export interface ListeningPassage {
  id: number
  section: string
  section_label: string
  index_in_section: number
  audio_url: string
  questions: ExamQuestion[]
}

export interface ListeningScheduleItem {
  passage_id: number
  section: string
  section_label: string
  audio_offset?: number
  audio_start_offset: number
  audio_end_offset: number
  answer_end_offset: number
  category_break_end_offset: number
  question_count: number
}

export interface TimedExam {
  references?: RetrievalSource[]
  id: string
  level: ExamLevel
  status: 'preparing' | 'ready' | 'running' | 'completed' | 'failed'
  phase: ExamPhase
  server_time: string
  error_message?: string | null
  source: PaperSource
  paper?: { id: string; title: string } | null
  started_at?: string | null
  writing_submitted_at?: string | null
  ends_at?: string | null
  reading_started_at?: string | null
  listening_core_seconds?: number | null
  total_seconds?: number | null
  rules: {
    writing_seconds: number
    reading_seconds: number
    listening_prep_seconds: number
    answer_seconds_per_question: number
    category_break_seconds: number
    transition_seconds: number
    reading_reminders: Array<{ type: string; minutes: number }>
  }
  writing?: { prompt: string; answer: string }
  listening?: {
    passages: ListeningPassage[]
    answers: Record<string, string>
    schedule: ListeningScheduleItem[]
  }
  reading_preview?: ReadingSection[]
  translation_preview?: { instruction: string; prompt: string; preview_only: boolean }
  transition_ends_at?: string
  reading?: {
    clock: ReadingClock
    sections: ReadingSection[]
    answers: Record<string, string>
    translation: { instruction: string; prompt: string; answer: string }
  }
  result?: {
    listening: { correct: number; total: number }
    reading: { correct: number; total: number }
    writing_word_count: number
    translation_word_count: number
    note: string
  }
  pool_hit?: boolean
}

export interface TimedExamPoolStatus {
  generation_enabled: boolean
  levels: Record<
    ExamLevel,
    {
      status: 'ready' | 'building' | 'empty'
      last_error?: string | null
      has_candidate: boolean
      updated_at: string | null
    }
  >
}

export class ExamRequestError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
  }
}

async function jsonRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...init?.headers }
  })
  if (!response.ok) {
    let detail = `请求失败（${response.status}）`
    try {
      const body = await response.json()
      detail = body?.detail || detail
    } catch {
      /* response is not JSON */
    }
    throw new ExamRequestError(detail, response.status)
  }
  return response.json() as Promise<T>
}

export const fetchPastPapers = (level: ExamLevel) =>
  jsonRequest<PastPaper[]>(`/api/timed-exams/papers?level=${level}`)

export const createTimedExam = (level: ExamLevel, source: PaperSource, paperId?: string) =>
  jsonRequest<TimedExam>('/api/timed-exams', {
    method: 'POST',
    body: JSON.stringify({ level, source, paper_id: paperId })
  })

export const fetchTimedExamPool = (level: ExamLevel) =>
  jsonRequest<TimedExamPoolStatus>(`/api/timed-exams/pool/status?level=${level}`)

export const fetchTimedExam = (id: string) => jsonRequest<TimedExam>(`/api/timed-exams/${id}`)

export const startTimedExam = (id: string) =>
  jsonRequest<TimedExam>(`/api/timed-exams/${id}/start`, { method: 'POST' })

export const submitTimedWriting = (id: string, writing: string) =>
  jsonRequest<TimedExam>(`/api/timed-exams/${id}/submit-writing`, {
    method: 'POST',
    body: JSON.stringify({ writing })
  })

export const focusTimedQuestion = (id: string, target: string) =>
  jsonRequest<{ clock: ReadingClock; server_time: string }>(`/api/timed-exams/${id}/focus`, {
    method: 'POST',
    body: JSON.stringify({ target }),
    keepalive: true
  })

export const saveTimedAnswers = (id: string, patch: Record<string, unknown>) =>
  jsonRequest<{ saved: boolean; phase: ExamPhase }>(`/api/timed-exams/${id}/answers`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
    keepalive: true
  })

export const enterTimedReading = (id: string) =>
  jsonRequest<TimedExam>(`/api/timed-exams/${id}/enter-reading`, { method: 'POST' })

export interface ReviewQuestion {
  no: number
  stem: string
  options?: Record<string, string>
  chosen: string
  answer: string
  basis: string
  explanation: string
  passage?: number
  spent_ms: number | null
}
export interface ReviewPart {
  module: 'listening' | 'reading'
  label: string
  questions: ReviewQuestion[]
  audio_url?: string
  transcript?: string
  offset?: number
  content?: ReadingSection['content']
}
interface Submission { prompt: string; answer: string; analysis: string[]; spent_ms?: number | null }
export interface ExamReviewData {
  parts: ReviewPart[]
  notes: string[]
  writing: Submission
  translation: Submission
}
export const loadExamReview = (id: string) =>
  jsonRequest<ExamReviewData>('/api/timed-exams/' + encodeURIComponent(id) + '/review')

export interface TranslationFeedback {
  summary: string
  improved: string
  changes: { quote: string; reason: string; suggestion: string; kind: string }[]
  meaning: number
  vocabulary: number
  grammar: number
  flow: number
}
export function assessTranslation(level: ExamLevel, item: Submission) {
  return jsonRequest<TranslationFeedback>('/api/translation/review', {
    method: 'POST',
    body: JSON.stringify({ level, mode: 'passage', zh: item.prompt, answer: item.answer,
      reference: item.analysis[0] || '本题无参考译文，请依据中文原文批改。' })
  })
}
