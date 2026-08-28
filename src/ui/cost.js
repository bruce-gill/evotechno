/**
 * Cost meter display — running dollar total from logged API usage.
 */

export function renderCost(totalCostUsd, sectionCount) {
  const costPerSection = sectionCount > 0 ? totalCostUsd / sectionCount : 0;
  const formattedTotal = totalCostUsd.toFixed(4);
  const formattedPerSection = costPerSection.toFixed(4);

  return `<div style="font-family: monospace; font-size: 0.9rem;">
    <strong>Total: $${formattedTotal}</strong> over ${sectionCount} section${sectionCount !== 1 ? 's' : ''}
    ($${formattedPerSection}/sec)
  </div>`;
}
