import { registerEmailJobs } from './modules/email/email.service';
import { registerIntakeJobs } from './modules/intake/process';
import { registerImportJobs } from './modules/automation/imports';
import { registerSchedulers } from './modules/automation/schedulers';
import { registerSubscribers } from './modules/automation/subscribers';
import { registerCampaignJobs } from './modules/campaigns/campaigns.service';
import { registerBackupJobs } from './modules/settings/backup.service';

let done = false;

/** Register job handlers, recurring jobs and event subscribers (safe to call more than once). */
export function bootstrap() {
  if (done) return;
  done = true;
  registerEmailJobs();
  registerIntakeJobs();
  registerImportJobs();
  registerCampaignJobs();
  registerSchedulers();
  registerSubscribers();
  registerBackupJobs();
}
