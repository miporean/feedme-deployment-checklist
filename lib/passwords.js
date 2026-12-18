// Edit / delete passwords (asked before a deployment record is edited or deleted).
// An admin sets them on the Users tab; they are stored hashed (PBKDF2-SHA256,
// random salt) in the D1 `settings` table and never sent back to the browser.
// Until an admin sets one, the Cloudflare secret EDIT_PASSWORD / DELETE_PASSWORD is used.
import { same } from './session.js'

export const ACTIONS = ['edit', 'delete']
const KEY = { edit: 'edit_password', delete: 'delete_password' }
const FALLBACK = { edit: 'EDIT_PASSWORD', delete: 'DELETE_PASSWORD' }
const ITERATIONS = 10000 // kept low on purpose: Pages Functions have a small CPU budget

const enc = new TextEncoder()
const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('')
const fromHex = hex => new Uint8Array(hex.match(/../g).map(h => parseInt(h, 16)))

async function pbkdf2(password, salt, iterations) {
    const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits'])
    return toHex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256))
}

async function hashPassword(password) {
    const salt = crypto.getRandomValues(new Uint8Array(16))
    return `pbkdf2$${ITERATIONS}$${toHex(salt)}$${await pbkdf2(password, salt, ITERATIONS)}`
}

async function matchesHash(password, stored) {
    const [scheme, iter, salt, hash] = String(stored).split('$')
    if (scheme !== 'pbkdf2' || !iter || !salt || !hash) return false
    return same(await pbkdf2(password, fromHex(salt), Number(iter)), hash)
}

const isMissingTable = e => /no such table/i.test(e?.message || '')

export async function ensureSettingsTable(env) {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT,
        updated_by INTEGER
    )`).run()
}

// { action: { custom: bool, updated_at, updated_by_name, fallback: bool } } — no password data
export async function passwordStatus(env) {
    let rows = []
    try {
        rows = (await env.DB.prepare(
            `SELECT s.key, s.updated_at, u.name AS updated_by_name
             FROM settings s LEFT JOIN users u ON u.id = s.updated_by
             WHERE s.key IN (?, ?)`
        ).bind(KEY.edit, KEY.delete).all()).results
    } catch (e) {
        if (!isMissingTable(e)) throw e
    }
    const out = {}
    for (const action of ACTIONS) {
        const row = rows.find(r => r.key === KEY[action])
        out[action] = {
            custom: !!row,
            updated_at: row?.updated_at || null,
            updated_by_name: row?.updated_by_name || null,
            fallback: !!env[FALLBACK[action]],
        }
    }
    return out
}

// Returns 'ok', 'wrong' or 'unset' (no password configured anywhere).
export async function checkActionPassword(env, action, password) {
    let row = null
    try {
        row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(KEY[action]).first()
    } catch (e) {
        if (!isMissingTable(e)) throw e
    }
    if (row) return (await matchesHash(password, row.value)) ? 'ok' : 'wrong'
    const fallback = env[FALLBACK[action]]
    if (!fallback) return 'unset'
    return same(password, fallback) ? 'ok' : 'wrong'
}

export async function setActionPassword(env, action, password, userId) {
    await ensureSettingsTable(env)
    // Malaysia time, same format as deployments.created_at
    const myt = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().replace('T', ' ').slice(0, 19)
    await env.DB.prepare(
        `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
    ).bind(KEY[action], await hashPassword(password), myt, userId).run()
}
