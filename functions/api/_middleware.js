// Every /api/* call needs a valid session, except logging in and out.
// /api/users and /api/roles are for admins only (they hold staff PINs).
import { readSession, json } from '../../lib/session.js'

const OPEN = new Set(['/api/pin-login', '/api/logout'])

export async function onRequest(context) {
    const path = new URL(context.request.url).pathname.replace(/\/+$/, '')
    if (OPEN.has(path)) return context.next()

    if (!context.env.SESSION_SECRET) {
        return json({ success: false, error: 'Server is not configured (SESSION_SECRET missing).' }, 500)
    }

    const user = await readSession(context.request, context.env)
    if (!user) return json({ success: false, error: 'Please log in again.', code: 'AUTH' }, 401)

    if ((path === '/api/users' || path === '/api/roles') && !user.is_admin) {
        return json({ success: false, error: 'Admins only.' }, 403)
    }

    context.data.user = user
    return context.next()
}
