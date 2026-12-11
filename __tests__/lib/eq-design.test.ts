import { designEq, eqBiquads, eqCurveDb, eqFilterSpecs, eqResponseDb, PEAKING_Q, type EqFilterSpec } from "@/lib/eq-design"
import { filterSamples } from "@/lib/loudness"
import { BUILT_IN_PRESETS, EQ_GAIN_LIMIT, type EqualizerBand } from "@/lib/eq-presets"

const FREQUENCIES = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
const RATES = [44100, 48000, 96000]
const MY_EQ = BUILT_IN_PRESETS.find((preset) => preset.id === "my-eq")!.gains

const bands = (gains: readonly number[]): EqualizerBand[] =>
  FREQUENCIES.map((frequency, index) => ({ frequency, gain: gains[index], label: `${frequency}Hz` }))

/** Response of a design at each frequency, in dB. */
function heard(gains: readonly number[], sampleRate: number, at: readonly number[]): number[] {
  const { filterGains } = designEq(bands(gains), sampleRate)
  const specs = eqFilterSpecs(FREQUENCIES)
  return at.map((frequency) => eqResponseDb(specs, filterGains, frequency, sampleRate))
}

describe("the biquad math", () => {
  // The bank as it was before matching: shelves on the edge bands, Q 1.41,
  // sliders straight into the filters. The numbers are what Chromium's own
  // BiquadFilterNode.getFrequencyResponse returned for it, so they pin this
  // module's formulas to what the browser plays.
  const OLD_BANK: EqFilterSpec[] = FREQUENCIES.map((frequency, index) => {
    if (index === 0) return { type: "lowshelf", frequency }
    if (index === FREQUENCIES.length - 1) return { type: "highshelf", frequency }
    return { type: "peaking", frequency, Q: 1.41 }
  })

  it("matches Chromium's response for My EQ at 44.1 kHz", () => {
    const chromium: [number, number][] = [
      [32, 1.2], [64, 2.7], [125, 3.3], [250, 0.3], [500, -1.6], [1000, -1.7], [2000, 0.1],
      [4000, 2.3], [8000, 6.1], [10000, 3.6], [12000, 2.0], [14000, 1.9], [16000, 3.2],
    ]
    for (const [frequency, db] of chromium) {
      expect(eqResponseDb(OLD_BANK, MY_EQ, frequency, 44100)).toBeCloseTo(db, 1)
    }
  })

  it("matches Chromium's half-gain shelf at 48 kHz: +6 dB at 16 kHz gave +3.0", () => {
    const top6 = [0, 0, 0, 0, 0, 0, 0, 0, 0, 6]
    const chromium: [number, number][] = [[8000, 0.1], [12000, 0.6], [14000, 1.5], [16000, 3.0]]
    for (const [frequency, db] of chromium) {
      expect(eqResponseDb(OLD_BANK, top6, frequency, 48000)).toBeCloseTo(db, 1)
    }
  })
})

describe("eqFilterSpecs", () => {
  it("puts a peaking filter at Q 1 on every band and a shelf half an octave inside each edge band", () => {
    const specs = eqFilterSpecs(FREQUENCIES)
    expect(specs).toHaveLength(FREQUENCIES.length + 2)
    expect(specs[0]).toEqual({ type: "lowshelf", frequency: 32 * Math.SQRT2 })
    expect(specs[specs.length - 1]).toEqual({ type: "highshelf", frequency: 16000 / Math.SQRT2 })
    specs.slice(1, -1).forEach((spec, index) => {
      expect(spec).toEqual({ type: "peaking", frequency: FREQUENCIES[index], Q: PEAKING_Q })
    })
    expect(PEAKING_Q).toBe(1)
  })
})

