import { createRouter, createWebHashHistory } from 'vue-router'
import HomeView from '../views/HomeView.vue'

const router = createRouter({
  history: createWebHashHistory(import.meta.env.BASE_URL),
  scrollBehavior(_to, _from, savedPosition) {
    return savedPosition || { left: 0, top: 0 }
  },
  routes: [
    {
      path: '/skills',
      name: '方法市场',
      component: () => import('../views/SkillMarket.vue')
    },
    {
      path: '/synonyms',
      name: '同义星系',
      component: () => import('../views/SynonymView.vue')
    },
    {
      path: '/reading/coach',
      alias: '/coach',
      name: '阅读指导',
      component: () => import('../views/ReadingCoach.vue')
    },
    {
      path: '/',
      name: '首页',
      component: () => import('../views/ChatView.vue'),
      alias: '/chat',
    },
    {
      path: '/typing',
      name: '打字',
      component: HomeView,
    },
    {
      path: '/dictation',
      name: '默写',
      component: () => import('../views/DictationView.vue')
    },
    {
      path: '/wordbook',
      name: '背单词',
      component: () => import('../views/WordLibraryView.vue')
    },
    {
      path: '/phrases',
      name: '短语句式',
      component: () => import('../views/PhrasePracticeView.vue')
    },
    {
      path: '/cloze',
      name: '句子填空',
      component: () => import('../views/SentenceClozeView.vue')
    },
    {
      path: '/listening',
      name: '听力',
      component: () => import('../views/ListeningView.vue')
    },
    {
      path: '/games/:gameId?',
      name: '游戏',
      props: true,
      component: () => import('../views/GamesView.vue')
    },
    {
      path: '/reading',
      name: '阅读题库',
      component: () => import('../views/ReadingView.vue')
    },
    {
      path: '/speaking',
      name: '口语',
      component: () => import('../views/SpeakingView.vue')
    },
    {
      path: '/pronunciation',
      name: '英语发音训练',
      component: () => import('../views/PronunciationView.vue')
    },
    {
      path: '/translation-paths',
      redirect: to => ({ path: '/translation', query: { ...to.query, train: 'tree' } }),
    },
    {
      path: '/translation',
      name: '翻译',
      component: () => import('../views/TranslationView.vue'),
    },
    {
      path: '/writing',
      name: '作文',
      component: () => import('../views/WritingView.vue')
    },
    {
      path: '/exam-letter',
      name: '考前寄语',
      component: () => import('../views/ExamLetterView.vue')
    },
    {
      path: '/progress',
      name: '进度',
      component: () => import('../views/ProgressView.vue')
    },
    {
      path: '/exam',
      name: '限时模考',
      component: () => import('../views/TimedExamView.vue')
    },
  ]
})

export default router
