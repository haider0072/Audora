/**
 * Measures a song for loudness normalization: its integrated loudness and
 * true peak per ITU-R BS.1770-4 (`lib/loudness`), and the correction that
 * brings it to −14 LUFS. It can measure the song as it is, through the
 * equalizer the way it is heard, or both from one decode.
 *
 * The browser decodes the file (off the main thread) at the rate asked
 * for, which is the output's own, so the equalizer's filters are measured at
 * the rate they play at; loudness itself does not depend on the rate, and
 * true peak is taken from the signal oversampled to at least 176.4 kHz. The
 * measuring runs in a worker (`loudness.worker.ts`), one channel at a time.
 *
 * The whole file is decoded into memory, hundreds of MB for a long hi-res
 * song, so songs are measured one at a time, and a song is measured lazily:
 * on first play or preload, and only while normalization is on.
 */

import { combineChannels, type Biquad, type ChannelMeasure } from "@/lib/loudness"
import type { ChannelJob, ChannelResult } from "@/lib/loudness.worker"
import { NORMALIZATION_TARGET_LUFS } from "@/lib/normalization"

export interface LoudnessResult {
  /** Integrated loudness in LUFS; null for a file with nothing to measure (silence, or under 400 ms). */
  lufs: number | null
  /** True peak in dBTP; null for digital silence. */
  truePeakDb: number | null
  /** dB that brings the song to −14 LUFS; 0 when its loudness cannot be measured. */
  gainCorrection: number
}

export interface AnalyzeOptions {
  /** Rate to decode and measure at: the output's, so the equalizer is measured as it plays. */
  sampleRate: number
  /** Measure the song as it is. */
  source: boolean
  /** Measure it through these filters too (`eqBiquads`); null to skip. */
  equalizer: Biquad[] | null
  /**
   * Asked when the song's turn comes. A song no longer wanted, such as one
   * queued for an equalizer curve that has since changed, is dropped before
   * it is decoded, and its promise rejects with an AbortError.
   */
  isWanted?: () => boolean
}

/** The measures asked for; each null when it was not. */
export interface AnalyzeResult {
  source: LoudnessResult | null
  equalized: LoudnessResult | null
}

const roundTo = (value: number, decimals: number) => Math.round(value * 10 ** decimals) / 10 ** decimals

function toResult(measures: readonly ChannelMeasure[], sampleRate: number): LoudnessResult {
  const { integratedLufs, truePeak } = combineChannels(measures, sampleRate)
  return {
    lufs: integratedLufs === null ? null : roundTo(integratedLufs, 1),
    truePeakDb: truePeak > 0 ? roundTo(20 * Math.log10(truePeak), 2) : null,
    gainCorrection: integratedLufs === null ? 0 : roundTo(NORMALIZATION_TARGET_LUFS - integratedLufs, 1),
  }
}

/** Hand one channel to the worker and wait for its measures. */
function measureInWorker(worker: Worker, job: ChannelJob): Promise<ChannelResult> {
  return new Promise((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<ChannelResult>) => resolve(event.data)
    worker.onerror = (event) => reject(new Error(`Loudness worker failed: ${event.message}`))
    worker.onmessageerror = () => reject(new Error("Loudness worker sent a message that could not be read"))
    worker.postMessage(job, [job.samples.buffer])
  })
}

async function measure(file: File, options: AnalyzeOptions): Promise<AnalyzeResult> {
  const decoder = new OfflineAudioContext(1, 1, options.sampleRate)
  const audio = await decoder.decodeAudioData(await file.arrayBuffer())

  const worker = new Worker(new URL("./loudness.worker.ts", import.meta.url), { type: "module" })
  const source: ChannelMeasure[] = []
  const equalized: ChannelMeasure[] = []
  try {
    for (let channel = 0; channel < audio.numberOfChannels; channel++) {
      // A copy, so the transfer leaves the decoded buffer intact; one channel in flight at a time.
      const samples = audio.getChannelData(channel).slice()
      const result = await measureInWorker(worker, {
        samples,
        sampleRate: audio.sampleRate,
        source: options.source,
        equalizer: options.equalizer,
      })
      if (result.source) source.push(result.source)
      if (result.equalized) equalized.push(result.equalized)
    }
  } finally {
    worker.terminate()
  }

  return {
    source: options.source ? toResult(source, audio.sampleRate) : null,
    equalized: options.equalizer ? toResult(equalized, audio.sampleRate) : null,
  }
}

/** The last song asked for; each new one waits for it, so only one is decoded at a time. */
let queue: Promise<unknown> = Promise.resolve()

export class LoudnessAnalyzer {
  /** Measure a file. Rejects when the file cannot be decoded or measured, or is no longer wanted. */
  static analyze(file: File, options: AnalyzeOptions): Promise<AnalyzeResult> {
    const turn = queue.then(() => {
      if (options.isWanted && !options.isWanted()) {
        throw new DOMException("The measure is no longer wanted", "AbortError")
      }
      return measure(file, options)
    })
    // The next song waits for this one to settle either way; the failure itself goes to the caller.
    queue = turn.catch(() => undefined)
    return turn
  }
}
