<script setup lang="ts">
import { computed, nextTick, ref, watch, inject, defineAsyncComponent } from 'vue'
import RhineIcon from '@/components/RhineIcon.vue'
import TopNav from '@/components/TopNav.vue'
import { dateLabel, modes, usePractice } from './translation/practice'
import { translationMethod } from './translation/translationMethod'
import { methodFor } from '@/composables/teaching'

import { takeSubmission } from '@/composables/examTransfer'
import { routerKey } from 'vue-router'
import { bookFromLevel } from '@/composables/vocabSession'

const TranslationTree = defineAsyncComponent(() => import('./translation/TranslationTree.vue'))
const nav = ref<InstanceType<typeof TopNav> | null>(null)
const router = inject(routerKey, null)
const {
  flush, level, topic, topics, mode, isTerm, isPassage, isAI, questions, index, question, itemAt, item, completed,
  last, exact, running, clock, busy, error, topicInput, material, tools, history, savedOnly, saveFailed, hints,
  newsOpen, news, search, closeSearch, guidance,
  changeLevel, selectTopic, selectMode, go, removeTopic, clearLocal, reveal, hint, submit, retry, startTimer, generate, review, cancel
} = usePractice()

const sequence = (n: number) => String(n).padStart(2, '0')
const chars = computed(() => (question.value.zh.match(/[一-鿿]/g) || []).length)
const words = computed(() => item.value.draft.trim().split(/\s+/).filter(Boolean).length)
const feedback = computed(() => item.value.submitted ? last.value?.feedback : undefined)
const score = computed(() => {
  const f = feedback.value
  return f ? f.meaning + f.vocabulary + f.grammar + f.flow : 0
})
const example = computed(() => topic.value.sentences.find(line => line.zh.includes(question.value.zh)))
const selectedMethod = computed(() => methodFor('翻译'))
const methodNote = computed(() => {
  if (running.value || !(item.value.hints || item.value.revealed) || !selectedMethod.value) return
  const submitted = last.value?.answer === item.value.draft.trim() ? last.value : undefined
  return translationMethod({
    zh: question.value.zh,
    term: isTerm.value,
    context: isTerm.value ? example.value?.zh : undefined,
    focus: [...topic.value.sentences.map(s => s.focus || ''), ...topic.value.terms.map(t => t.zh)],
    answer: submitted?.answer,
    changes: submitted?.feedback?.changes,
  })
})
const starred = computed(() => questions.value.flatMap((_,i) => itemAt(i)?.stars ? [i] : []))
const rows = computed(() => questions.value.map((q,i) => ({q,i,e:itemAt(i)})).filter(row => !savedOnly.value || row.e?.stars))
const next = computed(() => {
  const indices = rows.value.map(row => row.i)
  const remaining = indices.filter(i => i !== index.value && !itemAt(i)?.attempts.length)
  return remaining.find(i => i > index.value) ?? remaining[0] ?? indices.find(i => i > index.value)
})
const modeLabel = computed(() => modes.find(m => m.id === mode.value)!)
const levelName = computed(() => level.value === 'CET-4' ? '四级' : '六级')
const sourceName = computed(() => topic.value.paper ? levelName.value + '真题' : isAI.value ? 'AI 生成练习' : '内置模拟题')
const groups = computed(() => [
  { label: levelName.value + '历年真题', entries: topics.value.filter(t => t.paper) },
  { label: '自建专题', entries: topics.value.filter(t => t.id.startsWith('ai-')) },
  { label: '内置模拟题', entries: topics.value.filter(t => !t.paper && !t.id.startsWith('ai-')) }
].filter(g => g.entries.length))
const dialog = ref<HTMLDialogElement | null>(null)
const decision = ref<'finish' | 'clear' | 'remove'>('finish')
const confirmation = computed(() => {
  if (decision.value === 'clear') return {
    title: '清除' + levelName.value + '翻译记录？',
    text: '这会删除本机保存的' + levelName.value + '翻译草稿、思维树、作答记录、收藏和 AI 专题。已同步的学习轨迹会保留在进度页。', action: '确认清除'
  }
  if (decision.value === 'remove') return {
    title: '删除自建专题？',
    text: '「' + topic.value.topic + '」和它在本机的草稿、译文及收藏将一并删除，删除后无法恢复。', action: '确认删除'
  }
  return {
    title: '提前结束计时？',
    text: '当前译文将被锁定，你可以查看参考译文。空白作答不会计入完成次数。', action: '结束并交卷'
  }
})
function ask(kind: typeof decision.value) {
  decision.value = kind
  nextTick(() => dialog.value?.showModal())
}
function confirmAction() {
  dialog.value?.close()
  if (decision.value === 'clear') { toggleTree(false); clearLocal() }
  else if (decision.value === 'remove') removeTopic()
  else if (running.value) checkAnswer(true)
}
watch(running, value => {
  if (!value && decision.value === 'finish' && dialog.value?.open) dialog.value.close()
})
function focusBoard() {
  nextTick(() => document.querySelector('.tr-board')?.scrollIntoView?.({block:'start'}))
}
function jump(i: number) {
  go(i)
  if (window.matchMedia?.('(max-width: 780px)').matches) focusBoard()
}
function scrollSolution() {
  nextTick(() => document.querySelector('.tr-solution')?.scrollIntoView?.({block:'start'}))
}
function checkAnswer(expired = false) {
  submit(expired)
  if (item.value.submitted) scrollSolution()
}
function advance() {
  if (next.value != null) go(next.value)
  else if (isTerm.value) selectMode('sentence')
  else selectMode('passage', true)
  focusBoard()
}
function another() {
  closeSearch()
  tools.value = true
  if (!topicInput.value.trim()) topicInput.value = topic.value.topic
  nextTick(() => document.querySelector<HTMLInputElement>('.tr-maker input')?.focus())
}
// The tree is a workspace over the current exercise. Keep the notebook's
// underlying mode intact so switching back restores that exact question.
const treeOpen = ref(false)
const treeSource = ref('')
const examDraft = ref<ReturnType<typeof takeSubmission>>()
const tabKey = 'cet:translation:active'
function toggleTree(open: boolean, source = '') {
  if (!open) examDraft.value = undefined
  treeOpen.value = open
  treeSource.value = source
  try {
    if (open) sessionStorage.setItem(tabKey, 'tree')
    else sessionStorage.removeItem(tabKey)
  } catch { /* tab persistence is optional */ }
}
function openTree(withPassage = false) {
  if (treeOpen.value || running.value || busy.value) return
  flush()
  toggleTree(true, withPassage && isPassage.value && item.value.submitted ? question.value.zh : '')
}
function showPractice(next: typeof mode.value) {
  toggleTree(false)
  selectMode(next)
}
watch(level, () => { examDraft.value = undefined; treeSource.value = '' })
watch(running, value => { if (value) toggleTree(false) })
try {
  if (!running.value && !router?.currentRoute.value.query.train && sessionStorage.getItem(tabKey) === 'tree')
    toggleTree(true)
} catch { /* session storage unavailable */ }
watch(() => router?.currentRoute.value.query.train, train => {
  if (!router || train !== 'tree') return
  const { query, path } = router.currentRoute.value
  if (running.value) guidance.value = '请先完成当前限时段落。'
  else if (query.from === 'exam') {
    const entry = takeSubmission('translation', bookFromLevel(level.value))
    if (entry) {
      flush()
      examDraft.value = entry
      toggleTree(true, entry.prompt)
    } else openTree()
  } else openTree(query.from === 'passage')
  const clean = { ...query }
  delete clean.train
  delete clean.from
  void router.replace({path,query:clean})
}, {immediate:true})
</script>

