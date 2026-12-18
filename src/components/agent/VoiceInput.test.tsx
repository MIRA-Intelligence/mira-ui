import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { VoiceInput, voiceDisabledReason } from './VoiceInput'
import { useAccountStore } from '@/stores/accountStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { usePrivacyStore } from '@/stores/privacyStore'
import { speechInputUnavailableReason, type SpeechCapabilities } from '@/services/speech'
const fake = vi.hoisted(() => ({ emit: null as null | ((e: any) => void), starts: 0, disposed: 0 }))
vi.mock('@/services/speech', () => ({
  SpeechInputUnavailableError: class extends Error {},
  speechInputUnavailableReason: vi.fn(() => null),
  speechUrl: () => 'http://localhost/speech',
  speechCapabilities: vi.fn(() =>
    Promise.resolve({
      available: true,
      reason: null,
      units_per_minute: 10000,
      price_version: '1',
    }),
  ),
  SpeechCapture: class {
    constructor(_root: string, callback: (e: any) => void) { fake.emit = callback }
    async start() { fake.starts++; fake.emit?.({type:'ready', session_id:'test-session'}) }
    stop() {}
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
  fake.starts=0;fake.disposed=0;fake.emit=null;
  const storage = new Map<string,string>();
  vi.stubGlobal('localStorage',{getItem:(key:string)=>storage.get(key)??null,setItem:(key:string,value:string)=>storage.set(key,value),removeItem:(key:string)=>storage.delete(key),clear:()=>storage.clear()});
  useSettingsStore.setState({ language: 'zh' })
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
    expect(voiceDisabledReason('signedOut', false, 10000, false, cap)).toBe(
      'not_signed_in',
    )
    expect(voiceDisabledReason('signedIn', false, 0, false, cap)).toBe(
      'insufficient_credits',
    )
    expect(voiceDisabledReason('signedIn', false, 166, false, cap)).toBe(
      'insufficient_credits',
    )
    expect(voiceDisabledReason('signedIn', false, 167, false, cap)).toBeNull()
    expect(voiceDisabledReason('signedIn', true, 10000, false, cap)).toBe(
      'unavailable',
    )
    expect(voiceDisabledReason('signedIn', false, 10000, true, cap)).toBe(
      'private_session',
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
