// Ends the session cookie.
import { clearSessionCookie, json } from '../../lib/session.js'

export async function onRequestPost() {
    return json({ success: true }, 200, { 'Set-Cookie': clearSessionCookie() })
}
