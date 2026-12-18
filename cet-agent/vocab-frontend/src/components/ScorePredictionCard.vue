<script setup lang="ts">
import { computed } from 'vue'
import type { ScorePredictionDto } from '@/api/vocab'

const props = defineProps<{
  level: ScorePredictionDto['level']
  prediction: ScorePredictionDto | null
  loading: boolean
  failed: boolean
}>()

const levelLabel = computed(() => props.level === 'cet6' ? 'CET-6' : 'CET-4')
const readingNeeded = computed(() => props.prediction
  ? Math.max(0, props.prediction.min_reading_questions - props.prediction.reading.total)
  : 0)

function accuracy({ correct, total }: ScorePredictionDto['reading']) {
  return total ? `${Math.round(100 * correct / total)}%` : '—'
}
</script>

<template>
  <section class="prediction" aria-labelledby="prediction-title" :aria-busy="loading">
    <header class="prediction-head">
      <h2 id="prediction-title">考试报告</h2>
      <span>{{ levelLabel }}<template v-if="prediction"> · 最近 {{ prediction.days }} 天</template></span>
    </header>

    <p v-if="loading" class="prediction-status" role="status">正在汇总近期练习…</p>
    <p v-else-if="failed" class="prediction-status" role="status">考试报告未加载，请刷新重试。</p>
    <template v-else-if="prediction">
      <div class="prediction-main">
        <div v-if="prediction.score" class="prediction-result">
          <span class="result-label">笔试估分范围</span>
          <div class="score-line">
            <strong>{{ prediction.score.lower }}–{{ prediction.score.upper }}</strong>
            <span>／{{ prediction.max_score }} 分</span>
          </div>
        </div>
        <div v-else class="prediction-result prediction-insufficient">
          <strong>分项观察</strong>
          <p>缺少可验证的总分换算依据，暂不预测笔试总分。</p>
          <RouterLink v-if="readingNeeded" class="art-link" to="/reading">补充阅读样本</RouterLink>
        </div>

        <dl class="prediction-evidence">
          <div>
            <dt>已学单词</dt>
            <dd>{{ prediction.vocabulary.studied.toLocaleString() }} <small>词</small></dd>
            <dd class="evidence-note">最近一次记住 {{ prediction.vocabulary.remembered.toLocaleString() }} 词</dd>
          </div>
          <div>
            <dt>阅读正确率</dt>
            <dd>{{ accuracy(prediction.reading) }}</dd>
            <dd class="evidence-note">
              {{ prediction.reading.total ? `答对 ${prediction.reading.correct} / ${prediction.reading.total} 题` : '暂无提交' }}
            </dd>
          </div>
          <div>
            <dt>听力正确率</dt>
            <dd>{{ accuracy(prediction.listening) }}</dd>
            <dd class="evidence-note">
              {{ prediction.listening.total ? `答对 ${prediction.listening.correct} / ${prediction.listening.total} 题` : '暂无评分' }}
            </dd>
          </div>
          <div>
            <dt>作文平均分</dt>
            <dd>{{ prediction.writing.average?.toFixed(1) ?? '—' }}<small v-if="prediction.writing.count"> / 15</small></dd>
            <dd class="evidence-note">{{ prediction.writing.count ? `已批改 ${prediction.writing.count} 篇` : '暂无评分' }}</dd>
          </div>
        </dl>
      </div>

      <a class="art-link" href="https://cet.neea.edu.cn/html1/folder/19081/5124-1.htm" target="_blank" rel="noopener noreferrer">官方分数说明</a>
    </template>
  </section>
</template>

<style scoped>
.prediction {
  margin-bottom: 20px;
  padding: 19px 22px 15px;
  border: 1px solid var(--cet-card-border);
  border-radius: 12px;
  background: var(--cet-card-bg);
}
.prediction-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px 14px;
  margin-bottom: 14px;
}
.prediction-head h2 {
  margin: 0;
  color: var(--cet-ink);
  font-size: 18px;
}
.prediction-head span, .prediction-status {
  color: var(--cet-muted);
  font-size: 13px;
}
.prediction-status { margin: 0; }
.prediction-main {
  display: grid;
  grid-template-columns: minmax(235px, 1fr) minmax(0, 2fr);
  gap: 20px;
  align-items: center;
}
.prediction-result {
  align-self: stretch;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 4px;
  padding: 12px 16px;
  border-radius: 8px;
  background: var(--cet-brand-tint);
  color: var(--cet-brand-deep);
}
.result-label { font-size: 13px; }
.score-line {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 0 4px;
  font-size: 12px;
}
.score-line strong {
  font-size: clamp(28px, 3.4vw, 40px);
  line-height: 1.16;
  font-variant-numeric: tabular-nums;
}
.prediction-insufficient p {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
}
.prediction-evidence {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin: 0;
}
.prediction-evidence dt { font-size: 13px; }
.prediction-evidence dd {
  margin: 2px 0 0;
  color: var(--cet-ink);
  font-size: 24px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.prediction-evidence dd small, .prediction-evidence .evidence-note {
  color: var(--cet-muted);
  font-size: 12px;
  font-weight: 400;
}
.prediction-method {
  margin-top: 13px;
  padding-top: 11px;
  border-top: 1px solid var(--cet-card-border);
  color: var(--cet-muted);
  font-size: 12px;
  line-height: 1.6;
}
.prediction-method summary { width: fit-content; cursor: pointer; }
.prediction-method p { margin: 6px 0 0; }
.prediction-insufficient a { align-self: flex-start; margin-top: 6px; }
.prediction > a { margin-top: 14px; }

@media (max-width: 760px) {
  .prediction-main { grid-template-columns: 1fr; gap: 12px; }
}
@media (max-width: 470px) {
  .prediction { padding-inline: 15px; }
  .prediction-evidence { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>
