<script setup lang="ts">
import RetrievalSources from '@/components/RetrievalSources.vue'
import { readSources } from '@/utils/retrieval'
import { computed, defineComponent, h, nextTick, onMounted, ref, watch, type VNodeChild } from 'vue'
import { marked } from 'marked'
import { useRoute, useRouter } from 'vue-router'
import { eventFrames } from '@/utils/eventFrames'
import { chatLinks, chatSession, type Chat, type Message } from '@/composables/chatSessions'
import { bookFromLevel, currentLevel } from '@/composables/vocabSession'
import { trackLearning } from '@/utils/learningTrail'
import HomeTask from '@/components/personal/HomeTask.vue'
import { constraints } from '@/components/personal/overview'
import RhineLoop from '@/components/RhineLoop.vue'
import TopNav from '@/components/TopNav.vue'
import { motionAllowed } from '@/composables/studyMotion'
import { useClickEffect } from '@/composables/useClickEffect'
import { activeMethod, teaching, refreshTeaching, setTeaching } from '@/composables/teaching'

const level = ref(currentLevel())
const dailyMinutes = ref<number>()
watch(level,()=>{ dailyMinutes.value=undefined })
function planPrompt() {
  const budget=dailyMinutes.value
  prepare((budget ? '我每天有 '+budget+' 分钟备考，' : '')+'请帮我制定一周的复习计划。')
}
const clickEffectEnabled = ref(true)
const scrollEl = ref<HTMLElement | null>(null)

const route = useRoute()
const router = useRouter()
const translation = computed(() => route.query.practice === 'translation' && !route.query.skill)
const assistant = computed(() => route.query.assistant === '1' && !route.query.skill)
const selectedMethod = computed(() => {
  if (translation.value || assistant.value) return undefined
  const explicit = route.query.skill
  return explicit ? teaching.methods.find(method => method.id === explicit) : activeMethod.value
})
const temporary = computed(() => !!route.query.skill)
const unavailable = computed(() => temporary.value && !selectedMethod.value)
const chat = computed(() => chatSession(router, level.value, selectedMethod.value?.id ?? null, temporary.value,
  translation.value ? 'translation' : null))
const atStart = computed(() => !chat.value.messages.length && !chat.value.streaming)
const homeVisible = computed(() => !temporary.value && !translation.value &&
  (atStart.value || chat.value.onHome || !!chat.value.resume))
const canResume = computed(() => !!chat.value.resume || !atStart.value)
const showTide = computed(() => homeVisible.value && motionAllowed.value)
const composing = ref(false)
const working = computed(() => composing.value || !!chat.value.input.trim()  )
const checkingMethod = ref(false)
function destination(path: string) {
  return assistant.value && path === '/?practice=translation' ? path + '&assistant=1' : path
}
watch([chat, homeVisible], ([session, home]) => {
  if (home || !session.messages.length) {
    if (scrollEl.value) scrollEl.value.scrollTop = 0
  } else void scrollToBottom()
}, { flush: 'post' })

// Keep the current conversation in memory. A dedicated practice route needs
// a return address on the matching level's home, not a copy of its messages.
function returnHome(event?: MouseEvent) {
  event?.preventDefault()
  if (translation.value || temporary.value) {
    const method = assistant.value ? null : activeMethod.value?.id ?? null
    const home = chatSession(router, level.value, method, false)
    const query: Record<string, string> = assistant.value ? { assistant: '1' } : {}
    if (translation.value) {
      home.resume = { query: { ...query, practice: 'translation' }, label: '继续翻译练习' }
    } else if (selectedMethod.value) {
      home.resume = { query: { skill: selectedMethod.value.id }, label: '继续对话 · ' + selectedMethod.value.title }
    } else {
      home.onHome = true
    }
    void router.push({ path: '/', query })
  } else {
    chat.value.onHome = true
    if (route.path !== '/' || route.query.ask) {
      // Vue Router otherwise treats /chat and its canonical / route as duplicates.
      void router.replace({ path: '/', query: assistant.value ? { assistant: '1' } : {}, force: true })
    }
  }
  if (window.scrollY) window.scrollTo({ top: 0, behavior: motionAllowed.value ? 'smooth' : 'instant' })
}

function resumeChat() {
  const session = chat.value
  if (session.resume) {
    void router.push({ path: '/', query: session.resume.query })
  } else {
    session.onHome = false
  }
}
watch(chat, (_, previous) => {
  if (translation.value || temporary.value) previous.resume = undefined
})

