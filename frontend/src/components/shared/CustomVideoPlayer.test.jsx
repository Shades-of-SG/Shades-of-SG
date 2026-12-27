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

  it('renders full-resolution scene frames synced to audio when sceneFrames and audioSrc are provided', () => {
    const frames = [
      { id: 'f1', sceneSegmentId: 's1', startTime: 0, endTime: 5, imageUrl: 'https://img.example/frame-1.jpg' },
      { id: 'f2', sceneSegmentId: 's2', startTime: 5, endTime: 10, imageUrl: 'https://img.example/frame-2.jpg' },
    ]
    const segments = [
      { id: 'c1', startTime: 1.0, endTime: 4.0, lyrics: 'Scene one lyric' },
      { id: 'c2', startTime: 6.0, endTime: 9.0, lyrics: 'Scene two lyric' },
    ]

    const { container } = render(
      <CustomVideoPlayer
        aspectRatio="1:1"
        audioSrc="https://media.example/audio.mp3"
        poster="https://img.example/poster.jpg"
        sceneFrames={frames}
        src="https://media.example/low-res-video.mp4"
        transcriptionSegments={segments}
      />
    )

    expect(container.querySelector('video')).toBeNull()
    const audio = container.querySelector('audio')
    expect(audio).toHaveAttribute('src', 'https://media.example/audio.mp3')
    expect(container.querySelector('.custom-video-player__stage')).toHaveAttribute('data-aspect-ratio', '1:1')

    const initialImg = container.querySelector('.custom-video-player__frame-img--active')
    expect(initialImg).toHaveAttribute('src', 'https://img.example/poster.jpg')

    fireEvent.play(audio)
    expect(container.querySelector('.custom-video-player__frame-img--active')).toHaveAttribute('src', 'https://img.example/frame-1.jpg')

    Object.defineProperty(audio, 'currentTime', { configurable: true, value: 6.5, writable: true })
    fireEvent.timeUpdate(audio)

    expect(container.querySelector('.custom-video-player__frame-img--prev')).toHaveAttribute('src', 'https://img.example/frame-1.jpg')
    expect(container.querySelector('.custom-video-player__frame-img--active')).toHaveAttribute('src', 'https://img.example/frame-2.jpg')
    expect(screen.getByText('Scene two lyric')).toBeInTheDocument()
  })
})
