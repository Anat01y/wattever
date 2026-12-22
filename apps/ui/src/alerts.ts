import { soundOn } from './preferences';

let audio: AudioContext | null = null;

/** Short tones, so trips and finished jobs are noticed from across the room. */
export function chime(kind: 'done' | 'alarm'): void {
  if (!soundOn() || typeof AudioContext === 'undefined') return;
  audio ??= new AudioContext();
  void audio.resume().catch(() => undefined);
  const notes = kind === 'done' ? [660, 880] : [880, 440, 880, 440];
  notes.forEach((frequency, i) => {
    const at = audio!.currentTime + i * 0.18;
    const tone = audio!.createOscillator();
    const level = audio!.createGain();
    tone.frequency.value = frequency;
    level.gain.setValueAtTime(0, at);
    level.gain.linearRampToValueAtTime(0.2, at + 0.02);
    level.gain.linearRampToValueAtTime(0, at + 0.16);
    tone.connect(level).connect(audio!.destination);
    tone.start(at);
    tone.stop(at + 0.17);
  });
}
