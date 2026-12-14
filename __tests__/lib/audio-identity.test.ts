/**
 * @jest-environment node
 */
import { readAudioIdentity } from "@/lib/audio-identity"
import { withFlacMetadata } from "@/lib/flac-art-embedder"
import { byteSource } from "@/testing/byte-source"
import { buildFlac, flacFrames } from "@/testing/flac-fixture"
import { buildMp3 } from "@/testing/mp3-fixture"
import { buildWav } from "@/testing/wav-fixture"

const MD5 = Array.from({ length: 16 }, (_, i) => i + 1)
const identify = (bytes: Uint8Array) => readAudioIdentity(byteSource(bytes), bytes.length)

describe("readAudioIdentity", () => {
  describe("which audio it is", () => {
    it("is the MD5 the encoder gave", async () => {
      expect(await identify(buildFlac({ md5: MD5 }))).toEqual({ audioId: "flac-md5:0102030405060708090a0b0c0d0e0f10" })
    })

    it.each([
      ["with an MD5", { md5: MD5 }],
      ["without one", {}],
    ])("is the same for a copy with other tags and another cover, %s", async (_, fields) => {
      const audio = flacFrames(180)
      const original = buildFlac({ ...fields, audio, cover: new Uint8Array(50_000), paddingBytes: 4096 })
      const retagged = withFlacMetadata(original, { title: "Another title", isrc: "KRA382604915" })
      expect(retagged.length).not.toBe(original.length)

      const { audioId } = await identify(original)
      expect(audioId).toBeDefined()
      expect((await identify(retagged)).audioId).toBe(audioId)
    })

    it("tells other audio of the same length apart without an MD5", async () => {
      const song = await identify(buildFlac({ audio: flacFrames(180) }))
      const other = await identify(buildFlac({ audio: flacFrames(180, { seed: 0x55 }) }))
      expect(other.audioId).not.toBe(song.audioId)
    })

    it("tells a song from its instrumental, which opens the same and runs as long", async () => {
      const song = flacFrames(180, { bytesPerFrame: 400 })
      // Past the bytes hashed, the instrumental's frames take less room.
      const instrumental = new Uint8Array([...song.subarray(0, 200_000), ...song.subarray(220_000)])
      const a = await identify(buildFlac({ audio: song }))
      const b = await identify(buildFlac({ audio: instrumental }))
      expect(a.audioId).toBeDefined()
      expect(b.audioId).not.toBe(a.audioId)
    })

    it("reads a few headers and the two ends of the file, not all of it", async () => {
      const bytes = buildFlac({ audioBytes: 3_000_000, cover: new Uint8Array(1_000_000) })
      const source = byteSource(bytes)
      await readAudioIdentity(source, bytes.length)
      const read = source.reads.reduce((total, [start, end]) => total + end - start, 0)
      expect(read).toBeLessThan(250_000)
    })
  })

  describe("whether all of it is there", () => {
    it.each([44_100, 48_000, 96_000])("takes a file that runs to its end as whole, at %d Hz", async (sampleRate) => {
      const bytes = buildFlac({ sampleRate, audio: flacFrames(180, { sampleRate }) })
      expect(await identify(bytes)).not.toHaveProperty("incomplete")
    })

    it("takes one that stops early as incomplete, and still knows its audio by the MD5", async () => {
      const whole = await identify(buildFlac({ md5: MD5, audio: flacFrames(180) }))
      const cut = await identify(buildFlac({ md5: MD5, audio: flacFrames(50) }))
      expect(cut).toEqual({ audioId: whole.audioId, incomplete: true })
    })

    it("takes one cut in the middle of a frame as incomplete", async () => {
      const audio = flacFrames(180)
      expect(await identify(buildFlac({ audio: audio.subarray(0, 60_010) }))).toMatchObject({ incomplete: true })
    })

    it("does not guess when no frame can be read", async () => {
      expect(await identify(buildFlac({ audioBytes: 300_000 }))).not.toHaveProperty("incomplete")
    })
  })

  it("says nothing of formats that cannot tell, or of files too short to", async () => {
    expect(await identify(buildMp3())).toEqual({})
    expect(await identify(buildWav())).toEqual({})
    expect(await identify(new Uint8Array(0))).toEqual({})
    expect(await identify(buildFlac().subarray(0, 41))).toEqual({})
  })
})
