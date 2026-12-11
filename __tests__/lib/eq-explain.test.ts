import { DEFAULT_EQUALIZER_BANDS } from "@/hooks/use-equalizer-manager"
import { bandRole, describeBand, describeCurve } from "@/lib/eq-explain"
import { BUILT_IN_PRESETS, type EqualizerBand } from "@/lib/eq-presets"

function bandsAt(gains: readonly number[]): EqualizerBand[] {
  return DEFAULT_EQUALIZER_BANDS.map((band, index) => ({ ...band, gain: gains[index] }))
}

function presetBands(id: string): EqualizerBand[] {
  return bandsAt(BUILT_IN_PRESETS.find((preset) => preset.id === id)!.gains)
}

describe("bandRole", () => {
  it("names every band of the equalizer, each once", () => {
    const names = DEFAULT_EQUALIZER_BANDS.map((band) => bandRole(band.frequency)?.name)
    expect(names).toEqual(["Rumble", "Bass", "Punch", "Warmth", "Body", "Mids", "Presence", "Clarity", "Sparkle", "Air"])
  })

  it("has no role for a frequency the equalizer has no band at", () => {
    expect(bandRole(100)).toBeUndefined()
  })
})

describe("describeCurve", () => {
  it("says a flat curve plays songs as mastered", () => {
    expect(describeCurve(presetBands("flat"))).toBe("Flat: every song plays as it was mastered.")
  })

  it("names each stretch of neighbouring bands moved the same way, and mids left alone", () => {
    expect(describeCurve(presetBands("xb100"))).toBe(
      "Slight lift at 125 Hz (punch) and gentle lift from 4k to 16k Hz (clarity, sparkle, air). Mids untouched.",
    )
  })

  it("splits a stretch where the direction turns, and leaves out mids untouched once they move", () => {
    expect(describeCurve(bandsAt([0, 0, 0, 0, 2, -2, 0, 0, 0, 0]))).toBe(
      "Gentle lift at 500 Hz (body) and gentle cut at 1k Hz (mids).",
    )
  })

  it("words how far a stretch moves by its largest move", () => {
    expect(describeCurve(bandsAt([1, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toMatch(/^Slight lift at 32 Hz/)
    expect(describeCurve(bandsAt([1.5, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toMatch(/^Gentle lift at 32 Hz/)
    expect(describeCurve(bandsAt([-3, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toMatch(/^Clear cut at 32 Hz/)
    expect(describeCurve(bandsAt([6, 1, 0, 0, 0, 0, 0, 0, 0, 0]))).toMatch(/^Strong lift from 32 to 64 Hz \(rumble, bass\)/)
  })

  it("lists three stretches or more with commas", () => {
    expect(describeCurve(bandsAt([2, 0, -2, 0, 2, 0, 0, 0, 0, 0]))).toBe(
      "Gentle lift at 32 Hz (rumble), gentle cut at 125 Hz (punch), and gentle lift at 500 Hz (body).",
    )
  })

  it("passes over moves under half a dB, and says so when that is all there is", () => {
    expect(describeCurve(bandsAt([0, 0, 0, 0, 0, 0, 0, 0.4, 1, 0]))).toBe("Slight lift at 8k Hz (sparkle). Mids untouched.")
    expect(describeCurve(bandsAt([0.3, 0, 0, 0, -0.4, 0, 0, 0, 0, 0]))).toBe(
      "Moves under 0.5 dB only, so it sounds all but flat.",
    )
  })
})

describe("describeBand", () => {
  it("says what a band carries and where it is set", () => {
    const [, , punch] = presetBands("xb100")
    expect(describeBand(punch)).toBe("The thump of a kick and the body of a bass line. Too much sounds bloated. Set to +1.0 dB.")
  })

  it("says a band at 0 dB is left flat, even one that rounds to it", () => {
    expect(describeBand({ frequency: 500, gain: 0.04, label: "500Hz" })).toMatch(/Left flat\.$/)
  })

  it("has nothing to say about a band with no known role", () => {
    expect(describeBand({ frequency: 100, gain: 1, label: "100Hz" })).toBeUndefined()
  })
})
