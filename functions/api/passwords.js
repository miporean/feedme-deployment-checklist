// Edit / delete passwords — admin only (enforced in _middleware.js).
// GET shows who changed each one and when; PUT sets a new one. Passwords are
// never returned.
import { json } from '../../lib/session.js'
import { ACTIONS, passwordStatus, setActionPassword } from '../../lib/passwords.js'

export async function onRequestGet(context) {
    try {
        return json({ success: true, data: await passwordStatus(context.env) })
    } catch (error) {
        return json({ success: false, error: error.message }, 500)
    }
}

export async function onRequestPut(context) {
    try {
        const { action, password } = await context.request.json()
        if (!ACTIONS.includes(action)) {
            return json({ success: false, error: 'Valid action required (edit or delete)' }, 400)
        }
        if (typeof password !== 'string' || password.length < 4 || password.length > 100) {
            return json({ success: false, error: 'Password must be 4 to 100 characters' }, 400)
        }
        if (password !== password.trim()) {
            return json({ success: false, error: 'Password cannot start or end with a space' }, 400)
        }
        await setActionPassword(context.env, action, password, context.data.user.id)
        return json({ success: true })
    } catch (error) {
        return json({ success: false, error: error.message }, 500)
    }
}
