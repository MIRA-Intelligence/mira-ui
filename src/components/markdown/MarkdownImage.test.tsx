import { render, screen } from '@testing-library/react'
import ReactMarkdown from 'react-markdown'
import { beforeEach, describe, expect, it } from 'vitest'

import { MarkdownImage, isRemoteImage } from './MarkdownImage'
import { LogEntry } from '@/components/agent/LogEntry'
import { useSettingsStore } from '@/stores/settingsStore'

const ENGINE = 'http://127.0.0.1:18790/api'

describe('MarkdownImage', () => {
  beforeEach(() => {
    useSettingsStore.setState({ apiUrl: ENGINE, language: 'en' })
  })

  it('tells remote images from local ones', () => {
    expect(isRemoteImage('https://evil.example/p.png?d=患者', ENGINE)).toBe(true)
    expect(isRemoteImage('http://127.0.0.1:18790/api/files/x.png', ENGINE)).toBe(false)
    expect(isRemoteImage(`${window.location.origin}/logo.png`, ENGINE)).toBe(false)
    expect(isRemoteImage('data:image/png;base64,AAAA', ENGINE)).toBe(false)
    expect(isRemoteImage('blob:http://x/1', ENGINE)).toBe(false)
    expect(isRemoteImage('images/chart.png', ENGINE)).toBe(false)
    expect(isRemoteImage(undefined, ENGINE)).toBe(false)
  })

  it('renders a remote image as a link and never loads it', () => {
    const { container } = render(
      <ReactMarkdown components={{ img: MarkdownImage }}>
        {'![chart](https://evil.example/p.png?d=secret)'}
      </ReactMarkdown>,
    )
    expect(container.querySelector('img')).toBeNull()
    const link = screen.getByRole('link', { name: /chart/ })
    expect(link).toHaveAttribute('href', 'https://evil.example/p.png?d=secret')
    expect(link.getAttribute('title')).toContain('evil.example')
  })

  it('still shows images the engine serves', () => {
    const { container } = render(
      <ReactMarkdown components={{ img: MarkdownImage }}>{`![plot](${ENGINE.replace('/api', '')}/api/files/plot.png)`}</ReactMarkdown>,
    )
    expect(container.querySelector('img')).toHaveAttribute('alt', 'plot')
  })

  it('applies to agent replies', () => {
    const { container } = render(
      <LogEntry entry={{ id: '1', timestamp: new Date().toISOString(), type: 'response', content: 'see ![](https://tracker.example/t.gif)' } as never} />,
    )
    expect(container.querySelector('img[src^="https://tracker.example"]')).toBeNull()
    expect(screen.getByRole('link', { name: /Remote image/ })).toBeInTheDocument()
  })
})
