import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { VoiceInput, voiceDisabledReason } from './VoiceInput'
import { useAccountStore } from '@/stores/accountStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { privacyKey, usePrivacyStore } from '@/stores/privacyStore'
import { speechCapabilities, speechInputUnavailableReason, type SpeechCapabilities } from '@/services/speech'
const fake = vi.hoisted(() => ({ emit: null as null | ((e: any) => void), root: '', starts: 0, connects: 0, disposed: 0, autoReady: true, stops: [] as boolean[] }))
vi.mock('@/services/speech', () => ({
  SpeechInputUnavailableError: class extends Error {},
  speechInputUnavailableReason: vi.fn(() => null),
  speechUrl: (_base: string, _scope: string, _id: string, marked: boolean) => marked ? 'http://localhost/speech?private=true' : 'http://localhost/speech',
  waitForSpeechSettlement: vi.fn(async () => true),
  speechCapabilities: vi.fn(() =>
    Promise.resolve({
      available: true,
      reason: null,
      units_per_minute: 10000,
      price_version: '1',
    }),
  ),
  SpeechCapture: class {
    constructor(_root: string, callback: (e: any) => void) { fake.root = _root; fake.emit = callback }
    async start() { fake.starts++; if (fake.autoReady) fake.emit?.({ type: 'listening' }) }
    connect() { fake.connects++; if (fake.autoReady) fake.emit?.({type:'ready', session_id:'test-session'}) }
    stop(cancel = false) { fake.stops.push(cancel) }
    dispose() { fake.disposed++ }
  },
}))
const cap = {
  available: true,
  reason: null,
  units_per_minute: 10000,
} as SpeechCapabilities
beforeEach(() => {
  vi.mocked(speechInputUnavailableReason).mockReturnValue(null)
  fake.starts=0;fake.connects=0;fake.disposed=0;fake.emit=null;fake.autoReady=true;fake.stops=[];
  const storage = new Map<string,string>();
  vi.stubGlobal('localStorage',{getItem:(key:string)=>storage.get(key)??null,setItem:(key:string,value:string)=>storage.set(key,value),removeItem:(key:string)=>storage.delete(key),clear:()=>storage.clear()});
  useSettingsStore.setState({ language: 'zh', voiceMode: 'toggle', voiceShortcut: { kind: 'right_option' }, settingsOpen: false })
  usePrivacyStore.setState({ privateSessions: {} })
})
afterEach(cleanup)
describe('voice eligibility', () => {
  it('explains insecure LAN HTTP without requesting microphone access', async () => {
    vi.mocked(speechInputUnavailableReason).mockReturnValue('insecure_context')
    useAccountStore.setState({ phase: 'signedIn', refreshedAt: 1,
      account: { signed_in: true, stale: false, me: { balance: { units: 10000 } } } as never })
    const onStart = vi.fn()
    render(<VoiceInput sessionId="chat" scope="chat" onStart={onStart} onBusy={() => {}} onInsert={() => {}} />)
    const button = screen.getByRole('button', { name: '语音输入' })
    await waitFor(() => expect(button.parentElement).toHaveAttribute('title', expect.stringContaining('HTTPS 或 localhost')))
    expect(button).toBeDisabled()
    fireEvent.click(button)
    expect(onStart).not.toHaveBeenCalled()
    expect(fake.starts).toBe(0)
    expect(screen.queryByText('开始使用')).not.toBeInTheDocument()
  })
  it('gates by account and minimum second, not model', () => {
    expect(voiceDisabledReason('signedOut', false, 10000, cap)).toBe(
      'not_signed_in',
    )
    expect(voiceDisabledReason('signedIn', false, 0, cap)).toBe(
      'insufficient_credits',
    )
    expect(voiceDisabledReason('signedIn', false, 166, cap)).toBe(
      'insufficient_credits',
    )
    expect(voiceDisabledReason('signedIn', false, 167, cap)).toBeNull()
    expect(voiceDisabledReason('signedIn', true, 10000, cap)).toBe(
      'unavailable',
    )
  })
  for (const signedIn of [false, true])
    it(`disabled mic has a hover explanation and no action: ${signedIn}`, () => {
      useAccountStore.setState({
        phase: signedIn ? 'signedIn' : 'signedOut',
        account: signedIn
          ? ({
              signed_in: true,
              stale: false,
              me: { balance: { units: 0 } },
            } as never)
          : null,
      })
      const onStart = vi.fn()
      render(
        <VoiceInput
          sessionId="chat"
          scope="chat"
          onStart={onStart}
          onBusy={() => {}}
          onInsert={() => {}}
        />,
      )
      const button = screen.getByRole('button', { name: '语音输入' })
      expect(button).toBeDisabled()
      fireEvent.click(button)
      fireEvent.keyDown(button, { key: 'Enter' })
      expect(onStart).not.toHaveBeenCalled()
      expect(button.parentElement).toHaveAttribute(
        'title',
        signedIn
          ? '积分不足，请充值或兑换积分后使用'
          : '请先登录 MIRA 账户以使用语音输入',
      )
      expect(screen.queryByText('开始使用')).not.toBeInTheDocument()
    })
})

