import { useEffect } from "react"

import { AlbumArtCache } from "@/lib/album-art-cache"
import type { Song } from "@/lib/song"

/**
 * The song the system's media controls show (macOS Now Playing, the media
 * key overlay, a phone's lock screen): its tags at once, and its cover as
 * soon as there is a URL for it.
 *
 * A song's cover is kept as a stored-art reference (lib/album-art-ref) that
 * nothing outside the app can load, so it is resolved through the art cache,
 * to the same entry the player's own cover uses, and held only while the
 * song is current. The metadata is set when the song or its tags change,
 * not on play and pause.
 */
export function useMediaSessionMetadata(song: Song | null) {
  const id = song?.id
  const title = song?.title
  const artist = song?.artist
  const album = song?.album
  const albumArt = song?.albumArt

  useEffect(() => {
    if (!("mediaSession" in navigator)) return
    if (!id) {
      navigator.mediaSession.metadata = null
      return
    }
    const show = (cover: string | null) => {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: title || "Unknown Title",
        artist: artist || "Unknown Artist",
        album: album || "Unknown Album",
        artwork: cover ? [{ src: cover }] : [],
      })
    }

    let current = true
    // A cover the player already shows is there at once; otherwise it follows when loaded.
    let held = albumArt ? AlbumArtCache.getCachedAlbumArt(id) : null
    show(held)
    if (albumArt && !held) {
      void AlbumArtCache.acquireAlbumArt(id, albumArt).then((url) => {
        if (!url) return
        if (!current) {
          AlbumArtCache.releaseAlbumArt(id)
          return
        }
        held = url
        show(url)
      })
    }
    return () => {
      current = false
      if (held) AlbumArtCache.releaseAlbumArt(id)
    }
  }, [id, title, artist, album, albumArt])
}
