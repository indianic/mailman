import { draftEmailTool } from './draft-email.js';
import { confirmSendTool } from './confirm-send.js';
import { cancelDraftTool } from './cancel-draft.js';
import { configureAccountTool } from './configure-account.js';
import { updateAccountProfileTool } from './update-account-profile.js';
import { previewAttachmentsTool } from './preview-attachments.js';
import { listAccountsTool } from './list-accounts.js';
import { removeAccountTool } from './remove-account.js';
import { getSettingsTool } from './get-settings.js';
import { updateSettingsTool } from './update-settings.js';
import { addContactTool } from './add-contact.js';
import { removeContactTool } from './remove-contact.js';
import { updateContactTool } from './update-contact.js';
import { listContactsTool } from './list-contacts.js';
import { suggestRecipientsTool } from './suggest-recipients.js';
import { listRecentEmailsTool } from './list-recent-emails.js';
import { searchEmailsTool } from './search-emails.js';
import { readEmailTool } from './read-email.js';
import { scheduleSendTool } from './schedule-send.js';
import { listScheduledTool } from './list-scheduled.js';
import { cancelScheduledTool } from './cancel-scheduled.js';
import { getStatusTool } from './get-status.js';
import { getMailboxOverviewTool } from './get-mailbox-overview.js';
import { listTemplatesTool } from './list-templates.js';
import { saveTemplateTool, removeTemplateTool } from './save-template.js';
import { draftCampaignTool } from './draft-campaign.js';
import { confirmCampaignTool } from './confirm-campaign.js';
import { campaignStatusTool } from './campaign-status.js';
import { cancelCampaignTool } from './cancel-campaign.js';
import { listSessionsTool } from './list-sessions.js';
import { readSessionDigestTool } from './read-session-digest.js';
import type { Tool } from './types.js';

export const allTools: Tool[] = [
  draftEmailTool,
  listTemplatesTool,
  saveTemplateTool,
  removeTemplateTool,
  confirmSendTool,
  cancelDraftTool,
  draftCampaignTool,
  confirmCampaignTool,
  campaignStatusTool,
  cancelCampaignTool,
  configureAccountTool,
  updateAccountProfileTool,
  previewAttachmentsTool,
  listAccountsTool,
  removeAccountTool,
  getSettingsTool,
  updateSettingsTool,
  addContactTool,
  removeContactTool,
  updateContactTool,
  listContactsTool,
  suggestRecipientsTool,
  listRecentEmailsTool,
  searchEmailsTool,
  readEmailTool,
  scheduleSendTool,
  listScheduledTool,
  cancelScheduledTool,
  getStatusTool,
  getMailboxOverviewTool,
  listSessionsTool,
  readSessionDigestTool,
];
