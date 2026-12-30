import React, { useState, useEffect, useMemo, useRef } from 'react'

const MAX_RESULTS = 20
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// created_at is Malaysia time with no zone ("YYYY-MM-DD HH:MM:SS")
function formatDate(dateStr) {
    if (!dateStr) return '—'
    const hasZone = /[zZ]$|[+-]\d\d:?\d\d$/.test(dateStr)
    const d = new Date(hasZone ? dateStr : dateStr.replace(' ', 'T') + '+08:00')
    if (isNaN(d)) return dateStr
    return d.toLocaleDateString('en-MY', {
        year: 'numeric', month: 'short', day: 'numeric',
        hour: '2-digit', minute: '2-digit',
        timeZone: 'Asia/Kuala_Lumpur',
    })
}

// Preview of the remark line; the server writes the real one (same format as functions/api/exchange.js)
function previewLine({ by, oldSerial, newSerial, oldAnydesk, newAnydesk, reason }) {
    const d = new Date(Date.now() + 8 * 60 * 60 * 1000)
    const pad = n => String(n).padStart(2, '0')
    const h = d.getUTCHours()
    const stamp = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${pad(h % 12 || 12)}:${pad(d.getUTCMinutes())} ${h < 12 ? 'am' : 'pm'}`
    let line = `[${stamp}] Device exchanged by ${by}: SN ${oldSerial || '(none)'} → ${newSerial}`
    if (newAnydesk) line += `, AnyDesk ${oldAnydesk || '(none)'} → ${newAnydesk}`
    return line + (reason ? ` (Reason: ${reason})` : '')
}

function DeviceBadge({ type }) {
    const cls = type === 'Sunmi Device' ? 'badge--sunmi' : type === 'Window' ? 'badge--window' : 'badge--other'
    return <span className={`badge ${cls}`}>{type || '—'}</span>
}

const oneLine = v => String(v ?? '').replace(/\s+/g, ' ').trim()
const sameId = (a, b) => a.replace(/\s/g, '').toLowerCase() === b.replace(/\s/g, '').toLowerCase()

export default function DeviceExchange({ user, showToast }) {
    const [records, setRecords] = useState([])
    const [loading, setLoading] = useState(true)
    const [search, setSearch] = useState('')
    const [selected, setSelected] = useState(null)
    const [newSerial, setNewSerial] = useState('')
    const [newAnydesk, setNewAnydesk] = useState('')
    const [reason, setReason] = useState('')
    const [error, setError] = useState('')
    const [anydeskError, setAnydeskError] = useState('')
    const [confirming, setConfirming] = useState(false)
    const [saving, setSaving] = useState(false)
    const [done, setDone] = useState(null) // the record after saving
    const serialInput = useRef(null)

    useEffect(() => {
        let cancelled = false
        ;(async () => {
            try {
                const res = await fetch('/api/deployments')
                const json = await res.json()
                if (!cancelled && json.success) setRecords(json.data || [])
            } catch (e) {
                console.error('Failed to load records:', e)
            } finally {
                if (!cancelled) setLoading(false)
            }
        })()
        return () => { cancelled = true }
    }, [])

    const matches = useMemo(() => {
        const q = search.trim().toLowerCase()
        if (!q) return []
        return records.filter(r =>
            (r.merchant_name || '').toLowerCase().includes(q) ||
            (r.device_serial_number || '').toLowerCase().includes(q)
        )
    }, [records, search])

    const pick = (row) => {
        setSelected(row)
        setNewSerial('')
        setNewAnydesk('')
        setReason('')
        setError('')
        setAnydeskError('')
    }

    // Go straight to the new S/N box once a record is chosen
    useEffect(() => {
        if (selected && !done) serialInput.current?.focus()
    }, [selected, done])

    const startOver = () => {
        setSelected(null)
        setDone(null)
        setSearch('')
        setNewSerial('')
        setNewAnydesk('')
        setReason('')
        setError('')
        setAnydeskError('')
    }

    const oldSerial = oneLine(selected?.device_serial_number)
    const cleanSerial = oneLine(newSerial)
    const oldAnydesk = oneLine(selected?.anydesk_id)
    const cleanAnydesk = oneLine(newAnydesk)
    const cleanReason = oneLine(reason)

    const onSaveClick = () => {
        let serialErr = ''
        let anydeskErr = ''
        if (!cleanSerial) serialErr = 'Enter the new device serial number.'
        else if (oldSerial && oldSerial.toLowerCase() === cleanSerial.toLowerCase()) serialErr = 'That is already the current serial number.'
        if (cleanAnydesk && oldAnydesk && sameId(oldAnydesk, cleanAnydesk)) anydeskErr = 'That is already the current AnyDesk ID.'
        setError(serialErr)
        setAnydeskError(anydeskErr)
        if (!serialErr && !anydeskErr) setConfirming(true)
    }

    const save = async () => {
        setSaving(true)
        try {
            const res = await fetch('/api/exchange', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: selected.id, new_serial: cleanSerial, new_anydesk: cleanAnydesk, reason: cleanReason }),
            })
            const json = await res.json().catch(() => ({}))
            if (!res.ok || !json.success) {
                showToast(json.error || 'Could not save the exchange. Please try again.', 'error')
                return
            }
            setRecords(prev => prev.map(r => (r.id === json.data.id ? { ...r, ...json.data } : r)))
            setDone(json.data)
            setConfirming(false)
            showToast(`Device exchanged for ${json.data.merchant_name}`)
        } catch (e) {
            showToast('Could not save the exchange. Please check the connection.', 'error')
        } finally {
            setSaving(false)
        }
    }

    // ---- Saved ----
    if (done) {
        return (
            <div className="card">
                <div className="card__header">
                    <div className="card__icon card__icon--green">✅</div>
                    <div><div className="card__title">Device exchanged</div><div className="card__subtitle">The record now has the new device details</div></div>
                </div>
                <div className="exchange-summary">
                    <div><span>Merchant</span><strong>{done.merchant_name}</strong></div>
                    <div><span>Device</span><DeviceBadge type={done.device_type} /></div>
                    <div><span>Old S/N</span><strong className="exchange-summary__old">{oldSerial || '(none)'}</strong></div>
                    <div><span>New S/N</span><strong className="exchange-summary__new">{done.device_serial_number}</strong></div>
                    {cleanAnydesk && <>
                        <div><span>Old AnyDesk</span><strong className="exchange-summary__old">{oldAnydesk || '(none)'}</strong></div>
                        <div><span>New AnyDesk</span><strong className="exchange-summary__new">{done.anydesk_id}</strong></div>
                    </>}
                </div>
                <div className="form-group" style={{ marginTop: 20, marginBottom: 0 }}>
                    <label className="form-group__label">Remark (exchange history)</label>
                    <div className="exchange-remark">{done.remark}</div>
                </div>
                <div className="form-actions">
                    <span />
                    <button className="btn btn--primary" onClick={startOver}>🔄 Exchange another device</button>
                </div>
            </div>
        )
    }

    return (
        <div className="card">
            <div className="card__header">
                <div className="card__icon card__icon--blue">🔄</div>
                <div><div className="card__title">Exchange Device</div><div className="card__subtitle">Swap a merchant's device: the record gets the new S/N and the remark keeps the history</div></div>
            </div>

            {/* Step 1: find the record */}
            {!selected ? (
                <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="form-group__label form-group__label--required">Merchant</label>
                    <input
                        className="input"
                        type="text"
                        placeholder="Search merchant name or S/N…"
                        value={search}
                        onChange={e => setSearch(e.target.value)}
                        autoFocus
                    />
                    {loading ? (
                        <div className="form-group__hint"><span className="spinner" /> Loading records…</div>
                    ) : !search.trim() ? (
                        <div className="form-group__hint">Type the merchant name, then choose the device record to exchange.</div>
                    ) : matches.length === 0 ? (
                        <div className="form-group__hint">No record found for “{search.trim()}”.</div>
                    ) : (
                        <>
                            <div className="record-pick">
                                {matches.slice(0, MAX_RESULTS).map(row => (
                                    <button key={row.id} type="button" className="record-pick__item" onClick={() => pick(row)}>
                                        <span className="record-pick__name">{row.merchant_name}</span>
                                        <span className="record-pick__meta">
                                            <DeviceBadge type={row.device_type} />
                                            <span>S/N: {row.device_serial_number || <em>none</em>}</span>
                                            <span>{formatDate(row.created_at)}</span>
                                        </span>
                                    </button>
                                ))}
                            </div>
                            {matches.length > MAX_RESULTS && (
                                <div className="form-group__hint">Showing {MAX_RESULTS} of {matches.length}. Type more of the name to narrow it down.</div>
                            )}
                        </>
                    )}
                </div>
            ) : (
                <>
                    {/* Chosen record */}
                    <div className="form-group">
                        <label className="form-group__label">Merchant</label>
                        <div className="exchange-selected">
                            <div className="exchange-summary">
                                <div><span>Merchant</span><strong>{selected.merchant_name}</strong></div>
                                <div><span>Device</span><DeviceBadge type={selected.device_type} /></div>
                                <div><span>Current S/N</span><strong>{oldSerial || '(none)'}</strong></div>
                                <div><span>Current AnyDesk</span><strong>{oldAnydesk || '(none)'}</strong></div>
                                <div><span>Installed</span><strong>{formatDate(selected.created_at)}</strong></div>
                            </div>
                            <button type="button" className="btn btn--secondary btn--sm" onClick={() => setSelected(null)}>Change</button>
                        </div>
                    </div>

                    {/* Step 2: new device */}
                    <div className="form-group">
                        <label className="form-group__label form-group__label--required">New Device S/N</label>
                        <input
                            ref={serialInput}
                            className={`input ${error ? 'input--error' : ''}`}
                            type="text"
                            placeholder="Enter the new device S/N"
                            value={newSerial}
                            onChange={e => { setNewSerial(e.target.value); setError('') }}
                            maxLength={100}
                        />
                        {error && <div className="form-group__hint" style={{ color: 'var(--error)' }}>{error}</div>}
                    </div>

                    <div className="form-group">
                        <label className="form-group__label">New AnyDesk ID (optional)</label>
                        <input
                            className={`input ${anydeskError ? 'input--error' : ''}`}
                            type="text"
                            placeholder="Leave empty if the AnyDesk ID did not change"
                            value={newAnydesk}
                            onChange={e => { setNewAnydesk(e.target.value); setAnydeskError('') }}
                            maxLength={100}
                        />
                        {anydeskError && <div className="form-group__hint" style={{ color: 'var(--error)' }}>{anydeskError}</div>}
                    </div>

                    <div className="form-group">
                        <label className="form-group__label">Reason (optional)</label>
                        <input
                            className="input"
                            type="text"
                            placeholder="e.g. Screen not working"
                            value={reason}
                            onChange={e => setReason(e.target.value)}
                            maxLength={300}
                        />
                    </div>

                    <div className="form-group" style={{ marginBottom: 0 }}>
                        <label className="form-group__label">This line will be added to the remark</label>
                        <div className="exchange-remark exchange-remark--preview">
                            {previewLine({ by: user?.name || '', oldSerial, newSerial: cleanSerial || '…', oldAnydesk, newAnydesk: cleanAnydesk, reason: cleanReason })}
                        </div>
                    </div>

                    <div className="form-actions">
                        <button className="btn btn--secondary" onClick={startOver}>← Back</button>
                        <button className="btn btn--primary" onClick={onSaveClick}>🔄 Save Exchange</button>
                    </div>
                </>
            )}

            {/* Confirm */}
            {confirming && (
                <div className="modal-overlay" style={{ zIndex: 60 }} onClick={() => !saving && setConfirming(false)}>
                    <div className="modal" style={{ maxWidth: 420, textAlign: 'center' }} onClick={e => e.stopPropagation()}>
                        <div style={{ fontSize: 48, marginBottom: 16 }}>🔄</div>
                        <h3 style={{ marginBottom: 8 }}>Confirm Device Exchange</h3>
                        <p style={{ color: 'var(--text-muted)', marginBottom: 8, fontSize: 14 }}>
                            <strong>{selected?.merchant_name}</strong> ({selected?.device_type})
                        </p>
                        <p style={{ marginBottom: cleanAnydesk ? 6 : 24, fontSize: 14 }}>
                            S/N <strong>{oldSerial || '(none)'}</strong> → <strong style={{ color: 'var(--success)' }}>{cleanSerial}</strong>
                        </p>
                        {cleanAnydesk && (
                            <p style={{ marginBottom: 24, fontSize: 14 }}>
                                AnyDesk <strong>{oldAnydesk || '(none)'}</strong> → <strong style={{ color: 'var(--success)' }}>{cleanAnydesk}</strong>
                            </p>
                        )}
                        <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
                            <button className="btn btn--primary" onClick={save} disabled={saving}>
                                {saving ? <><span className="spinner" /> Saving...</> : '✅ Yes, Save'}
                            </button>
                            <button className="btn btn--secondary" onClick={() => setConfirming(false)} disabled={saving}>❌ Cancel</button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    )
}
