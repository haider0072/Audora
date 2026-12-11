/**
 * Measures one channel at a time for `LoudnessAnalyzer`, off the main thread.
 *
 * The true-peak oversampling is about a billion multiply-adds for a
 * four-minute song: seconds of work that would freeze the window if it ran
 * there, and that a background tab's throttled timers could not slice.
 */

import { measureChannel, type ChannelMeasure } from "@/lib/loudness"

/** One channel's samples, handed over (transferred, not copied), and their rate. */
export interface ChannelJob {
  samples: Float32Array
  sampleRate: number
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<ChannelJob>) => void) | null
  postMessage: (message: ChannelMeasure, transfer: Transferable[]) => void
}

scope.onmessage = ({ data }) => {
  const measure = measureChannel(data.samples, data.sampleRate)
  scope.postMessage(measure, [measure.stepEnergies.buffer])
}