it('commits the corrected final transcript once, and ignores events after switching sessions', async () => {
 useAccountStore.setState({phase:'signedIn',refreshedAt:1,refresh:vi.fn(async()=>{}),account:{signed_in:true,stale:false,me:{balance:{units:10000}}} as never})
 localStorage.setItem('mira:speech:consent','1');const insert=vi.fn();
 const {rerender}=render(<VoiceInput sessionId="one" scope="chat" onBusy={()=>{}} onStart={()=>{}} onInsert={insert}/>);
 const button=screen.getByRole('button',{name:'语音输入'});await waitFor(()=>expect(button).toBeEnabled());
 fireEvent.click(button);await waitFor(()=>expect(fake.starts).toBe(1));
 act(()=>{fake.emit?.({type:'partial',item_id:'a',text:'M R'});fake.emit?.({type:'final',item_id:'a',text:'MRI 数据'});});
 expect(insert).not.toHaveBeenCalled();
 act(()=>fake.emit?.({type:'closed',status:'completed',cost_units:167}));expect(insert).toHaveBeenCalledWith('MRI 数据');expect(insert).toHaveBeenCalledTimes(1);
 const old=fake.emit;rerender(<VoiceInput sessionId="two" scope="chat" onBusy={()=>{}} onStart={()=>{}} onInsert={insert}/>);
 act(()=>old?.({type:'closed',status:'completed',cost_units:167}));expect(insert).toHaveBeenCalledTimes(1);expect(fake.disposed).toBeGreaterThan(0);
})

async function ready(mode: 'hold' | 'toggle' = 'hold', extra = {}) {
  useAccountStore.setState({phase:'signedIn',refreshedAt:1,refresh:vi.fn(async()=>{}),account:{signed_in:true,stale:false,me:{balance:{units:10000}}} as never})
  useSettingsStore.setState({voiceMode:mode})
  localStorage.setItem('mira:speech:consent','1')
  const cb = {onBusy:vi.fn(),onStart:vi.fn(),onInsert:vi.fn(),onPreview:vi.fn(),onCancel:vi.fn(),onSend:vi.fn(() => true)}
  const view = render(<VoiceInput sessionId="one" scope="chat" {...cb} {...extra} />)
  const button = screen.getByRole('button',{name:mode==='hold'?'按住说话':'语音输入'})
  await waitFor(()=>expect(button).toBeEnabled())
  return {cb,button,...view}
}
const segment = (text='完整语音') => act(()=>fake.emit?.({type:'final',item_id:'a',text}))
const closed = () => act(()=>fake.emit?.({type:'closed',status:'completed',cost_units:167}))
it.each(['chat', 'project'] as const)('allows private %s dictation and keeps the session private', async scope => {
  usePrivacyStore.setState({ privateSessions: { [privacyKey('one')]: true } })
  const { cb, button } = await ready('toggle', { scope })
  fireEvent.click(button)
  expect(screen.getByRole('dialog')).toHaveTextContent('私密会话也使用云端语音识别')
  expect(fake.starts).toBe(0)
  fireEvent.click(screen.getByRole('button', { name: '同意并启用' }))
  expect(fake.starts).toBe(0)
  fireEvent.click(button)
  expect(new URL(fake.root).searchParams.get('private')).toBe('true')
  expect(new URL(fake.root).searchParams.get('private_dictation')).toBe('true')
  await waitFor(() => expect(fake.starts).toBe(1))
  segment('私密会话语音')
  fireEvent.click(screen.getByRole('button', { name: '结束录音' }))
  closed()
  expect(cb.onInsert).toHaveBeenCalledExactlyOnceWith('私密会话语音')
  expect(cb.onSend).not.toHaveBeenCalled()
  expect(usePrivacyStore.getState().privateSessions[privacyKey('one')]).toBe(true)
})
it('asks for private consent when only the Engine remembers the privacy mark', async () => {
  vi.mocked(speechCapabilities).mockResolvedValueOnce({ ...cap, private_session: true, price_version: '1' })
  const { button } = await ready('toggle')
  fireEvent.click(button)
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  expect(fake.starts).toBe(0)
  expect(localStorage.getItem('mira:speech:private-consent')).toBeNull()
})

