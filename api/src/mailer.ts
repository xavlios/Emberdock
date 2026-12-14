import nodemailer from "nodemailer";
import type { FastifyBaseLogger } from "fastify";
import type { Env } from "./env.js";

export interface Mailer {
  send(to: string, subject: string, text: string): Promise<void>;
}

export function createMailer(env: Env, log: FastifyBaseLogger): Mailer {
  if (!env.SMTP_URL) {
    // Dev only (loadEnv requires SMTP_URL in production): print the email so you can click the link.
    return {
      send: async (to, subject, text) => log.info({ to, subject, text }, "email (not sent)"),
    };
  }
  const transport = nodemailer.createTransport(env.SMTP_URL);
  return {
    send: async (to, subject, text) => {
      await transport.sendMail({ from: env.MAIL_FROM, to, subject, text });
    },
  };
}
