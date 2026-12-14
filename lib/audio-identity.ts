import {
  readFlacHeader,
  STREAM_INFO_HEAD_BYTES,
  toHex,
  walkFlacMetadata,
  type ByteRange,
  type FlacHeader,
} from "@/lib/stream-info"

/**
 * What a file's audio is, whatever its tags, its cover or its name say, and
 * whether all of it is there. Shared by the browser (songs on this device)
 * and the server (the cloud indexer), which read the same few bytes.
 *
 * The same recording reaches the library more than once with other tags: from
 * a search and from a pasted link, say, or from two devices. Its name and
 * size then differ though its audio does not, so neither can tell that the
 * two are one song.
 *
 * Only FLAC can say this of itself. A song in any other format has no
 * identity, and is matched by its file's name and size alone.
 */

export interface AudioIdentity {
  /** The same for every file that holds the same audio. Absent when the file cannot say. */
  audioId?: string
  /** The audio ends before the file's header says it does, as a download cut off leaves it. */
  incomplete?: true
}

/** Audio frames hashed for a file without an MD5. Holds several frames at any bit rate. */
const FINGERPRINT_BYTES = 64 * 1024

/** Read from the end of a file to find its last frame, which is a fraction of this even in hi-res. */
const TAIL_BYTES = 128 * 1024

/** Read what `source`, a file of `size` bytes, holds. */
export async function readAudioIdentity(source: ByteRange, size: number): Promise<AudioIdentity> {
  const header = readFlacHeader(await source.slice(0, Math.min(size, STREAM_INFO_HEAD_BYTES)).arrayBuffer())
  if (!header) return {}

  const audioId = header.md5 ? `flac-md5:${header.md5}` : await frameFingerprint(source, size)
  const incomplete = await endsEarly(source, size, header)
  return { ...(audioId && { audioId }), ...(incomplete && { incomplete }) }
}

/** The same for a file on this device. One that cannot be read for it is taken as unknown, as it may still play. */
export async function readFileIdentity(file: File): Promise<AudioIdentity> {
  try {
    return await readAudioIdentity(file, file.size)
  } catch (error) {
    console.warn(`Could not tell which song ${file.name} holds:`, error)
    return {}
  }
}

/**
 * An identity for a FLAC file whose encoder left out the MD5: a hash of the
 * audio frames' start, with their total length. Tagging a file leaves its
 * frames as they are, so a copy tagged differently agrees on both. The length
 * is what tells a song from its instrumental, which can open with the same
 * frames and run for as many samples.
 */
async function frameFingerprint(source: ByteRange, size: number): Promise<string | undefined> {
  // Only there in a secure context: not on a development server reached over the network.
  const subtle = globalThis.crypto?.subtle
  if (!subtle) return undefined

  const { end: start, complete } = await walkFlacMetadata(source, size)
  if (!complete || start >= size) return undefined
  const frames = await source.slice(start, Math.min(size, start + FINGERPRINT_BYTES)).arrayBuffer()
  const digest = await subtle.digest("SHA-256", frames)
  return `flac-frames:${size - start}:${toHex(new Uint8Array(digest, 0, 16))}`
}

/** Whether the last frame in the file ends well before the stream should. */
async function endsEarly(source: ByteRange, size: number, header: FlacHeader): Promise<boolean> {
  if (header.totalSamples === 0) return false
  const tail = new Uint8Array(await source.slice(Math.max(0, size - TAIL_BYTES), size).arrayBuffer())
  const end = lastFrameEnd(tail, header)
  if (end === null) return false
  return header.totalSamples - end >= Math.max(header.sampleRate, 2 * header.maxBlockSize)
}

/**
 * The sample the last frame in `bytes` ends at, or null when there is none.
 * Compressed audio can look like a frame header by chance, so the furthest
 * of them counts: in a whole file that is always its real last frame.
 */