it('keeps private dictation disabled with an upgrade hint on older Engines', async () => {
  usePrivacyStore.setState({ privateSessions: { [privacyKey('one')]: true } })
  vi.mocked(speechCapabilities).mockResolvedValueOnce({ ...cap, available: false, reason: 'private_session' })
  useAccountStore.setState({ phase: 'signedIn', account: { signed_in: true, stale: false, me: { balance: { units: 10000 } } } as never })
  render(<VoiceInput sessionId="one" scope="chat" onBusy={vi.fn()} onStart={vi.fn()} onInsert={vi.fn()} />)
  const button = screen.getByRole('button', { name: '语音输入' })
  await waitFor(() => expect(button.parentElement).toHaveAttribute('title', expect.stringContaining('更新 MIRA Engine')))
  expect(button).toBeDisabled()
  expect(fake.starts).toBe(0)
})

it('interrupts an ordinary capture when privacy changes', async () => {
  const { button, cb } = await ready('toggle')
  fireEvent.click(button)
  expect(fake.root).not.toContain('private_dictation')
  segment('保留草稿')
  act(() => usePrivacyStore.getState().notePrivate('one'))
  expect(fake.disposed).toBe(1)
  expect(cb.onInsert).toHaveBeenCalledExactlyOnceWith('保留草稿')
  expect(cb.onSend).not.toHaveBeenCalled()
})

