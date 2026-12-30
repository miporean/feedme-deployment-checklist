// Record a device exchange: put the new serial number (and, if given, the new
// AnyDesk ID) on a deployment and add a line to its remark, so the remark keeps
// the history of every exchange.
//
// POST /api/exchange  { id, new_serial, new_anydesk?, reason? }
// Admins only (see _middleware.js).
// No edit password: the old values, the time and who did it are kept in the remark.
import { canSeeDeployment, json } from '../../lib/session.js'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// "30 Dec 2026, 03:15 pm" in Malaysia time, the same style as the History page
function mytStamp(ms = Date.now()) {
    const d = new Date(ms + 8 * 60 * 60 * 1000)
    const pad = n => String(n).padStart(2, '0')
    const h = d.getUTCHours()
    return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${pad(h % 12 || 12)}:${pad(d.getUTCMinutes())} ${h < 12 ? 'am' : 'pm'}`
}

function exchangeLine({ stamp, by, oldSerial, newSerial, oldAnydesk, newAnydesk, reason }) {
    let line = `[${stamp}] Device exchanged by ${by}: SN ${oldSerial || '(none)'} → ${newSerial}`
    if (newAnydesk) line += `, AnyDesk ${oldAnydesk || '(none)'} → ${newAnydesk}`
    return line + (reason ? ` (Reason: ${reason})` : '')
}

const oneLine = v => String(v ?? '').replace(/\s+/g, ' ').trim()
// "123 456 789" and "123456789" are the same AnyDesk ID
const sameId = (a, b) => a.replace(/\s/g, '').toLowerCase() === b.replace(/\s/g, '').toLowerCase()

export async function onRequestPost(context) {
    const { env, request } = context
    const user = context.data.user // set by _middleware.js

    try {
        let body
        try { body = await request.json() } catch { return json({ success: false, error: 'Bad request' }, 400) }

        const id = Number(body.id)
        const newSerial = oneLine(body.new_serial)
        const newAnydesk = oneLine(body.new_anydesk)
        const reason = oneLine(body.reason)

        if (!Number.isInteger(id) || id <= 0) return json({ success: false, error: 'Choose the merchant record first.' }, 400)
        if (!newSerial) return json({ success: false, error: 'Enter the new device serial number.' }, 400)
        if (newSerial.length > 100) return json({ success: false, error: 'The serial number is too long.' }, 400)
        if (newAnydesk.length > 100) return json({ success: false, error: 'The AnyDesk ID is too long.' }, 400)
        if (reason.length > 300) return json({ success: false, error: 'The reason is too long (300 characters max).' }, 400)

        if (!(await canSeeDeployment(env, user, id))) return json({ success: false, error: 'Not found' }, 404)
        const row = await env.DB.prepare('SELECT id, device_serial_number, anydesk_id FROM deployments WHERE id = ?').bind(id).first()
        if (!row) return json({ success: false, error: 'Not found' }, 404)

        const oldSerial = oneLine(row.device_serial_number)
        if (oldSerial && oldSerial.toLowerCase() === newSerial.toLowerCase()) {
            return json({ success: false, error: 'That is already the current serial number.' }, 400)
        }
        const oldAnydesk = oneLine(row.anydesk_id)
        if (newAnydesk && oldAnydesk && sameId(oldAnydesk, newAnydesk)) {
            return json({ success: false, error: 'That is already the current AnyDesk ID.' }, 400)
        }

        const line = exchangeLine({ stamp: mytStamp(), by: user.name, oldSerial, newSerial, oldAnydesk, newAnydesk, reason })

        // Append in SQL, so a remark saved a moment ago is not overwritten
        await env.DB.prepare(`
            UPDATE deployments SET
                device_serial_number = ?,
                anydesk_id = COALESCE(?, anydesk_id),
                remark = CASE WHEN remark IS NULL OR TRIM(remark) = '' THEN ? ELSE remark || char(10) || ? END
            WHERE id = ?
        `).bind(newSerial, newAnydesk || null, line, line, id).run()

        const updated = await env.DB.prepare('SELECT * FROM deployments WHERE id = ?').bind(id).first()
        return json({ success: true, data: updated, line })
    } catch (error) {
        return json({ success: false, error: error.message }, 500)
    }
}