describe("designEq", () => {
  it.each(RATES)("plays every built-in preset's sliders at their own frequencies at %i Hz", (sampleRate) => {
    for (const preset of BUILT_IN_PRESETS) {
      const response = heard(preset.gains, sampleRate, FREQUENCIES)
      response.forEach((db, index) => expect(Math.abs(db - preset.gains[index])).toBeLessThan(0.01))
    }
  })

  it("gives an edge band its whole value at its own frequency", () => {
    for (const sampleRate of RATES) {
      const [at16k] = heard([0, 0, 0, 0, 0, 0, 0, 0, 0, 6], sampleRate, [16000])
      const [at32] = heard([6, 0, 0, 0, 0, 0, 0, 0, 0, 0], sampleRate, [32])
      expect(at16k).toBeCloseTo(6, 2)
      expect(at32).toBeCloseTo(6, 2)
    }
  })

  it.each(RATES)("plays the edge sliders exactly at DC and at Nyquist at %i Hz", (sampleRate) => {
    for (const preset of BUILT_IN_PRESETS) {
      const [dc, nyquist] = heard(preset.gains, sampleRate, [0, sampleRate / 2])
      expect(dc).toBeCloseTo(preset.gains[0], 6)
      expect(nyquist).toBeCloseTo(preset.gains[preset.gains.length - 1], 6)
    }
  })

  it("holds the edge sliders below 32 Hz and above 16 kHz instead of running on past them", () => {
    // Before, 32 Hz at +6 climbed to +8.35 under 20 Hz, and a −2 dB cut at 64 Hz lifted the
    // region under 25 Hz by 0.8 dB.
    const singleBands = FREQUENCIES.flatMap((_, band) =>
      [6, -6].map((gain) => FREQUENCIES.map((__, index) => (index === band ? gain : 0))),
    )
    const curves = [...BUILT_IN_PRESETS.map((preset) => preset.gains), ...singleBands, [0, -2, -1, 0, 0, 0, 0, 0, 0, 0]]
    const specs = eqFilterSpecs(FREQUENCIES)
    for (const sampleRate of RATES) {
      for (const gains of curves) {
        const { filterGains } = designEq(bands(gains), sampleRate)
        const low = gains[0]
        const high = gains[gains.length - 1]
        for (let f = 1; f <= 32; f *= 1.02) {
          expect(Math.abs(eqResponseDb(specs, filterGains, f, sampleRate) - low)).toBeLessThan(0.6)
        }
        for (let f = 16000; f <= sampleRate / 2; f *= 1.02) {
          expect(Math.abs(eqResponseDb(specs, filterGains, f, sampleRate) - high)).toBeLessThan(0.6)
        }
      }
    }
  })

  it("fills My EQ's treble between 8 and 16 kHz and holds it above, instead of a 3.5 dB hole", () => {
    const [at10k, at12k, at14k, at18k, at20k] = heard(MY_EQ, 48000, [10000, 12000, 14000, 18000, 20000])
    for (const db of [at10k, at12k, at14k]) expect(db).toBeGreaterThan(5.3)
    for (const db of [at18k, at20k]) expect(db).toBeGreaterThan(5.5)
  })

  it("keeps neighbouring bands from bleeding: one band moved leaves the next one at 0 dB", () => {
    const response = heard([0, 0, 0, 0, 0, 12, 0, 0, 0, 0], 48000, [500, 1000, 2000])
    expect(response[0]).toBeCloseTo(0, 2)
    expect(response[1]).toBeCloseTo(12, 2)
    expect(response[2]).toBeCloseTo(0, 2)
  })

  it("keeps a flat equalizer bit-transparent: every filter exactly 0 dB", () => {
    for (const sampleRate of RATES) {
      const design = designEq(bands(Array(10).fill(0)), sampleRate)
      expect(design.filterGains).toEqual(Array(eqFilterSpecs(FREQUENCIES).length).fill(0))
      expect(design.peakDb).toBe(0)
    }
  })

  it("finds the real peak of the curve, DC to Nyquist", () => {
    const specs = eqFilterSpecs(FREQUENCIES)
    for (const preset of [...BUILT_IN_PRESETS.map((p) => p.gains), [0, -2, -1, 0, 0, 0, 0, 0, 0, 0]]) {
      for (const sampleRate of RATES) {
        const design = designEq(bands(preset), sampleRate)
        let brute = -Infinity
        for (let f = 1; f < sampleRate / 2; f *= 1.002) brute = Math.max(brute, eqResponseDb(specs, design.filterGains, f, sampleRate))
        brute = Math.max(brute, eqResponseDb(specs, design.filterGains, sampleRate / 2, sampleRate))
        expect(design.peakDb).toBeGreaterThanOrEqual(brute - 1e-6)
        expect(design.peakDb).toBeLessThan(brute + 0.01)
      }
    }
  })

  it("takes My EQ's peak above its largest slider, since the curve rises between 8 and 16 kHz", () => {
    const { peakDb } = designEq(bands(MY_EQ), 48000)
    expect(peakDb).toBeGreaterThan(5.8)
    expect(peakDb).toBeLessThan(6)
  })

  it("stays bounded on a curve no octave-wide bank can follow", () => {
    const zigzag = Array.from({ length: 10 }, (_, i) => (i % 2 === 0 ? EQ_GAIN_LIMIT : -EQ_GAIN_LIMIT))
    const { filterGains, peakDb } = designEq(bands(zigzag), 48000)
    filterGains.forEach((gain) => {
      expect(Number.isFinite(gain)).toBe(true)
      expect(Math.abs(gain)).toBeLessThanOrEqual(2 * EQ_GAIN_LIMIT)
    })
    expect(Number.isFinite(peakDb)).toBe(true)
  })

  it("meets every slider on random curves across the whole slider range", () => {
    let seed = 7
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    for (let trial = 0; trial < 200; trial++) {
      // A random walk: the kind of curve a hand on the faders draws.
      const gains: number[] = []
      let level = (random() * 2 - 1) * 8
      for (let i = 0; i < 10; i++) {
        level = Math.max(-EQ_GAIN_LIMIT, Math.min(EQ_GAIN_LIMIT, level + (random() * 2 - 1) * 6))
        gains.push(Math.round(level * 10) / 10)
      }
      const sampleRate = RATES[trial % RATES.length]
      heard(gains, sampleRate, FREQUENCIES).forEach((db, index) => expect(Math.abs(db - gains[index])).toBeLessThan(0.01))
    }
  })
})

