/**
 * @jest-environment node
 */
import { channelWeights, filterSamples, kWeightingFilters, measureLoudness, type Biquad } from "@/lib/loudness"

const toDb = (amplitude: number) => 20 * Math.log10(amplitude)
const fromDb = (db: number) => Math.pow(10, db / 20)

function sine(seconds: number, frequency: number, amplitude: number, sampleRate: number, phase = 0): Float32Array {
  return Float32Array.from(
    { length: Math.round(seconds * sampleRate) },
    (_, i) => amplitude * Math.sin((2 * Math.PI * frequency * i) / sampleRate + phase),
  )
}

function concat(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((length, part) => length + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/** Raised-cosine fade in and out, so a test tone starts and ends without a step. */
function faded(samples: Float32Array, sampleRate: number, seconds = 0.05): Float32Array {
  const ramp = Math.round(seconds * sampleRate)
  return samples.map((sample, i) => {
    const edge = Math.min(i, samples.length - 1 - i)
    return edge >= ramp ? sample : sample * 0.5 * (1 - Math.cos((Math.PI * edge) / ramp))
  })
}

describe("kWeightingFilters", () => {
  it("gives BS.1770-4's 48 kHz coefficient table", () => {
    const [shelf, highPass] = kWeightingFilters(48000)
    expect(shelf.b0).toBeCloseTo(1.53512485958697, 10)
    expect(shelf.b1).toBeCloseTo(-2.69169618940638, 10)
    expect(shelf.b2).toBeCloseTo(1.19839281085285, 10)
    expect(shelf.a1).toBeCloseTo(-1.69065929318241, 10)
    expect(shelf.a2).toBeCloseTo(0.73248077421585, 10)
    expect([highPass.b0, highPass.b1, highPass.b2]).toEqual([1, -2, 1])
    expect(highPass.a1).toBeCloseTo(-1.99004745483398, 10)
    expect(highPass.a2).toBeCloseTo(0.99007225036621, 10)
  })
})

describe("filterSamples", () => {
  const impulse = Float32Array.from({ length: 4 }, (_, i) => (i === 0 ? 1 : 0))
  const biquad: Biquad = { b0: 0.5, b1: 0.25, b2: 0.125, a1: -0.5, a2: 0.25 }

  it("leaves samples as they are with no filters", () => {
    const samples = Float32Array.from([0.1, -0.2, 0.3])
    expect(Array.from(filterSamples(samples, []))).toEqual(Array.from(samples))
  })

  it("runs a biquad in direct form I", () => {
    // y[n] = b0 x[n] + b1 x[n−1] + b2 x[n−2] − a1 y[n−1] − a2 y[n−2]
    expect(Array.from(filterSamples(impulse, [biquad]))).toEqual([0.5, 0.5, 0.25, 0])
  })

  it("runs a chain as one filter after the other", () => {
    const samples = sine(0.05, 440, 0.5, 48000)
    const once = filterSamples(samples, [biquad])
    const chained = filterSamples(samples, [biquad, biquad])
    const twice = filterSamples(once, [biquad])
    chained.forEach((value, i) => expect(value).toBeCloseTo(twice[i], 6))
  })
})

describe("channelWeights", () => {
  it("weighs stereo evenly, 5.1 per BS.1770 without the LFE, and mono as the two speakers it plays on", () => {
    expect(channelWeights(2)).toEqual([1, 1])
    expect(channelWeights(6)).toEqual([1, 1, 1, 0, 1.41, 1.41])
    expect(channelWeights(1)).toEqual([2])
  })
})

describe("integrated loudness", () => {
  const RATE = 48000

  it("reads a full-scale 997 Hz tone in one channel as −3.01 LUFS, as BS.1770 specifies", () => {
    const tone = sine(4, 997, 1, RATE)
    expect(measureLoudness([tone, new Float32Array(tone.length)], RATE).integratedLufs).toBeCloseTo(-3.01, 1)
  })

  it("reads the same tone in both channels, and in mono, as 0 LUFS", () => {
    const tone = sine(4, 997, 1, RATE)
    expect(measureLoudness([tone, tone], RATE).integratedLufs).toBeCloseTo(0, 1)
    expect(measureLoudness([tone], RATE).integratedLufs).toBeCloseTo(0, 1)
  })

  // EBU Tech 3341 minimum requirements, cases 1–4: ±0.1 LU. Durations are a
  // fifth of the reference's; the gates act on levels, so the outcome is the same.
  it.each([
    ["case 1: −23 dBFS tone", [[4, -23]], -23],
    ["case 2: −33 dBFS tone", [[4, -33]], -33],
    ["case 3: quiet passages gated out", [[2, -36], [12, -23], [2, -36]], -23],
    ["case 4: silence and quiet gated out", [[2, -72], [2, -36], [12, -23], [2, -36], [2, -72]], -23],
  ])("%s", (_, segments, expected) => {
    const signal = concat(...(segments as number[][]).map(([seconds, db]) => sine(seconds, 1000, fromDb(db), RATE)))
    const lufs = measureLoudness([signal, signal], RATE).integratedLufs!
    expect(Math.abs(lufs - (expected as number))).toBeLessThanOrEqual(0.1)
  })

  it("does not depend on the sample rate", () => {
    for (const rate of [44100, 96000]) {
      const tone = sine(4, 1000, fromDb(-23), rate)
      expect(Math.abs(measureLoudness([tone, tone], rate).integratedLufs! + 23)).toBeLessThanOrEqual(0.1)
    }
  })

  it("has nothing to say about silence, or audio shorter than one 400 ms block", () => {
    expect(measureLoudness([new Float32Array(RATE * 5)], RATE).integratedLufs).toBeNull()
    expect(measureLoudness([sine(0.3, 1000, 0.5, RATE)], RATE).integratedLufs).toBeNull()
    expect(measureLoudness([], RATE).integratedLufs).toBeNull()
  })
})

describe("true peak", () => {
  it("finds the peak between samples: a quarter-rate tone sampled 45° off its crest", () => {
    for (const rate of [44100, 48000]) {
      // Every sample lands at ±0.707 (−3.01 dBFS); the waveform itself reaches 1.0.
      const tone = faded(sine(1, rate / 4, 1, rate, Math.PI / 4), rate)
      const { truePeak } = measureLoudness([tone], rate)
      expect(toDb(Math.max(...tone.map(Math.abs)))).toBeCloseTo(-3.01, 1)
      expect(Math.abs(toDb(truePeak))).toBeLessThan(0.2)
    }
  })

  it("reads an ordinary tone at its own amplitude", () => {
    for (const frequency of [100, 1000, 5000, 15000]) {
      const tone = faded(sine(1, frequency, 0.5, 48000, 0.3), 48000)
      expect(toDb(measureLoudness([tone], 48000).truePeak)).toBeCloseTo(toDb(0.5), 1)
    }
  })

  it("is never under the sample peak, and takes the loudest channel", () => {
    const quiet = sine(1, 440, 0.25, 48000)
    const loud = sine(1, 440, 0.8, 48000)
    expect(measureLoudness([quiet, loud], 48000).truePeak).toBeGreaterThanOrEqual(0.8)
  })

  it("reads 192 kHz audio as sampled, already past the oversampled rate", () => {
    const tone = sine(0.5, 1000, 0.6, 192000)
    expect(measureLoudness([tone], 192000).truePeak).toBe(Math.max(...tone.map(Math.abs)))
  })

  it("reads silence as 0", () => {
    expect(measureLoudness([new Float32Array(48000)], 48000).truePeak).toBe(0)
  })
})
