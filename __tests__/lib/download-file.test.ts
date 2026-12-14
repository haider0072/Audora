/**
 * @jest-environment node
 */
import {
  downloadContentType,
  downloadExtension,
  downloadFileName,
  downloadTags,
  downloadTrack,
  songNameOf,
} from "@/lib/download-file"
import type { TidalTrack } from "@/lib/tidal-types"

const TRACK: TidalTrack = {
  id: "amnesia",
  title: "AMNESIA",
  artist: "WOODZ",
  artistId: "woodz",
  albumTitle: "AMNESIA",
  albumId: "amnesia-album",
  albumCover: "https://static.qobuz.com/images/covers/amnesia.jpg",
  releaseDate: "2025-03-10",
  genre: "K-Pop",
  duration: 199,
  audioQuality: "HI_RES_LOSSLESS",
  trackNumber: 1,
  discNumber: 1,
  isrc: "KRA382500001",
}

describe("downloadTrack", () => {
  it("keeps what naming, tagging and fetching a track need, and nothing else", () => {
    expect(downloadTrack({ ...TRACK, source: "qobuz" })).toEqual({
      id: "amnesia",
      title: "AMNESIA",
      artist: "WOODZ",
      albumTitle: "AMNESIA",
      albumCover: "https://static.qobuz.com/images/covers/amnesia.jpg",
      releaseDate: "2025-03-10",
      genre: "K-Pop",
      trackNumber: 1,
      discNumber: 1,
      copyright: undefined,
      isrc: "KRA382500001",
      duration: 199,
    })
  })
})

describe("songNameOf", () => {
  it("names the song as the library does", () => {
    expect(songNameOf(TRACK)).toEqual({ title: "AMNESIA", artist: "WOODZ", album: "AMNESIA", duration: 199 })
  })
})

describe("downloadContentType", () => {
  it("takes the type the source labelled the file with, and FLAC when it gave none", () => {
    expect(downloadContentType(new Headers({ "content-type": "audio/mp4" }))).toBe("audio/mp4")
    expect(downloadContentType(new Headers())).toBe("audio/flac")
  })
})

describe("downloadExtension", () => {
  it("names FLAC as FLAC, and anything else as AAC in an MP4 file", () => {
    expect(downloadExtension("audio/flac")).toBe("flac")
    expect(downloadExtension("audio/x-flac")).toBe("flac")
    expect(downloadExtension("audio/mp4")).toBe("m4a")
  })
})

describe("downloadFileName", () => {
  it("names a download after its artist and title, as the cloud library takes it", () => {
    expect(downloadFileName("WOODZ", "AMNESIA", "flac")).toBe("WOODZ - AMNESIA.flac")
    expect(downloadFileName("AC/DC", "Back In Black", "m4a")).toBe("AC-DC - Back In Black.m4a")
  })
})

describe("downloadTags", () => {
  it("tags a download with the catalog's details, the year alone as its date", () => {
    expect(downloadTags(TRACK)).toEqual({
      title: "AMNESIA",
      artist: "WOODZ",
      album: "AMNESIA",
      albumArtist: "WOODZ",
      date: "2025",
      genre: "K-Pop",
      trackNumber: "1",
      discNumber: "1",
      copyright: undefined,
      isrc: "KRA382500001",
    })
  })

  it("leaves out what the catalog doesn't say", () => {
    const tags = downloadTags({ ...TRACK, releaseDate: "", genre: "", trackNumber: undefined, isrc: undefined })
    expect(tags).toMatchObject({ date: undefined, genre: undefined, trackNumber: undefined, isrc: undefined })
  })
})
