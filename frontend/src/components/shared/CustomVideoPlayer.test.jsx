import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import CustomVideoPlayer from './CustomVideoPlayer'

describe('CustomVideoPlayer', () => {
  it('renders synced captions from startTime/endTime JSON strings without empty caption pills', () => {
    const segments = JSON.stringify([
      { id: 'c1', startTime: 2.0, endTime: 5.0, lyrics: 'Opening line' },
      { id: 'c2', startTime: 10.0, endTime: 13.0, lyrics: 'Second line' },
    ])

    const { container } = render(
      <CustomVideoPlayer
        src="https://media.example/video.mp4"
        transcriptionSegments={segments}
      />
    )

    const video = container.querySelector('video')
    expect(video).not.toBeNull()

    // Before first line: no empty caption pill rendered
    expect(container.querySelector('.custom-video-player__captions')).toBeNull()

    // Jump to active caption timestamp
    Object.defineProperty(video, 'currentTime', { configurable: true, value: 3.2, writable: true })
    fireEvent.timeUpdate(video)
    expect(screen.getByText('Opening line')).toBeInTheDocument()

    // Toggle CC off
    fireEvent.click(screen.getByRole('button', { name: 'Hide Captions' }))
    expect(screen.queryByText('Opening line')).not.toBeInTheDocument()
  })
})
