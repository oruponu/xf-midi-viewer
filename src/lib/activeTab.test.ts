import { describe, expect, test } from 'bun:test';
import { resolveActiveTab } from './activeTab.ts';

describe('resolveActiveTab', () => {
  test.each([
    ['leadSheet', true, true, false, 'leadSheet'],
    ['karaoke', true, true, false, 'karaoke'],
    ['score', true, true, false, 'score'],
    ['score', false, true, false, 'leadSheet'],
    ['leadSheet', true, false, false, 'score'],
    ['lyrics', true, false, false, 'score'],
    ['karaoke', true, false, false, 'score'],
    ['score', true, false, false, 'score'],
    ['details', true, false, false, 'details'],
    ['leadSheet', true, false, true, 'leadSheet'],
    ['lyrics', true, false, true, 'lyrics'],
    ['score', true, false, true, 'score'],
    ['leadSheet', false, false, false, 'leadSheet'],
    ['karaoke', false, false, false, 'karaoke'],
    ['score', false, false, true, 'leadSheet'],
    ['details', false, false, false, 'details'],
  ] as const)(
    'selected=%s canShowScore=%p hasLeadSheet=%p chosenForSong=%p shows %s',
    (selected, canShowScore, hasLeadSheet, chosenForSong, expected) => {
      expect(resolveActiveTab({ selected, canShowScore, hasLeadSheet, chosenForSong })).toBe(
        expected,
      );
    },
  );
});
