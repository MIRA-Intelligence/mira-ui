import { useEffect } from 'react'
import { t } from '@/i18n'
import type { Language } from '@/stores/settingsStore'

// The first eight shots are four beats each at 100 BPM. The end card lasts eight.
export const shotSeconds = 2.4
export const shots = [
  {
    id: 'project', caption: 'From idea to paper. Review literature, run experiments and write in one project.',
    zh: ['新建项目', '左侧栏 › 项目', '选中「项目」，点旁边的 ＋。'],
    en: ['New project', 'Sidebar › Projects', 'Select Projects, then click the plus sign.'],
  },
  {
    id: 'voice', caption: 'Start by voice or ask Mira about selected text.',
    zh: ['全局语音', '设置 › 通用', '开启全局语音快捷键，按住说话，松开发送。'],
    en: ['Global voice', 'Settings › General', 'Enable the global voice shortcut. Hold to talk and release to send.'],
  },
  {
    id: 'auto', caption: 'Auto Profile chooses a mode based on your first message.',
    zh: ['自动匹配模式', '设置 › 通用', '开启后，Mira 按第一条消息选择模式。'],
    en: ['Auto Profile', 'Settings › General', 'Enable Auto Profile to pick a mode from the first message.'],
  },
  {
    id: 'team', caption: 'Work with an AI supervisor, executor and reviewer.',
    zh: ['AI 团队', '对话顶部 › 模式菜单', '打开模式菜单，手动选择「团队」。'],
    en: ['AI team', 'Chat header › Profile menu', 'Open the profile menu and select Team manually.'],
  },
  {
    id: 'literature', caption: 'Choose literature sources and check citations.',
    zh: ['文献来源', '设置 › 文献来源', '在这里管理检索时可选的来源。'],
    en: ['Literature sources', 'Settings › Literature', 'Manage the sources available for your literature search.'],
  },
  {
    id: 'skill', caption: 'Turn paper code into reusable tools with Paper2MCP.',
    zh: ['Paper2MCP', '对话输入框 › ✦ Skill', '在 Skill 里搜索 paper，选中 paper2mcp。'],
    en: ['Paper2MCP', 'Chat input › ✦ Skill', 'Search for paper and select paper2mcp.'],
  },
  {
    id: 'experiment', caption: 'Branch experiments to compare results.',
    zh: ['分支实验', '项目总览 › 调研', '换选已完成的调研候选，再继续实验。'],
    en: ['Branch experiments', 'Project overview › Research', 'Choose another completed candidate and continue to Experiment.'],
  },
  {
    id: 'delivery', caption: 'Draft reports, papers and presentations.',
    zh: ['成果写作', '项目总览 › 结果交付', '首次启动时，选择报告、论文或演示文稿。'],
    en: ['Write up results', 'Project overview › Delivery', 'Start the stage and choose a report, paper or presentation.'],
  },
  {
    id: 'start', caption: 'Try Mira with your account or your own API key.',
    zh: ['开始使用 Mira', '选择下方任一方式接入模型', '接入后，在「快速对话」中提出第一个问题。'],
    en: ['Get started', 'Connect a model below', 'Once connected, ask your first question in Quick chat.'],
  },
] as const

const workspaceShot = {
  id: 'start', caption: 'Try these features in your workspace or explore Mira Academy.',
  zh: ['开始体验', '工作区 › 快速对话', '试试语音提问，或到 Academy 查看教程。'],
  en: ['Explore Mira', 'Workspace › Quick chat', 'Try asking a question by voice or visit Academy for tutorials.'],
} as const

export function welcomeShot(index: number, highlights: boolean) {
  return highlights && shots[index].id === 'start' ? workspaceShot : shots[index]
}

export function shotAt(seconds: number) {
  return Math.min(shots.length - 1, Math.floor((seconds + 0.001) / shotSeconds))
}

const highlight = 'rounded-md border-2 border-accent bg-accent/5 px-2 py-1 font-semibold text-[var(--profile-auto-text)]'
const row = 'flex items-center justify-between gap-2'
const header = 'mb-2 border-b border-border pb-2 text-text-secondary'

