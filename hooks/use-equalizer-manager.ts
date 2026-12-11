import { useState, useCallback } from "react"
import type { EqualizerBand } from "@/lib/eq-presets"

export interface UseEqualizerManagerOptions {
  setEqualizerBands: React.Dispatch<React.SetStateAction<EqualizerBand[]>>
}

export interface UseEqualizerManagerReturn {
  showEqualizer: boolean
  setShowEqualizer: (show: boolean) => void
  updateBand: (index: number, gain: number) => void
  applyBands: (gains: number[]) => void
  resetEqualizer: () => void
}

export const DEFAULT_EQUALIZER_BANDS: EqualizerBand[] = [
  { frequency: 32, gain: 0, label: "32Hz" },
  { frequency: 64, gain: 0, label: "64Hz" },
  { frequency: 125, gain: 0, label: "125Hz" },
  { frequency: 250, gain: 0, label: "250Hz" },
  { frequency: 500, gain: 0, label: "500Hz" },
  { frequency: 1000, gain: 0, label: "1kHz" },
  { frequency: 2000, gain: 0, label: "2kHz" },
  { frequency: 4000, gain: 0, label: "4kHz" },
  { frequency: 8000, gain: 0, label: "8kHz" },
  { frequency: 16000, gain: 0, label: "16kHz" },
]

/**
 * Custom hook for the equalizer's state.
 *
 * It only changes the bands. The audio engine follows them into the filter
 * graph (`useAudioEngine`), where one band's move is spread across the
 * filters so the curve heard is the curve the sliders draw.
 */
export function useEqualizerManager(options: UseEqualizerManagerOptions): UseEqualizerManagerReturn {
  const { setEqualizerBands } = options

  const [showEqualizer, setShowEqualizer] = useState(false)

  /** Set one band's gain. */
  const updateBand = useCallback(
    (index: number, gain: number) => {
      setEqualizerBands((prev) => {
        const newBands = [...prev]
        newBands[index] = { ...newBands[index], gain }
        return newBands
      })
    },
    [setEqualizerBands]
  )

  /** Set every band at once (used by presets). */
  const applyBands = useCallback(
    (gains: number[]) => {
      setEqualizerBands((prev) =>
        prev.map((band, index) => (gains[index] != null ? { ...band, gain: gains[index] } : band))
      )
    },
    [setEqualizerBands]
  )

  /** Reset all bands to 0 dB. */
  const resetEqualizer = useCallback(() => {
    setEqualizerBands((prev) => prev.map((band) => ({ ...band, gain: 0 })))
  }, [setEqualizerBands])

  return {
    showEqualizer,
    setShowEqualizer,
    updateBand,
    applyBands,
    resetEqualizer,
  }
}