function leaveMethod() {
  if (route.query.skill) void router.replace({query: { ...route.query, skill:undefined }})
  else void setTeaching(null, selectedMethod.value?.category)
}
watch(() => route.query.skill, async id => {
  checkingMethod.value = !!id
  if (!id) return
  await refreshTeaching()
  if (route.query.skill === id) checkingMethod.value = false
}, { immediate:true })
const answerBox = ref<HTMLTextAreaElement>()
const practice = [
  { path: '/wordbook', text: '背单词', hint: '词表与生词本', icon: 'M4 6h8q4 0 4 4 0-4 4-4h8v19h-8q-4 0-4 3 0-3-4-3H4zM16 10v18M8 12h4m-4 5h4m8-5h4m-4 5h4' },
  { path: '/listening', text: '听力精听', hint: '逐句对照字幕', icon: 'M4 22v-5a12 12 0 1 1 24 0v5M4 17h5v10H7a3 3 0 0 1-3-3zm24 0h-5v10h2a3 3 0 0 0 3-3zM13 16v5m3-8v11m3-8v5' },
  { path: '/translation', text: '翻译练习', hint: '热词、逐句与段落', icon: 'M3 7h16M11 3v4m5 0Q14 18 4 22m2-11q2 6 8 9m2 8 6-16 6 16m-10-5h8' },
  { path: '/pronunciation', text: '发音训练', hint: '听示范，练发音', icon: 'M11 9a5 5 0 0 1 10 0v7a5 5 0 0 1-10 0zM6 14v2a10 10 0 0 0 20 0v-2M16 26v3m-5 0h10M11 10h4m-4 4h4' },
  { path: '/writing?mode=review', text: '作文评审', hint: '多智能体评分', icon: 'M17 5H5v23h21V17M11 21l1-5L25 3l4 4-13 13zM21 7l4 4M10 24h11' },
  { path: '/games', text: '学习游戏', hint: '在游戏中练习', icon: 'M10 8h12q5 0 6 5l2 10q0 5-4 3l-5-5H11l-5 5q-4 2-4-3l2-10q1-5 6-5ZM7 15h6m-3-3v6m10-2h2m1-3h2' },
]
const starters = [
  ['系统怎么用', '第一次使用这个系统，有哪些功能？我应该从哪里开始？'],
  ['我的学习轨迹', '请回顾我最近一周的学习轨迹，告诉我练了哪些内容。'],
  ['分析能力画像', '请根据我的能力画像分析优势和薄弱项，并推荐下一步适合我的练习。'],
]
function prepare(question: string) {
  if (chat.value.input.trim()) return
  chat.value.input = question
  answerBox.value?.focus()
}

onMounted(async () => {
  const savedFx = localStorage.getItem('cet-agent-click-effect')
  if (savedFx !== null) clickEffectEnabled.value = savedFx === '1'

  // Auto-submit if the user landed here via a "问 agent" link from another
  // view (e.g. ProgressView weak list). Clear the query afterwards so a
  // page refresh doesn't re-fire the same question.
  const ask = route.query.ask
  if (!translation.value && !route.query.skill && typeof ask === 'string' && ask.trim()) {
    await refreshTeaching()
    if (translation.value || route.query.ask !== ask || route.query.skill) return
    chat.value.input = ask
    void send()
    void router.replace({ query: { ...route.query, ask: undefined } })
  } else if (chat.value.messages.length) void scrollToBottom()
})

watch(clickEffectEnabled, (v) => {
  localStorage.setItem('cet-agent-click-effect', v ? '1' : '0')
})

useClickEffect(
  () => clickEffectEnabled.value && motionAllowed.value,
  () => level.value,
)

function onLevelChange(lv: 'CET-4' | 'CET-6') {
  level.value = lv
}

