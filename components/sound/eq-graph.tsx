"use client"

import { useEffect, useMemo, useRef, type RefObject } from "react"

import { eqCurveDb } from "@/lib/eq-design"
import {
  areaPath,
  frequencyAt,
  GRAPH_SIZE,
  graphPlaces,
  linePath,
  planSpectrum,
  spectrumLevels,
  yForGain,
  yForLevel,
  type SpectrumPlan,
} from "@/lib/eq-graph"
import { EQ_GAIN_LIMIT, type EqualizerBand } from "@/lib/eq-presets"

/** Where the spectrum is read from. */
export interface SpectrumTap {
  /** The analyser at the end of the chain, past the equalizer and normalization. */
  analyser: RefObject<AnalyserNode | null>
  /** The volume just ahead of it, taken back off so the spectrum holds still as the volume moves. */
  volume: RefObject<GainNode | null>
}

/** The analyser's FFT size: bins about 5 Hz apart, so even the lowest octave gets a few. */
const SPECTRUM_FFT_SIZE = 8192
/** How often the spectrum is redrawn; the analyser's own smoothing carries it between frames. */
const SPECTRUM_FRAME_MS = 1000 / 30

interface EqGraphProps {
  bands: readonly EqualizerBand[]
  /** The rate the filters run at, which shapes the very top of the curve. */
  sampleRate: number
  /** The music to show behind the curve while it plays; null for none. */
  spectrum: SpectrumTap | null
}

/**
 * Draw the music's spectrum into `pathRef` while `tap` is given, about 30
 * times a second. It stops when the tap goes (the music paused), and with
 * the graph, so nothing runs while the Sound sheet is closed.
 */
function useSpectrum(pathRef: RefObject<SVGPathElement | null>, frequencies: readonly number[], tap: SpectrumTap | null) {
  useEffect(() => {
    const path = pathRef.current
    if (!path || !tap) return
    let plan: SpectrumPlan | null = null
    let bins = new Float32Array(0)
    let drawnAt = -Infinity
    let frame = 0

    const draw = (now: number) => {
      frame = requestAnimationFrame(draw)
      if (now - drawnAt < SPECTRUM_FRAME_MS) return
      drawnAt = now
      const analyser = tap.analyser.current
      const volume = tap.volume.current?.gain.value ?? 0
      // Before the first play there is no analyser, and at no volume it reads nothing.
      if (!analyser || volume === 0) {
        path.removeAttribute("d")
        return
      }
      if (analyser.fftSize !== SPECTRUM_FFT_SIZE) analyser.fftSize = SPECTRUM_FFT_SIZE
      if (!plan || bins.length !== analyser.frequencyBinCount) {
        bins = new Float32Array(analyser.frequencyBinCount)
        plan = planSpectrum(frequencies, analyser.context.sampleRate, bins.length)
      }
      analyser.getFloatFrequencyData(bins)
      const heights = spectrumLevels(plan, bins, -20 * Math.log10(volume)).map(yForLevel)
      path.setAttribute("d", areaPath(heights, frequencies.length, GRAPH_SIZE))
    }

    frame = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(frame)
      path.removeAttribute("d")
    }
  }, [pathRef, frequencies, tap])
}

/**
 * The equalizer's curve as the filters play it (lib/eq-design), drawn over
 * the faders so it runs through every knob, with the music's spectrum
 * faint behind it while it plays. Placed by lib/eq-graph; styled by
 * `.sound-graph` in app/globals.css.
 */
export function EqGraph({ bands, sampleRate, spectrum }: EqGraphProps) {
  // The same frequencies keep one identity, so a fader move redraws the curve but leaves the spectrum running.
  const frequencyKey = bands.map((band) => band.frequency).join()
  const frequencies = useMemo(() => frequencyKey.split(",").map(Number), [frequencyKey])

  const curve = useMemo(() => {
    // Past Nyquist a digital filter has no response of its own: the curve holds the one it plays there.
    const nyquist = sampleRate / 2
    const at = graphPlaces(frequencies.length).map((place) => Math.min(frequencyAt(place, frequencies), nyquist))
    const heights = eqCurveDb(bands, sampleRate, at).map((db) => yForGain(db, EQ_GAIN_LIMIT))
    return {
      line: linePath(heights, frequencies.length),
      area: areaPath(heights, frequencies.length, yForGain(0, EQ_GAIN_LIMIT)),
    }
  }, [bands, frequencies, sampleRate])

  const spectrumRef = useRef<SVGPathElement>(null)
  useSpectrum(spectrumRef, frequencies, spectrum)

  return (
    <svg
      className="sound-graph"
      viewBox={`0 0 ${GRAPH_SIZE} ${GRAPH_SIZE}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <path ref={spectrumRef} className="sound-graph-spectrum" />
      <path className="sound-graph-area" d={curve.area} />
      <path className="sound-graph-curve" d={curve.line} />
    </svg>
  )
}