it('sends private hold-to-talk only after release and settlement', async () => {
  localStorage.setItem('mira:speech:private-consent', '1')
  usePrivacyStore.setState({ privateSessions: { [privacyKey('one')]: true } })
  const { cb, button } = await ready('hold')
  fireEvent.keyDown(button, { code: 'Space' })
  await waitFor(() => expect(fake.starts).toBe(1))
  segment('私密语音发送')
  expect(cb.onSend).not.toHaveBeenCalled()
  fireEvent.keyUp(button, { code: 'Space' })
  closed()
  expect(cb.onSend).toHaveBeenCalledExactlyOnceWith('私密语音发送')
})
it('streams click dictation into the draft and never sends automatically', async()=>{
  const {cb,button}=await ready('toggle')
  fireEvent.click(button); await waitFor(()=>expect(fake.starts).toBe(1))
  segment();expect(cb.onPreview).toHaveBeenCalledWith('完整语音');expect(cb.onInsert).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button',{name:'结束录音'}));expect(fake.stops).toContain(false)
  closed();expect(cb.onInsert).toHaveBeenCalledWith('完整语音');expect(cb.onSend).not.toHaveBeenCalled()
})
it('hold release waits for the normal completed stop and final transcript, then sends once', async()=>{
  const {cb,button}=await ready()
  fireEvent.keyDown(button,{code:'Space'});await waitFor(()=>expect(fake.starts).toBe(1))
  act(()=>fake.emit?.({type:'partial',item_id:'a',text:'部分'}))
  fireEvent.keyUp(button,{code:'Space'})
  expect(cb.onSend).not.toHaveBeenCalled()
  act(()=>fake.emit?.({type:'stopping',reason:'completed'}));segment('最终完整语音');closed();closed()
  expect(cb.onSend).toHaveBeenCalledExactlyOnceWith('最终完整语音');expect(cb.onInsert).not.toHaveBeenCalled()
})
it('restores the original draft on Escape and ignores late success', async()=>{
  const {cb,button}=await ready()
  fireEvent.keyDown(button,{code:'Space'});segment()
  fireEvent.keyDown(window,{key:'Escape',code:'Escape'});fireEvent.keyUp(button,{code:'Space'});closed()
  expect(cb.onCancel).toHaveBeenCalledTimes(1);expect(cb.onSend).not.toHaveBeenCalled();expect(cb.onInsert).not.toHaveBeenCalled()
})
it('cancels a focused Space hold when Tab moves keyboard focus away', async()=>{
  const {cb,button}=await ready()
  fireEvent.keyDown(button,{code:'Space'});segment()
  fireEvent.keyDown(button,{key:'Tab',code:'Tab'});fireEvent.keyUp(window,{code:'Space'});closed()
  expect(cb.onCancel).toHaveBeenCalledOnce();expect(cb.onSend).not.toHaveBeenCalled()
})
it.each(['blur','error','limit','duration_limit'])('preserves text without auto-send after %s',async(reason)=>{
  const {cb,button}=await ready()
  fireEvent.keyDown(button,{code:'Space'});segment()
  if(reason==='blur') fireEvent.blur(window)
  else act(()=>fake.emit?.(reason==='duration_limit'?{type:'stopping',reason}:{type:reason}))
  fireEvent.keyUp(button,{code:'Space'});closed()
  expect(cb.onSend).not.toHaveBeenCalled();expect(cb.onInsert).toHaveBeenCalledExactlyOnceWith('完整语音')
})
it('keeps a rejected voice send as editable text',async()=>{
  const reject=vi.fn(()=>false),{cb,button}=await ready('hold',{onSend:reject})
  fireEvent.keyDown(button,{code:'Space'});segment();fireEvent.keyUp(button,{code:'Space'});closed()
  expect(reject).toHaveBeenCalledOnce();expect(cb.onInsert).toHaveBeenCalledExactlyOnceWith('完整语音')
})
it('releasing before the microphone opens cancels and never starts a late capture',async()=>{
  const {cb,button}=await ready();fake.autoReady=false
  fireEvent.keyDown(button,{code:'Space'});fireEvent.keyUp(button,{code:'Space'})
  act(()=>fake.emit?.({type:'ready'}));segment();closed()
  expect(fake.disposed).toBeGreaterThan(0);expect(cb.onSend).not.toHaveBeenCalled();expect(cb.onInsert).not.toHaveBeenCalled()
})
it('recovers the originating draft on view change and rejects late events from it',async()=>{
  const {cb,button,rerender}=await ready()
  fireEvent.keyDown(button,{code:'Space'});segment('来自旧会话')
  const old=fake.emit,newInsert=vi.fn()
  rerender(<VoiceInput sessionId="two" scope="chat" onBusy={()=>{}} onStart={()=>{}} onInsert={newInsert}/>)
  act(()=>old?.({type:'closed',status:'completed'}))
  expect(cb.onInsert).toHaveBeenCalledExactlyOnceWith('来自旧会话');expect(newInsert).not.toHaveBeenCalled();expect(cb.onSend).not.toHaveBeenCalled()
})
it('right Option starts without composer focus, while left Option and chords do not',async()=>{
  vi.spyOn(HTMLElement.prototype,'getClientRects').mockReturnValue([{}] as never)
  const {cb}=await ready()
  fireEvent.keyDown(window,{code:'AltLeft',key:'Alt'});await act(async()=>{await new Promise(r=>setTimeout(r,280))});fireEvent.keyUp(window,{code:'AltLeft'})
  expect(fake.starts).toBe(0)
  fireEvent.keyDown(window,{code:'AltRight',key:'Alt'});fireEvent.keyDown(window,{code:'ArrowLeft',altKey:true})
  await act(async()=>{await new Promise(r=>setTimeout(r,280))});fireEvent.keyUp(window,{code:'ArrowLeft'});fireEvent.keyUp(window,{code:'AltRight'})
  expect(fake.starts).toBe(0)
  fireEvent.keyDown(window,{code:'AltRight',key:'Alt'});await act(async()=>{await new Promise(r=>setTimeout(r,280))})
  expect(fake.starts).toBe(1);segment();fireEvent.keyUp(window,{code:'AltRight'});closed()
  expect(cb.onSend).toHaveBeenCalledExactlyOnceWith('完整语音')
})
it('consent confirmation requires a fresh hold before recording',async()=>{
  const {button}=await ready();localStorage.removeItem('mira:speech:consent')
  fireEvent.keyDown(button,{code:'Space'});expect(screen.getByRole('dialog')).toBeVisible()
  fireEvent.click(screen.getByRole('button',{name:'同意并启用'}));fireEvent.keyUp(button,{code:'Space'})
  expect(fake.starts).toBe(0)
  fireEvent.keyDown(button,{code:'Space'});expect(fake.starts).toBe(1)
})