function lastFrameEnd(bytes: Uint8Array, header: FlacHeader): number | null {
  let last: number | null = null
  for (let at = 0; at + 6 <= bytes.length; at++) {
    if (bytes[at] !== 0xff || (bytes[at + 1] & 0xfe) !== 0xf8) continue
    const end = frameEnd(bytes, at, header)
    if (end !== null && (last === null || end > last)) last = end
  }
  return last
}

/** Hz by the sample-rate code of a frame header. 0 defers to STREAMINFO, and 12 to 14 spell the rate out. */
const FRAME_SAMPLE_RATES: readonly (number | undefined)[] = [
  undefined, 88_200, 176_400, 192_000, 8_000, 16_000, 22_050, 24_000, 32_000, 44_100, 48_000, 96_000,
]
/** Bytes the rate takes when the header spells it out, by its code. */
const SPELLED_RATE_BYTES: Record<number, number> = { 12: 1, 13: 2, 14: 2 }

const MAX_CHANNEL_CODE = 10
const RESERVED_SAMPLE_SIZE_CODE = 3

/**
 * The sample the frame whose header starts at `at` ends at, or null when no
 * frame of this stream can have that header. Reads: the sync code and
 * blocking strategy, block size and sample rate codes, channels and sample
 * size, the frame or sample number, then the block size and rate when the
 * codes say they follow, and a CRC-8 of it all.
 */
function frameEnd(bytes: Uint8Array, at: number, header: FlacHeader): number | null {
  const blockSizeCode = bytes[at + 2] >> 4
  const rateCode = bytes[at + 2] & 0x0f
  const layout = bytes[at + 3]
  if (blockSizeCode === 0 || rateCode === 15) return null
  if (layout >> 4 > MAX_CHANNEL_CODE || ((layout >> 1) & 0x07) === RESERVED_SAMPLE_SIZE_CODE || (layout & 1) !== 0) {
    return null
  }
  const rate = FRAME_SAMPLE_RATES[rateCode]
  if (rate !== undefined && rate !== header.sampleRate) return null

  const coded = readCodedNumber(bytes, at + 4)
  if (!coded) return null
  let next = coded.next

  let blockSize: number
  if (blockSizeCode === 6) {
    blockSize = bytes[next] + 1
    next += 1
  } else if (blockSizeCode === 7) {
    blockSize = ((bytes[next] << 8) | bytes[next + 1]) + 1
    next += 2
  } else if (blockSizeCode === 1) {
    blockSize = 192
  } else {
    blockSize = blockSizeCode < 6 ? 576 << (blockSizeCode - 2) : 256 << (blockSizeCode - 8)
  }
  next += SPELLED_RATE_BYTES[rateCode] ?? 0
  if (next >= bytes.length || blockSize > header.maxBlockSize) return null

  // A variable block size numbers samples; a fixed one, frames of the same size.
  const variable = (bytes[at + 1] & 1) === 1
  const end = (variable ? coded.value : coded.value * header.maxBlockSize) + blockSize
  if (end > header.totalSamples) return null
  return crc8(bytes, at, next) === bytes[next] ? end : null
}

/** A number of up to 36 bits, coded as UTF-8 codes a character. */
function readCodedNumber(bytes: Uint8Array, at: number): { value: number; next: number } | null {
  const first = bytes[at]
  if (first < 0x80) return { value: first, next: at + 1 }
  const length = Math.clz32(~first << 24) // leading ones
  if (length < 2 || length > 7 || at + length > bytes.length) return null

  let value = first & (0x7f >> length)
  for (let i = at + 1; i < at + length; i++) {
    if ((bytes[i] & 0xc0) !== 0x80) return null
    value = value * 64 + (bytes[i] & 0x3f) // past 32 bits, so not shifted
  }
  return { value, next: at + length }
}

/** CRC-8 with polynomial x⁸ + x² + x + 1, as FLAC closes a frame header with. */
function crc8(bytes: Uint8Array, start: number, end: number): number {
  let crc = 0
  for (let i = start; i < end; i++) {
    crc ^= bytes[i]
    for (let bit = 0; bit < 8; bit++) crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : crc << 1
  }
  return crc
}
