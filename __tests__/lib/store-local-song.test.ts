import { readFileIdentity } from "@/lib/audio-identity"
import { MetadataExtractor } from "@/lib/metadata-extractor"
import { PlaylistStorage } from "@/lib/playlist-storage"
import { HeldCopies } from "@/lib/song-copies"
import { storeLocalSong } from "@/lib/store-local-song"

jest.mock("@/lib/audio-identity", () => ({ readFileIdentity: jest.fn() }))
jest.mock("@/lib/metadata-extractor", () => ({ MetadataExtractor: { extractMetadata: jest.fn() } }))
jest.mock("@/lib/playlist-storage", () => ({ PlaylistStorage: { storeSongFile: jest.fn(), storeAlbumArt: jest.fn() } }))

const mockIdentity = jest.mocked(readFileIdentity)
const mockMetadata = jest.mocked(MetadataExtractor.extractMetadata)
const mockStore = jest.mocked(PlaylistStorage.storeSongFile)
const mockStoreArt = jest.mocked(PlaylistStorage.storeAlbumArt)

const FILE = new File(["audio"], "teardrop.flac")
const TAGS = { title: "Teardrop", artist: "Massive Attack", album: "Mezzanine", duration: 330 }

beforeEach(() => {
  jest.resetAllMocks()
  URL.revokeObjectURL = jest.fn()
  mockIdentity.mockResolvedValue({ audioId: "flac-md5:aa" })
  mockMetadata.mockResolvedValue({ ...TAGS, albumArt: "blob:cover" })
})

describe("storeLocalSong", () => {
  it("stores the file and its cover, and returns the song with its tags and audio", async () => {
    const song = await storeLocalSong("s1", FILE)
    expect(mockStore).toHaveBeenCalledWith("s1", FILE)
    expect(mockStoreArt).toHaveBeenCalledWith("s1", "blob:cover")
    expect(song).toMatchObject({ ...TAGS, id: "s1", file: FILE, audioId: "flac-md5:aa" })
    // The stored cover is referred to; the one read from the file is let go.
    expect(song.albumArt).not.toBe("blob:cover")
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:cover")
  })

  it("stores one of two copies brought in together", async () => {
    const held = new HeldCopies([])
    expect(await storeLocalSong("s1", FILE, held)).toMatchObject({ id: "s1" })
    expect(await storeLocalSong("s2", new File(["audio+tags"], "teardrop (1).flac"), held)).toBeNull()
    expect(mockStore).toHaveBeenCalledTimes(1)
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2)
  })

  it("keeps the same recording from another album", async () => {
    const held = new HeldCopies([{ audioId: "flac-md5:aa", album: "Collected" }])
    expect(await storeLocalSong("s1", FILE, held)).not.toBeNull()
  })

  it("lets the cover go when storing fails, and says why it did", async () => {
    mockStore.mockRejectedValue(new Error("disk"))
    await expect(storeLocalSong("s1", FILE)).rejects.toThrow("disk")
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:cover")
  })
})
