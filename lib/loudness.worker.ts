/**
 * Measures one channel at a time for `LoudnessAnalyzer`, off the main thread:
 * as it is, through the equalizer, or both.
 *
 * The true-peak oversampling is about a billion multiply-adds for a
 * four-minute song: seconds of work that would freeze the window if it ran
 * there, and that a background tab's throttled timers could not slice.
 */

import { filterSamples, measureChannel, type Biquad, type ChannelMeasure } from "@/lib/loudness"

/** One channel's samples, handed over (transferred, not copied), its rate, and what to measure. */
export interface ChannelJob {
  samples: Float32Array
  sampleRate: number
  /** Measure the channel as it is. */
  source: boolean
  /** Also measure it through these filters; null to skip. */
  equalizer: Biquad[] | null
}

/** The channel's measures, each null when it was not asked for. */
export interface ChannelResult {
  source: ChannelMeasure | null
  equalized: ChannelMeasure | null
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<ChannelJob>) => void) | null
  postMessage: (message: ChannelResult, transfer: Transferable[]) => void
}

scope.onmessage = ({ data }) => {
  const source = data.source ? measureChannel(data.samples, data.sampleRate) : null
  const equalized = data.equalizer
    ? measureChannel(filterSamples(data.samples, data.equalizer), data.sampleRate)
    : null
  const transfer = [source, equalized].flatMap((measure) => (measure ? [measure.stepEnergies.buffer] : []))
  scope.postMessage({ source, equalized }, transfer)
}