const MODE_LABELS: Record<string, string> = {
  general: '自由对话',
  guide: '使用指南',
  personal: '个人学习记录',
  vocab: '词汇',
  writing: '写作',
  translation: '翻译',
  reading: '阅读',
  listening: '听力',
  study_plan: '学习规划',
  intro: '首次交互',
}
const modeLabel = computed(() =>
  chat.value.currentMode ? MODE_LABELS[chat.value.currentMode] || chat.value.currentMode : ''
)
// Parse into an inert template, then recreate only formatting nodes with no
// attributes. Links are provided separately by the site's trusted directory.
const formatting = new Set('p br hr h1 h2 h3 h4 h5 h6 strong b em i del code pre blockquote ul ol li table thead tbody tr th td'.split(' '))
function formatNode(node: Node): VNodeChild {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent
  const tag = node.nodeName.toLowerCase()
  const children = Array.from(node.childNodes, formatNode)
  return formatting.has(tag) ? h(tag, children) : children
}
const ReplyMarkdown = defineComponent({
  props: { content: { type: String, required: true } },
  setup: props => () => {
    if (!props.content) return null
    try {
      const template = document.createElement('template')
      template.innerHTML = marked.parse(props.content, { async: false })
      return formatNode(template.content)
    } catch {
      return props.content
    }
  },
})

function reset() {
  if (chat.value.streaming) return
  chat.value.onHome = false
  chat.value.resume = undefined
  chat.value.messages = []
  chat.value.input = ''
  chat.value.pending = ''
  chat.value.currentMode = null
}

async function scrollToBottom() {
  await nextTick()
  const el = scrollEl.value
  if (el && !homeVisible.value) el.scrollTop = el.scrollHeight
}

function onEnter(event: KeyboardEvent) {
  if (event.shiftKey || event.isComposing) return
  event.preventDefault()
  void send(true)
}

async function send(fromKeyboard = false) {
  const session = chat.value
  const text = session.input.trim()
  if (!text || session.streaming || unavailable.value || checkingMethod.value || teaching.busy) return
  session.onHome = false
  session.resume = undefined
  session.guided = !!session.skillId
  if (!session.skillId) session.currentMode = session.practice
  const question: Message = { role: 'user', content: text }
  const reply: Message = { role: 'assistant', content: '' }
  session.messages.push(question)
  session.input = ''
  session.pending = ''
  session.streaming = true
  scrollToBottom()
  try {
    await streamResponse(session, question, reply)
    reply.content = session.pending
  } catch (err: any) {
    // A transport error may have interrupted a private response before its metadata.
    question.local_only = reply.local_only = true
    reply.content = `**请求失败**：${err?.message || err}`
  } finally {
    reply.guided = session.guided
    if (reply.content) session.messages.push(reply)
    session.pending = ''
    session.streaming = false
    if (session === chat.value && !homeVisible.value) {
      await scrollToBottom()
      // Disabled textareas lose focus during streaming. Respect any new focus target.
      if (fromKeyboard && session === chat.value && !homeVisible.value && document.activeElement === document.body) {
        answerBox.value?.focus({ preventScroll: true })
      }
    }
  }
}
async function streamResponse(session: Chat, question: Message, reply: Message) {
  const body = {
    skill_id: session.skillId,
    messages: session.messages.map(({ role, content, local_only }) => ({ role, content, local_only })),
    mode: session.skillId ? session.currentMode : session.practice,
    level: session.level,
    ...constraints(bookFromLevel(session.level)),
  }
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)

  let failed = false
  for await (const frame of eventFrames(res.body)) {
    if (handleSseFrame(session, frame, question, reply) === 'error') failed = true
  }
  const training = session.currentMode
    ? !['general', 'guide', 'personal'].includes(session.currentMode)
    : session.guided
  if (training && !failed && session.pending.trim()) {
    trackLearning(session.practice ?? 'chat', 'complete', session.level, { mode: session.guided ? 'guided' : 'dialogue' })
  }
}

