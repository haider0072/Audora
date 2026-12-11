import { act, renderHook } from "@testing-library/react"

import { useAudioEngine } from "@/hooks/use-audio-engine"
import { DEFAULT_EQUALIZER_BANDS } from "@/hooks/use-equalizer-manager"
import { dbToGain } from "@/lib/audio-params"
import { designEq, eqFilterSpecs } from "@/lib/eq-design"
import { BUILT_IN_PRESETS, type EqualizerBand } from "@/lib/eq-presets"
import { equalizerKey } from "@/lib/normalization"

/**
 * A stand-in AudioContext that records the graph the engine builds. Each
 * param holds the value its automation settles on: the engine's ramps end
 * in an exact setValueAtTime, which is the value a listener ends up with.
 */
class FakeParam {
  constructor(public value: number) {}
  setTargetAtTime() {}
  setValueAtTime(value: number) {
    this.value = value
  }
  linearRampToValueAtTime(value: number) {
    this.value = value
  }
  setValueCurveAtTime(curve: Float32Array) {
    this.value = curve[curve.length - 1]
  }
  cancelAndHoldAtTime() {}
  cancelScheduledValues() {}
}

class FakeNode {
  outputs: FakeNode[] = []
  connect(node: FakeNode) {
    this.outputs.push(node)
    return node
  }
  disconnect() {
    this.outputs = []
  }
}

class FakeGain extends FakeNode {
  gain = new FakeParam(1)
}

class FakeBiquad extends FakeNode {
  type = "lowpass"
  frequency = new FakeParam(350)
  Q = new FakeParam(1)
  gain = new FakeParam(0)
}

const RATE = 48000

class FakeContext {
  sampleRate = RATE
  currentTime = 0
  state = "running"
  destination = new FakeNode()
  gains: FakeGain[] = []
  biquads: FakeBiquad[] = []
  createGain() {
    const node = new FakeGain()
    this.gains.push(node)
    return node
  }
  createBiquadFilter() {
    const node = new FakeBiquad()
    this.biquads.push(node)
    return node
  }
  createAnalyser() {
    return new FakeNode()
  }
  createMediaElementSource() {
    return new FakeNode()
  }
  resume() {
    return Promise.resolve()
  }
  close() {
    return Promise.resolve()
  }
}

const MY_EQ = BUILT_IN_PRESETS.find((preset) => preset.id === "my-eq")!.gains
const bandsAt = (gains: readonly number[]): EqualizerBand[] =>
  DEFAULT_EQUALIZER_BANDS.map((band, index) => ({ ...band, gain: gains[index] }))

beforeAll(() => {
  Object.assign(window, { AudioContext: FakeContext })
})

function renderGraph(initialBands: EqualizerBand[], volume = 100) {
  const audioRef = { current: document.createElement("audio") }
  const secondaryAudioRef = { current: document.createElement("audio") }
  const hook = renderHook(({ bands }) => useAudioEngine({ audioRef, secondaryAudioRef, equalizerBands: bands }), {
    initialProps: { bands: initialBands },
  })
  act(() => hook.result.current.changeVolume([volume]))
  act(() => hook.result.current.initializeAudioContext())

  const ctx = hook.result.current.audioContextRef.current as unknown as FakeContext
  const filters = ctx.biquads
  // Wired preamp → filters → normalization → master; find each by its place in the chain.
  const preamp = ctx.gains.find((gain) => gain.outputs.includes(filters[0]))!
  const normalization = filters[filters.length - 1].outputs[0] as FakeGain
  const master = normalization.outputs[0] as FakeGain
  return { ...hook, ctx, filters, preamp, normalization, master }
}

