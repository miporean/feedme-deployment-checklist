// Edit / delete password check. An admin sets the passwords on the Users tab
// (stored hashed in D1); until then the Cloudflare secrets EDIT_PASSWORD /
// DELETE_PASSWORD apply. Nothing is kept in this public repo.
// On success the server sets a short-lived grant cookie that PUT/DELETE require.
// A wrong password is 403, not 401: 401 means "session expired" to the frontend.
import { createGrantCookie, json } from '../../lib/session.js'
import { ACTIONS, checkActionPassword } from '../../lib/passwords.js'

// Simple in-memory rate limiter (per IP, resets on worker restart)
const attempts = new Map()
const MAX_ATTEMPTS = 5
const LOCKOUT_MS = 5 * 60 * 1000 // 5 minutes

function checkRateLimit(ip) {
    const now = Date.now()
    const record = attempts.get(ip)
    if (!record || now - record.firstAttempt > LOCKOUT_MS) {
        attempts.set(ip, { count: 1, firstAttempt: now })
        return true
    }
    if (record.count >= MAX_ATTEMPTS) return false
    record.count++
    return true
}

export async function onRequestPost(context) {
    try {
        const ip = context.request.headers.get('CF-Connecting-IP') || 'unknown'
        if (!checkRateLimit(ip)) {
            return json({ success: false, error: 'Too many failed attempts. Please try again in 5 minutes.' }, 429)
        }

        const { password, action } = await context.request.json()
        if (!password) return json({ success: false, error: 'Password required' }, 400)
        if (!ACTIONS.includes(action)) {
            return json({ success: false, error: 'Valid action required (edit or delete)' }, 400)
        }

        const result = await checkActionPassword(context.env, action, password)
        if (result === 'unset') {
            return json({ success: false, error: `No ${action} password is set. Ask an admin to set one on the Users tab.` }, 500)
        }
        if (result === 'ok') {
            attempts.delete(ip)
            const cookie = await createGrantCookie(context.env, context.data.user.id, action)
            return json({ success: true }, 200, { 'Set-Cookie': cookie })
        }
        return json({ success: false, error: 'Incorrect password' }, 403)
    } catch (error) {
        return json({ success: false, error: error.message }, 500)
    }
}
