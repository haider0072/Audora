import { describeHeadroom, formatDb, formatFrequency, parseDb } from "@/lib/eq-format"
import type { EqualizerBand } from "@/lib/eq-presets"

describe("formatDb", () => {
  it("signs gains to one decimal, with a true minus", () => {
    expect(formatDb(1.5)).toBe("+1.5")
    expect(formatDb(-1.5)).toBe("−1.5")
    expect(formatDb(5.8)).toBe("+5.8")
    expect(formatDb(0)).toBe("0.0")
  })

  it("reads a gain that rounds to nothing as nothing, never as −0.0", () => {
    expect(formatDb(-0.04)).toBe("0.0")
    expect(formatDb(0.04)).toBe("0.0")
    expect(formatDb(-0.06)).toBe("−0.1")
  })
})

describe("parseDb", () => {
  it("takes a typed or a typographic minus, and a trailing dB", () => {
    expect(parseDb("-1.5")).toBe(-1.5)
    expect(parseDb("−1.5")).toBe(-1.5)
    expect(parseDb("+3 dB")).toBe(3)
    expect(parseDb(" 2.25 ")).toBe(2.25)
  })

  it("gives nothing for what isn't a number", () => {
    expect(parseDb("")).toBeNull()
    expect(parseDb("loud")).toBeNull()
    expect(parseDb("1.2.3")).toBeNull()
  })
})

describe("formatFrequency", () => {
  it("names bands the way a fader bank does", () => {
    expect([32, 500, 1000, 16000].map(formatFrequency)).toEqual(["32", "500", "1k", "16k"])
  })
})

describe("describeHeadroom", () => {
  const FREQUENCIES = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
  const bands = (gains: number[]): EqualizerBand[] =>
    FREQUENCIES.map((frequency, i) => ({ frequency, gain: gains[i], label: `${frequency}Hz` }))
  const MY_EQ = bands([1.5, 2, 3, 0, -1.5, -1.5, 0, 1.5, 5.8, 5.8])

  it("takes the peak of the curve the filters play, so nothing clips", () => {
    // The sliders top out at +5.8; between 8 and 16 kHz the curve rises to +5.9.
    expect(describeHeadroom(MY_EQ, 0, false)).toBe("Headroom −5.9 dB for the curve's highest point · no clipping, no limiter")
  })

  it("takes none when every band cuts", () => {
    expect(describeHeadroom(bands(Array(10).fill(-2)), 0, false)).toBe(
      "No boost, so no headroom taken · no clipping, no limiter",
    )
  })

  it("takes the little a cut's matching leaves above 0 dB, since the curve does rise there", () => {
    // Holding 32 Hz at 0 against a −2 dB cut at 64 Hz leaves a ripple of +0.15 dB between them.
    expect(describeHeadroom(bands([0, -2, -1, 0, 0, 0, 0, 0, 0, 0]), 0, false)).toBe(
      "Headroom −0.2 dB for the curve's highest point · no clipping, no limiter",
    )
  })

  it("takes none for a flat equalizer", () => {
    expect(describeHeadroom(bands(Array(10).fill(0)), 0, false)).toBe("No boost, so no headroom taken · no clipping, no limiter")
  })

  it("says normalization measures each song through the curve instead of taking headroom for it", () => {
    expect(describeHeadroom(MY_EQ, 0, true)).toBe(
      "Each song measured through this curve, then brought to −14.0 LUFS as far as its peaks allow · no clipping, no limiter",
    )
  })

  it("says normalization with a flat equalizer brings each song to the target as far as its peaks allow", () => {
    expect(describeHeadroom(bands(Array(10).fill(0)), 0, true)).toBe(
      "Each song brought to −14.0 LUFS as far as its peaks allow · no clipping, no limiter",
    )
  })

  it("says a positive preamp can clip with normalization on too", () => {
    expect(describeHeadroom(MY_EQ, 2, true)).toContain("the preamp's +2.0 dB can clip")
  })

  it("says a positive preamp, on top of the headroom, can clip", () => {
    expect(describeHeadroom(MY_EQ, 3, false)).toBe("Headroom −5.9 dB for the curve's highest point · the preamp's +3.0 dB can clip")
  })
})
