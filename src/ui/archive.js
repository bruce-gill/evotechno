/**
 * Archive leaderboard display — shows top genomes by fitness.
 */

export function renderArchive(archive, blindMode = false) {
  if (!archive || archive.length === 0) {
    return '<p style="font-size: 0.9rem; color: #999;">(archive empty)</p>';
  }

  const rows = archive
    .map((item, idx) => {
      const fitness = (item.fitness ?? 0).toFixed(2);
      const genome = item.genome || {};
      const style = genome.style || '?';
      const leadSound = genome.leadSound || '?';
      const bpm = genome.bpm ?? '?';

      if (blindMode) {
        return `<div style="padding: 0.3rem 0; font-family: monospace; font-size: 0.8rem;">
          #${idx + 1} fitness ${fitness} — ${style} / ${leadSound}
        </div>`;
      }

      return `<div style="padding: 0.3rem 0; font-family: monospace; font-size: 0.8rem;">
        #${idx + 1} fitness ${fitness} — ${bpm}bpm ${style} ${leadSound}
      </div>`;
    })
    .join('');

  return `<div style="background: #0a0a0a; border-radius: 4px; padding: 0.6rem; font-size: 0.85rem;">
    <strong>Top ${archive.length}</strong><br/>
    ${rows}
  </div>`;
}
