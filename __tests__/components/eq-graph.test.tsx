import { act, render } from "@testing-library/react"

import { EqGraph, type SpectrumTap } from "@/components/sound/eq-graph"
import { GRAPH_SIZE, yForGain } from "@/lib/eq-graph"
import { BUILT_IN_PRESETS, EQ_GAIN_LIMIT, type EqualizerBand } from "@/lib/eq-presets"

const FREQUENCIES = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
const MY_EQ = BUILT_IN_PRESETS.find((preset) => preset.id === "my-eq")!.gains

const bandsAt = (gains: readonly number[]): EqualizerBand[] =>
  FREQUENCIES.map((frequency, index) => ({ frequency, gain: gains[index], label: `${frequency}Hz` }))

/** The points of a path drawn by lib/eq-graph, as [x, y]. */
const pointsOf = (d: string | null) =>
  (d ?? "").replace(/^M/, "").replace(/Z$/, "").split("L").map((pair) => pair.split(",").map(Number))

/** An analyser that reads every bin at `level`, and the volume ahead of it. */
function fakeTap(level: number, volume: number) {
  const analyser = {
    fftSize: 2048,
    get frequencyBinCount() {
      return this.fftSize / 2
    },
    context: { sampleRate: 48000 },
    getFloatFrequencyData: jest.fn((bins: Float32Array) => bins.fill(level)),
  }
  const tap: SpectrumTap = {
    analyser: { current: analyser as unknown as AnalyserNode },
    volume: { current: { gain: { value: volume } } as unknown as GainNode },
  }
  return { tap, analyser }
}

function renderGraph(props: Partial<Parameters<typeof EqGraph>[0]> = {}) {
  const view = render(<EqGraph bands={bandsAt(MY_EQ)} sampleRate={48000} spectrum={null} {...props} />)
  const path = (name: string) => view.container.querySelector(`.sound-graph-${name}`)!
  return { ...view, path }
}

describe("EqGraph", () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  it("draws the curve through every knob: each band's gain over its fader", () => {
    const { path } = renderGraph()
    const points = pointsOf(path("curve").getAttribute("d"))
    FREQUENCIES.forEach((_, band) => {
      const x = ((band + 0.5) / FREQUENCIES.length) * GRAPH_SIZE
      const [, y] = points.find(([px]) => Math.abs(px - x) < 0.05)!
      expect(y).toBeCloseTo(yForGain(MY_EQ[band], EQ_GAIN_LIMIT), 0)
    })
  })

  it("draws a flat equalizer as a line at 0 dB, the whole way across", () => {
    const { path } = renderGraph({ bands: bandsAt(Array(10).fill(0)) })
    expect(pointsOf(path("curve").getAttribute("d")).every(([, y]) => y === GRAPH_SIZE / 2)).toBe(true)
  })

  it("draws the spectrum while the music plays, at a fine FFT, with the volume taken back off", () => {
    const { tap, analyser } = fakeTap(-80, 0.1)
    const { path } = renderGraph({ spectrum: tap })
    act(() => void jest.advanceTimersByTime(100))

    expect(analyser.fftSize).toBe(8192)
    expect(analyser.getFloatFrequencyData).toHaveBeenCalled()
    // −80 dBFS at a volume of −20 dB reads as −60, a half of the way down the −100…−20 range.
    const points = pointsOf(path("spectrum").getAttribute("d"))
    expect(points[1][1]).toBeCloseTo(GRAPH_SIZE / 2, 0)
  })

  it("draws no spectrum at no volume, and clears it once the music stops", () => {
    const silent = fakeTap(-60, 0)
    const { path, rerender } = renderGraph({ spectrum: silent.tap })
    act(() => void jest.advanceTimersByTime(100))
    expect(path("spectrum").hasAttribute("d")).toBe(false)

    const playing = fakeTap(-60, 1)
    rerender(<EqGraph bands={bandsAt(MY_EQ)} sampleRate={48000} spectrum={playing.tap} />)
    act(() => void jest.advanceTimersByTime(100))
    expect(path("spectrum").hasAttribute("d")).toBe(true)

    rerender(<EqGraph bands={bandsAt(MY_EQ)} sampleRate={48000} spectrum={null} />)
    const reads = playing.analyser.getFloatFrequencyData.mock.calls.length
    act(() => void jest.advanceTimersByTime(100))
    expect(path("spectrum").hasAttribute("d")).toBe(false)
    expect(playing.analyser.getFloatFrequencyData).toHaveBeenCalledTimes(reads)
  })

  it("keeps the spectrum running through a fader move", () => {
    const { tap } = fakeTap(-60, 1)
    const { rerender } = renderGraph({ spectrum: tap })
    act(() => void jest.advanceTimersByTime(100))
    const stop = jest.spyOn(window, "cancelAnimationFrame")

    rerender(<EqGraph bands={bandsAt(MY_EQ.map((gain) => gain + 1))} sampleRate={48000} spectrum={tap} />)
    act(() => void jest.advanceTimersByTime(100))
    expect(stop).not.toHaveBeenCalled()
    stop.mockRestore()
  })
})
