// Sends email through Resend (https://resend.com). If RESEND_API_KEY or RESEND_FROM is missing,
// the email is printed to the console instead, so the flow can be tested locally.
export async function sendEmail({ to, subject, text }) {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM;
  if (!apiKey || !from) {
    console.log(`[email not sent: set RESEND_API_KEY and RESEND_FROM] to=${to} subject=${subject}\n${text}`);
    return { sent: false };
  }
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [to], subject, text }),
  });
  if (!response.ok) throw new Error(`Email provider responded with status ${response.status}`);
  return { sent: true };
}
