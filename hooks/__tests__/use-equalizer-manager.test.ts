import { renderHook, act } from '@testing-library/react'
import { useState } from 'react'
import { useEqualizerManager, DEFAULT_EQUALIZER_BANDS } from '../use-equalizer-manager'
import type { EqualizerBand } from '@/lib/eq-presets'

/**
 * The manager only changes the bands state; the audio engine follows that
 * state into the filter graph (covered in __tests__/hooks/use-audio-engine).
 */
describe('useEqualizerManager', () => {
  function useTestEqualizerManager(initialBands: EqualizerBand[]) {
    const [equalizerBands, setEqualizerBands] = useState(initialBands)
    const manager = useEqualizerManager({ setEqualizerBands })
    return { ...manager, equalizerBands, setEqualizerBands }
  }

  it('starts at the ten default bands, flat, with the panel closed', () => {
    const { result } = renderHook(() => useTestEqualizerManager(DEFAULT_EQUALIZER_BANDS))

    expect(result.current.equalizerBands.map((band) => band.frequency)).toEqual([
      32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000,
    ])
    expect(result.current.equalizerBands.every((band) => band.gain === 0)).toBe(true)
    expect(result.current.showEqualizer).toBe(false)
  })

  it('sets one band and leaves the others', () => {
    const { result } = renderHook(() => useTestEqualizerManager(DEFAULT_EQUALIZER_BANDS))

    act(() => {
      result.current.updateBand(8, 5.8)
    })

    expect(result.current.equalizerBands[8].gain).toBe(5.8)
    expect(result.current.equalizerBands.filter((_, i) => i !== 8).every((band) => band.gain === 0)).toBe(true)
    expect(result.current.equalizerBands[8].frequency).toBe(8000)
  })

  it('applies a full preset of band gains at once', () => {
    const { result } = renderHook(() => useTestEqualizerManager(DEFAULT_EQUALIZER_BANDS))
    const gains = [1.5, 2, 3, 0, -1.5, -1.5, 0, 1.5, 5.8, 5.8]

    act(() => {
      result.current.applyBands(gains)
    })

    expect(result.current.equalizerBands.map((band) => band.gain)).toEqual(gains)
  })

  it('keeps a band whose gain a short preset leaves out', () => {
    const { result } = renderHook(() => useTestEqualizerManager(DEFAULT_EQUALIZER_BANDS))

    act(() => {
      result.current.updateBand(9, 4)
      result.current.applyBands([1, 1])
    })

    expect(result.current.equalizerBands[0].gain).toBe(1)
    expect(result.current.equalizerBands[9].gain).toBe(4)
  })

  it('resets every band to 0 dB', () => {
    const { result } = renderHook(() => useTestEqualizerManager(DEFAULT_EQUALIZER_BANDS))

    act(() => {
      result.current.applyBands([5, -3, 8, 0, 0, 0, 0, 0, 0, 12])
    })
    act(() => {
      result.current.resetEqualizer()
    })

    expect(result.current.equalizerBands.every((band) => band.gain === 0)).toBe(true)
  })

  it('toggles the panel', () => {
    const { result } = renderHook(() => useTestEqualizerManager(DEFAULT_EQUALIZER_BANDS))

    act(() => {
      result.current.setShowEqualizer(true)
    })
    expect(result.current.showEqualizer).toBe(true)

    act(() => {
      result.current.setShowEqualizer(false)
    })
    expect(result.current.showEqualizer).toBe(false)
  })
})
