import type { CSSProperties } from 'react';

type BarState = 'passed' | 'current' | 'upcoming';

interface DemoBar {
  chord: string;
  state: BarState;
  syllables: { text: string; pitch: number }[];
}

const BARS: DemoBar[] = [
  {
    chord: 'FM7',
    state: 'passed',
    syllables: [
      { text: '西', pitch: 0 },
      { text: 'の', pitch: 1 },
      { text: '空', pitch: 3 },
      { text: 'に', pitch: 2 },
    ],
  },
  {
    chord: 'Em7',
    state: 'passed',
    syllables: [
      { text: '雲', pitch: 1 },
      { text: 'が', pitch: 4 },
      { text: 'ひ', pitch: 3 },
      { text: 'と', pitch: 2 },
      { text: 'つ', pitch: 0 },
    ],
  },
  {
    chord: 'Dm7',
    state: 'current',
    syllables: [
      { text: '伸', pitch: 1 },
      { text: 'び', pitch: 3 },
      { text: 'た', pitch: 4 },
      { text: '影', pitch: 3 },
      { text: 'が', pitch: 2 },
    ],
  },
  {
    chord: 'G7',
    state: 'upcoming',
    syllables: [
      { text: '揺', pitch: 5 },
      { text: 'れ', pitch: 6 },
      { text: 'て', pitch: 5 },
      { text: 'い', pitch: 3 },
      { text: 'る', pitch: 1 },
    ],
  },
];

const CURRENT_SYLLABLE = 2;
const LEAD_BARS = 2;

type SyllableState = 'sung' | 'current' | 'upcoming';

const SYLLABLE_CLASS: Record<SyllableState, string> = {
  sung: 'start-demo-syllable start-demo-syllable--sung',
  current: 'start-demo-syllable start-demo-syllable--current',
  upcoming: 'start-demo-syllable',
};

function syllableState(bar: DemoBar, index: number): SyllableState {
  if (bar.state === 'passed') return 'sung';
  if (bar.state === 'upcoming') return 'upcoming';
  if (index < CURRENT_SYLLABLE) return 'sung';
  return index === CURRENT_SYLLABLE ? 'current' : 'upcoming';
}

export function StartDemo() {
  return (
    <div className="start-demo" aria-hidden="true">
      {BARS.map((bar, barIndex) => {
        const columns: CSSProperties = {
          gridTemplateColumns: `repeat(${bar.syllables.length}, minmax(0, 1fr))`,
        };
        return (
          <div
            key={bar.chord}
            className={
              barIndex < LEAD_BARS ? 'start-demo-bar start-demo-bar--lead' : 'start-demo-bar'
            }
            data-state={bar.state}
          >
            <span className="start-demo-chord">{bar.chord}</span>
            <div className="start-demo-pitch" style={columns}>
              {bar.syllables.map((s, i) => (
                <span
                  key={i}
                  className={
                    syllableState(bar, i) === 'sung'
                      ? 'start-demo-note start-demo-note--sung'
                      : 'start-demo-note'
                  }
                  style={{ '--pitch': s.pitch } as CSSProperties}
                />
              ))}
              {bar.state === 'current' && (
                <span className="start-demo-cursor" style={{ gridColumn: CURRENT_SYLLABLE + 1 }} />
              )}
            </div>
            <div className="start-demo-lyrics" style={columns}>
              {bar.syllables.map((s, i) => (
                <span key={i} className={SYLLABLE_CLASS[syllableState(bar, i)]}>
                  {s.text}
                </span>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
