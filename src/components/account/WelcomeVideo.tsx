import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import poster from '@/assets/welcome-poster.jpg'
import video from '@/assets/welcome.mp4'
import { t } from '@/i18n'
import type { Language } from '@/stores/settingsStore'
import { WelcomeGuide, shotAt, shotSeconds, shots } from './WelcomeGuide'

const academy = 'https://mira-intelligence.com/academy'
const endCard = 19.5
const duration = 24

export function AcademyLink({ lang }: { lang: Language }) {
  return (
    <a href={academy} target="_blank" rel="noopener noreferrer" className="text-sm text-[var(--color-accent)] hover:underline">
      {t('welcomeAcademy', lang)} ↗
    </a>
  )
}

export function WelcomeVideo({ lang, onComplete, children }: {
  lang: Language
  onComplete?: () => void
  children?: ReactNode
}) {
  const player = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(false)
  const [muted, setMuted] = useState(true)
  const [time, setTime] = useState(0)
  const [failed, setFailed] = useState(false)
  const [autoplay] = useState(() => !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)

  useEffect(() => {
    const element = player.current
    const pauseHidden = () => {
      if (document.hidden) element?.pause()
    }
    document.addEventListener('visibilitychange', pauseHidden)
    return () => {
      document.removeEventListener('visibilitychange', pauseHidden)
      if (element && !element.paused) element.pause()
    }
  }, [])

  const index = shotAt(time)
  const review = useCallback((next: number) => {
    const element = player.current
    if (!element) return
    // Jump past the crossfade and hold the controls on a readable frame.
    const position = next * shotSeconds + 1.35
    element.pause()
    if (!element.readyState) element.preload = 'metadata'
    element.currentTime = position
    setTime(position)
  }, [])

  // Native timeupdate events can lag a cut by a quarter of a second. Only
  // request an extra React update when a new shot actually starts.
  useEffect(() => {
    const element = player.current
    if (!playing || !element?.requestVideoFrameCallback) return
    let last = shotAt(element.currentTime)
    const sync = (_now: number, frame: VideoFrameCallbackMetadata) => {
      const next = shotAt(frame.mediaTime)
      if (next !== last && !element.seeking) {
        last = next
        setTime(frame.mediaTime)
      }
      request = element.requestVideoFrameCallback(sync)
    }
    let request = element.requestVideoFrameCallback(sync)
    return () => element.cancelVideoFrameCallback(request)
  }, [playing])

  const toggle = () => {
    const element = player.current
    if (!element) return
    if (element.paused) void element.play().catch(() => setPlaying(false))
    else element.pause()
  }

  const media = failed ? (
    <div className="space-y-3">
      <img src={poster} alt={t('welcomeVideo', lang)} className="aspect-video w-full rounded-lg" />
      <AcademyLink lang={lang} />
    </div>
  ) : (
    <div className="space-y-2">
      <div className="relative">
        <video
          ref={player}
          aria-label={t('welcomeVideo', lang)}
          className="aspect-video w-full cursor-pointer rounded-lg bg-[#091332]"
          poster={poster}
          src={video}
          preload="none"
          autoPlay={autoplay}
          muted={muted}
          playsInline
          onClick={toggle}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
          onEnded={() => {
            setPlaying(false)
            setTime(duration)
            onComplete?.()
          }}
          onError={() => { setPlaying(false); setFailed(true) }}
        />
        {time >= endCard && (
          <a
            href={academy}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => player.current?.pause()}
            className="absolute right-[5%] bottom-[6%] rounded-full bg-[#85cfc5] px-4 py-2 text-sm font-semibold text-[#071c34] hover:bg-[#a1d9d4]"
          >
            {t('welcomeAcademy', lang)} ↗
          </a>
        )}
      </div>
      {lang === 'en' && (
        <p className="min-h-10 text-center text-sm text-[var(--color-text-secondary)]">
          {shots[index].caption}
        </p>
      )}
      <div className="flex items-center gap-3 text-xs text-[var(--color-text-secondary)]">
        <button type="button" className="w-12 text-left hover:underline" onClick={toggle}>
          {t(playing ? 'welcomePause' : time >= duration ? 'welcomeReplay' : 'welcomePlay', lang)}
        </button>
        <input
          className="min-w-0 flex-1 accent-[var(--color-accent)]"
          type="range"
          aria-label={t('welcomeProgress', lang)}
          min={0} max={duration} step={0.1} value={time}
          onChange={(event) => {
            const next = event.currentTarget.valueAsNumber
            if (player.current) player.current.currentTime = next
            setTime(next)
          }}
        />
        <span className="tabular-nums">0:{String(Math.floor(time)).padStart(2, '0')} / 0:24</span>
        <button type="button" className="hover:underline" onClick={() => setMuted(!muted)}>
          {t(muted ? 'welcomeUnmute' : 'welcomeMute', lang)}
        </button>
      </div>
    </div>
  )

  // Help & Feedback embeds only the player. In onboarding the controls
  // below the guide stay mounted as the video advances.
  if (!children) return media
  return (
    <div className="grid min-[900px]:grid-cols-[minmax(0,1fr)_340px]">
      <div className="grid min-w-0 items-center border-border p-5 min-[900px]:border-r">
        {media}
      </div>
      <div className="flex flex-col gap-4 p-5">
        {failed
          ? <p className="text-sm text-text-secondary">{t('onboardingBody', lang)}</p>
          : <WelcomeGuide lang={lang} index={index} review={review} />}
        <div className="grid gap-2">{children}</div>
      </div>
    </div>
  )
}
