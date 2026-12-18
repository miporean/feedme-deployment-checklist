import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'

// If the server says the session is gone, send the user back to the PIN screen.
// Only the session check's own reply counts (401 with code 'AUTH'): any other
// error, such as a wrong edit/delete password, must not log the user out.
// Form drafts stay in localStorage, so nothing typed is lost.
const nativeFetch = window.fetch.bind(window)
window.fetch = async (input, init) => {
    const res = await nativeFetch(input, init)
    const url = typeof input === 'string' ? input : input.url
    if (res.status === 401 && url.includes('/api/') && !url.includes('/api/pin-login')) {
        try {
            const body = await res.clone().json()
            if (body?.code === 'AUTH') window.dispatchEvent(new Event('dc-auth-expired'))
        } catch { /* not our JSON: leave the user logged in */ }
    }
    return res
}

createRoot(document.getElementById('root')).render(
    <StrictMode>
        <App />
    </StrictMode>,
)
