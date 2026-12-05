// Copyright 2026 the AAI authors. MIT license.
/**
 * The page's audio session, outside the lazy `audio/` chunk: the audio path
 * pins it when the mic opens, and `useTapToTalk({ pinAudioSession })` pins it
 * at mount, before a start chime can play.
 *
 * @module
 */

/**
 * Pin the page's audio session to `"play-and-record"` before the mic opens.
 *
 * iOS Safari switches a page between "playback" and "play-and-record" each
 * time the microphone opens or closes, and the switch reconfigures the output
 * mid-sound: the first words of a reply (or a start chime) are cut by the mic
 * opening, a last word by it closing, and both click. Pinned up front, there is
 * nothing to switch. It is left pinned after the call, because un-pinning is
 * that same switch. The Audio Session API is Safari 17+; elsewhere (and where
 * `navigator` is absent) this does nothing.
 */
export function pinVoiceAudioSession(): void {
  const session = (globalThis.navigator as { audioSession?: { type: string } } | undefined)
    ?.audioSession;
  if (session && session.type !== "play-and-record") session.type = "play-and-record";
}
