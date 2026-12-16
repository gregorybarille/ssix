let context: AudioContext | undefined;
let playedAt = 0;

/** Two short soft notes, made here: no sound file to ship. Several at once (a broadcast group) are one. */
export function playDoneSound(): void {
  const now = Date.now();
  if (now - playedAt < 1000 || typeof AudioContext === "undefined") return;
  playedAt = now;
  context ??= new AudioContext();
  // A webview can stop it while no sound plays.
  void context.resume().catch(() => undefined);
  [660, 880].forEach((pitch, i) => {
    const start = context!.currentTime + i * 0.14;
    const note = context!.createOscillator();
    const volume = context!.createGain();
    note.frequency.value = pitch;
    volume.gain.setValueAtTime(0, start);
    volume.gain.linearRampToValueAtTime(0.15, start + 0.02);
    volume.gain.exponentialRampToValueAtTime(0.001, start + 0.25);
    note.connect(volume).connect(context!.destination);
    note.start(start);
    note.stop(start + 0.26);
  });
}
