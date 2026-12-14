// Edit / delete password check. Passwords live in Cloudflare secrets
// (EDIT_PASSWORD, DELETE_PASSWORD), never in this public repo.
// On success the server sets a short-lived grant cookie that PUT/DELETE require.
import { createGrantCookie, json } from '../../lib/session.js'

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

// constant-time compare
function same(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
    let d = 0
    for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
    return d === 0
}

export async function onRequestPost(context) {
    try {
        const ip = context.request.headers.get('CF-Connecting-IP') || 'unknown'
        if (!checkRateLimit(ip)) {
            return json({ success: false, error: 'Too many failed attempts. Please try again in 5 minutes.' }, 429)
        }

        const { password, action } = await context.request.json()
        if (!password) return json({ success: false, error: 'Password required' }, 400)
        if (!['edit', 'delete'].includes(action)) {
            return json({ success: false, error: 'Valid action required (edit or delete)' }, 400)
        }

        const expected = action === 'edit' ? context.env.EDIT_PASSWORD : context.env.DELETE_PASSWORD
        if (!expected) return json({ success: false, error: 'Server is not configured (password secret missing).' }, 500)

        if (same(password, expected)) {
            attempts.delete(ip)
            const cookie = await createGrantCookie(context.env, context.data.user.id, action)
            return json({ success: true }, 200, { 'Set-Cookie': cookie })
        }
        return json({ success: false, error: 'Incorrect password' }, 401)
    } catch (error) {
        return json({ success: false, error: error.message }, 500)
    }
}