it('listens from pointer down and finishes a short phrase before cloud readiness', async () => {
  const { cb, button } = await ready()
  fake.autoReady = false
  vi.useFakeTimers()
  try {
    fireEvent.pointerDown(button, { pointerId: 1, button: 0 })
    expect(fake.starts).toBe(1)
    act(() => fake.emit?.({ type: 'listening' }))
    expect(screen.getByText('正在聆听')).toBeVisible()
    expect(fake.connects).toBe(0)
    act(() => vi.advanceTimersByTime(180))
    expect(fake.connects).toBe(1)
    act(() => fake.emit?.({ type: 'captured', audio_ms: 1000 }))
    expect(screen.getByText('0:01 / 5:00')).toBeVisible()
    fireEvent.pointerUp(button, { pointerId: 1, button: 0 })
    expect(fake.stops).toEqual([false])
    act(() => fake.emit?.({ type: 'ready', session_id: 'delayed' }))
    expect(screen.getByText('正在完成识别…')).toBeVisible()
    expect(cb.onSend).not.toHaveBeenCalled()
    segment('开头也在')
    closed()
    expect(cb.onSend).toHaveBeenCalledExactlyOnceWith('开头也在')
  } finally { vi.useRealTimers() }
})

it('discards an accidental pointer tap locally without opening a speech session', async () => {
  const { cb, button } = await ready()
  vi.useFakeTimers()
  try {
    fireEvent.pointerDown(button, { pointerId: 1, button: 0 })
    act(() => vi.advanceTimersByTime(100))
    fireEvent.pointerUp(button, { pointerId: 1, button: 0 })
    act(() => vi.advanceTimersByTime(300))
    expect(fake.disposed).toBe(1)
    expect(fake.connects).toBe(0)
    expect(cb.onSend).not.toHaveBeenCalled()
    expect(cb.onCancel).toHaveBeenCalledOnce()
  } finally { vi.useRealTimers() }
})

it('keeps an early toggle stop as a draft even if ready arrives late', async () => {
  const { cb, button } = await ready('toggle')
  fake.autoReady = false
  fireEvent.click(button)
  act(() => fake.emit?.({ type: 'listening' }))
  fireEvent.click(button)
  expect(fake.stops).toEqual([false])
  act(() => fake.emit?.({ type: 'ready' }))
  segment()
  closed()
  expect(cb.onInsert).toHaveBeenCalledExactlyOnceWith('完整语音')
  expect(cb.onSend).not.toHaveBeenCalled()
})
