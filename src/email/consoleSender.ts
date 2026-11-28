import type { EmailSender } from './sender.js';

// Used when EMAIL_API_KEY is not set, so the app runs with no setup (G6).
export const consoleSender: EmailSender = {
  async send(msg) {
    console.log(JSON.stringify({ email: msg }));
    return {};
  },
};
