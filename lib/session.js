// Server-side sessions for the API.
// A correct PIN gets a signed cookie (HMAC-SHA256 with env.SESSION_SECRET).
// Every API call re-reads the user and role from D1, so deleting a user or
// changing their PIN or role takes effect immediately.

export const COOKIE = 'dc_session'
const MAX_AGE = 12 * 60 * 60 // 12 hours: one working day

const enc = new TextEncoder()
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const fromB64url = s => atob(s.replace(/-/g, '+').replace(/_/g, '/'))

async function hmac(secret, data) {
    const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(data)))
}

// constant-time string compare
export function same(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
    let d = 0
    for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
    return d === 0
}

// A short fingerprint of the user's current PIN: changing the PIN ends old sessions.
const pinPrint = (secret, pin) => hmac(secret, 'pin:' + pin).then(s => s.slice(0, 16))

export async function createSessionCookie(env, user) {
    const body = b64url(enc.encode(JSON.stringify({
        uid: user.id,
        pv: await pinPrint(env.SESSION_SECRET, user.pin),
        exp: Math.floor(Date.now() / 1000) + MAX_AGE,
    })))
    const token = body + '.' + await hmac(env.SESSION_SECRET, body)
    return `${COOKIE}=${token}; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=${MAX_AGE}`
}

export const clearSessionCookie = () => `${COOKIE}=; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=0`

// Returns { id, name, role_id, role_name, is_admin } or null.
export async function readSession(request, env) {
    const raw = (request.headers.get('Cookie') || '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='))
    if (!raw) return null
    const [body, sig] = raw.slice(COOKIE.length + 1).split('.')
    if (!body || !sig || !same(sig, await hmac(env.SESSION_SECRET, body))) return null
    let p
    try { p = JSON.parse(fromB64url(body)) } catch { return null }
    if (!p || !p.uid || !p.exp || p.exp < Math.floor(Date.now() / 1000)) return null
    const u = await env.DB.prepare(
        `SELECT u.id, u.name, u.pin, u.role_id, r.name AS role_name, r.is_admin
         FROM users u LEFT JOIN roles r ON u.role_id = r.id WHERE u.id = ?`
    ).bind(p.uid).first()
    if (!u || !same(p.pv, await pinPrint(env.SESSION_SECRET, u.pin))) return null
    return { id: u.id, name: u.name, role_id: u.role_id, role_name: u.role_name, is_admin: u.is_admin === 1 }
}

// Non-admins only see records submitted by users with the same role (the app's existing rule).
export async function canSeeDeployment(env, user, deploymentId) {
    if (user.is_admin) return true
    const row = await env.DB.prepare(
        `SELECT d.id FROM deployments d JOIN users u ON d.submitted_by = u.id
         WHERE d.id = ? AND u.role_id = ?`
    ).bind(deploymentId, user.role_id).first()
    return !!row
}

export const json = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), {
    status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra },
})

// Edit/delete "grants": after the edit or delete password is entered (/api/auth),
// the server sets a short-lived signed cookie. PUT/DELETE on deployments require it,
// so the password is enforced on the server, not only in the browser.
const GRANT_TTL = { edit: 30 * 60, delete: 10 * 60 }

export async function createGrantCookie(env, uid, action) {
    const ttl = GRANT_TTL[action]
    const body = b64url(enc.encode(JSON.stringify({ uid, a: action, exp: Math.floor(Date.now() / 1000) + ttl })))
    const token = body + '.' + await hmac(env.SESSION_SECRET, 'grant:' + body)
    return `dc_grant_${action}=${token}; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=${ttl}`
}

export async function hasGrant(request, env, uid, action) {
    const name = `dc_grant_${action}=`
    const raw = (request.headers.get('Cookie') || '').split(/;\s*/).find(c => c.startsWith(name))
    if (!raw) return false
    const [body, sig] = raw.slice(name.length).split('.')
    if (!body || !sig || !same(sig, await hmac(env.SESSION_SECRET, 'grant:' + body))) return false
    let p
    try { p = JSON.parse(fromB64url(body)) } catch { return false }
    return !!p && p.uid === uid && p.a === action && p.exp >= Math.floor(Date.now() / 1000)
}
