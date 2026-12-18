import type { RetrievalSource } from '@/utils/retrieval'
import { reactive } from 'vue'
import type { Router } from 'vue-router'
import type { CetLevel } from './vocabSession'

export interface ChatLink {
  title: string
  path: string
}

// Only the site's published destinations may be opened from a reply.
// In particular, arbitrary query parameters can trigger an automatic submission.
const destinations = new Set([
  '/', '/?assistant=1', '/?practice=translation', '/typing', '/typing?assessment=1',
  '/dictation', '/wordbook', '/phrases', '/cloze', '/synonyms', '/reading', '/listening',
  '/translation', '/writing', '/writing?mode=review', '/writing?mode=rewrite',
  '/writing?mode=practice', '/writing?mode=blocks', '/coach', '/exam', '/exam-letter',
  '/speaking', '/speaking?mode=shadowing', '/pronunciation', '/pronunciation?tab=words',
  '/progress', '/progress?tab=history', '/progress?tab=profile', '/progress?tab=settings',
  '/skills', '/games',
])

export function chatLinks(value: unknown): ChatLink[] {
  if (!Array.isArray(value)) return []
  const links: ChatLink[] = []
  for (const entry of value) {
    if (typeof entry?.title !== 'string' || !entry.title.trim() || !destinations.has(entry.path)) continue
    if (!links.some(link => link.path === entry.path)) links.push({ title: entry.title.trim(), path: entry.path })
  }
  return links
}

export interface Message {
  guided?: boolean
  role: 'user' | 'assistant'
  content: string
  links?: ChatLink[]
  references?: RetrievalSource[]
  local_only?: boolean
}

export interface Chat {
  level: CetLevel
  skillId: string | null
  practice: 'translation' | null
  messages: Message[]
  input: string
  pending: string
  streaming: boolean
  guided: boolean
  currentMode: string | null
  step: number
  onHome: boolean
  resume?: { query: Record<string, string>, label: string }
}

// Visiting the market unmounts ChatView. Keep drafts and in-flight replies for
// this router's lifetime only, without writing conversation history to disk.
const conversations = new WeakMap<Router, Map<string, Chat>>()

export function chatSession(router: Router, level: CetLevel, skillId: string | null, temporary: boolean,
                            practice: Chat['practice'] = null) {
  let sessions = conversations.get(router)
  if (!sessions) {
    sessions = new Map()
    conversations.set(router, sessions)
  }
  const scope = practice ?? (temporary ? 'lesson' : skillId ? 'global' : 'plain')
  const key = [level, scope, skillId].join(':')
  let session = sessions.get(key)
  if (!session) {
    session = reactive<Chat>({
      level, skillId, practice, messages: [], pending: '', streaming: false,
      input: practice === 'translation'
        ? level + '，请给我一小段汉译英练习，等我提交译文后再指出遗漏、用词和句式问题，并给出参考译文。'
        : '',
      guided: !!skillId, currentMode: null, step: 0, onHome: false,
    })
    sessions.set(key, session)
  }
  return session
}

// Older releases kept one progress record per method. Only the first level
// opened after upgrade may inherit it. Keep the old record as a backup.
export function methodProgressKey(storage: Storage, legacy: string, level: CetLevel) {
  const key = legacy + ':' + level
  const other = legacy + ':' + (level === 'CET-4' ? 'CET-6' : 'CET-4')
  const prior = storage.getItem(legacy)
  if (prior !== null && storage.getItem(key) === null && storage.getItem(other) === null) {
    storage.setItem(key, prior)
  }
  return key
}
