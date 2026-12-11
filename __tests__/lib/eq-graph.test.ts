import {
  areaPath,
  frequencyAt,
  GRAPH_SIZE,
  graphPlaces,
  linePath,
  planSpectrum,
  SPECTRUM_CEILING_DB,
  SPECTRUM_FLOOR_DB,
  spectrumLevels,
  xAt,
  yForGain,
  yForLevel,
} from "@/lib/eq-graph"

const FREQUENCIES = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]

describe("eq-graph places", () => {
  it("puts every band's frequency over its own fader, and runs log between neighbours", () => {
    FREQUENCIES.forEach((frequency, band) => expect(frequencyAt(band, FREQUENCIES)).toBeCloseTo(frequency, 9))
    expect(frequencyAt(4.5, FREQUENCIES)).toBeCloseTo(Math.sqrt(500 * 1000), 9)
    expect(xAt(0, 10)).toBe(GRAPH_SIZE / 20)
    expect(xAt(9, 10)).toBe(GRAPH_SIZE - GRAPH_SIZE / 20)
  })

  it("spans half a fader past either end, an octave to a fader's width", () => {
    const places = graphPlaces(10)
    expect(places[0]).toBe(-0.5)
    expect(places[places.length - 1]).toBe(9.5)
    expect(frequencyAt(-0.5, FREQUENCIES)).toBeCloseTo(32 / Math.SQRT2, 9)
    expect(frequencyAt(9.5, FREQUENCIES)).toBeCloseTo(16000 * Math.SQRT2, 6)
    expect(xAt(places[0], 10)).toBe(0)
    expect(xAt(places[places.length - 1], 10)).toBe(GRAPH_SIZE)
  })

  it("rises in frequency all the way across", () => {
    const frequencies = graphPlaces(10).map((place) => frequencyAt(place, FREQUENCIES))
    frequencies.slice(1).forEach((frequency, i) => expect(frequency).toBeGreaterThan(frequencies[i]))
  })

  it("places a gain as the faders place their knobs: the limit at the top, 0 in the middle", () => {
    expect(yForGain(12, 12)).toBe(0)
    expect(yForGain(0, 12)).toBe(GRAPH_SIZE / 2)
    expect(yForGain(-12, 12)).toBe(GRAPH_SIZE)
    expect(yForGain(6, 12)).toBe(GRAPH_SIZE / 4)
  })

  it("holds a spectrum level within the graph, silence at the foot", () => {
    expect(yForLevel(SPECTRUM_CEILING_DB)).toBe(0)
    expect(yForLevel(SPECTRUM_CEILING_DB + 10)).toBe(0)
    expect(yForLevel(SPECTRUM_FLOOR_DB)).toBe(GRAPH_SIZE)
    expect(yForLevel(-Infinity)).toBe(GRAPH_SIZE)
    expect(yForLevel((SPECTRUM_CEILING_DB + SPECTRUM_FLOOR_DB) / 2)).toBe(GRAPH_SIZE / 2)
  })

  it("draws a line through one height per place, and closes an area on a baseline", () => {
    const heights = graphPlaces(2).map(() => 500)
    const line = linePath(heights, 2)
    expect(line.startsWith("M0.0,500.0L")).toBe(true)
    expect(line.endsWith("L1000.0,500.0")).toBe(true)
    expect(line.split("L")).toHaveLength(heights.length)
    expect(areaPath(heights, 2, GRAPH_SIZE)).toBe(`${line}L1000.0,1000.0L0.0,1000.0Z`)
  })
})

describe("eq-graph spectrum", () => {
  const sampleRate = 48000
  const binCount = 4096
  const binHz = sampleRate / (2 * binCount)
  const plan = planSpectrum(FREQUENCIES, sampleRate, binCount)
  const places = graphPlaces(FREQUENCIES.length)
  const placeOf = (frequency: number) =>
    places.reduce((best, place, i) =>
      Math.abs(Math.log(frequencyAt(place, FREQUENCIES) / frequency)) <
      Math.abs(Math.log(frequencyAt(places[best], FREQUENCIES) / frequency)) ? i : best, 0)

  it("shows a tone at the place over its frequency, at its level plus the offset", () => {
    const bins = new Float32Array(binCount).fill(-120)
    bins[Math.round(1000 / binHz)] = -30
    const levels = spectrumLevels(plan, bins, 6)
    expect(levels[placeOf(1000)]).toBeCloseTo(-24, 5)
    expect(levels[placeOf(4000)]).toBeCloseTo(-114, 5)
  })

  it("reads between two bins where a place is narrower than a bin", () => {
    const low = placeOf(25)
    expect(plan.from[low]).toBeGreaterThan(plan.to[low])
    const bins = new Float32Array(binCount).fill(-120)
    const at = plan.at[low]
    bins[Math.floor(at)] = -40
    bins[Math.floor(at) + 1] = -60
    expect(spectrumLevels(plan, bins, 0)[low]).toBeCloseTo(-40 - 20 * (at - Math.floor(at)), 5)
  })

  it("reads silence where a bin is silent, and nothing past Nyquist", () => {
    const narrow = planSpectrum(FREQUENCIES, 44100, binCount)
    const bins = new Float32Array(binCount).fill(-Infinity)
    const levels = spectrumLevels(narrow, bins, 0)
    expect(levels.every((level) => level === -Infinity)).toBe(true)
    // 16k·√2 is past 22.05 kHz: the last place reads no bin.
    const last = places.length - 1
    expect(Number.isNaN(narrow.at[last])).toBe(true)
    expect(spectrumLevels(narrow, new Float32Array(binCount).fill(-50), 0)[last]).toBe(-Infinity)
  })
})
