/**
 * Measures a song for loudness normalization: its integrated loudness and
 * true peak per ITU-R BS.1770-4 (`lib/loudness`), and the correction that
 * brings it to −14 LUFS.
 *
 * The browser decodes the file (off the main thread) at 44.1 kHz, the rate
 * nearly every output runs at or near; loudness does not depend on the rate,
 * and true peak is taken from that signal oversampled 4×. The measuring
 * itself runs in a worker (`loudness.worker.ts`), one channel at a time.
 *
 * The whole file is decoded into memory, which is why a song is measured
 * lazily, on first play, and only while normalization is on.
 */

import { combineChannels, type ChannelMeasure } from "@/lib/loudness"
import type { ChannelJob } from "@/lib/loudness.worker"

const TARGET_LUFS = -14
const DECODE_SAMPLE_RATE = 44100

export interface LoudnessResult {
  /** Integrated loudness in LUFS; null for a file with nothing to measure (silence, or under 400 ms). */
  lufs: number | null
  /** True peak in dBTP; null for digital silence. */
  truePeakDb: number | null
  /** dB that brings the song to −14 LUFS; 0 when its loudness cannot be measured. */
  gainCorrection: number
}

const roundTo = (value: number, decimals: number) => Math.round(value * 10 ** decimals) / 10 ** decimals

/** Hand one channel to the worker and wait for its measure. */
function measureInWorker(worker: Worker, job: ChannelJob): Promise<ChannelMeasure> {
  return new Promise((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<ChannelMeasure>) => resolve(event.data)
    worker.onerror = (event) => reject(new Error(`Loudness worker failed: ${event.message}`))
    worker.onmessageerror = () => reject(new Error("Loudness worker sent a message that could not be read"))
    worker.postMessage(job, [job.samples.buffer])
  })
}

export class LoudnessAnalyzer {
  /** Measure a file. Rejects when the file cannot be decoded or measured. */
  static async analyze(file: File): Promise<LoudnessResult> {
    const decoder = new OfflineAudioContext(1, 1, DECODE_SAMPLE_RATE)
    const audio = await decoder.decodeAudioData(await file.arrayBuffer())

    const worker = new Worker(new URL("./loudness.worker.ts", import.meta.url), { type: "module" })
    const measures: ChannelMeasure[] = []
    try {
      for (let channel = 0; channel < audio.numberOfChannels; channel++) {
        // A copy, so the transfer leaves the decoded buffer intact; one channel in flight at a time.
        const samples = audio.getChannelData(channel).slice()
        measures.push(await measureInWorker(worker, { samples, sampleRate: audio.sampleRate }))
      }
    } finally {
      worker.terminate()
    }

    const { integratedLufs, truePeak } = combineChannels(measures, audio.sampleRate)
    return {
      lufs: integratedLufs === null ? null : roundTo(integratedLufs, 1),
      truePeakDb: truePeak > 0 ? roundTo(20 * Math.log10(truePeak), 2) : null,
      gainCorrection: integratedLufs === null ? 0 : roundTo(TARGET_LUFS - integratedLufs, 1),
    }
  }
}
