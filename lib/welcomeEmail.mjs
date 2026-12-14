// Welcome email for a newly added Quantum user. Same visual skeleton as
// buildChatAnswerEmail in api/send-report.mjs (4-block accent stripe, logo tile,
// white card, grey footer) -- see shared/brandLogo.mjs for the logo literals.
import { PAGE_LIST } from '../src/lib/pageList.js'

const NAVY = '#1F3C84', BLUE = '#1C9FD4', CYAN = '#29B9C3', GREEN = '#4CAE6F'
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif"
import { APP_URL } from '../shared/appUrl.mjs'
export const QUANTUM_URL = APP_URL

const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function firstNameFromEmail(email) {
  const local = String(email || '').split('@')[0].split(/[._-]/)[0] || 'there'
  return local.charAt(0).toUpperCase() + local.slice(1).toLowerCase()
}

// role: 'admin' | 'viewer' | 'viewer:id1,id2'
export function accessSummary(role) {
  const r = String(role || 'viewer')
  if (r === 'admin') return { title: 'Admin', blurb: 'Full access to every dashboard and to Settings.', chips: [] }
  if (r.startsWith('viewer:') || r.startsWith('custom:')) {
    const ids = r.slice(r.indexOf(':') + 1).split(',').map(s => s.trim()).filter(Boolean)
    const chips = ids.map(id => (PAGE_LIST.find(p => p.id === id) || {}).label).filter(Boolean)
    return { title: 'Viewer', blurb: 'You can open these dashboards:', chips }
  }
  return { title: 'Viewer', blurb: 'You can open every standard dashboard. Admin-only pages and Settings stay hidden.', chips: [] }
}

