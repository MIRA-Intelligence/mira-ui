import { createRoot } from 'react-dom/client'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { TrayAction, TrayState } from '../lib/desktopTray'
import logo from '../assets/mira-ai-icon.png'
import './tray.css'

declare global {
  interface Window {
    trayAPI: {
      action: (scope: string, action: TrayAction) => Promise<boolean>
      listen: (fn: (state: TrayState, compose: boolean) => void) => () => void
      resize: (height: number) => void
    }
  }
}

const paths = {
  mic: 'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0z M5 10v2a7 7 0 0 0 14 0v-2 M12 19v3',
  edit: 'M14 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-8 M18 2l4 4-10 10-5 1z',
  arrow: 'M6 18 18 6M7 6h11v11', right: 'm9 6 6 6-6 6', send: 'M12 20V4M5 11l7-7 7 7',
  waiting: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v6m0 3v.1',
  running: 'M21 12a9 9 0 1 1-9-9m4 1 .5.3m3.3 3 .3.6 M12 7v5l3 2',
  done: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M8 12l3 3 5-6',
  failed: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M9 9l6 6m0-6-6 6',
  stopped: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M9 9h6v6H9z',
  moon: 'M21 14A9.5 9.5 0 0 1 10 3a9 9 0 1 0 11 11Z',
  gear: 'M4 6h8m4 0h4M4 18h4m4 0h8M12 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0M8 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  exit: 'M12 2v9m-5-6a9 9 0 1 0 10 0',
  clock: 'M4 5v5h5M4 10a8 8 0 1 1 1 7M12 8v5l3 1',
}

function Icon({ name }: { name: keyof typeof paths }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24"><path d={paths[name]} /></svg>
}

