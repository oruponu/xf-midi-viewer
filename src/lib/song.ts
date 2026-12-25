import { buildChannelParts } from './smf/channelVoices.ts';
import type { ChannelPart } from './smf/channelVoices.ts';
import { buildNoteActivity } from './smf/noteActivity.ts';
import type { NoteActivity } from './smf/noteActivity.ts';
import { extractMetaEvents } from './smf/metaEvents.ts';
import type { SmfMetaEvents } from './smf/metaEvents.ts';
import { buildPlaybackSequence } from './smf/playback.ts';
import type { PlaybackSequence } from './smf/playback.ts';
import { extractTiming } from './smf/timing.ts';
import type { SmfTiming } from './smf/timing.ts';
import type { SmfFile } from './smf/types.ts';
import { buildKaraokePages } from './xf/karaokePages.ts';
import type { KaraokePage } from './xf/karaokePages.ts';
import { parseKaraoke } from './xf/lyrics.ts';
import type { LyricSyllable, ParsedKaraoke } from './xf/lyrics.ts';
import { nonLyricDurations } from './xf/nonLyricDurations.ts';
import { extractXf } from './xf/parser.ts';
import { buildPitchLane } from './xf/pitchBars.ts';
import type { PitchLane } from './xf/pitchBars.ts';
import type { ChordMessage, RehearsalMessage, XfData } from './xf/types.ts';

export interface Song {
  sequence: PlaybackSequence;
  channelParts: ChannelPart[];
  noteActivity: NoteActivity;
  timing: SmfTiming;
  metaEvents: SmfMetaEvents;
  xf: XfData;
  xfError: string | null;
  karaoke: ParsedKaraoke;
  chords: ChordMessage[];
  rehearsals: RehearsalMessage[];
  karaokePages: KaraokePage[];
  nonLyricDurations: Map<LyricSyllable, number>;
  pitchLane: PitchLane | null;
}

export function buildSong(smf: SmfFile): Song {
  const { xf, xfError } = extractXfOrEmpty(smf);
  const sequence = buildPlaybackSequence(smf);
  const timing = extractTiming(smf);
  const karaoke = parseKaraoke(xf.karaoke, sequence.notes);
  const chords: ChordMessage[] = [];
  const rehearsals: RehearsalMessage[] = [];
  for (const event of xf.style.events) {
    if (event.kind === 'chord') chords.push(event);
    else if (event.kind === 'rehearsal') rehearsals.push(event);
  }
  return {
    sequence,
    channelParts: buildChannelParts(sequence.midiMessages),
    noteActivity: buildNoteActivity(sequence.notes),
    timing,
    metaEvents: extractMetaEvents(smf),
    xf,
    xfError,
    karaoke,
    chords,
    rehearsals,
    karaokePages: buildKaraokePages(karaoke, rehearsals),
    nonLyricDurations: nonLyricDurations(karaoke.syllables, sequence),
    pitchLane: buildPitchLane(
      sequence.notes,
      xf.karaoke.header?.melodyChannels ?? [],
      timing,
      rehearsals,
      sequence.durationTicks,
      karaoke.syllables,
    ),
  };
}

export function hasLeadSheet(song: Pick<Song, 'chords' | 'rehearsals' | 'karaoke'>): boolean {
  return song.chords.length > 0 || song.rehearsals.length > 0 || song.karaoke.syllables.length > 0;
}

function extractXfOrEmpty(smf: SmfFile): { xf: XfData; xfError: string | null } {
  try {
    return { xf: extractXf(smf), xfError: null };
  } catch (error) {
    return {
      xf: {
        version: null,
        commonHeader: null,
        languageHeaders: [],
        karaoke: { header: null, events: [] },
        style: { events: [] },
      },
      xfError: error instanceof Error ? error.message : String(error),
    };
  }
}