// Illustrations only. Mounting real settings controls here would allow changes
// while the user is still choosing a provider.
function Preview({ id, lang }: { id: typeof shots[number]['id']; lang: Language }) {
  const zh = lang === 'zh'
  switch (id) {
    case 'project':
      return (
        <div className={row}>
          <span>{t('conversations', lang)}</span>
          <span className="border-b-2 border-accent py-1 text-accent">{t('projectsSection', lang)}</span>
          <span className={highlight}>＋</span>
          <svg width="19" height="19" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="1.6">
            <path d="M2 5h8l2 3h10v12H2zM12 11v6M9 14h6" />
          </svg>
        </div>
      )
    case 'voice':
    case 'auto':
      return (
        <>
          <div className={header}>{id === 'auto' ? t('language', lang) : zh ? '语音输入' : 'Voice input'}</div>
          <div className={row + ' ' + highlight}>
            {id === 'auto' ? t('autoProfileSetting', lang) : zh ? '全局语音快捷键' : 'Global voice shortcut'}
            <span className={'flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 ' + (id === 'auto' ? 'justify-end bg-blue-600' : 'bg-slate-400')}>
              <span className="size-4 rounded-full bg-white" />
            </span>
          </div>
        </>
      )
    case 'team':
      return (
        <>
          <div className={header}>
            <span className="mr-2 rounded-full border border-border bg-bg-tertiary px-3 py-1">{t('autoProfile', lang)} ﹀</span>
            {t('normalChatTitle', lang)}
          </div>
          <div className={row + ' ' + highlight}>
            {t('teamMode', lang)}
            <span className="text-xs font-normal text-text-secondary">{t('profileManualOnly', lang)}</span>
          </div>
        </>
      )
    case 'literature':
      return (
        <>
          <div className={row + ' text-xs'}>
            {t('connection', lang)} <span>{t('general', lang)}</span>
            <span className={highlight}>{t('literatureSources', lang)}</span>
          </div>
          <div className="mt-3 text-text-secondary">＋ {zh ? '添加文献来源' : 'Add literature source'}</div>
        </>
      )
    case 'skill':
      return (
        <>
          <div className={header}>⌕　paper</div>
          <div className={highlight}>paper2mcp</div>
          <div className="mt-2 text-xs text-text-secondary">✦ Skill　　 {t('knowledgePicker', lang)}</div>
        </>
      )
    case 'experiment':
      return (
        <>
          <div className={header}>📚　1. {zh ? '调研' : 'Research'}</div>
          <div className={row + ' text-xs'}>
            {zh ? '＋ 新候选' : '+ New'}
            <span className="rounded-md bg-blue-600 px-2 py-1.5 font-medium text-white outline-2 outline-offset-2 outline-accent">
              {zh ? '用此候选继续实验' : 'Continue to Experiment'} →
            </span>
          </div>
        </>
      )
    case 'delivery':
      return (
        <>
          <div className={header}>📝　3. {zh ? '结果交付' : 'Delivery'}</div>
          <div className={row + ' text-xs'}>
            <span className={highlight}>{zh ? '启动阶段' : 'Start stage'}</span>
            {zh ? '选择交付物形式' : 'Choose deliverable format'}
          </div>
        </>
      )
    case 'start':
      return (
        <div className="grid justify-items-center gap-2 font-semibold">
          <svg width="46" height="46" viewBox="0 0 48 48" className="text-accent" fill="none" stroke="currentColor" strokeWidth="2.4">
            <path d="M7 7h34v26H21L10 42v-9H7zM15 17h18M15 24h11" strokeLinejoin="round" strokeLinecap="round" />
          </svg>
          {zh ? '你想研究什么？' : 'What will you research?'}
        </div>
      )
  }
}

export function WelcomeGuide({ lang, index, review, shot }: {
  shot: ReturnType<typeof welcomeShot>
  lang: Language
  index: number
  review: (index: number) => void
}) {
  const [title, location, hint] = shot[lang]
  useEffect(() => {
    const navigate = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return
      if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.matches('input,textarea,select'))) return
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      const next = index + (event.key === 'ArrowLeft' ? -1 : 1)
      if (next >= 0 && next < shots.length) review(next)
    }
    window.addEventListener('keydown', navigate)
    return () => window.removeEventListener('keydown', navigate)
  }, [index, review])

  return (
    <div className="flex flex-1 flex-col justify-center border-b border-border pb-3 text-sm text-text-secondary">
      <div className={row}>
        <span>{lang === 'zh' ? '入口示意' : 'Where to find it'}</span>
        <div className={row + ' tabular-nums'}>
          {index + 1} / {shots.length}
          {([-1, 1] as const).map(direction => (
            <button
              key={direction}
              type="button"
              aria-label={t(direction < 0 ? 'welcomePrevious' : 'welcomeNext', lang)}
              disabled={!shots[index + direction]}
              onClick={() => review(index + direction)}
              className="grid size-7 place-items-center rounded-md border border-border hover:bg-bg-hover disabled:opacity-35"
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.65" aria-hidden>
                <path d={direction < 0 ? 'M10 3 5 8l5 5' : 'm6 3 5 5-5 5'} />
              </svg>
            </button>
          ))}
        </div>
      </div>
      <div key={index} className="welcome-cue mt-3">
        <h3 className="text-xl font-semibold text-text-primary">{title}</h3>
        <p className="mt-1">{location}</p>
        <div aria-hidden className="my-3 grid h-36 select-none items-center rounded-xl bg-bg-tertiary px-4">
          <div className="rounded-lg border border-border bg-bg-primary p-3 text-text-primary shadow-sm">
            <Preview id={shot.id} lang={lang} />
          </div>
        </div>
        <p className="min-h-10">{hint}</p>
      </div>
    </div>
  )
}
