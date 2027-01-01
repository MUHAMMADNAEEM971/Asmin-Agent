// Outgoing email (password reset). Configured with SMTP_* environment variables; without them
// Opsly runs normally and "Forgot password" tells people to ask their admin.
import nodemailer from 'nodemailer';

/** Returns a mailer { send({ to, subject, text, html }) } or null when SMTP is not configured. */
export function mailerFromEnv(env = process.env) {
  const host = env.SMTP_HOST?.trim();
  const user = env.SMTP_USER?.trim();
  if (!host || !user || !env.SMTP_PASS) return null;
  const port = Number(env.SMTP_PORT) || 465;
  const transport = nodemailer.createTransport({
    host, port, secure: port === 465, auth: { user, pass: env.SMTP_PASS },
    // Never read files or URLs while building a message, whatever the message contains.
    disableFileAccess: true, disableUrlAccess: true,
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 20000,
  });
  const from = env.MAIL_FROM?.trim() || `Opsly <${user}>`;
  return {
    from,
    // attachments: in-memory only ({ filename, content: Buffer, contentType }); file and URL access stay off.
    send: ({ to, subject, text, html, attachments }) => transport.sendMail({ from, to, subject, text, html, attachments }),
  };
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function resetEmail({ name, link, minutes }) {
  const text = `Hi ${name},

Someone (hopefully you) asked to reset your Opsly password.

Open this link to choose a new password. It works once and expires in ${minutes} minutes:
${link}

If you didn't ask for this, ignore this email. Your password stays the same.

Opsly`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#171a2c;max-width:520px">
<p>Hi ${esc(name)},</p>
<p>Someone (hopefully you) asked to reset your Opsly password.</p>
<p><a href="${esc(link)}" style="display:inline-block;background:#2432dd;color:#ffffff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold">Choose a new password</a></p>
<p style="color:#5b6077">The link works once and expires in ${minutes} minutes. If you didn't ask for this, ignore this email. Your password stays the same.</p>
<p style="color:#5b6077;font-size:13px">If the button doesn't work, copy this link:<br>${esc(link)}</p>
</div>`;
  return { subject: 'Reset your Opsly password', text, html };
}

export function requestEmail({ adminName, name, email, note, link }) {
  const text = `Hi ${adminName},

${name} (${email}) asked for access to Opsly.${note ? `\n\nTheir note: ${note}` : ''}

Open People to approve or reject: ${link}

Opsly`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#171a2c;max-width:520px">
<p>Hi ${esc(adminName)},</p>
<p><b>${esc(name)}</b> (${esc(email)}) asked for access to Opsly.</p>
${note ? `<p style="color:#5b6077">Their note: ${esc(note)}</p>` : ''}
<p><a href="${esc(link)}" style="display:inline-block;background:#2432dd;color:#ffffff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold">Open People</a></p>
<p style="color:#5b6077;font-size:13px">Nothing happens until you approve. If you don't know this person, reject the request.</p>
</div>`;
  return { subject: `${name} asked for access to Opsly`, text, html };
}

export function approvedEmail({ name, email, link }) {
  const text = `Hi ${name},

Your access to Opsly was approved.

Sign in here: ${link}
Email: ${email}

To choose your own password, press "Forgot password?" on the sign-in page, or use the temporary password your admin gives you.

Opsly`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#171a2c;max-width:520px">
<p>Hi ${esc(name)},</p>
<p>Your access to Opsly was approved.</p>
<p><a href="${esc(link)}" style="display:inline-block;background:#2432dd;color:#ffffff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold">Open Opsly</a></p>
<p>Sign in with <b>${esc(email)}</b>. To choose your own password, press <b>Forgot password?</b> on the sign-in page, or use the temporary password your admin gives you.</p>
</div>`;
  return { subject: 'Your Opsly access was approved', text, html };
}

export function changedEmail({ name }) {
  const text = `Hi ${name},

Your Opsly password was just changed with a reset link. If this wasn't you, tell your admin right away.

Opsly`;
  return { subject: 'Your Opsly password was changed', text, html: `<div style="font-family:Arial,sans-serif;font-size:15px;color:#171a2c"><p>Hi ${esc(name)},</p><p>Your Opsly password was just changed with a reset link. If this wasn't you, tell your admin right away.</p></div>` };
}
