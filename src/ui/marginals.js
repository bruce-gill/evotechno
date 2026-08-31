/**
 * Gene marginals display — per-gene value stats, labeled as correlational (PLAN.md decision #10).
 * This is a correlational view ONLY — marginals never drive selection, only bias mutation and display.
 */
import { GENES } from '../genome/schema.js';

export function renderMarginals(marginals, blindMode = false) {
  if (!marginals || Object.keys(marginals).length === 0) {
    return '<p style="font-size: 0.9rem; color: #999;">(no data yet)</p>';
  }

  // Derived from GENES (the schema's single source of truth) rather than hardcoded, so a future
  // genome change doesn't silently stop displaying (or mis-order) a gene here.
  const geneNames = Object.keys(GENES);

  const geneRows = geneNames
    .filter((gene) => gene in marginals)
    .map((gene) => {
      const values = marginals[gene];
      const bestValue = Object.entries(values).reduce(
        (best, [val, stats]) => {
          return stats.mean > best.mean ? { val, ...stats } : best;
        },
        { val: '?', mean: -Infinity, n: 0 },
      );

      if (blindMode) {
        return `<div style="padding: 0.2rem 0; font-size: 0.75rem; color: #bbb;">
          <strong>${gene}</strong>: best (n=${bestValue.n})
        </div>`;
      }

      const mean = bestValue.mean.toFixed(2);
      return `<div style="padding: 0.2rem 0; font-size: 0.75rem; color: #bbb;">
        <strong>${gene}</strong>: ${bestValue.val} (mean ${mean}, n=${bestValue.n})
      </div>`;
    })
    .join('');

  return `<div style="background: #0a0a0a; border-radius: 4px; padding: 0.6rem; font-size: 0.85rem;">
    <em style="color: #999;">Correlation patterns (data-driven, not decision rules):</em><br/>
    ${geneRows}
  </div>`;
}
