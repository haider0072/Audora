import {
  equalizerKey,
  needsEqualizedMeasure,
  needsLoudnessMeasure,
  normalizationFor,
} from "@/lib/normalization"
import type { EqualizerBand } from "@/lib/eq-presets"
import type { Song } from "@/lib/song"

const song = (fields: Partial<Song>): Song => ({ id: "s", url: "", ...fields }) as Song

describe("needsLoudnessMeasure", () => {
  it("measures a song never measured", () => {
    expect(needsLoudnessMeasure(song({}))).toBe(true)
  })

  it("measures again a song measured the old way: a loudness but no true peak", () => {
    expect(needsLoudnessMeasure(song({ loudnessLUFS: -9.1, gainCorrection: -4.9 }))).toBe(true)
  })

  it("keeps a measure with a true peak, and one of digital silence", () => {
    expect(needsLoudnessMeasure(song({ loudnessLUFS: -9.1, gainCorrection: -4.9, truePeakDb: 0.4 }))).toBe(false)
    expect(needsLoudnessMeasure(song({ gainCorrection: 0, truePeakDb: null }))).toBe(false)
  })
})

const FREQUENCIES = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
const bands = (gains: number[]): EqualizerBand[] =>
  FREQUENCIES.map((frequency, i) => ({ frequency, gain: gains[i], label: `${frequency}Hz` }))
const MY_EQ = bands([1.5, 2, 3, 0, -1.5, -1.5, 0, 1.5, 5.8, 5.8])

describe("equalizerKey", () => {
  it("names no curve for a flat equalizer, which leaves a song as it is", () => {
    expect(equalizerKey(bands(Array(10).fill(0)), 48000)).toBeNull()
  })

  it("tells curves and output rates apart, and names the same curve the same way", () => {
    expect(equalizerKey(MY_EQ, 48000)).toBe(equalizerKey(bands([1.5, 2, 3, 0, -1.5, -1.5, 0, 1.5, 5.8, 5.8]), 48000))
    expect(equalizerKey(MY_EQ, 48000)).not.toBe(equalizerKey(MY_EQ, 44100))
    expect(equalizerKey(MY_EQ, 48000)).not.toBe(equalizerKey(bands([1.5, 2, 3, 0, -1.5, -1.5, 0, 1.5, 5.8, 5.5]), 48000))
  })
})

describe("needsEqualizedMeasure", () => {
  const eqKey = equalizerKey(MY_EQ, 48000)

  it("measures a song through a curve it has not been measured through", () => {
    expect(needsEqualizedMeasure(song({}), eqKey)).toBe(true)
    expect(
      needsEqualizedMeasure(song({ equalizedLoudness: { eqKey: "44100:other", gainCorrection: -6, truePeakDb: 2 } }), eqKey),
    ).toBe(true)
  })

  it("keeps a measure through the same curve, and needs none for a flat equalizer", () => {
    expect(needsEqualizedMeasure(song({ equalizedLoudness: { eqKey: eqKey!, gainCorrection: -6, truePeakDb: 2 } }), eqKey)).toBe(false)
    expect(needsEqualizedMeasure(song({}), null)).toBe(false)
  })
})

describe("normalizationFor", () => {
  it("applies nothing for a song not measured the current way", () => {
    expect(normalizationFor(song({ loudnessLUFS: -20, gainCorrection: 6 }))).toEqual({})
  })

  it("hands over the correction and the true peak that caps it", () => {
    expect(normalizationFor(song({ loudnessLUFS: -20, gainCorrection: 6, truePeakDb: -3.5 }))).toEqual({
      source: { gainDb: 6, truePeakDb: -3.5 },
    })
  })

  it("gives no peak for digital silence, so it is never lifted", () => {
    expect(normalizationFor(song({ gainCorrection: 0, truePeakDb: null }))).toEqual({
      source: { gainDb: 0, truePeakDb: undefined },
    })
  })

  it("hands over the measure through a curve with the curve it was taken for", () => {
    const equalizedLoudness = { eqKey: "48000:my-eq", gainCorrection: -7.2, truePeakDb: 6 }
    expect(normalizationFor(song({ gainCorrection: -5.5, truePeakDb: 0.8, equalizedLoudness }))).toEqual({
      source: { gainDb: -5.5, truePeakDb: 0.8 },
      equalized: { gainDb: -7.2, truePeakDb: 6, eqKey: "48000:my-eq" },
    })
  })
})
