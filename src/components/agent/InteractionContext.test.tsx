import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { InteractionContext } from './InteractionContext'

describe('InteractionContext', () => {
  it('renders Markdown summaries and safe image previews', () => {
    const { container } = render(
      <InteractionContext
        context="I found two subjects in this folder."
        markdown={'| Subject | Modality |\n| --- | --- |\n| Inphase | MR |\n| Outphase | MR |'}
        attachments={[
          {
            type: 'image',
            url: '/preview.png',
            alt: 'Segmentation preview',
            caption: 'Liver and spleen overlay',
          },
          { type: 'image', url: 'https://third-party.example/x.png', alt: 'Remote image' },
          { type: 'image', url: 'file:///tmp/local.png', alt: 'Local file' },
        ]}
        lang="en"
      />,
    )

    expect(screen.getByText('I found two subjects in this folder.')).toBeInTheDocument()
    expect(screen.getByRole('table')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Segmentation preview' })).toHaveAttribute(
      'src',
      new URL('/preview.png', window.location.href).href,
    )
    expect(screen.getByText('Liver and spleen overlay')).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: 'Remote image' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Remote image/ })).toHaveAttribute('href', 'https://third-party.example/x.png')
    expect(screen.queryByRole('img', { name: 'Local file' })).not.toBeInTheDocument()
    expect(container.querySelector('script')).toBeNull()
  })

  it('does not render raw HTML from Markdown', () => {
    const { container } = render(
      <InteractionContext
        markdown={'Before <script>alert(1)</script> after'}
        lang="zh"
      />,
    )

    expect(container.querySelector('script')).toBeNull()
    expect(screen.getByText(/Before/)).toBeInTheDocument()
  })
})