export function buildWelcomeEmail({ email, role, addedBy, jobTitle }) {
  const name = firstNameFromEmail(email)
  const acc = accessSummary(role)
  const today = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
  // Built for the Gmail phone app first: one fluid column (100% wide up to 600px), 16px body text,
  // a full-width tap-sized button, bgcolor attributes next to every background (Gmail dark mode
  // and some clients ignore CSS-only backgrounds), and no effect that Gmail strips and then
  // leaves broken (no box-shadow dependence, no fixed pixel widths on the card).
  const chips = acc.chips.map(c =>
    `<span style="display:inline-block;margin:0 6px 8px 0;padding:7px 12px;border-radius:18px;background-color:#EEF4FB;border:1px solid #DCE7F5;font-size:14px;line-height:18px;font-weight:600;color:${NAVY}">${esc(c)}</span>`).join('')
  const step = (n, t) => `<tr>
    <td width="36" valign="top" style="padding:0 0 16px"><table cellpadding="0" cellspacing="0"><tr><td width="28" height="28" align="center" valign="middle" bgcolor="${NAVY}" style="background-color:${NAVY};border-radius:14px;color:#ffffff;font-size:14px;font-weight:700;line-height:28px">${n}</td></tr></table></td>
    <td valign="top" style="padding:3px 0 16px;font-size:16px;line-height:24px;color:#334155">${t}</td></tr>`
  const hidden = 'You now have access to Leverage Quantum. Open it and sign in with your company Google account.'
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">
<title>Welcome to Leverage Quantum</title>
<style>
  @media only screen and (max-width:480px){ .px{padding-left:18px!important;padding-right:18px!important} .h1{font-size:23px!important} }
</style></head>
<body style="margin:0;padding:0;background-color:#F4F6F9;font-family:${FONT};color:#0F172A;-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:#F4F6F9;font-size:1px;line-height:1px">${hidden}&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#F4F6F9" style="background-color:#F4F6F9">
<tr><td align="center" style="padding:14px 8px 24px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%">

  <tr><td>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      <tr>
        <td width="25%" height="5" bgcolor="${NAVY}" style="background-color:${NAVY};font-size:0;line-height:0;height:5px;border-radius:14px 0 0 0">&nbsp;</td>
        <td width="25%" height="5" bgcolor="${BLUE}" style="background-color:${BLUE};font-size:0;line-height:0;height:5px">&nbsp;</td>
        <td width="25%" height="5" bgcolor="${CYAN}" style="background-color:${CYAN};font-size:0;line-height:0;height:5px">&nbsp;</td>
        <td width="25%" height="5" bgcolor="${GREEN}" style="background-color:${GREEN};font-size:0;line-height:0;height:5px;border-radius:0 14px 0 0">&nbsp;</td>
      </tr>
    </table>
  </td></tr>

  <tr><td bgcolor="#ffffff" class="px" style="background-color:#ffffff;padding:26px 26px 6px;border-left:1px solid #E6EBF2;border-right:1px solid #E6EBF2">

    <table role="presentation" cellpadding="0" cellspacing="0"><tr>
      <td valign="middle" style="padding-right:12px">
        <table role="presentation" cellpadding="0" cellspacing="0" bgcolor="#ffffff" style="background-color:#ffffff;border:1px solid #E6EBF2;border-radius:10px">
          <tr><td style="padding:9px 11px">
            <table role="presentation" cellpadding="0" cellspacing="0"><tr>
              <td valign="bottom" style="padding-right:2px"><div style="width:4px;height:9px;background-color:${GREEN};border-radius:1.5px;font-size:0;line-height:0">&nbsp;</div></td>
              <td valign="bottom" style="padding-right:2px"><div style="width:4px;height:14px;background-color:${BLUE};border-radius:1.5px;font-size:0;line-height:0">&nbsp;</div></td>
              <td valign="bottom"><div style="width:4px;height:17px;background-color:${NAVY};border-radius:1.5px;font-size:0;line-height:0">&nbsp;</div></td>
            </tr></table>
          </td></tr>
        </table>
      </td>
      <td valign="middle"><div style="font-size:18px;font-weight:800;color:${NAVY};letter-spacing:.02em;line-height:22px">Leverage Quantum</div></td>
    </tr></table>

    <div style="margin-top:24px"><span style="display:inline-block;padding:5px 12px;border-radius:20px;background-color:#EAF7EE;font-size:11px;line-height:14px;font-weight:700;color:#2D8659;letter-spacing:.08em;text-transform:uppercase">Welcome</span></div>
    <div class="h1" style="font-size:26px;font-weight:800;color:#0F172A;letter-spacing:-.01em;line-height:1.28;margin:12px 0 8px">You now have access to Leverage Quantum</div>
    <div style="font-size:14px;line-height:20px;color:#94A3B8">Added by <span style="color:#64748B;font-weight:600">${esc(addedBy || 'an admin')}</span> &middot; ${today}</div>
  </td></tr>

  <tr><td bgcolor="#ffffff" class="px" style="background-color:#ffffff;padding:20px 26px 8px;border-left:1px solid #E6EBF2;border-right:1px solid #E6EBF2">
    <div style="font-size:16px;line-height:25px;color:#334155;margin:0 0 12px">Hi ${esc(name)},</div>
    <div style="font-size:16px;line-height:25px;color:#334155;margin:0 0 20px">Quantum is Leverage's internal analytics hub. Marketing performance, lead qualification, applications and business numbers sit in one place, with the same definitions everywhere.</div>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#F8FAFC" style="background-color:#F8FAFC;border:1px solid #E6EBF2;border-radius:14px">
      <tr><td style="padding:18px 18px 12px">
        <div style="font-size:11px;line-height:14px;font-weight:700;color:#94A3B8;letter-spacing:.08em;text-transform:uppercase;margin-bottom:8px">Your access${jobTitle ? ' &middot; ' + esc(jobTitle) : ''}</div>
        <div style="font-size:19px;line-height:24px;font-weight:800;color:${NAVY};margin-bottom:6px">${acc.title}</div>
        <div style="font-size:15px;line-height:23px;color:#475569;margin-bottom:${chips ? '12px' : '6px'}">${acc.blurb}</div>
        ${chips ? `<div>${chips}</div>` : ''}
      </td></tr>
    </table>
  </td></tr>

  <tr><td bgcolor="#ffffff" class="px" style="background-color:#ffffff;padding:22px 26px 6px;border-left:1px solid #E6EBF2;border-right:1px solid #E6EBF2">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td align="center" bgcolor="${NAVY}" style="background-color:${NAVY};border-radius:12px">
        <a href="${QUANTUM_URL}" style="display:block;padding:17px 20px;font-size:17px;line-height:22px;font-weight:700;color:#ffffff;text-decoration:none;letter-spacing:.01em">Open Leverage Quantum</a>
      </td>
    </tr></table>
    <div style="font-size:13px;line-height:18px;color:#94A3B8;margin:10px 0 0;text-align:center">${QUANTUM_URL.replace('https://', '')}</div>
  </td></tr>

  <tr><td bgcolor="#ffffff" class="px" style="background-color:#ffffff;padding:24px 26px 14px;border-left:1px solid #E6EBF2;border-right:1px solid #E6EBF2">
    <div style="font-size:11px;line-height:14px;font-weight:700;color:#94A3B8;letter-spacing:.08em;text-transform:uppercase;margin-bottom:14px">How to sign in</div>
    <table role="presentation" cellpadding="0" cellspacing="0" width="100%">
      ${step(1, 'Tap the button above.')}
      ${step(2, 'Choose <b>Sign in with Google</b> and pick your <b>@leverageedu.com</b> account. If your account is outside the company, choose <b>Send me a link</b> and open the email we send you.')}
      ${step(3, 'You stay signed in for 8 hours. On your phone, use <b>Add to Home Screen</b> to keep Quantum one tap away.')}
    </table>
  </td></tr>

  <tr><td bgcolor="#ffffff" class="px" style="background-color:#ffffff;padding:4px 26px 26px;border-left:1px solid #E6EBF2;border-right:1px solid #E6EBF2">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td height="1" bgcolor="#EEF1F6" style="background-color:#EEF1F6;font-size:0;line-height:0;height:1px">&nbsp;</td></tr></table>
    <div style="font-size:15px;line-height:23px;color:#64748B;margin-top:16px">Cannot see a page you need, or something looks wrong? Reply to the person who added you, or write to <a href="mailto:shivam.sharma@leverageedu.com" style="color:${BLUE};text-decoration:none;font-weight:600">shivam.sharma@leverageedu.com</a>.</div>
  </td></tr>

  <tr><td bgcolor="#F8FAFC" style="background-color:#F8FAFC;border:1px solid #E6EBF2;border-top:none;border-radius:0 0 14px 14px;padding:16px 20px;text-align:center">
    <span style="font-size:12px;line-height:16px;color:#94A3B8">Leverage Quantum &middot; ${today} &middot; Do not reply</span>
  </td></tr>

</table>
</td></tr>
</table>
</body>
</html>`
}

// Sends the welcome email to one newly added user. Best-effort by design: it never throws, so a
// mail problem can never undo or block adding someone. Returns { ok, id?, error? }.
export async function sendWelcomeEmail({ to, role, addedBy, jobTitle }) {
  const KEY = process.env.RESEND_API_KEY
  const SB = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || ''
  const SBK = process.env.SUPABASE_SERVICE_ROLE_KEY || ''
  let status = 'failed', error = null, id = null
  try {
    if (!KEY) throw new Error('RESEND_API_KEY not configured')
    let from = process.env.REPORT_FROM_EMAIL || 'Leverage Quantum <quantum@platform.leverageedu.com>'
    try { // same admin-editable sender the report emails use (Settings > Reports)
      const pr = await fetch(SB + '/rest/v1/app_preferences?select=key,value&key=in.(report_from_email,report_from_name)', { headers: { apikey: SBK, Authorization: 'Bearer ' + SBK } })
      const rows = (await pr.json()) || []
      const m = {}; rows.forEach(r => { m[r.key] = r.value })
      if (m.report_from_email) from = (m.report_from_name || 'Leverage Quantum') + ' <' + m.report_from_email + '>'
    } catch (_) {}
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + KEY },
      body: JSON.stringify({ from, to: [to], subject: 'Welcome to Leverage Quantum', html: buildWelcomeEmail({ email: to, role, addedBy, jobTitle }) }),
    })
    const d = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(d.message || ('Resend ' + r.status))
    status = 'sent'; id = d.id
  } catch (e) { error = e.message }
  try {
    await fetch(SB + '/rest/v1/report_logs', {
      method: 'POST',
      headers: { apikey: SBK, Authorization: 'Bearer ' + SBK, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ report_type: 'welcome email', recipients: [to], status, error, triggered_by: addedBy || 'admin', sent_at: new Date().toISOString() }),
    })
  } catch (_) {}
  return status === 'sent' ? { ok: true, id } : { ok: false, error }
}
