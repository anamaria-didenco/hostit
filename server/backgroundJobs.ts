/**
 * Registers every recurring background job, then starts them. Each feature
 * keeps its job in its own module and adds one line here.
 */
import { startJobs } from "./jobs";

export async function startBackgroundJobs() {
  // e.g. (await import("./followUps")).registerFollowUpJobs();
  (await import("./speedToLead")).registerSpeedToLeadJobs();
  (await import("./partialEnquiries")).registerPartialEnquiryJobs();
  (await import("./notify")).registerAlertEmailJobs();
  (await import("./enquiryEmails")).registerEnquiryEmailJobs();
  (await import("./inbox")).registerInboxJobs();
  (await import("./proposalExpiry")).registerProposalExpiryJob();
  (await import("./proposalDoubleCheck")).registerProposalDoubleCheckJob();
  (await import("./automatedTasks")).registerAutomatedTaskJobs();
  (await import("./holds")).registerHoldJobs();
  (await import("./nbi/jobs")).registerNbiJobs();
  startJobs();
}