describe("the engine's equalizer graph", () => {
  it("keeps a flat equalizer at full volume bit-transparent: every filter 0 dB, every gain exactly 1", () => {
    const { filters, preamp, normalization, master } = renderGraph(DEFAULT_EQUALIZER_BANDS)

    expect(filters.map((filter) => filter.gain.value)).toEqual(Array(filters.length).fill(0))
    expect(preamp.gain.value).toBe(1)
    expect(normalization.gain.value).toBe(1)
    expect(master.gain.value).toBe(1)
  })

  it("chains the filters in band order between the preamp and normalization", () => {
    const { filters } = renderGraph(DEFAULT_EQUALIZER_BANDS)

    filters.slice(0, -1).forEach((filter, index) => expect(filter.outputs).toEqual([filters[index + 1]]))
  })

  it("builds the bank the design names, at the gains that play the sliders' curve", () => {
    const { filters } = renderGraph(bandsAt(MY_EQ))
    const specs = eqFilterSpecs(DEFAULT_EQUALIZER_BANDS.map((band) => band.frequency))
    const design = designEq(bandsAt(MY_EQ), RATE)

    expect(filters).toHaveLength(specs.length)
    filters.forEach((filter, index) => {
      expect(filter.type).toBe(specs[index].type)
      expect(filter.frequency.value).toBeCloseTo(specs[index].frequency, 6)
      if (specs[index].Q !== undefined) expect(filter.Q.value).toBe(specs[index].Q)
      expect(filter.gain.value).toBeCloseTo(design.filterGains[index], 9)
    })
  })

  it("takes the curve's real peak as headroom, not the largest slider", () => {
    const { preamp } = renderGraph(bandsAt(MY_EQ))
    const { peakDb } = designEq(bandsAt(MY_EQ), RATE)

    expect(preamp.gain.value).toBeCloseTo(dbToGain(-peakDb), 9)
    expect(peakDb).toBeGreaterThan(Math.max(...MY_EQ))
  })

  it("follows the bands into the filters and the headroom whenever they change", () => {
    const { rerender, filters, preamp } = renderGraph(DEFAULT_EQUALIZER_BANDS)
    const bass = BUILT_IN_PRESETS.find((preset) => preset.id === "bass-boost")!.gains

    rerender({ bands: bandsAt(bass) })
    const design = designEq(bandsAt(bass), RATE)
    filters.forEach((filter, index) => expect(filter.gain.value).toBeCloseTo(design.filterGains[index], 9))
    expect(preamp.gain.value).toBeCloseTo(dbToGain(-design.peakDb), 9)

    rerender({ bands: DEFAULT_EQUALIZER_BANDS })
    expect(filters.map((filter) => filter.gain.value)).toEqual(Array(filters.length).fill(0))
    expect(preamp.gain.value).toBe(1)
  })

  it("puts a manual preamp on top of the headroom", () => {
    const { result, preamp } = renderGraph(bandsAt(MY_EQ))
    const { peakDb } = designEq(bandsAt(MY_EQ), RATE)

    act(() => result.current.setPreamp(2))

    expect(preamp.gain.value).toBeCloseTo(dbToGain(2 - peakDb), 9)
  })
})

