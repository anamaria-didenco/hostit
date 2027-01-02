import { GST_RATE } from "./eventBilling";

/** NZ GST as a whole percentage: a new proposal's GST box starts here. */
export const GST_PERCENT = Math.round(GST_RATE * 100);

/**
 * The one line about GST under Settings › Venue (it replaced the Taxes &
 * Fees page, which had nothing to set). It says what the proposal builder
 * does: prices are entered before GST, GST is added on top, so the client's
 * total includes it, and one proposal can use a different rate.
 */
export const GST_SETTINGS_NOTE =
  `GST is ${GST_PERCENT}%. Enter your prices without GST: proposals add ${GST_PERCENT}% on top, ` +
  `so the total your client sees includes GST. If one proposal needs a different rate, change it on that proposal.`;