<template>
  <TopNav ref="nav" active="translation" :level-lock="running ? '限时练习结束后可以切换级别' : undefined" @level-change="changeLevel" />
  <main class="tr">
    <header class="tr-top">
      <div class="tr-title"><h1>翻译训练</h1><span class="mono" aria-hidden="true">TRANSLATION</span></div>
      <div class="tr-utils">
        <a class="rl-action" href="#/?practice=translation">
          <svg class="tr-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-8l-6 3v-4a3 3 0 0 1-1-2V7a3 3 0 0 1 3-3Z"/><path d="M8 9h8M8 13h5"/></svg>
          翻译对话
        </a>
        <button class="tr-erase" :disabled="running || !!busy" @click="ask('clear')">
          <svg class="tr-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/></svg>
          清除本机记录
        </button>
      </div>
    </header>
    <nav class="tr-nav" aria-label="翻译训练">
      <button v-for="(m,i) in modes" :key="m.id" :aria-pressed="!treeOpen && m.id === mode" :disabled="running" @click="showPractice(m.id)">
        <span class="mono">{{ sequence(i+1) }}</span><b>{{ m.name }}</b><small aria-hidden="true">{{ m.en }}</small>
      </button>
      <button type="button" class="tr-tree" :aria-pressed="treeOpen" :disabled="running || !!busy" @click="openTree()">
        <span class="mono">04</span><b>全文思维树</b>
        <small aria-hidden="true">TREE</small>
      </button>
    </nav>

    <TranslationTree v-if="treeOpen" :key="level" :book="bookFromLevel(level)" :source="treeSource" :exam-draft="examDraft"
      @settings="nav?.openModelSettings()" />
    <template v-else>
    <p v-if="guidance"  class="tr-guidance" role="status">{{ guidance }} <button class="tr-link" @click="guidance=''">知道了</button></p>
    <div class="tr-topic">
      <div class="tr-selector">
        <span class="mono">{{ level }}</span>
        <select :value="topic.id" :disabled="running || !!busy" aria-label="训练专题" @change="selectTopic(($event.target as HTMLSelectElement).value)">
          <optgroup v-for="group in groups" :key="group.label" :label="group.label">
            <option v-for="t in group.entries" :key="t.id" :value="t.id">{{ t.topic }} · {{ t.paper ? t.paper.year + '.' + sequence(t.paper.month) + '（' + t.paper.set + '）' : t.category }}</option>
          </optgroup>
        </select>
        <svg class="tr-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
      </div>
      <button class="tr-search" :disabled="running || !!busy" :aria-expanded="newsOpen" @click="search">
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="m12.5 12.5 5.5 5.5"/></svg>
        搜索主题
      </button>
      <button class="tr-link tr-custom" :aria-expanded="tools" :disabled="running || !!busy" @click="closeSearch(); tools = !tools">
        <svg class="tr-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/><path v-if="!tools" d="M12 5v14"/></svg>
        {{ tools ? '收起出题' : '自定义出题' }}
      </button>
      <button v-if="isAI" class="tr-erase" :disabled="running || !!busy" @click="ask('remove')">删除专题</button>
    </div>
    <section v-if="newsOpen" class="tr-maker tr-news" aria-label="时政热点">
      <div class="tr-label">
        <b>时政热点 <span class="mono"> / 近 7 天</span></b>
        <button class="tr-link" @click="closeSearch">{{ busy ? '取消' : '收起' }}</button>
      </div>
      <p v-if="busy==='search'" role="status">正在检索中国新闻网…</p>
      <template v-else-if="news">
        <h2>{{ news.topic }}</h2>
        <a class="rl-action" :href="news.source.url" target="_blank" rel="noopener noreferrer">中国新闻网 · {{ news.source.date }}　{{ news.source.title }}</a>
        <p v-if="busy==='generate'" role="status">正在生成并校验热词、句子和段落…</p>
        <div v-else class="tr-actions">
          <button @click="search">换一个</button>
          <button class="tr-primary" @click="generate(news)">生成专题</button>
        </div>
      </template>
      <p v-if="error" class="tr-error" role="alert">{{ error }}</p>
    </section>
    <p v-else-if="topic.source && !tools" class="tr-citation">
      <a class="rl-action" :href="topic.source.url" target="_blank" rel="noopener noreferrer">题材来源 · 中国新闻网 · {{ topic.source.date }}　{{ topic.source.title }}</a>
    </p>
    <form v-if="tools" class="tr-maker" @submit.prevent="generate()">
      <label>自定义主题
        <input v-model="topicInput" :disabled="!!busy" maxlength="80" required placeholder="例如新能源车出海、乡村振兴">
      </label>
      <label>补充材料（选填）
        <textarea v-model="material" :disabled="!!busy" rows="3" maxlength="2400" placeholder="粘贴新闻摘要、事实或考点。生成时不会联网核实材料。" />
      </label>
      <div class="tr-actions">
        <p>主题与材料将发送至文本模型。</p>
        <button v-if="busy === 'generate'" type="button" @click="cancel">取消生成</button>
        <button v-else class="tr-primary" type="submit" :disabled="!topicInput.trim() || !!busy">AI 生成专题</button>
      </div>
      <p v-if="busy === 'generate'" role="status">正在生成并校验正文长度与热词…</p>
      <p v-if="error" class="tr-error" role="alert">{{ error }}</p>
    </form>
    <p v-if="saveFailed" role="alert" class="tr-error">浏览器存储不可用或已满，本次记录可能无法保留。</p>

    <div class="tr-grid" :class="{ 'tr-wide': isPassage }">
      <section class="tr-board" :key="level + topic.id + mode + index">
        <header class="tr-head">
          <div class="tr-id">
            <RhineIcon name="page" />
            <b>{{ sourceName }}</b>
            <span v-if="isPassage">{{ topic.paper ? topic.category : topic.topic }}</span>
            <span v-else><span class="tr-mode">{{ modeLabel.name }}</span> <strong class="mono">{{ sequence(index+1) }} / {{ sequence(questions.length) }}</strong></span>
          </div>
          <span v-if="running" class="tr-clock mono" role="timer">{{ clock }}</span>
          <button v-else-if="isPassage && !item.submitted && !item.revealed && !item.draft && !item.hints" class="tr-timer" @click="startTimer">
            <svg class="tr-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/></svg>
            开始限时 30 分钟
          </button>
          <button v-else-if="!isPassage" class="tr-star" :aria-pressed="item.stars" @click="item.stars = !item.stars">
            <svg class="tr-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.8 5.8 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.7l6.2-.9Z"/></svg>
            {{ item.stars ? '已收藏' : '收藏' }}
          </button>
          <span v-else>{{ item.deadline ? '限时练习' : '自由练习' }}</span>
        </header>
        <div class="tr-task" :class="{ 'tr-split': isPassage }">
          <div class="tr-source">
            <div class="tr-kicker">{{ isTerm ? '中文热词' : isPassage ? '中文原文' : '待译原句' }} <span v-if="isPassage" class="mono"> / {{ chars }} 字</span></div>
            <h2 :class="{ 'tr-word': isTerm }">{{ question.zh }}</h2>
            <p v-if="isTerm" class="tr-context">在「{{ topic.topic }}」语境中，如何用英语表达？</p>
            <p v-if="isPassage && (topic.paper || running)" class="tr-context"><template v-if="topic.paper">原卷第 {{ topic.paper.page }} 页 · 英文为教学参考。</template><template v-if="running">离开页面后仍会计时，到时自动交卷。</template></p>
          </div>
          <form class="tr-compose" @submit.prevent="checkAnswer()">
            <div class="tr-label">
              <label for="tr-answer">我的译文</label>
              <span class="mono">{{ words }} {{ words === 1 ? 'word' : 'words' }}</span>
            </div>
            <input v-if="isTerm" id="tr-answer" v-model="item.draft" type="text" lang="en" spellcheck="false" autocomplete="off" maxlength="200" :readonly="item.submitted" placeholder="输入英文单词或短语">
            <textarea v-else id="tr-answer" v-model="item.draft" lang="en" :spellcheck="!running" :rows="isPassage ? 10 : 4" maxlength="3500" :readonly="item.submitted" placeholder="英文译文" />
            <div v-if="item.hints && !item.submitted && !running" class="tr-hints">
              <p v-if="methodNote && !item.revealed" class="tr-method"><strong>{{ methodNote.title }}</strong> {{ methodNote.text }}</p>
              <p v-for="(hint,i) in hints.slice(0,item.hints)" :key="i">提示 {{ i+1 }}　{{ hint }}</p>
            </div>
            <div v-if="!item.submitted && !item.revealed" class="tr-actions">
              <template v-if="!running">
                <button type="button" :disabled="item.hints >= hints.length" @click="hint">{{ selectedMethod && !item.hints ? selectedMethod.title + ' · ' : '' }}提示 {{ item.hints }}/{{ hints.length }}</button>
                <button type="button" class="tr-link" @click="reveal(); scrollSolution()">{{ isTerm ? '查看释义' : '查看参考' }}</button>
              </template>
              <button v-else type="button" @click="ask('finish')">结束计时</button>
              <button class="tr-primary" type="submit" :disabled="!item.draft.trim()">{{ isTerm ? '核对答案' : running ? '交卷' : '提交译文' }}</button>
            </div>
            <div v-else-if="!item.submitted" class="tr-actions">
              <button type="button" @click="retry(); focusBoard()">隐藏参考重练</button>
              <button class="tr-primary" type="submit" :disabled="!item.draft.trim()">提交练习</button>
            </div>
          </form>
        </div>
        <section v-if="item.revealed" class="tr-solution">
          <div class="tr-label">
            <b v-if="item.submitted && item.draft.trim()" :class="{ 'tr-ok': exact }">{{ exact ? '与参考译文一致' : isTerm ? '不同表达，请核对语义' : '已提交 · 对照译文' }}</b>
            <b v-else>参考学习 · 未计独立作答</b>
            <span v-if="item.submitted && last">{{ last.assisted ? '辅助 / 重练' : '独立作答' }}</span>
          </div>
          <p v-if="item.expired" role="status">计时已结束，已保留作答内容。</p>
          <p v-if="methodNote && !feedback" class="tr-method"><strong>{{ methodNote.title }}</strong> {{ methodNote.text }}</p>
          <div class="tr-reference">
            <h3>{{ topic.paper ? '教学参考译文' : '参考译文' }}</h3>
            <button v-if="isPassage && item.submitted && !running" type="button" class="tr-tree-action" :disabled="!!busy" @click="openTree(true)">
              <svg class="tr-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 7v5M5 16v-4h14v4"/><rect x="9" y="2" width="6" height="5" rx="1"/><rect x="2" y="16" width="6" height="5" rx="1"/><rect x="16" y="16" width="6" height="5" rx="1"/></svg>
              全文思维树 · 用本段推演
            </button>
          </div>
          <p class="tr-english" lang="en">{{ question.en }}</p>
          <p v-if="question.note">{{ question.note }}</p>
          <div v-if="isTerm && example" class="tr-example"><b>语境例句</b><p>{{ example.zh }}</p><p lang="en">{{ example.en }}</p></div>
          <details v-if="isPassage">
            <summary>逐句对照与翻译提示</summary>
            <div v-for="s in topic.sentences" :key="s.zh" class="tr-example"><b>{{ s.zh }}</b><p lang="en">{{ s.en }}</p><p>{{ s.note }}</p></div>
          </details>
          <div v-if="item.submitted && last && !feedback" class="tr-actions">
            <p>AI 批改会将原文、参考译文和你的作答发送给文本模型。开启学习轨迹后，进度页只记录分项分数和问题类型。</p>
            <button v-if="busy === 'review'" @click="cancel">取消批改</button>
            <button v-else :disabled="!!busy" @click="closeSearch(); tools=false; review()">{{ isTerm ? 'AI 判断其他译法' : 'AI 批改' }}</button>
          </div>
          <p v-if="busy==='review'" role="status">正在核对信息、语义与表达…</p>
          <p v-if="error && !tools && !newsOpen" class="tr-error" role="alert">{{ error }}</p>
          <section v-if="feedback" class="tr-feedback">
            <header class="tr-label"><b>AI 批改</b><strong v-if="isPassage">模拟评分 {{ score }} / 15</strong></header>
            <p v-if="isPassage">信息 {{ feedback.meaning }}/6　用词 {{ feedback.vocabulary }}/3　语法 {{ feedback.grammar }}/3　衔接 {{ feedback.flow }}/3</p>
            <p>{{ feedback.summary }}</p>
            <p v-if="methodNote" class="tr-method"><strong>{{ methodNote.title }}</strong> {{ methodNote.text }}</p>
            <div v-for="(c,i) in feedback.changes" :key="i" class="tr-change">
              <b>{{ c.kind }}</b> {{ c.quote || '遗漏信息' }}　建议改为 {{ c.suggestion }}<p>{{ c.reason }}</p>
            </div>
            <b>建议改译</b><p lang="en">{{ feedback.improved }}</p>
            <p class="tr-context" v-if="feedback.recorded"><a class="rl-action" href="#/progress?tab=profile&metric=translation">查看翻译画像</a></p>
          </section>
          <div class="tr-actions">
            <button v-if="item.submitted" @click="retry(); focusBoard()">重新翻译</button>
            <button v-if="isPassage" class="tr-primary" :disabled="!!busy" @click="another">自定义新题</button>
            <button v-else class="tr-primary" @click="advance">{{ next != null ? '下一题' : isTerm ? '进入逐句训练' : '进入段落实战' }}</button>
          </div>
        </section>
        <footer v-if="item.attempts.length && !running" class="tr-footer">
          <button class="tr-link" :aria-expanded="history" @click="history=!history">{{ history ? '收起' : '查看' }}本题记录 ({{ item.attempts.length }})</button>
        </footer>
        <div v-if="history && !running" class="tr-history">
          <article v-for="(a,i) in item.attempts" :key="a.at">
            <b>{{ i ? '重译' : '首译' }} · {{ dateLabel(a.at) }} · {{ a.assisted ? '辅助 / 重练' : '独立' }}{{ a.timed ? ' · 限时' : '' }}</b>
            <p lang="en">{{ a.answer }}</p>
            <details v-if="a.feedback"><summary>本次批改</summary><p>{{ a.feedback.summary }}</p><p>{{ a.feedback.improved }}</p></details>
          </article>
        </div>
      </section>

      <aside v-if="!isPassage" class="tr-index">
        <header><b>{{ isTerm ? '专题热词' : '原句目录' }}</b><span class="mono">{{ completed }} / {{ questions.length }}</span></header>
        <div class="tr-meter"><i v-for="(_,i) in questions" :key="i" :class="{ filled:itemAt(i)?.attempts.length }" /></div>
        <div class="tr-filters">
          <button :aria-pressed="!savedOnly" @click="savedOnly=false">全部</button>
          <button :aria-pressed="savedOnly" @click="savedOnly=true">已收藏 ({{ starred.length }})</button>
        </div>
        <button v-for="{q,i,e} in rows" :key="i" class="tr-row" :aria-current="index===i ? 'step' : undefined" @click="jump(i)">
          <span class="mono">{{ sequence(i+1) }}</span><span>{{ q.zh }}</span>
          <small>{{ e?.stars ? '★ ' : '' }}{{ e?.attempts.length ? '已练' : e?.draft ? '草稿' : e?.revealed ? '已看' : '未练' }}</small>
        </button>
        <p v-if="!rows.length">暂无收藏。</p>
        <button v-if="completed === questions.length" class="tr-link tr-continue" @click="selectMode(isTerm ? 'sentence' : 'passage', true); focusBoard()">{{ isTerm ? '进入逐句训练' : '进入段落实战' }}</button>
      </aside>
    </div>
    </template>
    <dialog ref="dialog" class="tr-dialog" aria-labelledby="tr-dialog-title" aria-describedby="tr-dialog-text">
      <h2 id="tr-dialog-title">{{ confirmation.title }}</h2>
      <p id="tr-dialog-text">{{ confirmation.text }}</p>
      <div class="tr-actions">
        <button type="button" autofocus @click="dialog?.close()">取消</button>
        <button type="button" class="tr-primary" :class="{ 'tr-destructive': decision !== 'finish' }" @click="confirmAction">{{ confirmation.action }}</button>
      </div>
    </dialog>
  </main>
</template>

<style scoped src="./translation/translation.css"></style>
<style scoped>
.tr-method { overflow-wrap: anywhere; line-height: 1.7; }
.tr-method strong { margin-inline-end: 6px; color: var(--rl-link); font-weight: 600; }
.tr-solution .tr-method { border-inline-start: 3px solid var(--rl-link); padding-inline-start: 12px; margin-block: 14px; }
</style>
