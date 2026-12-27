import nodemailer from 'nodemailer';
import { config } from '../config';

/**
 * Verifies the SMTP settings in api/.env and sends one real test email.
 *   npm run email:test -- you@example.com
 */
async function main() {
  const to = process.argv[2];
  if (!to) {
    console.error('Usage: npm run email:test -- recipient@example.com');
    process.exit(1);
  }
  if (config.EMAIL_TRANSPORT !== 'smtp') {
    console.error('EMAIL_TRANSPORT is "console" (test mode) - emails are only written to the log and never delivered.\nSet EMAIL_TRANSPORT=smtp and the SMTP_* values in api/.env, then run this again.');
    process.exit(1);
  }
  if (!config.SMTP_HOST || !config.SMTP_USER || !config.SMTP_PASS) {
    console.error('SMTP_HOST, SMTP_USER and SMTP_PASS must all be set in api/.env');
    process.exit(1);
  }
  const t = nodemailer.createTransport({
    host: config.SMTP_HOST, port: config.SMTP_PORT, secure: config.SMTP_PORT === 465, auth: { user: config.SMTP_USER, pass: config.SMTP_PASS },
  });
  console.log(`Connecting to ${config.SMTP_HOST}:${config.SMTP_PORT} as ${config.SMTP_USER} ...`);
  try {
    await t.verify();
    console.log('Login OK.');
    const info = await t.sendMail({ from: config.EMAIL_FROM, to, subject: 'CRM test email', html: '<p>If you can read this, the CRM can send real email.</p>' });
    console.log(`Sent. Provider message id: ${info.messageId}\nCheck the inbox (and the spam folder) of ${to}.`);
  } catch (e: any) {
    console.error('FAILED:', e.message);
    if (/Invalid login|Username and Password not accepted|535/.test(e.message)) {
      console.error('\nGmail needs an "App password" (Google Account > Security > 2-Step Verification > App passwords), NOT your normal password.');
    }
    process.exit(1);
  }
}
main();