function Panel() {
  const [state, setState] = useState<TrayState>()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const root = useRef<HTMLElement>(null)
  useEffect(() => window.trayAPI.listen((next, compose) => {
    setState(next)
    if (compose) { setEditing(true); input.current?.focus() }
  }), [])
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const resize = () => window.trayAPI.resize(el.offsetHeight)
    const observer = new ResizeObserver(resize)
    observer.observe(el)
    resize()
    return () => observer.disconnect()
  }, [state?.scope])
  useEffect(() => { if (editing) input.current?.focus() }, [editing])
  useEffect(() => {
    if (!state) return
    const scope = state.scope
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return
      if (editing) setEditing(false)
      else void window.trayAPI.action(scope, { type: 'close' })
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [state?.scope, editing])
  if (!state) return null
  const { zh, connected, voice, quiet, scope, tasks, seconds } = state
  const t = (cn: string, en: string) => zh ? cn : en
  const act = async (action: TrayAction) => {
    setError(false)
    const ok = await window.trayAPI.action(scope, action).catch(() => false)
    setError(!ok)
    return ok
  }
  const send = async () => {
    if (sending || !draft.trim() || !connected) return
    setSending(true)
    if (await act({ type: 'send', text: draft })) {
      setDraft('')
      setEditing(false)
      void act({ type: 'close' })
    }
    setSending(false)
  }
  const labels = { waiting: t('待确认', 'Waiting'), running: t('进行中', 'Running'),
    done: t('已完成', 'Done'), failed: t('未完成', 'Incomplete'), stopped: t('已停止', 'Stopped') }
  const summary = (['waiting', 'running'] as const).map(key => {
    const count = tasks.filter(task => task.status === key).length
    return count ? count + ' ' + labels[key] : ''
  }).filter(Boolean).join(' · ')
  const time = [Math.floor(seconds / 60), seconds % 60].map(v => String(v).padStart(2, '0')).join(':')
  const configure = voice === 'off' || voice === 'unavailable'
  return <main ref={root} lang={zh ? 'zh-CN' : 'en'} className={state.dark ? 'dark' : ''}>
    <header><img src={logo} alt=""/><strong>MIRA</strong>
      <small className={connected ? 'online' : 'offline'}>{connected ? t('已连接', 'Online') : t('已断开', 'Offline')}</small>
      <button onClick={() => act({ type: 'main' })}>{t('打开主窗口', 'Open MIRA')}<Icon name="arrow"/></button>
    </header>
    {editing ? <section className="composer">
      <textarea ref={input} value={draft} onChange={e => setDraft(e.target.value)} maxLength={16000}
        aria-label={t('快速提问', 'Quick question')} placeholder={t('输入问题，或粘贴文字…', 'Ask a question or paste text…')}
        disabled={sending} onKeyDown={e => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing && !e.repeat) {
            e.preventDefault()
            void send()
          }
        }}/>
      <div><small>{connected ? t('发送到新对话', 'Send to a new chat') : t('离线 · 保留草稿', 'Offline · Draft kept')}</small>
        <button onClick={() => setEditing(false)}>{t('收起', 'Hide')}</button>
        <button className="send" onClick={send} disabled={!connected || !draft.trim() || sending}>{t('发送', 'Send')}<Icon name="send"/></button>
      </div>
    </section> : <button className="ask" onClick={() => setEditing(true)}><Icon name="edit"/>
      {draft ? t('继续编辑草稿', 'Resume draft') : t('快速提问', 'Quick question')}<small>{t('新对话', 'New chat')}</small><Icon name="right"/>
    </button>}
    {error && <small className="error" role="alert">{t('操作未确认，请检查主窗口和连接状态。', 'Action not confirmed. Check MIRA and its connection.')}</small>}
    <section className="voice"><Icon name="mic"/>
      {voice === 'recording' ? <><span>{t('正在录音或识别', 'Recording or processing')} · {time}</span>
        <button className="failed" onClick={() => act({ type: 'cancel' })}>{t('取消录音', 'Cancel')}</button></>
        : configure ? <><span>{voice === 'off' ? t('全局语音已关闭', 'Global voice off') : t('快捷键不可用', 'Shortcut unavailable')}</span>
          <button onClick={() => act({ type: 'settings' })}>{t('设置', 'Configure')}<Icon name="arrow"/></button></>
        : <><span>{voice === 'paused' ? t('全局语音已暂停', 'Global voice paused') : <>
          {t('按住说话', 'Hold to talk')} {state.shortcut.split(' + ').map(k => <kbd key={k}>{k}</kbd>)}
          <small>{connected ? t('松开发送到新对话', 'Release to send to a new chat') : t('离线，暂不可用', 'Unavailable offline')}</small>
        </>}</span>
          <button role="switch" aria-label={t('全局语音', 'Global voice')} aria-checked={voice === 'ready'} onClick={() => act({ type: 'voice' })}/>
        </>}
    </section>
    <hr/>
    <div className="label">{t('任务动态', 'Activity')}<span>{connected ? summary : t('连接中断', 'Disconnected')}</span></div>
    <div className="tasks">
      {!tasks.length && <small className="empty">{connected ? t('当前没有进行中的任务', 'No active tasks') : t('连接恢复后更新任务状态', 'Activity updates when MIRA reconnects')}</small>}
      {tasks.map((task, i) => {
        const kind = task.project ? t('项目', 'Project') : t('快速对话', 'Quick chat')
        return <button className="row" key={task.id} onClick={() => act({ type: 'open', id: task.id })}>
          <span className={'badge ' + task.status}><Icon name={task.status}/></span>
          <span className="title">{task.title || kind + ' ' + (i + 1)}<small>{kind}</small></span>
          {task.unread && <i aria-label={t('未读', 'Unread')}/>}
          <span className={'tag ' + task.status}>{labels[task.status]}</span><Icon name="right"/>
        </button>
      })}
    </div>
    <hr/>
    <button className="row" disabled={!state.last} onClick={() => state.last && act({ type: 'open', id: state.last })}>
      <Icon name="clock"/><span className="title">{t('继续上次对话', 'Resume conversation')}</span><Icon name="right"/>
    </button>
    <hr/>
    <footer>
      <button aria-pressed={quiet} title={t('后台任务完成或待确认时不弹窗', 'Keep background task updates in the tray')}
        onClick={() => act({ type: 'quiet' })}><Icon name="moon"/>{t(quiet ? '勿扰中' : '勿扰', 'Do not disturb')}</button>
      <button onClick={() => act({ type: 'settings' })}><Icon name="gear"/>{t('设置', 'Settings')}</button>
      <button onClick={() => act({ type: 'quit' })}><Icon name="exit"/>{t('退出', 'Quit')}</button>
    </footer>
  </main>
}

createRoot(document.getElementById('tray')!).render(<Panel/>)