describe("the engine's loudness normalization", () => {
  const source = (gainDb: number, truePeakDb?: number) => ({ source: { gainDb, truePeakDb } })

  it("does nothing while it is off", () => {
    const { result, normalization } = renderGraph(DEFAULT_EQUALIZER_BANDS)

    act(() => result.current.applyNormalization(source(6, -10)))

    expect(normalization.gain.value).toBe(1)
  })

  it("lifts a quiet song only until its true peak reaches 0 dBTP, and takes no headroom for it", () => {
    const { result, normalization, preamp } = renderGraph(DEFAULT_EQUALIZER_BANDS)

    act(() => result.current.setNormalizationEnabled(true))
    act(() => result.current.applyNormalization(source(6, -3.5)))

    expect(normalization.gain.value).toBeCloseTo(dbToGain(3.5), 9)
    expect(preamp.gain.value).toBe(1)
  })

  it("lifts the whole correction when the song's peaks leave room for it", () => {
    const { result, normalization } = renderGraph(DEFAULT_EQUALIZER_BANDS)

    act(() => result.current.setNormalizationEnabled(true))
    act(() => result.current.applyNormalization(source(4, -9)))

    expect(normalization.gain.value).toBeCloseTo(dbToGain(4), 9)
  })

  it("never lifts a song whose true peak is unknown, but still turns a loud one down", () => {
    const { result, normalization } = renderGraph(DEFAULT_EQUALIZER_BANDS)

    act(() => result.current.setNormalizationEnabled(true))
    act(() => result.current.applyNormalization(source(6)))
    expect(normalization.gain.value).toBe(1)

    act(() => result.current.applyNormalization(source(-4.5, 0.8)))
    expect(normalization.gain.value).toBeCloseTo(dbToGain(-4.5), 9)
  })

  it("turns a song whose peaks are over 0 dBTP down at least that far", () => {
    const { result, normalization } = renderGraph(DEFAULT_EQUALIZER_BANDS)

    act(() => result.current.setNormalizationEnabled(true))
    act(() => result.current.applyNormalization(source(1, 0.8)))

    expect(normalization.gain.value).toBeCloseTo(dbToGain(-0.8), 9)
  })

  it("with the song measured through the curve that plays, takes no headroom and brings it to the target", () => {
    const { result, normalization, preamp } = renderGraph(bandsAt(MY_EQ))
    const eqKey = equalizerKey(bandsAt(MY_EQ), RATE)!

    act(() => result.current.setNormalizationEnabled(true))
    act(() =>
      result.current.applyNormalization({
        source: { gainDb: -5.5, truePeakDb: 0.8 },
        equalized: { gainDb: -7.2, truePeakDb: 6.0, eqKey },
      }),
    )

    expect(preamp.gain.value).toBe(1)
    expect(normalization.gain.value).toBeCloseTo(dbToGain(-7.2), 9)
  })

  it("caps the equalized gain where the equalized true peak reaches 0 dBTP", () => {
    const { result, normalization } = renderGraph(bandsAt(MY_EQ))
    const eqKey = equalizerKey(bandsAt(MY_EQ), RATE)!

    act(() => result.current.setNormalizationEnabled(true))
    act(() => result.current.applyNormalization({ equalized: { gainDb: 3, truePeakDb: -1.5, eqKey } }))

    expect(normalization.gain.value).toBeCloseTo(dbToGain(1.5), 9)
  })

  it("works from the source and the curve's headroom while the song has no measure through this curve", () => {
    const { result, normalization, preamp } = renderGraph(bandsAt(MY_EQ))
    const { peakDb } = designEq(bandsAt(MY_EQ), RATE)
    const otherCurve = equalizerKey(bandsAt([6, 0, 0, 0, 0, 0, 0, 0, 0, 0]), RATE)!

    act(() => result.current.setNormalizationEnabled(true))
    act(() =>
      result.current.applyNormalization({
        source: { gainDb: -5.5, truePeakDb: 0.8 },
        equalized: { gainDb: -7.2, truePeakDb: 6.0, eqKey: otherCurve },
      }),
    )

    expect(preamp.gain.value).toBeCloseTo(dbToGain(-peakDb), 9)
    expect(normalization.gain.value).toBeCloseTo(dbToGain(-5.5), 9)
  })

  it("falls back to the curve's headroom the moment the curve changes away from the measured one", () => {
    const { result, rerender, normalization, preamp } = renderGraph(bandsAt(MY_EQ))
    const eqKey = equalizerKey(bandsAt(MY_EQ), RATE)!
    const bass = BUILT_IN_PRESETS.find((preset) => preset.id === "bass-boost")!.gains

    act(() => result.current.setNormalizationEnabled(true))
    act(() =>
      result.current.applyNormalization({
        source: { gainDb: -5.5, truePeakDb: 0.8 },
        equalized: { gainDb: -7.2, truePeakDb: 6.0, eqKey },
      }),
    )
    rerender({ bands: bandsAt(bass) })

    expect(preamp.gain.value).toBeCloseTo(dbToGain(-designEq(bandsAt(bass), RATE).peakDb), 9)
    expect(normalization.gain.value).toBeCloseTo(dbToGain(-5.5), 9)
  })

  it("uses the source measure as it is for a flat equalizer, whatever curve it was once measured through", () => {
    const { result, normalization, preamp } = renderGraph(DEFAULT_EQUALIZER_BANDS)
    const myEq = equalizerKey(bandsAt(MY_EQ), RATE)!

    act(() => result.current.setNormalizationEnabled(true))
    act(() =>
      result.current.applyNormalization({
        source: { gainDb: -5.5, truePeakDb: 0.8 },
        equalized: { gainDb: -7.2, truePeakDb: 6.0, eqKey: myEq },
      }),
    )

    expect(preamp.gain.value).toBe(1)
    expect(normalization.gain.value).toBeCloseTo(dbToGain(-5.5), 9)
  })

  it("reports the output's sample rate once the context exists", () => {
    const { result } = renderGraph(DEFAULT_EQUALIZER_BANDS)

    expect(result.current.sampleRate).toBe(RATE)
  })
})
