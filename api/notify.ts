import type { VercelRequest, VercelResponse } from '@vercel/node';

// Vercel env vars:
//   TEXTLK_TOKEN       — text.lk API token (required)
//   TEXTLK_SENDER_ID   — approved sender ID. "TextLKDemo" is test-only and text.lk does not
//                        deliver message content on it for live use.
//   TEXTLK_RECIPIENTS  — comma-separated numbers in 94XXXXXXXXX format
const DEFAULT_RECIPIENTS = '94705320205';
const DEFAULT_SENDER_ID = 'TextLKDemo';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') return res.status(405).end();

  const { orderNumber, customerName, total, itemCount } = req.body ?? {};
  const count = Number(itemCount ?? 0);

  // Keep the body GSM-7 only (plain ASCII) — characters like "—" force Unicode encoding.
  const message =
    `New order ${orderNumber ?? 'unknown'}\n` +
    `${customerName ?? 'Unknown'} - LKR ${Number(total ?? 0).toLocaleString('en-US')}\n` +
    `${count} item${count !== 1 ? 's' : ''}`;

  const recipient = (process.env.TEXTLK_RECIPIENTS || DEFAULT_RECIPIENTS)
    .split(',')
    .map(n => n.trim())
    .filter(Boolean)
    .join(',');

  try {
    const smsRes = await fetch('https://app.text.lk/api/v3/sms/send', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.TEXTLK_TOKEN}`,
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: JSON.stringify({
        recipient,
        sender_id: process.env.TEXTLK_SENDER_ID || DEFAULT_SENDER_ID,
        type: 'plain',
        message,
      }),
    });

    const data = await smsRes.json().catch(() => null);
    console.log('[notify] SMS response:', smsRes.status, JSON.stringify(data));
    if (!smsRes.ok || data?.status === 'error') {
      return res.status(502).json({ ok: false, error: data?.message ?? `text.lk HTTP ${smsRes.status}` });
    }
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('[notify] SMS failed:', err);
    return res.status(502).json({ ok: false });
  }
}
