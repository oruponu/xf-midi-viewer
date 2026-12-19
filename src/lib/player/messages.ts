import { GM_SYSTEM_ON, XG_SYSTEM_ON } from '../midi/sysex.ts';

export type MidiOutputLike = Pick<MIDIOutput, 'send'> & {
  clear?: () => void;
  muteUntil?: (timestampMs: number) => void;
  latencyMs?: () => number;
};

export interface MidiSendFailure {
  error: unknown;
}

export function trySendMidiMessage(
  output: Pick<MIDIOutput, 'send'>,
  data: number[],
  timestamp: number,
  onFailure?: (failure: MidiSendFailure) => void,
): boolean {
  try {
    output.send(data, timestamp);
    return true;
  } catch (error) {
    onFailure?.({ error });
    return false;
  }
}

export function sendMidiPanic(
  output: MidiOutputLike,
  timestamp: number,
  onFailure?: (failure: MidiSendFailure) => void,
): void {
  try {
    output.clear?.();
  } catch (error) {
    onFailure?.({ error });
  }
  for (let channel = 0; channel < 16; channel += 1) {
    trySendMidiMessage(output, [0xb0 | channel, 120, 0], timestamp, onFailure);
    trySendMidiMessage(output, [0xb0 | channel, 123, 0], timestamp, onFailure);
  }
}

export function sendMidiReset(
  output: MidiOutputLike,
  timestamp: number,
  onFailure?: (failure: MidiSendFailure) => void,
): void {
  trySendMidiMessage(output, [...GM_SYSTEM_ON], timestamp, onFailure);
  trySendMidiMessage(output, [...XG_SYSTEM_ON], timestamp, onFailure);
}
