<script setup lang="ts">
import { listeningSections } from '@/utils/listeningSections'
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import {
  generateListening,
  LISTENING_TAG_VOCAB,
  SECTION_ICON,
  SECTION_LABEL,
  type Level,
  type PassageDto,
  type Section,
} from '@/api/listening'

const visible = defineModel<boolean>({ default: false })
const props = defineProps<{ level: Level }>()
const emit = defineEmits<{ (e: 'created', p: PassageDto): void }>()

const SECTIONS = computed(() => listeningSections[props.level])

const section = ref<Section>('passage')
const topicTag = ref<string | null>(null)
const sceneHint = ref('')
const loading = ref(false)

const levelLabel = computed(() => props.level === 'cet4' ? 'CET-4' : 'CET-6')

watch([visible, () => props.level], ([v]) => {
  if (v) {
    section.value = 'passage'
    topicTag.value = null
    sceneHint.value = ''
  }
})

async function onSubmit() {
  if (loading.value) return
  loading.value = true
  try {
    const passage = await generateListening({
      level: props.level,
      section: section.value,
      topic_tag: topicTag.value || undefined,
      scene_hint: sceneHint.value.trim() || undefined,
    })
    if (passage.level !== props.level) return
    if (visible.value) ElMessage.success('题目已就绪。')
    emit('created', passage)
    visible.value = false
  } catch (e: any) {
    ElMessage.error(`生成失败：${e?.message || e}`)
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <el-dialog
    v-model="visible"
    title="AI 生成听力题"
    width="560px"
    :close-on-click-modal="!loading"
    :close-on-press-escape="!loading"
    :show-close="!loading"
  >
    <div class="gen-form">
      <div class="gen-row">
        <span class="gen-label">难度</span>
        <span class="gen-value">{{ levelLabel }}</span>
      </div>

      <div class="gen-row">
        <span class="gen-label">题型</span>
        <div class="gen-chips">
          <button
            v-for="sec in SECTIONS"
            :key="sec"
            class="gen-chip"
            :class="{ active: section === sec }"
            :disabled="loading"
            @click="section = sec"
          >{{ SECTION_ICON[sec] }} {{ SECTION_LABEL[sec] }}</button>
        </div>
      </div>

      <div class="gen-row">
        <span class="gen-label">主题</span>
        <div class="gen-chips">
          <button
            class="gen-chip"
            :class="{ active: topicTag === null }"
            :disabled="loading"
            @click="topicTag = null"
          >不限</button>
          <button
            v-for="tag in LISTENING_TAG_VOCAB"
            :key="tag"
            class="gen-chip"
            :class="{ active: topicTag === tag }"
            :disabled="loading"
            @click="topicTag = tag"
          >{{ tag }}</button>
        </div>
      </div>

      <div class="gen-row gen-row-stack">
        <span class="gen-label">场景提示（可选）</span>
        <el-input
          v-model="sceneHint"
          type="textarea"
          :rows="3"
          maxlength="200"
          show-word-limit
          placeholder="如：宿舍室友讨论选课；一则关于电动车续航的短新闻"
          :disabled="loading"
        />
      </div>

    </div>

    <template #footer>
      <el-button :disabled="loading" @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="loading" @click="onSubmit">
        {{ loading ? '生成中…' : '生成' }}
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.gen-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.gen-row {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}
.gen-row-stack {
  flex-direction: column;
  gap: 6px;
}
.gen-label {
  color: var(--cet-muted);
  font-size: 13px;
  min-width: 78px;
  padding-top: 4px;
}
.gen-value {
  color: var(--cet-ink);
  font-size: 14px;
  padding-top: 3px;
}
.gen-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  flex: 1;
}
.gen-chip {
  border: 1px solid var(--cet-line);
  background: var(--cet-surface);
  color: var(--cet-text);
  padding: 4px 12px;
  border-radius: 999px;
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s;
}
.gen-chip:hover:not(:disabled) { border-color: var(--cet-brand); color: var(--cet-brand-deep); }
.gen-chip.active {
  background: var(--cet-brand);
  color: var(--cet-brand-fg);
  border-color: var(--cet-brand);
}
.gen-chip:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.gen-note {
  color: var(--cet-muted);
  font-size: 12px;
  margin: 4px 0 0;
}
</style>