describe("eqBiquads", () => {
  it("leaves out every filter of a flat equalizer, so nothing is run", () => {
    expect(eqBiquads(bands(Array(10).fill(0)), 48000)).toEqual([])
  })

  it("plays the designed curve when run over samples: a sine comes out at the curve's gain", () => {
    const sampleRate = 48000
    const edge = [6, 0, 0, 0, 0, 0, 0, 0, 0, 0]
    const specs = eqFilterSpecs(FREQUENCIES)
    for (const gains of [MY_EQ, edge]) {
      const filters = eqBiquads(bands(gains), sampleRate)
      const { filterGains } = designEq(bands(gains), sampleRate)
      for (const frequency of [25, 32, 100, 1000, 9000, 16000, 20000]) {
        // Two seconds, measured over the second, once the filters have settled; whole cycles either way.
        const input = Float32Array.from({ length: 2 * sampleRate }, (_, i) => 0.25 * Math.sin((2 * Math.PI * frequency * i) / sampleRate))
        const output = filterSamples(input, filters)
        const rms = (x: Float32Array) => Math.sqrt(x.subarray(sampleRate).reduce((sum, v) => sum + v * v, 0) / sampleRate)
        const heardDb = 20 * Math.log10(rms(output) / rms(input))
        expect(heardDb).toBeCloseTo(eqResponseDb(specs, filterGains, frequency, sampleRate), 2)
      }
    }
  })
})

describe("eqCurveDb", () => {
  it("is the designed bank's response: each slider at its band, and the same as the bank anywhere else", () => {
    const sampleRate = 44100
    const at = [20, 32, 45, 64, 1000, 1414, 16000, 22050]
    const curve = eqCurveDb(bands(MY_EQ), sampleRate, at)
    const { filterGains } = designEq(bands(MY_EQ), sampleRate)
    const specs = eqFilterSpecs(FREQUENCIES)
    at.forEach((frequency, i) => expect(curve[i]).toBeCloseTo(eqResponseDb(specs, filterGains, frequency, sampleRate), 9))
    expect(curve[1]).toBeCloseTo(MY_EQ[0], 2)
    expect(curve[6]).toBeCloseTo(MY_EQ[9], 2)
  })

  it("is 0 dB everywhere for a flat equalizer", () => {
    expect(eqCurveDb(bands(Array(10).fill(0)), 48000, [20, 1000, 24000])).toEqual([0, 0, 0])
  })
})
