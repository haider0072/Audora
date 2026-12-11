/** The equalizer in words for the Sound panel: what each band carries, and what a curve of them does. */

import { formatDb, formatFrequency } from "@/lib/eq-format"
import { isFlat, type EqualizerBand } from "@/lib/eq-presets"

/** A band's part in the sound: a short name for under its fader, and what it carries. */
export interface BandRole {
  name: string
  carries: string
}

/** The role of each equalizer band, by its centre frequency in Hz. */
const BAND_ROLES: Readonly<Record<number, BandRole>> = {
  32: { name: "Rumble", carries: "Sub-bass felt more than heard: deep synths and rumble. Small speakers can't play it." },
  64: { name: "Bass", carries: "Bass weight: bass guitar, 808s, the low end of a kick. Too much sounds boomy." },
  125: { name: "Punch", carries: "The thump of a kick and the body of a bass line. Too much sounds bloated." },
  250: { name: "Warmth", carries: "Warmth in voices, guitars and piano. Too much turns muddy." },
  500: { name: "Body", carries: "The fullness of instruments. Too much sounds boxy, too little sounds thin." },
  1000: { name: "Mids", carries: "The core of vocals and most instruments. Too much sounds nasal." },
  2000: { name: "Presence", carries: "Where voices step forward. Too much sounds shouty." },
  4000: { name: "Clarity", carries: "Edge and detail: guitar bite and consonants. Too much turns harsh." },
  8000: { name: "Sparkle", carries: "Cymbals, hi-hats and s sounds. Too much turns sizzly." },
  16000: { name: "Air", carries: "Openness above everything else. Many ears and small speakers hear little of it." },
}

/** The role of the band at `frequency`; none for a frequency the equalizer has no band at. */
export function bandRole(frequency: number): BandRole | undefined {
  return BAND_ROLES[frequency]
}

/**
 * The smallest move the summary names, in dB. Below about half a dB a broad
 * band is hard to hear, and naming it would read a rounding as a choice.
 */
export const AUDIBLE_CHANGE_DB = 0.5

/** The bands the summary calls the mids, in Hz: where voices and most instruments live. */
const MIDS_HZ = { low: 250, high: 2000 } as const

/** How a stretch of bands moves, worded by its largest move: the first whose limit in dB it is under. */
const STRENGTHS: ReadonlyArray<{ under: number; word: string }> = [
  { under: 1.5, word: "slight" },
  { under: 3, word: "gentle" },
  { under: 6, word: "clear" },
  { under: Infinity, word: "strong" },
]

const LIST = new Intl.ListFormat("en", { type: "conjunction" })

function isAudible(gain: number): boolean {
  return Math.abs(gain) >= AUDIBLE_CHANGE_DB
}

/** Neighbouring bands moved the same way, each stretch as its run of bands. */
function audibleStretches(bands: readonly EqualizerBand[]): EqualizerBand[][] {
  const stretches: EqualizerBand[][] = []
  let current: EqualizerBand[] = []
  for (const band of bands) {
    const continues = current.length > 0 && Math.sign(current[0].gain) === Math.sign(band.gain)
    if (isAudible(band.gain) && continues) {
      current.push(band)
      continue
    }
    if (current.length > 0) stretches.push(current)
    current = isAudible(band.gain) ? [band] : []
  }
  if (current.length > 0) stretches.push(current)
  return stretches
}

function describeStretch(stretch: readonly EqualizerBand[]): string {
  const largest = Math.max(...stretch.map((band) => Math.abs(band.gain)))
  const strength = STRENGTHS.find(({ under }) => largest < under)!.word
  const direction = stretch[0].gain > 0 ? "lift" : "cut"
  const first = formatFrequency(stretch[0].frequency)
  const last = formatFrequency(stretch[stretch.length - 1].frequency)
  const where = stretch.length === 1 ? `at ${first} Hz` : `from ${first} to ${last} Hz`
  const names = [...new Set(stretch.map((band) => bandRole(band.frequency)?.name.toLowerCase()))].filter(Boolean)
  return names.length > 0 ? `${strength} ${direction} ${where} (${names.join(", ")})` : `${strength} ${direction} ${where}`
}

/**
 * What the bands do to the sound, in a sentence: each stretch of neighbouring
 * bands moved the same way, how far and where, and whether the mids are left
 * alone. Moves under AUDIBLE_CHANGE_DB go unnamed.
 */
export function describeCurve(bands: readonly EqualizerBand[]): string {
  if (isFlat(bands)) return "Flat: every song plays as it was mastered."
  const stretches = audibleStretches(bands)
  if (stretches.length === 0) return `Moves under ${AUDIBLE_CHANGE_DB} dB only, so it sounds all but flat.`
  const sentence = LIST.format(stretches.map(describeStretch))
  const midsUntouched = bands.every(
    (band) => band.frequency < MIDS_HZ.low || band.frequency > MIDS_HZ.high || !isAudible(band.gain),
  )
  const capitalized = sentence.charAt(0).toUpperCase() + sentence.slice(1)
  return midsUntouched ? `${capitalized}. Mids untouched.` : `${capitalized}.`
}

/** What a band carries and where it is set now; none for a band with no known role. */
export function describeBand(band: EqualizerBand): string | undefined {
  const role = bandRole(band.frequency)
  if (!role) return undefined
  const shown = formatDb(band.gain)
  const setting = shown === formatDb(0) ? "Left flat." : `Set to ${shown} dB.`
  return `${role.carries} ${setting}`
}
