/**
 * Spots a proposal saved with a menu package charged twice (a builder bug,
 * now fixed). The one-off job that told venues about such proposals has done
 * its job and no longer runs; the Overview still uses this to match the
 * alerts it sent (server/needsAttention.ts).
 */
import { duplicatePackageLines, packageNameFromLine, type PricingLine } from "@shared/proposalPackages";

export type DoubledProposal = { id: number; ownerId: number; title: string; status: string; packages: string[]; excessInclTax: number };

/** Pure: the doubled packages on one proposal row, or null when it's clean. */
export function doubledProposal(row: { id: number; ownerId: number; title: string; status: string; lineItems: string | null; taxPercent: unknown }): DoubledProposal | null {
  let lines: PricingLine[] = [];
  try { const parsed = JSON.parse(row.lineItems ?? "[]"); if (Array.isArray(parsed)) lines = parsed; } catch { return null; }
  const dups = duplicatePackageLines(lines);
  if (dups.length === 0) return null;
  const extraExTax = dups.reduce((sum, d) => {
    const one = lines.find(l => l.description === d.description);
    return sum + d.extra * Number(one?.total ?? 0);
  }, 0);
  const tax = Number(row.taxPercent ?? 0) || 0;
  return {
    id: row.id, ownerId: row.ownerId, title: row.title, status: row.status,
    packages: dups.map(d => packageNameFromLine(d.description)),
    excessInclTax: Math.round(extraExTax * (1 + tax / 100) * 100) / 100,
  };
}