function handleSseFrame(session: Chat, raw: string, question: Message, reply: Message) {
  const lines = raw.split('\n')
  let event = 'message'
  let data = ''
  for (const line of lines) {
    if (line.startsWith('event:')) event = line.slice(6).trim()
    else if (line.startsWith('data:')) data += line.slice(5).trim()
  }
  if (!data) return
  let parsed
  try {
    parsed = JSON.parse(data)
  } catch {
    return
  }
  if (event === 'meta' && parsed) {
    if (typeof parsed.mode === 'string') session.currentMode = parsed.mode
    if (parsed.guided) session.guided = true
    reply.links = chatLinks(parsed.links)
    reply.references = readSources(parsed.references)
    if (parsed.local_only === true || parsed.mode === 'personal') {
      question.local_only = reply.local_only = true
    }
  }
  else if (event === 'delta') {
    session.pending += parsed?.text || ''
    if (session === chat.value && !homeVisible.value) void scrollToBottom()
  } else if (event === 'error') {
    session.pending += '\n\n**错误**：' + (parsed?.message || '回复失败')
    return 'error'
  }
}
</script>
<template>
  <TopNav active="chat" @level-change="onLevelChange" @home="returnHome" />
  <div class="chat-wrap" :class="{ 'start-chat': homeVisible, 'is-working': working }">
    <Transition name="chat-mark" :css="motionAllowed">
      <RhineLoop v-if="!atStart && !homeVisible" class="chat-watermark" :running="false" />
    </Transition>
    <div class="sub-header">
      <h1 class="tag-line"><span aria-hidden="true">01</span>首页</h1>
      <Transition name="chat-action" :css="motionAllowed">
        <button v-if="!homeVisible || canResume" type="button" class="chat-switch"
          :class="{ 'can-resume': homeVisible }"
          :title="homeVisible ? chat.resume?.label || '继续当前对话' : '保留对话并返回首页'"
          @click="homeVisible ? resumeChat() : returnHome()">
          <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" aria-hidden="true">
            <path d="M17 10H3m6-6-6 6 6 6"/>
          </svg>
          {{ homeVisible ? '继续对话' : '返回首页' }}
        </button>
      </Transition>
      <RouterLink v-if="selectedMethod" class="current-teacher" to="/skills">{{selectedMethod.title}}</RouterLink>
      <RouterLink v-if="selectedMethod && !temporary" class="art-link" to="/?assistant=1">自由对话</RouterLink>
      <RouterLink v-if="assistant && !translation && activeMethod" class="art-link" to="/">返回方法讲解</RouterLink>
      <button v-if="selectedMethod && !temporary" class="reset-btn" :disabled="teaching.busy" @click="leaveMethod">恢复默认讲解</button>
      <div class="controls">
        <span v-if="chat.currentMode && !homeVisible" class="mode-chip">{{ modeLabel }}</span>
        <label class="fx-toggle" title="点击页面时飘出四六级单词">
          <input type="checkbox" v-model="clickEffectEnabled" :disabled="!motionAllowed" />
          <span>点击特效</span>
        </label>
        <button class="reset-btn" :disabled="homeVisible || chat.streaming || !chat.messages.length" @click="reset">
          <svg width="15" height="15" viewBox="0 0 20 20" stroke="currentColor" fill="none" stroke-width="1.5" aria-hidden="true"><path d="M2 5h16M7 5V2h6v3M4 5l1 13h10l1-13M8 8v7m4-7v7"/></svg>清空
        </button>
      </div>
    </div>

    <main ref="scrollEl" class="messages">
      <section v-if="translation" class="method-plan translation-plan">
        <header><strong>{{ level }} · 汉译英练习</strong><RouterLink class="art-link" :to="assistant ? '/?assistant=1' : '/'">返回原对话</RouterLink></header>
        <h2 v-if="atStart">先试译，再对照</h2>
      </section>
      <div v-else-if="unavailable" role="status" class="method-plan">
        {{ checkingMethod ? '正在载入方法…' : teaching.failed ? '无法载入方法。' : '该方法未安装或已下架。' }}
        <RouterLink to="/skills">返回方法市场</RouterLink>
        <button type="button" @click="leaveMethod">返回首页</button>
      </div>
      <Transition name="chat-panel" :css="motionAllowed">
        <div v-if="homeVisible" key="home" class="chat-start">
          <section class="terminal-hero">
            <div class="welcome-head">
              <div class="welcome-level" :key="level">{{ level }}<span>AI ASSISTANT</span></div>
              <div class="terminal-label" aria-hidden="true">TERMINAL</div>
              <h2 class="welcome-title">{{ selectedMethod ? '今天想练什么？' : '今天想问什么？' }}</h2>
              <button class="study-plan" type="button" @click="chat.input.trim() ? answerBox?.focus() : planPrompt()">
                {{ chat.input.trim() ? '继续提问' : '定制复习计划' }}
                <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M3 10h14m-6-6 6 6-6 6"/></svg>
              </button>
            </div>
            <RhineLoop :class="{ 'tide-scene': showTide }" :running="showTide && !working" />
          </section>
          <HomeTask :key="level" :level="bookFromLevel(level)" @budget="dailyMinutes=$event" />
          <nav aria-label="常用练习" class="practice-links">
            <RouterLink v-for="(item,index) in practice" :key="item.path" :to="destination(item.path)" class="practice-entry">
              <span class="module-no" aria-hidden="true">MODULE 0{{ index+1 }}</span>
              <svg class="practice-symbol" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path :d="item.icon"/></svg>
              <span><strong>{{ item.text }}</strong><small>{{ item.hint }}</small></span>
              <svg class="practice-arrow" viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 16 16 4M5 4h11v11"/></svg>
            </RouterLink>
          </nav>
        </div>

        <div v-else key="conversation" class="chat-thread">
          <div v-for="(m, i) in chat.messages" :key="i" class="row" :class="m.role">
            <div v-if="m.role==='user' || m.guided" class="bubble prose plain-message">{{ m.content }}</div>
            <div v-else class="bubble prose">
              <ReplyMarkdown :content="m.content" />
              <RetrievalSources :items="m.references" />
              <nav v-if="m.links?.length" class="reply-links" aria-label="相关页面">
                <RouterLink v-for="link in m.links" :key="link.path" :to="destination(link.path)">{{ link.title }} <svg class="ht-arrow" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 16 16 4M5 4h11v11"/></svg></RouterLink>
              </nav>
            </div>
          </div>

          <div v-if="chat.streaming" class="row assistant">
            <div v-if="chat.guided" class="bubble prose plain-message">{{ chat.pending }}</div>
            <div v-else class="bubble prose"><ReplyMarkdown :content="chat.pending" /></div>
          </div>
        </div>
      </Transition>
    </main>

    <footer class="composer">
      <Transition name="chat-tools" :css="motionAllowed">
        <div v-if="homeVisible" class="suggestions">
          <template v-if="!selectedMethod">
            <button v-for="[title, question] in starters" :key="title" type="button" :disabled="!!chat.input.trim()" @click="prepare(question)">{{ title }}</button>
          </template>
          <RouterLink v-else class="art-link" to="/?assistant=1">自由对话 →</RouterLink>
          <RouterLink class="study-partner" to="/speaking" aria-label="学习伙伴">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M4 14v-2a8 8 0 0 1 16 0v3m-1 3.5c0 2-2 2.5-5 2.5M4 11H3a1 1 0 0 0-1 1v4a2 2 0 0 0 2 2h2v-7H4zm16 0h1a1 1 0 0 1 1 1v4a2 2 0 0 1-2 2h-2v-7h2zM10 10v3m4-3v3"/>
            </svg>
            学习伙伴
          </RouterLink>
        </div>
      </Transition>
      <form @submit.prevent="send()" class="composer-form">
        <textarea
          ref="answerBox"
          v-model="chat.input"
          @focus="composing = true"
          @blur="composing = false"
          @keydown.enter="onEnter"
          rows="2"
          :disabled="chat.streaming || unavailable"
          aria-label="向首页助手提问"
          :placeholder="translation ? '输入译文或提出问题…' : selectedMethod ? '输入练习问题或答案…' : '输入问题…'"
        ></textarea>
        <button type="submit" :disabled="chat.streaming || unavailable || checkingMethod || teaching.busy || !chat.input.trim()">
          <svg width="19" height="19" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" fill="none" aria-hidden="true"><path d="m3 11 18-8-7 18-3-7-8-3Zm8 3L21 3"/></svg>
          发送
        </button>
      </form>
      <p class="hint"><span>RHINE LAB &nbsp; / &nbsp; CET AGENT V2.1</span></p>
    </footer>
  </div>
</template>
<style src="./chatDesk.css"></style>
<style scoped>
.plain-message { white-space:pre-wrap; overflow-wrap:anywhere; }
.current-teacher { color:var(--cet-brand-deep); background:var(--cet-brand-tint); border-radius:10px; font-size:14px; padding:6px 12px; max-width:22em; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; margin-right:auto; }
.method-plan { position:relative; z-index:1; width:100%; flex:none; box-sizing:border-box; color:var(--cet-ink); border-radius:18px; background:var(--cet-surface); padding:clamp(16px,3vw,36px); border:1px solid var(--cet-line); }
.method-plan header { display:flex; align-items:center; justify-content:space-between; }
.method-plan h2 { font-size:clamp(22px,3vw,34px); margin:12px 0 5px; }
.method-plan button { border:1px solid var(--cet-line); border-radius:12px; background:var(--cet-surface); color:var(--cet-text); padding:10px 14px; text-align:left; font:inherit; font-size:14px; cursor:pointer; }
</style>
