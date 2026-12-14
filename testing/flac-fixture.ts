/**
 * Minimal, valid FLAC files for tests: STREAMINFO (16-bit stereo at 44.1 kHz
 * for 180 s unless asked otherwise), Vorbis comments, an optional front cover
 * and padding, then filler standing in for audio.
 */

function u32be(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
}

function u32le(value: number): number[] {
  return u32be(value).reverse()
}

function blockHeader(type: number, length: number, last = false): number[] {
  return [(last ? 0x80 : 0) | type, (length >>> 16) & 0xff, (length >>> 8) & 0xff, length & 0xff]
}

function ascii(text: string): number[] {
  return Array.from(text, (char) => char.charCodeAt(0))
}

function concat(parts: ArrayLike<number>[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/** Stands in for compressed audio. Never looks like the start of a frame. */
const FILLER = 0xaa

/** Samples in every frame of the fixtures, as their STREAMINFO says. */
const BLOCK_SIZE = 4096

/** CRC-8 as a frame header closes with, worked out a bit at a time. */
function crc8(bytes: number[]): number {
  return bytes.reduce((crc, byte) => {
    let next = crc ^ byte
    for (let bit = 0; bit < 8; bit++) next = next & 0x80 ? ((next << 1) ^ 0x107) & 0xff : next << 1
    return next
  }, 0)
}

/**
 * Audio frames covering `seconds` of sound, each a real frame header followed
 * by filler. Give fewer seconds than the file's `durationSeconds` for one cut
 * short. `seed` changes the filler, for other audio of the same length.
 */
export function flacFrames(
  seconds: number,
  { sampleRate = 44_100, bytesPerFrame = 64, seed = FILLER }: { sampleRate?: number; bytesPerFrame?: number; seed?: number } = {},
): Uint8Array<ArrayBuffer> {
  const samples = sampleRate * seconds
  const frames: ArrayLike<number>[] = []
  for (let index = 0; index * BLOCK_SIZE < samples; index++) {
    const blockSize = Math.min(BLOCK_SIZE, samples - index * BLOCK_SIZE)
    const number = Array.from(new TextEncoder().encode(String.fromCodePoint(index)))
    const whole = blockSize === BLOCK_SIZE
    const header = [
      0xff, 0xf8, // sync, fixed block size
      whole ? 0xc0 : 0x70, // 4096 samples, or a size spelled out; the rate as STREAMINFO has it
      0x10, // stereo, the sample size as STREAMINFO has it
      ...number,
      ...(whole ? [] : [((blockSize - 1) >> 8) & 0xff, (blockSize - 1) & 0xff]),
    ]
    frames.push([...header, crc8(header)], new Uint8Array(bytesPerFrame).fill(seed))
  }
  return concat(frames)
}

export interface FlacFixture {
  tags?: Record<string, string>
  /** Embedded front cover bytes; omitted for a file without art. */
  cover?: ArrayLike<number>
  /** A PADDING block of this many bytes after the others, as encoders leave for later tag edits. */
  paddingBytes?: number
  /** Bytes of stand-in audio after the metadata. */
  audioBytes?: number
  /** Audio after the metadata, in place of `audioBytes` of filler: see `flacFrames`. */
  audio?: Uint8Array
  /** The MD5 of the decoded audio, as STREAMINFO carries it. Left out, as some encoders do, unless given. */
  md5?: ArrayLike<number>
  sampleRate?: number
  bitDepth?: number
  channels?: number
  durationSeconds?: number
}

export const FIXTURE_DURATION_SECONDS = 180

export function buildFlac({
  tags = { TITLE: "Kun Faya Kun", ARTIST: "A.R. Rahman", ALBUM: "Rockstar" },
  cover,
  paddingBytes,
  audioBytes = 4096,
  audio = new Uint8Array(audioBytes).fill(FILLER),
  md5 = new Uint8Array(16),
  sampleRate = 44_100,
  bitDepth = 16,
  channels = 2,
  durationSeconds = FIXTURE_DURATION_SECONDS,
}: FlacFixture = {}): Uint8Array<ArrayBuffer> {
  const totalSamples = sampleRate * durationSeconds
  const streamInfo = [
    BLOCK_SIZE >> 8, 0x00, BLOCK_SIZE >> 8, 0x00, // min/max block size
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, // min/max frame size
    // 20 bits of sample rate, 3 of channels - 1, 5 of bits per sample - 1, 36 of total samples
    (sampleRate >> 12) & 0xff,
    (sampleRate >> 4) & 0xff,
    ((sampleRate & 0x0f) << 4) | ((channels - 1) << 1) | (((bitDepth - 1) >> 4) & 0x01),
    (((bitDepth - 1) & 0x0f) << 4) | (Math.floor(totalSamples / 2 ** 32) & 0x0f),
    ...u32be(totalSamples >>> 0),
    ...Array.from(md5),
  ]

  const comments = Object.entries(tags).map(([name, value]) => ascii(`${name}=${value}`))
  const vendor = ascii("test")
  const vorbis = [
    ...u32le(vendor.length), ...vendor,
    ...u32le(comments.length),
    ...comments.flatMap((bytes) => [...u32le(bytes.length), ...bytes]),
  ]

  /** Metadata blocks as [type, body], in file order. */
  const metadata: Array<[number, ArrayLike<number>]> = [[0, streamInfo], [4, vorbis]]
  if (cover) {
    const mime = ascii("image/jpeg")
    const pictureHead = [
      ...u32be(3), // front cover
      ...u32be(mime.length), ...mime,
      ...u32be(0), // empty description
      ...u32be(500), ...u32be(500), ...u32be(24), ...u32be(0),
      ...u32be(cover.length),
    ]
    metadata.push([6, concat([pictureHead, cover])])
  }
  if (paddingBytes !== undefined) metadata.push([1, new Uint8Array(paddingBytes)])

  const blocks: ArrayLike<number>[] = [ascii("fLaC")]
  metadata.forEach(([type, body], index) => {
    blocks.push(blockHeader(type, body.length, index === metadata.length - 1), body)
  })
  blocks.push(audio)
  return concat(blocks)
}
