/**
 * Now-playing readout display. Makes Phase 3's raw JSON readable and respects blind mode.
 */

export function renderNowPlaying(snapshot, blindMode = false) {
  const genome = snapshot.genome || {};

  const displayGenome = blindMode
    ? {
        style: genome.style,
        leadSound: genome.leadSound,
        bassCharacter: genome.bassCharacter,
        harmonicMood: genome.harmonicMood,
      }
    : genome;

  const summary = {
    section: `${snapshot.operator}`,
    archiveSize: snapshot.archiveSize,
    mutationRate: Number(snapshot.mutationRate?.toFixed?.(2) ?? snapshot.mutationRate),
  };

  if (blindMode) {
    summary.note = '(blind mode: numeric values hidden)';
  }

  return JSON.stringify(
    {
      summary,
      genome: displayGenome,
    },
    null,
    2,
  );
}
