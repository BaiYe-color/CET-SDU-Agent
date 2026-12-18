<script setup lang="ts">
import { computed, ref } from 'vue'
import { personal, type Overview, type Settings } from '@/api/personal'
import { levelName, modules, studyDay } from './overview'

const props = defineProps<{ data: Overview }>()
const emit = defineEmits<{ (e:'changed', text: string, resetMinutes?: boolean): void }>()
const envelope = props.data.settings
const initial = envelope.settings
const form = ref<Settings>({ ...initial, focus: [...initial.focus] })
const focusAreas = ['vocab','reading','listening','writing','translation','speaking','pronunciation','exam']
const pending = ref(false)
const confirming = ref(false)
const error = ref('')
const dirty = computed(() => JSON.stringify(form.value) !== JSON.stringify(initial))
const level = props.data.level
async function run(action: () => Promise<void>) {
  if (pending.value) return
  error.value = ''
  pending.value = true
  try {
    await action()
  } catch (cause) {
    error.value = cause instanceof Error && /^(信息已|请检查)/.test(cause.message) ? cause.message : '操作未成功，请稍后重试。'
  } finally {
    pending.value = false
  }
}
function save(){
  void run(async () => {
    const fields = form.value
    if (!Number.isInteger(fields.daily_minutes)) throw new Error('请检查每日学习时间。')
    const saved = await personal.update({
      ...fields, exam_date: fields.exam_date || null, target_score: fields.target_score || null,
      interests: fields.interests.trim()
    }, envelope.version)
    window.dispatchEvent(new CustomEvent('cet-learning-settings', {detail:{ tracking:saved.settings.tracking }}))
    emit('changed','目标与偏好已保存。',fields.daily_minutes !== initial.daily_minutes)
  })
}
function dismiss(id: string){
  void run(async () => {
    await personal.dismiss(level,id)
    emit('changed','已忽略该条学习线索，原始练习和评分保留。')
  })
}
function erase(){
  void run(async () => {
    await personal.erase(level)
    window.dispatchEvent(new CustomEvent('cet-learning-cleared',{detail:{level}}))
    confirming.value = false
    emit('changed','已清除本浏览器在当前级别的补充轨迹和推荐记录，原练习记录保留。')
  })
}
</script>

<template>
  <div v-if="error" role="alert" class="lr-notice">{{ error }}</div>
  <div class="lr-grid lr-settings">
    <form class="lr-panel" @submit.prevent="save">
      <div class="lr-row"><h2>目标与偏好</h2><span class="lr-note">{{ envelope.source==='default' ? '当前为默认值' : '已保存的目标' }}</span></div>
      <p>这里设置长期目标。顶部的 {{ levelName(level) }} 只决定当前查看的记录。</p>
      <fieldset :disabled="pending">
        <div class="lr-fields">
          <label>目标级别<select v-model="form.target_level"><option value="cet4">CET-4</option><option value="cet6">CET-6</option></select></label>
          <label>每日时间（分钟）<input type="number" v-model.number="form.daily_minutes" min="5" max="240" step="1" required></label>
          <label>考试日期（选填）<input v-model="form.exam_date" type="date"></label>
          <label>目标分（选填）<input type="number" v-model.number="form.target_score" min="1" max="710" step="1" placeholder="1 至 710"></label>
        </div>
        <fieldset><legend>优先训练方向</legend>
          <div class="lr-choices"><label v-for="id in focusAreas" :key="id"><input v-model="form.focus" type="checkbox" :value="id">{{ modules[id] }}</label></div>
        </fieldset>
        <label>反馈风格<select v-model="form.feedback_style"><option value="concise">简明</option><option value="detailed">详细</option></select></label>
        <label>感兴趣的题材（选填）<input v-model="form.interests" maxlength="300" placeholder="例如环境、历史、校园生活"></label>
        <div class="lr-divider">
          <label class="lr-check"><input type="checkbox" v-model="form.personalized">根据近期学习记录推荐练习</label>
          <label class="lr-check"><input type="checkbox" v-model="form.tracking">记录补充学习轨迹</label>
          <p class="lr-note">包括练习断点、提示使用和推荐反馈。关闭后，原有作答和评分仍由各模块保存。</p>
          <label class="lr-check"><input type="checkbox" v-model="form.ai_memory">允许 AI 在首页学习问答、普通辅导和学习计划中使用学习摘要</label>
          <p v-if="form.ai_memory && !form.personalized" class="lr-note">已关闭个性化推荐，当前不会向 AI 补充学习摘要。</p>
          <p class="lr-note">授权后，模型可接收各级别的目标、近期练习摘要和分项表现。摘要不含答题原文、录音和兴趣。</p>
        </div>
        <button type="submit" class="lr-main" :disabled="!dirty">{{ pending ? '正在处理…' : '保存设置' }}</button>
      </fieldset>
    </form>
    <div class="lr-stack">
      <section class="lr-panel">
        <div class="lr-row"><h2>学习记忆</h2><span class="lr-note">{{ levelName(level) }}</span></div>
        <p>这些线索来自学习记录，可逐条忽略。已录入的评分不会随之改变。</p>
        <article v-for="memory in data.memories" :key="memory.id" class="lr-entry">
          <div class="lr-row"><strong>{{ modules[memory.module] || '学习线索' }}</strong><span class="lr-meta">{{ studyDay(memory.at) }}</span></div>
          <p>{{ memory.text }}</p>
          <div class="lr-row">
            <span class="lr-note">{{ modules[memory.source] || memory.source }}</span>
            <button :disabled="pending || dirty" @click="dismiss(memory.id)">忽略</button>
          </div>
        </article>
        <p v-if="!data.memories.length" class="lr-note">当前还没有可管理的学习线索。</p>
      </section>
      <section class="lr-panel">
        <h3>清除补充轨迹</h3>
        <p>清除本浏览器在 {{ levelName(level) }} 的补充轨迹、推荐与复测记录、已忽略的提示。原始答题、批改、背词计划及全局设置保留。</p>
        <p v-if="dirty" class="lr-note">请先保存上方设置，再管理学习记录。</p>
        <button v-if="!confirming" :disabled="pending || dirty" @click="confirming=true">清除本级别补充轨迹…</button>
        <div v-else role="group" aria-label="确认清除">
          <p>清除后无法撤销。确认继续吗？</p>
          <div class="lr-actions"><button :disabled="pending" @click="confirming=false">取消</button><button class="lr-danger" :disabled="pending || dirty" @click="erase">确认清除 {{ levelName(level) }}</button></div>
        </div>
      </section>
    </div>
  </div>
</template>
