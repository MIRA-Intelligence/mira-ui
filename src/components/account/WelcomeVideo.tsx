import { useEffect, useRef, useState } from 'react'
import poster from '@/assets/welcome-poster.jpg'
import video from '@/assets/welcome.mp4'
import { t } from '@/i18n'
import type { Language } from '@/stores/settingsStore'

const academy = 'https://mira-intelligence.com/academy'
const endCard = 19.5
const duration = 24

// The artwork is in Chinese. Keep English captions outside the picture.
const captions = [
  'From idea to paper. Review literature, run experiments and write in one project.',
  'Start by voice or ask Mira about selected text.',
  'Auto Profile chooses a mode based on your first message.',
  'Work with an AI supervisor, executor and reviewer.',
  'Choose literature sources and check citations.',
  'Turn paper code into reusable tools with Paper2MCP.',
  'Branch experiments to compare results.',
  'Draft reports, papers and presentations.',
  'Try Mira with your account or your own API key.',
]

export function AcademyLink({ lang }: { lang: Language }) {
  return (
    <a href={academy} target="_blank" rel="noopener noreferrer" className="text-sm text-[var(--color-accent)] hover:underline">
      {t('welcomeAcademy', lang)} ↗
    </a>
  )
}

export function WelcomeVideo({ lang, onComplete }: { lang: Language; onComplete?: () => void }) {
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

  const toggle = () => {
    const element = player.current
    if (!element) return
    if (element.paused) void element.play().catch(() => setPlaying(false))
    else element.pause()
  }

  if (failed) {
    return (
      <div className="space-y-3">
        <img src={poster} alt={t('welcomeVideo', lang)} className="aspect-video w-full rounded-lg" />
        <AcademyLink lang={lang} />
      </div>
    )
  }

  return (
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
          onError={() => setFailed(true)}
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
          {captions[Math.min(Math.floor(time / 2.4), captions.length - 1)]}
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
}
