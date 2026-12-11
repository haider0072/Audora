import { needsLoudnessMeasure, normalizationFor } from "@/lib/normalization"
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

describe("normalizationFor", () => {
  it("applies nothing for a song not measured the current way", () => {
    expect(normalizationFor(song({ loudnessLUFS: -20, gainCorrection: 6 }))).toEqual({ gainDb: 0 })
  })

  it("hands over the correction and the true peak that caps a lift", () => {
    expect(normalizationFor(song({ loudnessLUFS: -20, gainCorrection: 6, truePeakDb: -3.5 }))).toEqual({
      gainDb: 6,
      truePeakDb: -3.5,
    })
  })

  it("gives no peak for digital silence, so it is never lifted", () => {
    expect(normalizationFor(song({ gainCorrection: 0, truePeakDb: null }))).toEqual({ gainDb: 0, truePeakDb: undefined })
  })
})
