import { copyKey, HeldCopies, hiddenCopiesOf, isSameByName, onePerSong, type SongCopy } from "@/lib/song-copies"

interface Row extends SongCopy {
  id: string
}

function song(id: string, fields: Partial<Row> = {}): Row {
  return { id, title: "Love is Blind", artist: "Code Kunst", album: "Prankstar", duration: 198, fileSize: 100, ...fields }
}

const FILE = new File([], "a.flac")
const ids = (songs: readonly Row[]) => songs.map(({ id }) => id)

describe("onePerSong", () => {
  it("shows a song once however its copies are tagged, and leaves the rest alone", () => {
    const songs = [
      song("search", { audioId: "a", fileSize: 100 }),
      song("other", { audioId: "b", title: "Crush" }),
      song("link", { audioId: "a", fileSize: 197, title: "Love Is Blind", year: "2026" } as Partial<Row>),
    ]
    expect(ids(onePerSong(songs))).toEqual(["other", "link"])
  })

  it("returns the same list when every song is there once", () => {
    const songs = [song("a", { audioId: "a" }), song("b", { audioId: "b" }), song("unknown"), song("unknown too")]
    expect(onePerSong(songs)).toBe(songs)
  })

  it("keeps a recording that is on two albums on both", () => {
    const songs = [
      song("album", { audioId: "a", album: "Skool Luv Affair" }),
      song("repackage", { audioId: "a", album: "Skool Luv Affair (Special Addition)" }),
    ]
    expect(onePerSong(songs)).toBe(songs)
  })

  it("takes one album typed two ways as one", () => {
    const songs = [song("a", { audioId: "a", album: "LOVE YOURSELF 轉 'Tear'" }), song("b", { audioId: "a", album: "Love Yourself 轉 ‘Tear’" })]
    expect(onePerSong(songs)).toHaveLength(1)
  })

  it("prefers the copy on this device, unless it is cut short", () => {
    const cloud = song("cloud", { audioId: "a", fileSize: 999 })
    expect(ids(onePerSong([cloud, song("local", { audioId: "a", file: FILE })]))).toEqual(["local"])
    expect(ids(onePerSong([song("local", { audioId: "a", file: FILE, incomplete: true }), cloud]))).toEqual(["cloud"])
  })

  it("leaves a song cut short out for a whole one of the same name, whose audio it cannot vouch for", () => {
    const cut = song("cut", { audioId: "a", incomplete: true, file: FILE })
    expect(ids(onePerSong([cut, song("whole", { audioId: "b", artist: "Code Kunst, Jung Kook", duration: 199 })]))).toEqual(["whole"])
    expect(ids(onePerSong([cut, song("live", { audioId: "b", duration: 260 })]))).toEqual(["cut", "live"])
    expect(ids(onePerSong([cut]))).toEqual(["cut"])
  })
})

describe("isSameByName", () => {
  it("looks past case, punctuation and further artists", () => {
    expect(
      isSameByName(
        { title: "Come Into My World!", artists: ["WOODZ"], album: "Come into my world" },
        { title: "Come into my world!", artist: "woodz, someone", album: "COME INTO MY WORLD!" },
      ),
    ).toBe(true)
  })

  it("tells versions, albums and lengths apart, and needs a title", () => {
    expect(isSameByName(song("a"), song("b", { title: "Love is Blind (Live)" }))).toBe(false)
    expect(isSameByName(song("a"), song("b", { album: "Another" }))).toBe(false)
    expect(isSameByName(song("a"), song("b", { duration: 204 }))).toBe(false)
    expect(isSameByName(song("a"), song("b", { duration: 0 }))).toBe(true)
    expect(isSameByName(song("a", { title: "" }), song("b", { title: "" }))).toBe(false)
  })

  it("compares titles in any script", () => {
    expect(isSameByName(song("a", { title: "에라 모르겠다" }), song("b", { title: "천국" }))).toBe(false)
  })
})

describe("hiddenCopiesOf", () => {
  it("finds the copies on this device that the song stands in for", () => {
    const shown = song("shown", { audioId: "a", file: FILE })
    const twin = song("twin", { audioId: "a", file: FILE })
    const cut = song("cut", { audioId: "c", file: FILE, incomplete: true })
    const songs = [shown, twin, cut, song("cloud", { audioId: "a" }), song("other", { audioId: "b", title: "Crush", file: FILE })]
    expect(ids(hiddenCopiesOf(shown, songs))).toEqual(["twin", "cut"])
  })
})

describe("HeldCopies", () => {
  it("knows a song it holds, and takes what is added to it", () => {
    const held = new HeldCopies([song("a", { audioId: "a" })])
    expect(held.has({ audioId: "a", album: "prankstar" })).toBe(true)
    expect(held.has({ audioId: "b", album: "Prankstar" })).toBe(false)
    held.hold({ audioId: "b", album: "Prankstar" })
    expect(held.has({ audioId: "b", album: "Prankstar" })).toBe(true)
  })

  it("never holds a file whose audio is not known", () => {
    expect(new HeldCopies([song("a")]).has({ album: "Prankstar" })).toBe(false)
  })

  it("lets a whole copy in beside one cut short, but not the other way round", () => {
    const cut = { audioId: "a", album: "Prankstar", incomplete: true } as const
    const whole = { audioId: "a", album: "Prankstar" }
    expect(copyKey(cut)).not.toBe(copyKey(whole))
    expect(new HeldCopies([cut]).has(whole)).toBe(false)
    expect(new HeldCopies([whole]).has(cut)).toBe(true)
  })
})
