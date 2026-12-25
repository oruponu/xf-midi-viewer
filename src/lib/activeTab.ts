export type InfoPanelTab = 'leadSheet' | 'score' | 'lyrics' | 'karaoke' | 'details';

export function resolveActiveTab({
  selected,
  canShowScore,
  hasLeadSheet,
  chosenForSong,
}: {
  selected: InfoPanelTab;
  canShowScore: boolean;
  hasLeadSheet: boolean;
  chosenForSong: boolean;
}): InfoPanelTab {
  if (!canShowScore) return selected === 'score' ? 'leadSheet' : selected;
  if (hasLeadSheet || chosenForSong || selected === 'details') return selected;
  return 'score';
}
