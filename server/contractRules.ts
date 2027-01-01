/**
 * What may happen to a contract, by its state. Pure, tested in
 * server/contractRules.test.ts.
 *
 *  - A draft can be edited (title, wording, who it's for). Once sent, the
 *    client may be reading it, and once signed it is what they agreed to, so
 *    it stays as it is.
 *  - A signed contract is the venue's proof the client agreed to the terms:
 *    it is only deleted when the owner confirms that is really what they
 *    want, having been told whose signature it carries.
 */
type ContractState = { status: string | null; signerName?: string | null; signedAt?: number | string | null };

export function contractEditRefusal(c: ContractState): string | null {
  if (c.status === "draft") return null;
  if (c.status === "signed") return "This contract is signed, so it can't be changed: it's the wording the client agreed to. Create a new contract if the terms have changed.";
  return "This contract has been sent to the client, so it can't be changed. Create a new one with the corrected wording and send that instead.";
}

function signedOn(at: number | string | null | undefined): string {
  if (at == null || at === "") return "";
  const d = new Date(typeof at === "string" && /^\d+$/.test(at) ? Number(at) : at);
  return isNaN(d.getTime()) ? "" : ` on ${d.toLocaleDateString("en-NZ", { day: "numeric", month: "long", year: "numeric", timeZone: "Pacific/Auckland" })}`;
}

/** Why a delete needs confirming (a signed contract), or null to go ahead. */
export function contractDeleteRefusal(c: ContractState, confirmed: boolean): string | null {
  if (c.status !== "signed" || confirmed) return null;
  const who = c.signerName?.trim() || "the client";
  return `This contract was signed by ${who}${signedOn(c.signedAt)}. It's your record that they agreed to the terms, so it has been kept. Delete it only if you're sure you no longer need it.`;
}
