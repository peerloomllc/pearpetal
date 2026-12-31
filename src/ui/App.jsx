// PearPetal UI - slice 1 (scaffold + private base + own-device linking).
// Screens:
//   - Onboarding: start tracking (create private base) OR link this device to
//     an existing cycle on another of the owner's devices.
//   - Log: pick a date, set flow + symptoms + notes, see recent days.
//   - Devices: the owner's linked devices + a copyable/scannable link invite.
//
// The petal dial and partner sharing are deliberately NOT here yet (later
// slices). This proves the data path end to end: log on device A, see on B.

import { useEffect, useLayoutEffect, useState, useCallback, useRef, useMemo, createContext, useContext, useId } from 'react'
import { createPortal } from 'react-dom'
import { Flower, ShareNetwork, Gear, Info, CaretRight, CaretLeft, Camera, CalendarBlank, QrCode, Copy, Trash, Check, Pill, Database, Heart, CurrencyBtc, Code, EnvelopeSimple, Lightning, CheckCircle, ArrowSquareOut, Devices as DevicesIcon, PencilSimple, WifiHigh, Target, Bell, Palette, Drop, Lock, Eye, EyeSlash, HardDrives, WarningCircle } from '@phosphor-icons/react'
import QRCode from 'qrcode'
import jsQR from 'jsqr'
import { call, on, haptic } from './ipc.js'
import { colors, spacing, radius, MONO, applyThemePref, loadThemePref, resolveTheme, onSystemThemeChange } from './theme.js'
import { projectCalendar } from '../prediction.js'
import { describe as reminderText } from '../notifications.js'
import PetalDial, { PregnancyDial, FlowerThumb, ThemeContext, isoDiff, addDaysIso } from './PetalDial.jsx'
import { FLOWER_KEYS, flowerLabel } from './flowers.js'
import { shareCardExtras } from './shareCard.js'
import { rebootAfterPaired } from './pairedReboot.js'
import { whatsNew, boldParts } from './whatsNew.js'
import RELEASE_NOTES from '../../whats-new.json'
import { SCREENSHOT_SCENE, SCREENSHOT_ROUTE } from './screenshot-fixtures.js'

const FLOWS = [
  { key: 'spotting', label: 'Spotting' },
  { key: 'light', label: 'Light' },
  { key: 'medium', label: 'Medium' },
  { key: 'heavy', label: 'Heavy' },
]
const SYMPTOMS = ['cramps', 'headache', 'fatigue', 'bloating', 'tender-breasts', 'nausea', 'backache', 'acne']
const MOODS = ['happy', 'calm', 'sensitive', 'irritable', 'sad', 'anxious']
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1)
// 'tender-breasts' is what the log stores, 'Tender breasts' what people read.
const tagLabel = (tag) => capital(String(tag).replaceAll('-', ' '))

// --- About + donation (suite config, shared across PeerLoom apps) ------------
// Stamped from app.json's expo.version by scripts/build-ui.mjs at bundle time.
const APP_VERSION = process.env.APP_VERSION
const LIGHTNING_ADDRESS = 'peerloomllc@strike.me'
// Hosted Strike tip page (Lightning invoice QR + web pay). Good for scanning
// from another device or paying on desktop.
const STRIKE_TIP_URL = 'https://strike.me/peerloomllc/'
// Static on-chain BTC address for donors who prefer L1 over Lightning. A Strike
// deposit address (custodial, derived from Strike's xpub, so reuse is fine).
// Empty string hides the on-chain row until set.
const BTC_ONCHAIN_ADDRESS = 'bc1q0kksenz3j4u9ppe6f4krclvzwxk7sjy00cc9cf'
const BUYMEACOFFEE_URL = 'https://buymeacoffee.com/peerloomllc'
const LIGHTNING_WALLETS = [
  { name: 'Strike', url: 'https://strike.me', desc: 'Simple Lightning payments' },
  { name: 'Cash App', url: 'https://cash.app', desc: 'Send Bitcoin via Lightning' },
  { name: 'Wallet of Satoshi', url: 'https://walletofsatoshi.com', desc: 'Beginner-friendly Lightning wallet' },
  { name: 'Phoenix', url: 'https://phoenix.acinq.co', desc: 'Self-custodial Lightning wallet' },
]
// Shared height for every option box in the donation sheet (primary buttons,
// copy fields, wallet rows) so the stack reads as one uniform column.
const DONATE_OPTION_MIN_H = 56
// Every donation surface is on for iOS again as of 2026-09-17: the About
// "Support development" section since 2026-08-21, and the two-week nudge after
// Apple approved 1.0.5 and 1.0.6 with the About section showing. Both were
// hidden for the 1.0.4 resubmission after Apple cited Guideline 3.1.1 on build 13.
const openUrl = (url) => { try { const p = call('shell:openUrl', { url }); if (p && p.catch) p.catch(() => {}) } catch {} }

const pad2 = (n) => String(n).padStart(2, '0')
const BLEEDING = new Set(['light', 'medium', 'heavy'])
function todayIso () {
  const d = new Date()
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}
// ISO of the first day of the month containing `iso`, and month-shift by n months.
const monthStart = (iso) => `${iso.slice(0, 7)}-01`
function shiftMonthIso (iso, n) {
  const [y, m] = iso.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + n, 1))
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-01`
}

// Re-run a loader whenever synced data changes. Every base view update - a local
// edit OR a replicated-then-applied remote change from another of your devices or a
// partner - emits group:updated. This loads once on mount and again on each such
// event, so any screen showing synced data refreshes in real time (no manual
// reload, no leave-and-return). `load` must be stable (useCallback) so the
// subscription is registered once and torn down on unmount.
// Android Back registry: any transient overlay (a bottom sheet, the QR scanner,
// an onboarding sub-mode) registers a dismiss handler while it is open; the App's
// 'back' handler calls the most-recently-registered one first (LIFO), so Back pops
// the deepest overlay rather than the whole screen. register() returns unregister.
const BackContext = createContext(null)
function useBackHandler (active, onBack) {
  const ctx = useContext(BackContext)
  const ref = useRef(onBack); ref.current = onBack
  useEffect(() => {
    if (!active || !ctx) return undefined
    return ctx.register(() => { const f = ref.current; if (f) { f(); return true } return false })
  }, [active, ctx])
}

function useSynced (load) {
  useEffect(() => {
    load()
    return on('group:updated', load)
  }, [load])
}

// --- small styled primitives ------------------------------------------------
const card = { background: colors.surface.card, borderRadius: radius.xl, padding: spacing.lg, border: `1px solid ${colors.border}` }
// Top padding that clears the status / notification bar so screen titles never clip
// under the clock. Prefers the shell-injected inset (--pear-safe-top from
// react-native-safe-area-context) and falls back to the CSS env() inset (available
// because the WebView viewport is viewport-fit=cover), so it holds even if the
// injected var lands late.
const screenPadTop = `calc(${spacing.xl}px + max(var(--pear-safe-top, 0px), env(safe-area-inset-top, 0px)))`
function Btn ({ children, onClick, kind = 'primary', style, disabled }) {
  const base = { border: 'none', borderRadius: radius.lg, padding: `${spacing.md}px ${spacing.base}px`, fontSize: 15, fontWeight: 500 }
  const kinds = {
    primary: { background: colors.primary, color: colors.text.onPrimary },
    ghost: { background: colors.surface.input, color: colors.text.primary, border: `1px solid ${colors.border}` },
  }
  // A light tactile tick on every press, so all buttons feel responsive (existing
  // explicit haptic('success')/('warn') calls fire later, on completion - a natural
  // two-stage feel). Existing haptic('light') calls are on custom buttons/Chips, not
  // Btn, so nothing double-fires.
  return <button onClick={(e) => { haptic('light'); onClick && onClick(e) }} disabled={disabled} style={{ ...base, ...kinds[kind], cursor: disabled ? 'default' : 'pointer', ...style }}>{children}</button>
}
// Shared bottom-sheet chrome: slides up on open, slides down on dismiss (backdrop
// tap or the `close` passed to children). children is a render function receiving
// the animated close, so a sheet's own Cancel/Done buttons animate out too.
function BottomSheet ({ onClose, children, maxWidth = 460, locked = false, onLocked }) {
  const [closing, setClosing] = useState(false)
  const done = useRef(false)
  const lockedRef = useRef(locked)
  lockedRef.current = locked
  const onLockedRef = useRef(null)
  onLockedRef.current = onLocked
  const timer = useRef(null)
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  const close = useCallback((force) => {
    if (done.current) return
    if (lockedRef.current && force !== true) { onLockedRef.current?.(); return }
    done.current = true
    setClosing(true)
    timer.current = setTimeout(onClose, 190)
  }, [onClose])
  useBackHandler(true, () => close()) // Android Back animates the sheet closed
  // With the keyboard open the page does not get smaller, it moves up, and the
  // top of a tall sheet ends up behind the status bar. Fit the part still shown.
  const [shown, setShown] = useState(null)
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const fit = () => setShown(document.documentElement.clientHeight - vv.height > 100 ? { top: vv.offsetTop, height: vv.height } : null)
    vv.addEventListener('resize', fit)
    vv.addEventListener('scroll', fit)
    return () => { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit) }
  }, [])
  useEffect(() => { if (shown) document.activeElement?.scrollIntoView({ block: 'nearest' }) }, [shown?.height])
  return (
    <div onClick={() => close()} style={{ position: 'fixed', left: 0, right: 0, top: shown ? shown.top : 0, height: shown ? shown.height : '100%', zIndex: 60, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'flex-end', animation: `pearpetal-overlay-${closing ? 'out' : 'in'} 200ms ease forwards` }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth, margin: '0 auto', background: colors.surface.card, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, border: `1px solid ${colors.border}`, padding: spacing.lg, paddingBottom: shown ? spacing.lg : `calc(${spacing.lg}px + var(--pear-safe-bottom))`, maxHeight: 'calc(100% - var(--pear-safe-top))', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: spacing.md, animation: `pearpetal-sheet-${closing ? 'down' : 'up'} ${closing ? 190 : 260}ms cubic-bezier(0.32,0.72,0,1) forwards` }}>
        {children(close)}
      </div>
    </div>
  )
}
function Chip ({ active, onClick, children, color, textColor, style }) {
  return (
    <button aria-pressed={!!active} onClick={(e) => { haptic('light'); onClick && onClick(e) }} style={{
      border: `1px solid ${active ? (color || colors.primary) : colors.edge}`,
      background: active ? (color || colors.primary) : 'transparent',
      color: active ? (textColor || colors.text.onPrimary) : colors.text.secondary,
      borderRadius: radius.full, padding: `6px 12px`, fontSize: 13, fontWeight: 500,
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: spacing.xs,
      ...style,
    }}>{active && <Check size={14} weight='bold' style={{ flexShrink: 0 }} />}{children}</button>
  )
}
// Icon-only action button (share row: QR / copy / revoke).
function IconBtn ({ children, onClick, label, color, active, disabled }) {
  return (
    <button onClick={(e) => { haptic('light'); onClick && onClick(e) }} aria-label={label} title={label} disabled={disabled} style={{
      width: 44, height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
      borderRadius: radius.full, cursor: disabled ? 'default' : 'pointer', padding: 0,
      background: active ? colors.primary : colors.surface.input,
      border: `1px solid ${active ? colors.primary : colors.border}`,
      color: active ? colors.text.onPrimary : (color || colors.text.secondary),
      opacity: disabled ? 0.5 : 1,
    }}>{children}</button>
  )
}
function flowColor (k) { return colors.flow[k] || colors.track }
// Width (in ch) of the longest flower name, so the picker tiles + the dial pill
// are all uniform (sized to the longest label) instead of varying by text length.
const FLOWER_NAME_CH = `${Math.max(...FLOWER_KEYS.map((k) => flowerLabel(k).length))}ch`
// A small on/off switch (for the birth-control toggle).
function Toggle ({ on, onClick, label }) {
  return (
    <button onClick={onClick} role='switch' aria-checked={on} aria-label={label} style={{ width: 46, height: 44, margin: '-8px 0', flexShrink: 0, border: 'none', background: 'none', display: 'flex', alignItems: 'center', cursor: 'pointer', padding: 0 }}>
      <span style={{ position: 'relative', width: 46, height: 27, borderRadius: radius.full, background: on ? colors.primary : colors.surface.input, boxShadow: on ? 'none' : `inset 0 0 0 1px ${colors.edge}`, transition: 'background 160ms' }}>
        <span style={{ position: 'absolute', top: 3, left: on ? 22 : 3, width: 21, height: 21, borderRadius: '50%', background: on ? colors.text.onPrimary : colors.edge, transition: 'left 160ms' }} />
      </span>
    </button>
  )
}
// key, label, and a short explainer (what it is + how it shifts the estimates).
const CONDITION_OPTS = [
  ['pcos', 'PCOS', 'Polycystic ovary syndrome often makes cycles longer and irregular and ovulation hard to time, so the fertile window is widened and confidence is capped.'],
  ['endometriosis', 'Endometriosis', 'Endometriosis can bring painful, irregular periods; cycle timing varies more, so predictions are wider and less certain.'],
  ['irregular', 'Irregular cycles', 'Cycles that vary a lot in length make the fertile window and next-period date rougher estimates, so they are widened.'],
  ['thyroid', 'Thyroid condition', 'Thyroid conditions can lengthen, shorten, or skip cycles, so predictions are treated as less certain.'],
]
// Goal chips + a one-line explainer of what each mode does for the estimates.
const GOAL_OPTS = [
  ['track', 'General', 'Keeping an eye on your cycle. PearPetal shows your phase, next period, and fertile window.'],
  ['conceive', 'Trying to conceive', 'Your fertile window is highlighted as the best time to try.'],
  ['avoid', 'Avoiding pregnancy', 'The fertile window shows when pregnancy is most likely. PearPetal is not contraception - do not rely on it to avoid pregnancy.'],
  ['pregnant', 'Pregnant', ''], // reveals the pregnancy date setup instead of a one-liner
]
// A short explainer line (accent left border) used under the goal + health sections.
function Explainer ({ title, children }) {
  return (
    <div style={{ color: colors.text.muted, fontSize: 12, lineHeight: 1.45, borderLeft: `2px solid ${colors.primary}`, paddingLeft: spacing.md }}>
      {title && <span style={{ color: colors.text.secondary, fontWeight: 500 }}>{title} </span>}{children}
    </div>
  )
}
// Inline text link (e.g. "tracked conditions" -> the Settings health section).
function LinkSpan ({ onClick, children }) {
  return <button onClick={(e) => { haptic('light'); onClick && onClick(e) }} style={{ background: 'none', border: 'none', minWidth: 0, minHeight: 0, padding: 0, margin: 0, color: colors.primary, textDecoration: 'underline', fontSize: 'inherit', fontWeight: 'inherit', cursor: 'pointer' }}>{children}</button>
}

// Round avatar with an initial fallback. `src` is a data URL (own or a partner's
// replicated avatar), `name` supplies the fallback letter.
// The PearPetal wordmark: a small bloom (echoing the dial) plus a two-tone
// "Pear" (rose) + "Petal" (orchid) lockup. Colours come from theme CSS vars, so
// it adapts to light/dark automatically. `size` is the text size in px; the
// bloom and gap scale from it.
function PetalMark ({ size = 28 }) {
  return (
    <svg width={size} height={size} viewBox='0 0 32 32' aria-hidden='true' style={{ flexShrink: 0, display: 'block' }}>
      <g fill={colors.primary}>
        <ellipse cx='16' cy='7' rx='4.3' ry='7' />
        <ellipse cx='16' cy='25' rx='4.3' ry='7' />
        <ellipse cx='7' cy='16' rx='7' ry='4.3' />
        <ellipse cx='25' cy='16' rx='7' ry='4.3' />
        <ellipse cx='9.4' cy='9.4' rx='6' ry='4' transform='rotate(45 9.4 9.4)' />
        <ellipse cx='22.6' cy='9.4' rx='6' ry='4' transform='rotate(-45 22.6 9.4)' />
        <ellipse cx='9.4' cy='22.6' rx='6' ry='4' transform='rotate(-45 9.4 22.6)' />
        <ellipse cx='22.6' cy='22.6' rx='6' ry='4' transform='rotate(45 22.6 22.6)' />
      </g>
      <circle cx='16' cy='16' r='4' fill={colors.primaryDark} />
    </svg>
  )
}
function Wordmark ({ size = 34 }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: Math.round(size * 0.26), fontSize: size, fontWeight: 600, letterSpacing: 0.3, lineHeight: 1.1 }}>
      <PetalMark size={Math.round(size * 0.82)} />
      <span><span style={{ color: colors.primary }}>Pear</span><span style={{ color: colors.accent }}>Petal</span></span>
    </span>
  )
}
function Avatar ({ src, name, size = 36 }) {
  const initial = ((name || '').trim()[0] || '♥').toUpperCase()
  return (
    <span style={{ width: size, height: size, borderRadius: '50%', flexShrink: 0, overflow: 'hidden', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: colors.surface.elevated, color: colors.primary, fontSize: Math.round(size * 0.42), fontWeight: 600 }}>
      {src ? <img src={src} width={size} height={size} alt='' style={{ objectFit: 'cover', width: size, height: size }} /> : initial}
    </span>
  )
}

// Turn a picked image file into an avatar data URL. Animated formats (GIF, WebP)
// are kept RAW so the animation survives (matches PearList); static photos are
// downscaled to <=256px and re-encoded to JPEG to stay small. NEVER re-encode an
// animated file - that would flatten it to a single frame.
function fileToAvatarDataUrl (file) {
  const animated = file.type === 'image/gif' || file.type === 'image/webp'
  return new Promise((resolve, reject) => {
    const rd = new FileReader()
    rd.onerror = () => reject(new Error('Could not read that image'))
    rd.onload = () => {
      const dataUrl = String(rd.result)
      if (animated) { resolve(dataUrl); return } // keep raw base64, preserve animation
      const img = new Image()
      img.onload = () => {
        const max = 256
        const scale = Math.min(1, max / Math.max(img.width, img.height))
        const w = Math.max(1, Math.round(img.width * scale))
        const h = Math.max(1, Math.round(img.height * scale))
        const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h
        canvas.getContext('2d').drawImage(img, 0, 0, w, h)
        try { resolve(canvas.toDataURL('image/jpeg', 0.85)) } catch { resolve(dataUrl) }
      }
      img.onerror = () => resolve(dataUrl)
      img.src = dataUrl
    }
    rd.readAsDataURL(file)
  })
}

// --- invite links -----------------------------------------------------------
// Wrap the engine's base64 invite blob as a universal link matching the rest of
// the suite. The blob rides in the URL #fragment so it never reaches
// peerloomllc.com's server (it is the secret that grants access). Two kinds:
// device linking (/petal/link) and partner share (/petal/join).
const INVITE_BASE = 'https://peerloomllc.com/petal'
const linkUrl = (key) => (key ? `${INVITE_BASE}/link#${key}` : '')
const shareUrl = (key) => (key ? `${INVITE_BASE}/join#${key}` : '')
// Accept a pasted / scanned / deep-linked invite in any shape: a full https/pear
// URL (blob in the #fragment, an ?i= query, or after the /link|/join path) or a
// bare blob (backwards compatible). Returns just the invite blob.
function parseInvite (text) {
  const s = String(text || '').trim()
  if (/^(https?:|pear:)/i.test(s)) {
    const h = s.indexOf('#'); if (h !== -1) return s.slice(h + 1).trim()
    const m = s.match(/[?&]i=([^&#]+)/); if (m) return decodeURIComponent(m[1]).trim()
    const j = s.search(/\/(link|join)(?![a-z])/i); if (j !== -1) return s.slice(j).replace(/^\/(link|join)/i, '').replace(/^[/?#]+/, '').trim()
    return ''
  }
  return s
}
// Does this invite carry the device-link kind (vs a partner share)? Only a URL
// says which; a bare blob is ambiguous, so paste flows that already know the mode
// pass it through and this is used only for deep links.
const isLinkInvite = (text) => /(peerloomllc\.com\/petal|pearpetal)\/link(?![a-z])/i.test(String(text || ''))

// --- QR (render + scan, all in the WebView) ---------------------------------
// A QR of an invite link, always on a white quiet-zone box so it scans in dark mode.
function QrImage ({ text, size = 190 }) {
  const [url, setUrl] = useState(null)
  useEffect(() => {
    let alive = true
    QRCode.toString(text || '', { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })
      .then((svg) => { if (alive) setUrl('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)) })
      .catch(() => {})
    return () => { alive = false }
  }, [text])
  if (!text) return null
  return (
    <div style={{ alignSelf: 'center', width: size, height: size, background: '#fff', borderRadius: radius.md, padding: 8, boxSizing: 'content-box', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      {url ? <img src={url} width={size} height={size} alt='Invite QR code' /> : null}
    </div>
  )
}

// In-WebView QR scanner: camera stream -> canvas frames -> jsQR decode. Works once
// the shell grants the WebView camera permission (see app/index.tsx). onDecode gets
// the raw decoded string; the caller runs it through parseInvite.
function ScannerView ({ open, onClose, onDecode }) {
  const videoRef = useRef(null)
  const [error, setError] = useState(null)
  useBackHandler(open, onClose) // Android Back closes the camera first
  useEffect(() => {
    if (!open) return undefined
    setError(null)
    let stream = null; let raf = null; let cancelled = false
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    const stop = () => { cancelled = true; if (raf) cancelAnimationFrame(raf); if (stream) stream.getTracks().forEach((t) => t.stop()) }
    ;(async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera not available on this device')
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return }
        const v = videoRef.current
        v.srcObject = stream; await v.play()
        const tick = () => {
          if (cancelled) return
          if (v.readyState >= 2 && v.videoWidth) {
            canvas.width = v.videoWidth; canvas.height = v.videoHeight
            ctx.drawImage(v, 0, 0, canvas.width, canvas.height)
            let img = null
            try { img = ctx.getImageData(0, 0, canvas.width, canvas.height) } catch {}
            if (img) {
              const found = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' })
              if (found?.data) { stop(); haptic('success'); onDecode(found.data); return }
            }
          }
          raf = requestAnimationFrame(tick)
        }
        tick()
      } catch (e) { setError(e?.message || 'Could not open the camera') }
    })()
    return stop
  }, [open])
  if (!open) return null
  // Portal to <body>: when opened from inside a BottomSheet, the sheet's transform
  // makes position:fixed resolve against the sheet (bottom half) instead of the
  // viewport. Portaling escapes that so the camera is truly full-screen.
  return createPortal(
    <div style={{ position: 'fixed', inset: 0, zIndex: 90, background: '#000' }}>
      <video ref={videoRef} muted playsInline style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
      <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
        <div style={{ width: 240, height: 240, border: `3px solid ${colors.primary}`, borderRadius: radius.lg }} />
      </div>
      <button onClick={onClose} aria-label='Close scanner' style={{ position: 'absolute', top: `calc(${spacing.base}px + var(--pear-safe-top, 0px))`, right: spacing.base, width: 44, height: 44, borderRadius: '50%', border: 'none', background: 'rgba(0,0,0,0.5)', color: '#fff', fontSize: 20, lineHeight: 1, cursor: 'pointer' }}>✕</button>
      <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, textAlign: 'center', color: '#fff', fontSize: 14, padding: `${spacing.xl}px ${spacing.base}px calc(${spacing.xl}px + var(--pear-safe-bottom, 0px))`, background: 'linear-gradient(transparent, rgba(0,0,0,0.7))' }}>
        {error || 'Point the camera at an invite QR code'}
      </div>
    </div>,
    document.body
  )
}

// --- onboarding -------------------------------------------------------------
function Onboarding ({ onReady, onViewerReady, onStartSetup }) {
  // intro (welcome) -> chooser (track/view/link) -> then:
  //   track/view -> name (profile) -> start setup / partner join
  //   link       -> link (paste/scan a device-link URL); NO name step - a linked
  //                 device inherits the primary's profile via the personal base.
  const [phase, setPhase] = useState('intro')
  const [choice, setChoice] = useState(null) // 'track' | 'view' - what the name step leads into
  const [name, setName] = useState('')
  const [avatar, setAvatar] = useState(null) // avatar data URL
  const [code, setCode] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [scanMode, setScanMode] = useState('partner') // 'partner' | 'device' - which flow a scan feeds
  // Own-device linking is offered only on the device-link path (hidden until the
  // flag flips); a partner-viewer + core-group installs never see it.
  const [dlEnabled, setDlEnabled] = useState(false)
  useEffect(() => { call('deviceLink:status').then((r) => setDlEnabled(!!(r && r.enabled))).catch(() => {}) }, [])

  // Name/photo, collected for a tracker or a partner-viewer (NOT a linked device -
  // that inherits the primary's profile). profile:set is device-local (no base
  // needed), safe before any cycle exists. On save we advance into the chosen flow.
  const saveProfile = async () => {
    if (busy) return
    setBusy(true); setErr('')
    try {
      const dn = name.trim()
      if (dn || avatar) { try { await call('profile:set', { displayName: dn, avatar: avatar || undefined }) } catch {} }
      if (choice === 'view') { setPhase('partner'); return }
      // Create the private base, then hand off to the guided setup wizard (which
      // also offers restoring a backup) instead of dropping onto an empty dial.
      await call('cycle:create'); haptic('success'); onStartSetup()
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }
  const joinPartner = async (raw) => {
    if (busy) return
    setBusy(true); setErr('')
    try { await call('partner:join', { inviteKey: parseInvite(typeof raw === 'string' ? raw : code) }); haptic('success'); onViewerReady() } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }
  // Link THIS fresh device to the owner's cycle by consuming a scanned/pasted
  // `pearpetal://pair?...` URL (device-link path). link:join resolves once this
  // device is a writer on the personal base, then we boot into the owner's cycle.
  const joinDevice = async (raw) => {
    if (busy) return
    setBusy(true); setErr('')
    try { const r = await call('link:join', { inviteKey: (typeof raw === 'string' ? raw : code).trim() }); if (r?.cancelled) return; haptic('success'); onReady() } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }
  const [askLink, setAskLink] = useState(null) // the code, while asking before it links
  const submit = () => (phase === 'link' ? setAskLink(code) : joinPartner())
  const onScanned = (txt) => { setScanning(false); (scanMode === 'device' ? setAskLink : joinPartner)(txt) }
  // Android Back walks the phases back: partner -> name; name/link -> chooser;
  // chooser -> intro.
  const back = () => {
    setErr(''); setCode(''); setScanning(false)
    setPhase((p) => (p === 'partner' ? 'name' : (p === 'name' || p === 'link') ? 'chooser' : 'intro'))
  }
  useBackHandler(phase !== 'intro', back)

  const wrap = (children) => (
    <div style={{ maxWidth: 460, margin: '0 auto', boxSizing: 'border-box', paddingLeft: spacing.xl, paddingRight: spacing.xl, paddingTop: screenPadTop, paddingBottom: `calc(${spacing.xl}px + var(--pear-safe-bottom, 0px))`, display: 'flex', flexDirection: 'column', gap: spacing.lg, minHeight: '100dvh', justifyContent: 'center' }}>{children}</div>
  )

  // First-run intro: the blooming-dial welcome shown BEFORE anything else, so the
  // app introduces itself first. "Get started" moves on to the name/profile step.
  if (phase === 'intro') {
    const t0 = todayIso()
    const samplePred = { known: true, phase: 'fertile', dayOfCycle: 14, cycleLen: 28, ovulationEst: t0, nextPeriodStart: addDaysIso(t0, 14), fertileStart: addDaysIso(t0, -4), fertileEnd: addDaysIso(t0, 1) }
    return wrap(
      <>
        <div style={{ ...card, display: 'flex', flexDirection: 'column', alignItems: 'stretch' }}>
          <PetalDial pred={samplePred} today={t0} flower='rose' />
        </div>
        <div style={{ textAlign: 'center' }}>
          <Wordmark size={34} />
          <div style={{ color: colors.text.secondary, marginTop: spacing.sm, lineHeight: 1.5 }}>Your flower furls and blooms across your cycle, so a glance shows your phase. Private tracking - no accounts, no servers. Your data stays on your device.</div>
        </div>
        <Btn onClick={() => setPhase('chooser')}>Get started</Btn>
      </>,
    )
  }

  // Name + photo, for everyone (a viewer's name is shown to the partner they join).
  if (phase === 'name') {
    return wrap(
      <>
        <div style={{ textAlign: 'center' }}>
          <div style={{ fontSize: 24, fontWeight: 600 }}>What should we call you?</div>
          <div style={{ color: colors.text.secondary, fontSize: 14, marginTop: spacing.sm, lineHeight: 1.5 }}>Shown to partners you share with; otherwise it stays on your device.</div>
        </div>
        <div style={{ ...card, display: 'flex', alignItems: 'center', gap: spacing.md }}>
          <label style={{ cursor: 'pointer', position: 'relative', flexShrink: 0 }}>
            <Avatar src={avatar} name={name} size={56} />
            <span style={{ position: 'absolute', bottom: -2, right: -2, width: 22, height: 22, borderRadius: '50%', background: colors.primary, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><Camera size={13} color={colors.text.onPrimary} /></span>
            <input type='file' accept='image/*' style={{ display: 'none' }} onChange={async (e) => { const f = e.target.files?.[0]; if (f) { try { setAvatar(await fileToAvatarDataUrl(f)) } catch {} } }} />
          </label>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder='Your name' maxLength={64}
            style={{ background: colors.surface.input, color: colors.text.primary, border: `1px solid ${colors.edge}`, borderRadius: radius.md, padding: '10px 12px', fontSize: 16, flex: 1, minWidth: 0 }} />
        </div>
        <Btn onClick={saveProfile} disabled={busy} style={{ opacity: busy ? 0.6 : 1 }}>{busy ? 'Starting…' : 'Continue'}</Btn>
        {err && <div style={{ color: colors.error, textAlign: 'center', fontSize: 14 }}>{err}</div>}
      </>,
    )
  }

  return wrap(
    <>
      <div style={{ textAlign: 'center' }}>
        <Wordmark size={34} />
        {phase === 'chooser' && <div style={{ color: colors.text.secondary, marginTop: spacing.sm }}>Are you tracking your own cycle, or viewing a partner's?</div>}
      </div>
      {phase === 'chooser' && (
        <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: spacing.md }}>
          <Btn onClick={() => { setChoice('track'); setErr(''); setPhase('name') }}>Track my cycle</Btn>
          <Btn kind='ghost' onClick={() => { setChoice('view'); setErr(''); setPhase('name') }}>View a partner's cycle</Btn>
          {dlEnabled && <Btn kind='ghost' onClick={() => { setPhase('link'); setErr('') }}>Link to my other device</Btn>}
        </div>
      )}
      {phase === 'partner' && (
        <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: spacing.md }}>
          <div style={{ color: colors.text.secondary, fontSize: 14 }}>
            Paste the share code your partner gave you. You'll see only what they chose to share.
          </div>
          <textarea value={code} onChange={(e) => setCode(e.target.value)} placeholder='Paste code' rows={3}
            style={{ background: colors.surface.input, color: colors.text.primary, border: `1px solid ${colors.edge}`, borderRadius: radius.lg, padding: spacing.md, resize: 'none' }} />
          <div style={{ display: 'flex', gap: spacing.sm }}>
            <Btn onClick={submit} disabled={busy} style={{ flex: 1, opacity: busy ? 0.6 : 1 }}>{busy ? 'Connecting…' : 'View their cycle'}</Btn>
            <Btn kind='ghost' onClick={() => { setErr(''); setScanMode('partner'); setScanning(true) }} disabled={busy} style={{ flex: 1 }}>Scan QR</Btn>
          </div>
          <Btn kind='ghost' onClick={back} disabled={busy}>Back</Btn>
        </div>
      )}
      {phase === 'link' && (
        <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: spacing.md }}>
          <div style={{ color: colors.text.secondary, fontSize: 14 }}>
            On your other device: PearPetal → Settings → Your devices → Show the code. Scan the QR it shows, or paste its link here. Your full cycle then lives on both devices.
          </div>
          <textarea value={code} onChange={(e) => setCode(e.target.value)} placeholder='Paste device link' rows={3}
            style={{ background: colors.surface.input, color: colors.text.primary, border: `1px solid ${colors.edge}`, borderRadius: radius.lg, padding: spacing.md, resize: 'none' }} />
          <div style={{ display: 'flex', gap: spacing.sm }}>
            <Btn onClick={submit} disabled={busy} style={{ flex: 1, opacity: busy ? 0.6 : 1 }}>{busy ? 'Linking…' : 'Link this device'}</Btn>
            <Btn kind='ghost' onClick={() => { setErr(''); setScanMode('device'); setScanning(true) }} disabled={busy} style={{ flex: 1 }}>Scan QR</Btn>
          </div>
          <Btn kind='ghost' onClick={back} disabled={busy}>Back</Btn>
        </div>
      )}
      {err && <div style={{ color: colors.error, textAlign: 'center', fontSize: 14 }}>{err}</div>}
      <ScannerView open={scanning} onClose={() => setScanning(false)} onDecode={onScanned} />
      {askLink && <AskLink onLink={() => joinDevice(askLink)} onClose={() => setAskLink(null)} />}
    </>,
  )
}

// --- first-run setup wizard --------------------------------------------------
// Runs right after "Track my cycle" (which created the private base). Name/photo
// is collected earlier in Onboarding (it applies to viewers too), so this covers
// goal, last period, app lock and reminders - or restoring a backup on the first step,
// which goes on at the app lock - so
// the user lands on a MEANINGFUL dial instead of an empty "Learning your cycle".
// Reuses the same controls as Settings; T1, no wire change.
const SETUP_STEPS = ['start', 'goal', 'period', 'lock', 'reminders', 'done']

function StepDots ({ n, i }) {
  return (
    <div style={{ display: 'flex', gap: 6, justifyContent: 'center' }}>
      {Array.from({ length: n }).map((_, k) => (
        <span key={k} style={{ width: k === i ? 18 : 6, height: 6, borderRadius: radius.full, background: k === i ? colors.primary : colors.border, transition: 'width 160ms, background 160ms' }} />
      ))}
    </div>
  )
}

function SetupWizard ({ onDone }) {
  const [step, setStep] = useState(0)
  const [prefs, setPrefs] = useState({ goal: 'track' })
  const [periodStart, setPeriodStart] = useState('')
  const [notif, setNotif] = useState(null)
  const [busy, setBusy] = useState(false)
  // The app lock step is only there when the phone can unlock it and it is not on yet.
  const [offerLock, setOfferLock] = useState(false)
  const [lockNote, setLockNote] = useState('')
  useEffect(() => { call('shell:lock:get').then((r) => setOfferLock(!!r?.available && !r.enabled)).catch(() => {}) }, [])
  const steps = SETUP_STEPS.filter((k) => k !== 'lock' || offerLock)
  const total = steps.length
  const s = steps[step]
  const go = (d) => setStep((v) => Math.max(0, Math.min(total - 1, v + d)))
  useBackHandler(step > 0, () => go(-1)) // Android Back steps back through the wizard

  // Restore path from the first step: import a backup instead of manual setup.
  // import:data merges into the base start() just created; on success we skip the
  // questions the backup answers.
  const restore = useBackupImport(async () => {
    haptic('success')
    const p = await call('prefs:get').catch(() => null)
    if (p?.goal) setPrefs((x) => ({ ...x, goal: p.goal }))
    setStep(steps.indexOf('period') + 1)
  })

  const savePrefs = async (patch) => { setPrefs((p) => ({ ...p, ...patch })); await call('prefs:set', patch).catch(() => {}) }
  const logPeriod = async () => {
    if (periodStart) { setBusy(true); try { await call('period:log', { start: periodStart, end: null, today: todayIso() }) } catch {} setBusy(false) }
    go(1)
  }
  const turnOnLock = async () => {
    setBusy(true); setLockNote('')
    const r = await call('shell:lock:set', { enabled: true }).catch(() => null)
    setBusy(false)
    if (!r?.enabled) { setLockNote(lockRefused(r)); return }
    haptic('success'); go(1)
  }
  // Read when the step opens: turning on the app lock also turns on Discreet.
  useEffect(() => { if (s === 'reminders') call('shell:notifications:get').then(setNotif).catch(() => {}) }, [s])
  const setDiscreet = async () => {
    const discreet = !notif?.discreet
    setNotif((n) => ({ ...n, discreet })); haptic('light')
    await call('shell:notifications:set', { discreet }).catch(() => {})
  }
  const enableReminders = async () => {
    setBusy(true)
    let res = null
    try { res = await call('shell:notifications:set', { enabled: true }); setNotif(res) } catch {}
    setBusy(false)
    if (!res?.permissionDenied) go(1)
  }

  const field = { background: colors.surface.input, color: colors.text.primary, border: `1px solid ${colors.edge}`, borderRadius: radius.md, padding: '10px 12px', fontSize: 16 }

  const title = (t, sub) => (
    <div style={{ textAlign: 'center' }}>
      <div style={{ fontSize: 24, fontWeight: 600 }}>{t}</div>
      {sub && <div style={{ color: colors.text.secondary, fontSize: 14, marginTop: spacing.sm, lineHeight: 1.5 }}>{sub}</div>}
    </div>
  )
  const nextRow = (label, onPrimary, { skip = true, disabled = false } = {}) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
      <Btn onClick={onPrimary} disabled={disabled} style={{ opacity: disabled ? 0.6 : 1 }}>{label}</Btn>
      {skip && <Btn kind='ghost' onClick={() => go(1)}>Skip</Btn>}
    </div>
  )

  let body
  if (s === 'start') {
    body = (
      <>
        {title('Set up your cycle', 'A few quick questions so your dial starts out accurate. New to PearPetal, or picking up from a backup?')}
        <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: spacing.md }}>
          <Btn onClick={() => go(1)}>Set up my cycle</Btn>
          <Btn kind='ghost' onClick={restore.pick}>Restore from a backup</Btn>
        </div>
        {restore.ui}
      </>
    )
  } else if (s === 'goal') {
    body = (
      <>
        {title('What are you tracking for?', 'This tailors what PearPetal shows you. You can change it anytime.')}
        <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: spacing.sm }}>
            {GOAL_OPTS.map(([k, l]) => (
              <Chip key={k} active={(prefs.goal || 'track') === k} onClick={() => savePrefs({ goal: k })} style={{ width: '100%' }}>{l}</Chip>
            ))}
          </div>
          {prefs.goal === 'pregnant'
            ? <PregnancySetup prefs={prefs} save={savePrefs} />
            : <Explainer>{(GOAL_OPTS.find(([k]) => k === (prefs.goal || 'track')) || [])[2]}</Explainer>}
        </div>
        {nextRow('Continue', () => go(1), { skip: false })}
      </>
    )
  } else if (s === 'period') {
    body = (
      <>
        {title('When did your last period start?', 'Pick the first day of your most recent period so your dial starts out accurate. Not sure? Skip it - PearPetal learns as you log.')}
        <div style={{ ...card }}>
          <input type='date' value={periodStart} max={todayIso()} onChange={(e) => setPeriodStart(e.target.value)} style={{ ...field, width: '100%', boxSizing: 'border-box', appearance: 'none', minHeight: 44 }} />
        </div>
        {nextRow(busy ? 'Saving...' : 'Continue', logPeriod, { disabled: busy })}
      </>
    )
  } else if (s === 'lock') {
    body = (
      <>
        {title('Lock the app?', "PearPetal then asks for Face ID, your fingerprint or your phone's passcode before it opens. Anyone who knows your passcode can still get in. You can change this anytime in Settings.")}
        {lockNote && <div style={{ color: colors.warn, fontSize: 13, textAlign: 'center' }}>{lockNote}</div>}
        {nextRow(busy ? '...' : 'Turn on the lock', turnOnLock, { disabled: busy })}
      </>
    )
  } else if (s === 'reminders') {
    const sample = reminderText('fertile-open', prefs.goal, !!notif?.discreet)
    body = (
      <>
        {title('Want reminders?', 'Gentle nudges on your own phone for your period and fertile window. Private to this device, never sent to anyone - fine-tune them anytime in Settings.')}
        <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: spacing.md }}>
          <div style={{ color: colors.text.muted, fontSize: 12 }}>Anyone near your phone can read them on the lock screen. This is how one looks:</div>
          <div data-testid='sample-reminder' style={{ background: colors.surface.input, border: `1px solid ${colors.border}`, borderRadius: radius.lg, padding: spacing.md, display: 'flex', gap: spacing.md, alignItems: 'center' }}>
            <PetalMark size={26} />
            <div style={{ minWidth: 0 }}>
              <div style={{ color: colors.text.primary, fontSize: 14, fontWeight: 600 }}>{sample.title}</div>
              <div style={{ color: colors.text.secondary, fontSize: 13, lineHeight: 1.4 }}>{sample.body}</div>
            </div>
          </div>
          <NotifRow label='Discreet' desc='Hide cycle details on the lock screen.' on={!!notif?.discreet} onClick={setDiscreet} />
        </div>
        {notif && notif.permissionDenied && <div style={{ color: colors.text.muted, fontSize: 12, textAlign: 'center' }}>Notifications are off in system settings - turn them on for PearPetal to receive reminders.</div>}
        {nextRow(busy ? '...' : 'Turn on reminders', enableReminders, { disabled: busy })}
      </>
    )
  } else {
    body = (
      <>
        {title("You're all set", 'Tap the flower or a past day to log flow and symptoms. Share a scoped view with a partner anytime from the Share tab. Your cycle lives only on your devices.')}
        <Btn onClick={onDone}>Open my cycle</Btn>
      </>
    )
  }

  return (
    <div style={{ maxWidth: 460, margin: '0 auto', boxSizing: 'border-box', paddingLeft: spacing.xl, paddingRight: spacing.xl, paddingTop: screenPadTop, paddingBottom: `calc(${spacing.xl}px + var(--pear-safe-bottom, 0px))`, minHeight: '100dvh', display: 'flex', flexDirection: 'column', gap: spacing.lg }}>
      <div style={{ paddingTop: spacing.sm }}><StepDots n={total} i={step} /></div>
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflowY: 'auto' }}>
        <div style={{ margin: 'auto 0', display: 'flex', flexDirection: 'column', gap: spacing.lg }}>{body}</div>
      </div>
    </div>
  )
}

// --- sharing (owner side) + partner view ------------------------------------
const SCOPE_OPTS = [
  { key: 'phase', label: 'Phase only', desc: 'Current phase, cycle day and next period date. No fertile days' },
  { key: 'fertility', label: 'Fertility', desc: 'Adds the fertile window + ovulation estimate' },
  { key: 'full', label: 'Full', desc: 'Adds a summary of the last three weeks (coarse symptoms; your written notes only if you switch them on)' },
]
const PHASE_LABEL = { menstrual: 'Menstrual', follicular: 'Follicular', fertile: 'Fertile', luteal: 'Luteal' }

function Sharing ({ onClose, onOpenPartner }) {
  const [scope, setScope] = useState('phase')
  // The notes switch is a SECOND consent under Full, off by default and reset
  // whenever the scope changes, so it can never be carried over unnoticed from a
  // Full share the person then narrowed.
  const [withNotes, setWithNotes] = useState(false)
  const [notesFor, setNotesFor] = useState(null) // the existing share being switched ON
  const [notesOffFor, setNotesOffFor] = useState(null) // a joined share whose notes are being switched OFF
  const [remakeFor, setRemakeFor] = useState(null) // a share made on the other phone, being remade here
  const [shares, setShares] = useState([])
  const [partners, setPartners] = useState([])
  const [err, setErr] = useState('')
  const [qrFor, setQrFor] = useState(null)
  const [creating, setCreating] = useState(false)
  const [busyRevoke, setBusyRevoke] = useState(null)
  const [asking, setAsking] = useState(null) // the pop-up before a share ends or is removed
  const [joinOpen, setJoinOpen] = useState(false)
  const loadSeq = useRef(0)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const load = useCallback(async () => {
    const seq = ++loadSeq.current
    const [s, p] = await Promise.all([
      call('share:list').catch(() => undefined),
      call('partner:list').catch(() => undefined),
    ])
    if (!mounted.current || seq !== loadSeq.current) return
    if (s !== undefined) setShares(s)
    if (p !== undefined) setPartners(p)
  }, [])
  useSynced(load)
  // Belt-and-suspenders live refresh: group:updated already fires when a joiner's
  // member row replicates in, but a join lands over a few seconds of writer-admission
  // churn, so also poll while this screen is open. This is what flips a share row
  // from "Not joined yet" to "Shared with X" in real time.
  useEffect(() => { const t = setInterval(() => load(), 3000); return () => clearInterval(t) }, [load])
  const create = async () => {
    if (creating) return
    setCreating(true); setErr('')
    try { await call('share:create', { scope, notes: scope === 'full' && withNotes }); haptic('success'); setWithNotes(false); await load() } catch (e) { setErr(e.message) } finally { setCreating(false) }
  }
  const revoke = async (groupId) => {
    if (busyRevoke) return // guard against a double-fire revoking an already-gone share
    setBusyRevoke(groupId)
    try { await call('share:revoke', { groupId }); haptic('warn'); await load() } catch (e) { setErr(e.message) } finally { setBusyRevoke(null) }
  }
  // Turning notes off. Nobody has opened the link yet: a new share and link take its
  // place, so the notes already on the old one never arrive. Otherwise there is a choice.
  const notesOff = (s) => {
    if ((s.joiners || []).length) { setNotesOffFor(s); return }
    setAsking({
      title: 'Turn your notes off?',
      text: 'Nobody has opened this link yet. You get a new link without your notes, and the old one stops working.',
      confirmLabel: 'Make a new link',
      closeLabel: 'Keep notes on',
      onConfirm: () => { setAsking(null); remake(s.groupId, { notes: false }) },
    })
  }
  const newLink = async (groupId) => {
    setErr('')
    try { await call('share:newLink', { groupId }); haptic('success'); await load() } catch (e) { setErr(e.message) }
  }
  const setNotes = async (groupId, on) => {
    setErr('')
    try { await call('share:setNotes', { groupId, notes: on }); haptic(on ? 'success' : 'warn'); setNotesFor(null); await load() } catch (e) { setErr(e.message) }
  }
  // End a share made on the other phone and make it again here (share:remake),
  // then show the new share the way Create does.
  const remake = async (groupId, opts = {}) => {
    if (busyRevoke) return
    setErr('')
    setBusyRevoke(groupId)
    try { await call('share:remake', { groupId, ...opts }); haptic('success'); setRemakeFor(null); await load() } catch (e) { setErr(e.message) } finally { setBusyRevoke(null) }
  }
  const remove = async (groupId) => {
    if (busyRevoke) return
    setBusyRevoke(groupId)
    try { await call('share:remove', { groupId }); haptic('warn'); await load() } catch (e) { setErr(e.message) } finally { setBusyRevoke(null) }
  }
  const askRevoke = (s) => {
    const names = (s.joiners || []).map((j) => j.name).filter(Boolean)
    setAsking({
      title: names.length ? `End sharing with ${names.join(', ')}?` : 'End this share?',
      text: (s.joiners || []).length
        ? 'They will see that sharing ended. The phase, dates and days leave their screen the next time their app connects. What already reached their phone cannot be taken back. This cannot be undone.'
        : 'Nobody has opened this link. It stops working and goes from this list.',
      confirmLabel: 'End share',
      closeLabel: 'Keep sharing',
      onConfirm: () => { setAsking(null); revoke(s.groupId) },
    })
  }
  const askRemove = (s) => setAsking({
    title: 'Remove this share?',
    text: s.makerGone
      ? 'It goes from this list for good.'
      : 'It goes by itself once their phone has seen that sharing ended, or after 30 days. Remove it now and they may keep seeing the last update.',
    confirmLabel: 'Remove',
    closeLabel: 'Keep it',
    onConfirm: () => { setAsking(null); remove(s.groupId) },
  })
  const activeShares = shares.filter((s) => !s.revoked)
  const endedShares = shares.filter((s) => s.revoked)
  const copy = async (code) => { try { await navigator.clipboard.writeText(code); haptic('success') } catch { call('shell:share', { text: code }).catch(() => {}) } }

  return (
    <div style={{ maxWidth: 460, margin: '0 auto', padding: spacing.xl, paddingTop: screenPadTop, display: 'flex', flexDirection: 'column', gap: spacing.lg }}>
      <div style={{ fontSize: 20, fontWeight: 600, textAlign: 'center' }}>Sharing</div>

      <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: spacing.md }}>
        <div style={{ fontSize: 15, fontWeight: 500, textAlign: 'center' }}>Share with a partner</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
          {SCOPE_OPTS.map((o) => (
            <button key={o.key} aria-pressed={scope === o.key} onClick={() => { setScope(o.key); setWithNotes(false) }} style={{
              textAlign: 'left', borderRadius: radius.lg, padding: spacing.md, border: `1px solid ${scope === o.key ? colors.primary : colors.border}`,
              background: scope === o.key ? 'rgba(232,133,155,0.08)' : 'transparent',
            }}>
              <div style={{ color: colors.text.primary, fontWeight: 500, fontSize: 14, display: 'flex', alignItems: 'center', gap: spacing.xs }}>{scope === o.key && <Check size={14} weight='bold' color={colors.primary} />}{o.label}</div>
              <div style={{ color: colors.text.muted, fontSize: 12, marginTop: 2 }}>{o.desc}</div>
            </button>
          ))}
        </div>
        {scope === 'full' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md, borderTop: `1px solid ${colors.divider}`, paddingTop: spacing.md }}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ color: colors.text.primary, fontSize: 14 }}>Also share the notes you write on a day</div>
              <div style={{ color: colors.text.muted, fontSize: 12, marginTop: 2, lineHeight: 1.45 }}>
                {withNotes
                  ? 'The notes on your last three weeks of days go too, and any you write later. Once a note has reached them it is on their phone, so switching this off stops new ones rather than taking back old ones.'
                  : 'Off. Your notes stay on your own devices.'}
              </div>
            </div>
            <Toggle on={withNotes} label='Share my written notes' onClick={() => { haptic('light'); setWithNotes((v) => !v) }} />
          </div>
        )}
        <Btn onClick={create} disabled={creating} style={{ opacity: creating ? 0.6 : 1 }}>{creating ? 'Creating…' : 'Create a share link'}</Btn>
        <div style={{ color: colors.text.muted, fontSize: 12 }}>Anyone with the link can view what you choose to share, so send it only to people you trust. They can view but never edit. Your full log stays on your devices, and your written notes with it unless you switch them on above. Ending a share takes your cycle off their screen, but cannot take back what already reached their phone.</div>
      </div>

      {activeShares.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
          <div style={{ fontSize: 13, color: colors.text.muted, textAlign: 'center' }}>People you share with</div>
          {activeShares.some((s) => s.paused) && <div style={{ color: colors.text.secondary, fontSize: 12, textAlign: 'center', lineHeight: 1.45 }}>Sharing is paused while pregnancy mode is on. They see "Paused" and nothing else.</div>}
          {activeShares.map((s) => {
            const joiners = s.joiners || []
            const named = joiners.map((j) => j.name).filter(Boolean)
            const title = shareTitle(s)
            const on = qrFor === s.groupId
            const extras = shareCardExtras(s, (ms) => `${sharedOn(ms)}, ${sharedAt(ms)}`)
            return (
              <div key={s.groupId} style={{ ...card, padding: spacing.md, display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
                  {joiners.length
                    ? <Avatar name={named[0] || '?'} size={32} />
                    : <span style={{ width: 32, height: 32, borderRadius: radius.full, background: colors.surface.elevated, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: colors.text.muted, flexShrink: 0 }}><ShareNetwork size={16} /></span>}
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ color: colors.text.primary, fontWeight: 500, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', wordBreak: 'break-word' }}>{title}</div>
                    <div style={{ color: colors.text.muted, fontSize: 12, textTransform: 'capitalize', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.scope} · shared {sharedOn(s.createdAt)}</div>
                    {s.madeHere === false && <div style={{ color: colors.text.muted, fontSize: 12 }}>Made on your other phone</div>}
                  </div>
                  <div style={{ display: 'flex', gap: spacing.xs, flexShrink: 0 }}>
                    {s.inviteKey && <IconBtn label='Show QR' onClick={() => setQrFor(s.groupId)} active={on}><QrCode size={18} weight={on ? 'fill' : 'regular'} /></IconBtn>}
                    {s.inviteKey && <IconBtn label='Copy link' onClick={() => copy(shareUrl(s.inviteKey))}><Copy size={18} /></IconBtn>}
                    <IconBtn label='Revoke share' onClick={() => askRevoke(s)} disabled={busyRevoke === s.groupId} color={colors.error}><Trash size={18} /></IconBtn>
                  </div>
                </div>
                {extras.sendLine && <div style={{ color: colors.text.secondary, fontSize: 12, lineHeight: 1.45 }}>{extras.sendLine}</div>}
                {extras.linkLine && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
                    <span style={{ color: colors.text.muted, fontSize: 12, flex: 1, lineHeight: 1.45 }}>{extras.linkLine}</span>
                    {extras.canNewLink && <Btn kind='ghost' onClick={() => newLink(s.groupId)} style={{ padding: '6px 12px', fontSize: 13, flexShrink: 0 }}>New link</Btn>}
                  </div>
                )}
                {/* Only Full carries notes, and only this share's own switch says
                    so - one person's share is never changed by another's. */}
                {s.scope === 'full' && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md, borderTop: `1px solid ${colors.divider}`, paddingTop: spacing.sm }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ color: colors.text.primary, fontSize: 13 }}>Your written notes</div>
                      <div style={{ color: colors.text.muted, fontSize: 12, marginTop: 2 }}>{s.notes ? 'They can read the notes you write on a day' : 'Kept to your own devices'}{s.madeHere === false ? '. Change this on your other phone.' : ''}</div>
                    </div>
                    {s.madeHere !== false && (
                      <Toggle on={!!s.notes} label='Share my written notes with this person'
                        onClick={() => { haptic('light'); if (s.notes) notesOff(s); else setNotesFor(s) }} />
                    )}
                  </div>
                )}
                {extras.updatesLine && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm, borderTop: `1px solid ${colors.divider}`, paddingTop: spacing.sm }}>
                    <div style={{ color: colors.text.muted, fontSize: 12, textAlign: 'center' }}>{extras.updatesLine}</div>
                    {extras.canRemake && <Btn kind='ghost' onClick={() => setRemakeFor(s)} disabled={busyRevoke === s.groupId}>End and remake on this phone</Btn>}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {notesFor && (
        <BottomSheet onClose={() => setNotesFor(null)}>
          {(close) => (
            <>
              <div style={{ fontSize: 16, fontWeight: 600, textAlign: 'center' }}>Share your notes with them?</div>
              <div style={{ color: colors.text.secondary, fontSize: 13, textAlign: 'center', lineHeight: 1.5 }}>
                The notes on your last three weeks of days will be sent, along with any you write from now on. Once a note has reached their phone it is theirs, so switching this off later stops new notes rather than taking back the ones they have.
              </div>
              <Btn onClick={async () => { await setNotes(notesFor.groupId, true); close() }}>Share my notes</Btn>
              <Btn kind='ghost' onClick={close}>Keep them private</Btn>
            </>
          )}
        </BottomSheet>
      )}

      {notesOffFor && (
        <BottomSheet onClose={() => setNotesOffFor(null)}>
          {(close) => (
            <>
              <div style={{ fontSize: 16, fontWeight: 600, textAlign: 'center' }}>Stop sharing your notes?</div>
              <div style={{ color: colors.text.secondary, fontSize: 13, textAlign: 'center', lineHeight: 1.5 }}>
                New notes stay with you, and the old ones leave their screen. The old ones may still be on their phone. To take those off too, end this share and send them a new link.
              </div>
              <Btn onClick={async () => { await setNotes(notesOffFor.groupId, false); close() }}>Only stop new notes</Btn>
              <Btn kind='ghost' onClick={async () => { await remake(notesOffFor.groupId, { notes: false }); close() }}>End it and make a new link</Btn>
              <Btn kind='ghost' onClick={close}>Keep sharing notes</Btn>
            </>
          )}
        </BottomSheet>
      )}

      {remakeFor && (
        <BottomSheet onClose={() => setRemakeFor(null)}>
          {(close) => (
            <>
              <div style={{ fontSize: 16, fontWeight: 600, textAlign: 'center' }}>Remake this share on this phone?</div>
              <div style={{ color: colors.text.secondary, fontSize: 13, textAlign: 'center', lineHeight: 1.5 }}>
                The old share ends for them, and they will need the new link to keep seeing your cycle. The new share has the same settings and this phone sends its updates.
              </div>
              <Btn onClick={async () => { await remake(remakeFor.groupId); close() }}>End and remake</Btn>
              <Btn kind='ghost' onClick={close}>Keep the old share</Btn>
            </>
          )}
        </BottomSheet>
      )}

      {endedShares.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
          <div style={{ fontSize: 13, color: colors.text.muted, textAlign: 'center' }}>Sharing ended</div>
          {endedShares.map((s) => {
            const named = (s.joiners || []).map((j) => j.name).filter(Boolean)
            const who = named.length ? named.join(', ') : 'This share'
            return (
              <div key={s.groupId} style={{ ...card, padding: spacing.md, display: 'flex', alignItems: 'center', gap: spacing.md }}>
                <span style={{ width: 32, height: 32, borderRadius: radius.full, background: colors.surface.elevated, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: colors.text.muted, flexShrink: 0 }}><ShareNetwork size={16} /></span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ color: colors.text.secondary, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{who}</div>
                  <div style={{ color: colors.text.muted, fontSize: 12 }}>Ended{s.revokedAt ? ` ${sharedOn(s.revokedAt)}` : ''} · no longer updating</div>
                  {s.makerGone
                    ? <div style={{ color: colors.text.muted, fontSize: 12 }}>Made on the phone you removed, so it cannot end on their screen. Ask them to remove it.</div>
                    : s.madeHere === false && !s.endedForThem && <div style={{ color: colors.text.muted, fontSize: 12 }}>Ends for them when your other phone next connects</div>}
                </div>
                <IconBtn label='Remove permanently' onClick={() => askRemove(s)} disabled={busyRevoke === s.groupId} color={colors.error}><Trash size={18} /></IconBtn>
              </div>
            )
          })}
          <div style={{ color: colors.text.muted, fontSize: 12, textAlign: 'center' }}>Each one goes from this list once their phone has seen that sharing ended, or after 30 days.</div>
        </div>
      )}

      {/* Always available - an existing owner can also view a partner's cycle (paste
          / scan a share code), not only on a fresh install. */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
        <div style={{ fontSize: 13, color: colors.text.muted, textAlign: 'center' }}>Shared with you</div>
        {partners.map((p) => (
          <button key={p.groupId} onClick={() => onOpenPartner(p.groupId)} style={{ ...card, padding: spacing.md, textAlign: 'left', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: spacing.md, minWidth: 0 }}>
              <Avatar src={p.ownerAvatar} name={p.ownerName} size={32} />
              <span style={{ color: colors.text.primary, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.ownerName ? `${p.ownerName}'s cycle` : "A partner's cycle"}</span>
            </span>
            <span style={{ display: 'flex', alignItems: 'center', gap: spacing.xs, color: colors.text.muted, fontSize: 12, flexShrink: 0, textTransform: p.revoked ? 'none' : 'capitalize' }}>{p.revoked ? 'Sharing ended' : (p.scope || '...')}<CaretRight size={14} color={colors.text.muted} weight='regular' /></span>
          </button>
        ))}
        <WaitingJoins />
        <Btn kind='ghost' onClick={() => setJoinOpen(true)}>View a partner's cycle</Btn>
      </div>
      {err && <div style={{ color: colors.error, textAlign: 'center', fontSize: 14 }}>{err}</div>}
      {joinOpen && <JoinPartnerSheet onClose={() => setJoinOpen(false)} onJoined={(groupId) => { setJoinOpen(false); if (groupId) onOpenPartner(groupId) }} />}
      {asking && <SeederModal {...asking} danger onClose={() => setAsking(null)} />}
      {qrFor && (() => { const sh = shares.find((s) => s.groupId === qrFor); return sh ? <ShareQrSheet share={sh} onClose={() => setQrFor(null)} /> : null })()}
    </div>
  )
}

// Links this phone used that the owner's phone has not answered yet. It answers
// only while their app is open, so this can stay here for a while.
function WaitingJoins () {
  const [list, setList] = useState([])
  const load = useCallback(async () => setList(await call('partner:pending').catch(() => null) || []), [])
  useSynced(load)
  return list.map((j) => {
    const gone = ['used', 'cancelled', 'ended', 'wrong-group'].includes(j.why)
    return (
      <div key={j.id} style={{ ...card, padding: spacing.md, display: 'flex', alignItems: 'center', gap: spacing.md }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ color: colors.text.primary, fontWeight: 500 }}>{gone ? (j.why === 'used' ? 'Someone else already used this link' : 'This link no longer works') : j.name ? `Waiting for ${j.name}'s phone` : 'Waiting for their phone'}</div>
          <div style={{ color: colors.text.muted, fontSize: 12, marginTop: 2, lineHeight: 1.45 }}>{gone ? 'Ask them for a new one.' : 'Their cycle opens here once they have PearPetal open too.'}</div>
        </div>
        <Btn kind='ghost' onClick={async () => { await call('partner:cancelJoin', { id: j.id }).catch(() => {}); load() }} style={{ padding: '6px 12px', fontSize: 13, flexShrink: 0 }}>{gone ? 'Remove' : 'Stop waiting'}</Btn>
      </div>
    )
  })
}

// The invite QR as a bottom sheet, opened from a share row's QR button. It watches
// the (live, parent-polled) share for a NEW joiner - when the partner scans + joins,
// it flips to a "Connected" confirmation and auto-dismisses. Copy-link is offered as
// a fallback for when a scan is not possible.
function ShareQrSheet ({ share, onClose }) {
  return (
    <BottomSheet onClose={onClose}>
      {(close) => <ShareQrBody share={share} close={close} />}
    </BottomSheet>
  )
}
function ShareQrBody ({ share, close }) {
  const [connected, setConnected] = useState(false)
  const joinerName = (share.joiners || []).map((j) => j.name).filter(Boolean)[0]
  // Poll for a real peer connection to THIS shared base (share:connected). This
  // fires the moment the partner scans + reaches us - well before their identity
  // row replicates back (which lags), so the confirmation is prompt and reliable.
  useEffect(() => {
    if (connected) return undefined
    let alive = true; let timer = null
    const tick = async () => {
      if (!alive) return
      let ok = false
      try { ok = !!(await call('share:connected', { groupId: share.groupId }))?.connected } catch {}
      if (!alive) return
      if (ok) { setConnected(true); haptic('success') } else timer = setTimeout(tick, 1200)
    }
    timer = setTimeout(tick, 700)
    return () => { alive = false; if (timer) clearTimeout(timer) }
  }, [share.groupId, connected])
  // Show the "Connected" confirmation briefly, then slide the sheet away.
  useEffect(() => {
    if (!connected) return undefined
    const t = setTimeout(close, 1600)
    return () => clearTimeout(t)
  }, [connected, close])
  const link = shareUrl(share.inviteKey)
  const copy = async () => { try { await navigator.clipboard.writeText(link); haptic('success') } catch { call('shell:share', { text: link }).catch(() => {}) } }

  if (connected) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: spacing.md, padding: `${spacing.lg}px 0`, animation: 'pearpetal-fade 260ms ease' }}>
        <span style={{ width: 60, height: 60, borderRadius: '50%', background: colors.primary, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><Check size={32} color={colors.text.onPrimary} weight='bold' /></span>
        <div style={{ fontSize: 18, fontWeight: 600 }}>Connected</div>
        <div style={{ color: colors.text.secondary, fontSize: 14, textAlign: 'center' }}>{joinerName ? `You're now sharing with ${joinerName}.` : 'They can now see what you chose to share.'}</div>
      </div>
    )
  }
  return (
    <>
      <div style={{ fontSize: 16, fontWeight: 600, textAlign: 'center' }}>Scan to connect</div>
      <div style={{ color: colors.text.muted, fontSize: 13, textAlign: 'center' }}>On their phone: PearPetal → View a partner's cycle → Scan QR.</div>
      <QrImage text={link} size={220} />
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: spacing.sm, color: colors.text.secondary, fontSize: 13 }}>
        <span style={{ width: 15, height: 15, borderRadius: '50%', border: `2px solid ${colors.border}`, borderTopColor: colors.primary, animation: 'pearpetal-spin 0.8s linear infinite' }} />
        Waiting for them to scan…
      </div>
      <Btn kind='ghost' onClick={copy}>Copy link instead</Btn>
      <Btn kind='ghost' onClick={close}>Done</Btn>
    </>
  )
}

// Join a partner's share from within the app (paste code or scan QR), so an
// existing owner - not just a fresh install - can view a partner's cycle.
function JoinPartnerSheet ({ onClose, onJoined }) {
  const [code, setCode] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [scanning, setScanning] = useState(false)
  // Enable "View cycle" only once the box holds something that parses to a
  // plausible invite key (long base64/base64url blob). Real validation still
  // happens on join; this just stops taps on an empty/garbage box.
  const parsed = parseInvite(code)
  const valid = parsed.length >= 24 && /^(2\.)?[A-Za-z0-9+/=_-]+$/.test(parsed)
  const join = async (raw) => {
    setErr(''); setBusy(true)
    try {
      const r = await call('partner:join', { inviteKey: parseInvite(typeof raw === 'string' ? raw : code) })
      haptic('success'); onJoined(r.groupId)
    } catch (e) { setErr(e.message); setBusy(false) }
  }
  return (
    <BottomSheet onClose={onClose}>
      {(close) => (
        <>
          <div style={{ fontSize: 16, fontWeight: 600, textAlign: 'center' }}>View a partner's cycle</div>
          <div style={{ color: colors.text.muted, fontSize: 13, textAlign: 'center' }}>Paste the share code your partner gave you. You'll see only what they chose to share.</div>
          <textarea value={code} onChange={(e) => setCode(e.target.value)} placeholder='Paste code' rows={3}
            style={{ background: colors.surface.input, color: colors.text.primary, border: `1px solid ${colors.edge}`, borderRadius: radius.lg, padding: spacing.md, resize: 'none' }} />
          {err && <div style={{ color: colors.error, fontSize: 13, textAlign: 'center' }}>{err}</div>}
          <div style={{ display: 'flex', gap: spacing.sm }}>
            <Btn onClick={() => join()} disabled={!valid || busy} style={{ flex: 1, opacity: (!valid || busy) ? 0.5 : 1 }}>{busy ? 'Joining…' : 'View cycle'}</Btn>
            <Btn kind='ghost' onClick={() => { setErr(''); setScanning(true) }} style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: spacing.sm }}><QrCode size={18} />Scan QR</Btn>
          </div>
          <Btn kind='ghost' onClick={close}>Cancel</Btn>
          <ScannerView open={scanning} onClose={() => setScanning(false)} onDecode={(txt) => { setScanning(false); join(txt) }} />
        </>
      )}
    </BottomSheet>
  )
}

// One shared day on the partner's screen. The written note only exists here when
// the owner switched notes on for THIS share, so its absence is not something to
// explain away - most shares will never have one.
function PartnerDayRow ({ row, today }) {
  const [open, setOpen] = useState(false)
  const note = typeof row.note === 'string' ? row.note : ''
  return (
    <div style={{ ...card, padding: spacing.md, display: 'flex', flexDirection: 'column', gap: note ? spacing.sm : 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
        <span style={{ width: 12, height: 12, borderRadius: radius.full, background: row.flow ? colors.flow.medium : colors.track, flexShrink: 0 }} />
        <span style={{ color: colors.text.primary, fontWeight: 500, minWidth: 104, whiteSpace: 'nowrap' }}>{row.date === today ? 'Today' : fmtDate(row.date)}</span>
        <span style={{ color: colors.text.secondary, fontSize: 13, flex: 1 }}>{[row.flow && 'Flow', ...(row.symptomTags || []).map(tagLabel)].filter(Boolean).join(' · ') || '-'}</span>
      </div>
      {note && (
        // Their own words, so it is set apart from the tags rather than joined to
        // them. Long notes are clamped and open on a tap - a 2000-character note
        // would otherwise be the whole screen.
        <div onClick={() => setOpen((v) => !v)} style={{ borderLeft: `2px solid ${colors.primary}`, paddingLeft: spacing.md, marginLeft: 4, color: colors.text.secondary, fontSize: 13, lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word', cursor: 'pointer', ...(open ? {} : { display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }) }}>
          {note}
        </div>
      )}
    </div>
  )
}

function PartnerView ({ groupId, onClose, onLeft }) {
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  // Once we've started leaving, the base is torn down, so a racing poll /
  // group:updated must not flash a "partner share not found" error on the way out.
  const leaving = useRef(false)
  const mounted = useRef(true)
  const loadSeq = useRef(0)
  const checkTimer = useRef(null)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (checkTimer.current) clearTimeout(checkTimer.current)
    }
  }, [])
  const load = useCallback(async () => {
    if (leaving.current) return
    const seq = ++loadSeq.current
    try {
      const res = await call('partner:view', { groupId })
      if (!mounted.current || leaving.current || seq !== loadSeq.current) return
      setData(res); setErr('')
    } catch (e) {
      if (!mounted.current || leaving.current || seq !== loadSeq.current) return
      setErr(e.message)
    }
  }, [groupId])
  useEffect(() => { setData(null); setErr(''); load() }, [groupId, load])
  useEffect(() => on('group:updated', (d) => { if (d?.groupId === groupId) load() }), [groupId, load])
  // The owner's projection may still be replicating when this view first opens:
  // partner:view returns nulls until share:meta/phase apply, and the group:updated
  // that would refresh us can fire in the gap before this view mounts (it is then
  // consumed by the owner-mode listener without being buffered). Without this, the
  // view sits blank until the user leaves and re-enters. Poll until the projection
  // lands, then stop and rely on the live group:updated subscription above. Keep
  // polling a bit longer if an avatar is announced but its blob has not replicated
  // yet (partner:view is non-blocking on the avatar), so the photo pops in.
  // While nothing is connected, keep looking for their phone. A partner only finds
  // the owner by looking (it does not announce itself), and left alone that
  // happens about every ten minutes, so opening this screen first meant a long
  // wait. Look every 30s and re-read every 5s so "Connected" shows up promptly.
  // While connected, still re-read every 10s: nothing else fires when their phone
  // goes away, so "Connected" stayed up after they closed the app.
  const live = !data?.revoked // also while the first copy is still on its way
  const connected = !!data?.connected
  useEffect(() => {
    if (!live) return undefined
    const read = setInterval(load, connected ? 10000 : 5000)
    const look = connected ? null : setInterval(() => { call('sync:now').catch(() => {}) }, 30000)
    return () => { clearInterval(read); if (look) clearInterval(look) }
  }, [groupId, live, connected])
  // "Check for updates": rebuild the connections, then show the result.
  const [checking, setChecking] = useState(false)
  const checkNow = async () => {
    setChecking(true)
    try { await call('sync:now', { rebuild: true }) } catch {}
    // Give the lookup and the first replication a moment before re-reading.
    if (checkTimer.current) clearTimeout(checkTimer.current)
    checkTimer.current = setTimeout(async () => {
      checkTimer.current = null
      if (!mounted.current) return
      await load()
      if (mounted.current) setChecking(false)
    }, 8000)
  }
  const pendingAvatar = !!(data?.ownerHasAvatar && !data?.ownerAvatar)
  // Once the share is revoked, no more updates are coming - stop polling.
  const synced = !!data?.revoked || (!!(data && (data.ownerPubkey || data.phase || data.predict)) && !pendingAvatar)
  useEffect(() => {
    if (synced) return undefined
    const t = setInterval(load, 2000)
    return () => clearInterval(t)
  }, [groupId, synced])
  const leave = async () => {
    leaving.current = true; setErr('')
    try { await call('partner:leave', { groupId }) } catch {}
    onLeft()
  }
  // Rebuild a shared cycle whose copy on this phone will not open. Safe by
  // construction: a shared cycle is a read-only copy of the other person's
  // projection, so there is nothing of this person's own to lose, and the invite
  // is re-derived from what this device already stored - their partner does not
  // have to send anything.
  const [askLeave, setAskLeave] = useState(false)
  const [repairing, setRepairing] = useState(false)
  const repair = async () => {
    setRepairing(true); setErr('')
    try { await call('partner:repair', { groupId }); await load() } catch (e) { setErr(e.message) } finally { setRepairing(false) }
  }

  const phase = data?.phase
  const predict = data?.predict
  const today = data?.today || todayIso() // the date on the owner's phone
  // Build a dial projection from the partner's scoped view. cycleLen is derived
  // from the shared next-period date (partner never receives it directly). Fertile
  // window / ovulation only arrive on fertility/full scope; the dial estimates them
  // when absent. The owner's flower species is a device-local pref (never shared),
  // so the partner dial uses the default.
  const rawCycleLen = phase ? (phase.dayOfCycle || 1) + (predict?.nextPeriodStart ? isoDiff(today, predict.nextPeriodStart) : 14) : 28
  // Past the expected date with no period logged. Said as a plain date, never as
  // "late": that is for the owner to say.
  const pastExpected = !data?.revoked && !!predict?.nextPeriodStart && predict.nextPeriodStart < today
  const paused = !!data?.paused && !data.revoked
  // An ended share arrives empty, unless their app is an older one.
  const emptied = !!data?.revoked && phase?.dayOfCycle == null && !predict?.nextPeriodStart
  const known = phase && !paused && !emptied
  // Fertile days are drawn only when they were sent.
  const noFertile = !predict?.fertileStart
  const partnerPred = known ? {
    known: true,
    phase: phase.phase,
    dayOfCycle: phase.dayOfCycle,
    cycleLen: rawCycleLen > 0 ? rawCycleLen : 28,
    ovulationEst: predict?.ovulationEst,
    nextPeriodStart: predict?.nextPeriodStart,
    fertileStart: predict?.fertileStart,
    fertileEnd: predict?.fertileEnd,
  } : { known: false }
  return (
    <div style={{ maxWidth: 460, margin: '0 auto', padding: spacing.xl, paddingTop: screenPadTop, display: 'flex', flexDirection: 'column', gap: spacing.lg }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, minWidth: 0 }}>
          <Avatar src={data?.ownerAvatar} name={data?.ownerName} size={32} />
          <div style={{ fontSize: 20, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{data?.ownerName ? `${data.ownerName}'s cycle` : "Partner's cycle"}</div>
        </div>
        <Btn kind='ghost' onClick={onClose}>Back</Btn>
      </div>
      {!data && !err && <div style={{ color: colors.text.muted, textAlign: 'center', padding: spacing.lg }}>Waiting for their device to sync...</div>}
      {!data && err && (
        <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
          <div style={{ fontSize: 15, fontWeight: 600 }}>This shared cycle would not open</div>
          <div style={{ color: colors.text.secondary, fontSize: 13, lineHeight: 1.5 }}>
            Nothing of yours is affected - what is stored here is a copy of your partner's cycle, so it can simply be fetched again. Rebuild it and it will fill back in the next time you are both online.
          </div>
          <Btn onClick={repair} disabled={repairing}>{repairing ? 'Rebuilding…' : 'Rebuild it'}</Btn>
          <div style={{ color: colors.text.muted, fontSize: 12, wordBreak: 'break-word' }}>{err}</div>
        </div>
      )}
      {data?.revoked && (
        <div style={{ ...card, borderLeft: `3px solid ${colors.primary}`, display: 'flex', flexDirection: 'column', gap: spacing.xs }}>
          <div style={{ fontSize: 15, fontWeight: 600 }}>Sharing ended</div>
          <div style={{ color: colors.text.secondary, fontSize: 13, lineHeight: 1.45 }}>
            {data.ownerName ? `${data.ownerName} stopped sharing their cycle` : 'This person stopped sharing their cycle'}{data.revokedAt ? ` on ${sharedOn(data.revokedAt)}` : ''}. {emptied ? 'Their cycle is no longer shown here.' : 'What you see below is the last update you received.'}
          </div>
          <Btn kind='ghost' onClick={() => setAskLeave(true)} style={{ color: colors.error, marginTop: spacing.xs }}>Remove</Btn>
        </div>
      )}
      {data && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.lg, opacity: data.revoked ? 0.5 : 1 }}>
          {known && (
            <div style={{ ...card, display: 'flex', flexDirection: 'column', alignItems: 'stretch' }}>
              <PetalDial pred={partnerPred} today={today} flower='rose' hideFertile={noFertile || pastExpected} />
            </div>
          )}
          {paused && (
            <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: spacing.xs }}>
              <div style={{ fontSize: 18, fontWeight: 600 }}>Sharing is paused</div>
              <div style={{ color: colors.text.secondary, fontSize: 13, lineHeight: 1.45 }}>You see nothing of their cycle for now. It comes back here if they start sharing again.</div>
            </div>
          )}
          {!paused && !emptied && <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
            <div style={{ fontSize: 13, color: colors.text.muted }}>Current phase</div>
            <div style={{ fontSize: 24, fontWeight: 600, color: colors.primary }}>{phase ? (PHASE_LABEL[phase.phase] || phase.phase) : 'Not shared yet'}</div>
            {phase?.dayOfCycle != null && <div style={{ color: colors.text.secondary, fontSize: 14 }}>Day {phase.dayOfCycle} of cycle</div>}
          </div>}
          {!data.revoked && (
            <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
                <span style={{ width: 8, height: 8, borderRadius: 4, flexShrink: 0, background: connected ? colors.success : colors.text.muted }} />
                <span style={{ fontSize: 14, fontWeight: 600 }}>{connected ? 'Connected' : checking ? `Looking for ${data.ownerName || 'their'}${data.ownerName ? "'s" : ''} phone…` : 'Not connected right now'}</span>
              </div>
              {data.asOf && <div style={{ color: colors.text.secondary, fontSize: 13 }}>Last update from {data.ownerName ? `${data.ownerName}'s` : 'their'} phone: {updatedAgo(data.asOf)}</div>}
              {!connected && <div style={{ color: colors.text.muted, fontSize: 12, lineHeight: 1.45 }}>Updates arrive while both apps are open at the same time. The day count above moves on by itself.</div>}
              {!connected && <Btn kind='ghost' onClick={checkNow} disabled={checking}>{checking ? 'Checking…' : 'Check for updates'}</Btn>}
            </div>
          )}
          {known && predict && (
            <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
              {predict.nextPeriodStart && <Row label='Next period' value={`${pastExpected ? 'Expected ' : ''}${fmtDate(predict.nextPeriodStart)}`} />}
              {predict.fertileStart && <Row label='Fertile window' value={`${fmtDate(predict.fertileStart)} - ${fmtDate(predict.fertileEnd)}`} />}
              {predict.ovulationEst && <Row label='Ovulation (est.)' value={fmtDate(predict.ovulationEst)} />}
              {noFertile && !pastExpected && data.scope !== 'phase' && <div style={{ color: colors.text.muted, fontSize: 12 }}>No fertile days are shared right now.</div>}
            </div>
          )}
          {data.scope === 'full' && (data.summary || []).length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
              <div style={{ fontSize: 13, color: colors.text.muted, marginLeft: spacing.xs }}>Recent days</div>
              {data.summary.map((s) => (
                <PartnerDayRow key={s.date} row={s} today={today} />
              ))}
            </div>
          )}
          <div style={{ color: colors.text.muted, fontSize: 12, textAlign: 'center' }}>They chose to share {data.scope || 'this'}{data.notes ? ', including the notes they write' : ''}. You cannot see their full log.</div>
          {!data.revoked && <Btn kind='ghost' onClick={() => setAskLeave(true)} style={{ color: colors.error }}>Stop viewing</Btn>}
        </div>
      )}
      {askLeave && (
        <SeederModal danger
          title={data?.revoked ? 'Remove this cycle?' : 'Stop viewing this cycle?'}
          text={emptied ? 'It goes from this phone.' : data?.revoked ? 'The last update you received goes from this phone. You cannot get it back.' : 'It goes from this phone. To see it again you need their link.'}
          confirmLabel={data?.revoked ? 'Remove' : 'Stop viewing'} closeLabel='Keep it'
          onConfirm={() => { setAskLeave(false); leave() }} onClose={() => setAskLeave(false)} />
      )}
      {err && <div style={{ color: colors.error, textAlign: 'center', fontSize: 14 }}>{err}</div>}
    </div>
  )
}
function Row ({ label, value, accent }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
      <span style={{ color: accent ? colors.primary : colors.text.secondary, fontSize: 14 }}>{label}</span>
      <span style={{ color: accent ? colors.primary : colors.text.primary, fontWeight: accent ? 600 : 500 }}>{value}</span>
    </div>
  )
}

// --- day editor -------------------------------------------------------------
// The editor is the tallest block on the Cycle screen (date + flow chips +
// symptom chips + notes), so it lives in a bottom sheet and leaves only a
// one-line summary of the selected day inline. That keeps the main screen to a
// single phone screen with the dial as the hero. `DaySummaryBar` reads the row
// from the day list the screen already loads (no extra IPC); the sheet owns its
// own copy while open, because it writes.
const FLOW_LABEL = Object.fromEntries(FLOWS.map((f) => [f.key, f.label]))
function daySummaryText (row) {
  const bits = []
  if (row?.flow) bits.push(`${FLOW_LABEL[row.flow] || row.flow} flow`)
  const n = (row?.symptoms || []).length
  if (n) bits.push(`${n} symptom${n === 1 ? '' : 's'}`)
  bits.push(...(row?.mood || []).map(tagLabel))
  if (typeof row?.bbt === 'number') bits.push(tempLabel(row.bbt))
  if (row?.notes) bits.push('note')
  return bits.join(' · ')
}
// One day in words, for a screen reader.
function dayWords (iso, { pred, row, today, marks = projectCalendar(pred, iso, iso) }) {
  const bleeding = !!row && BLEEDING.has(row.flow)
  const expected = !bleeding && marks.period.has(iso)
  const day = new Date(iso + 'T00:00:00Z').toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', ...yearOf(iso), timeZone: 'UTC' })
  return [
    day, iso === today && 'today',
    bleeding ? 'period' : expected ? 'period expected' : marks.fertile.has(iso) && 'fertile',
    marks.ovulation.has(iso) && 'ovulation estimate',
    iso <= today && (daySummaryText(row).replaceAll(' · ', ', ') || 'nothing logged'),
  ].filter(Boolean).join(', ')
}
// Temperatures are stored in Celsius and shown in the unit chosen on this phone.
const TEMP_UNIT_KEY = 'pearpetal:tempUnit'
const fahrenheit = () => { try { return (localStorage.getItem(TEMP_UNIT_KEY) || (window.__pearFahrenheit ? 'F' : 'C')) === 'F' } catch { return false } }
const tempNumber = (c, f = fahrenheit()) => (typeof c === 'number' ? (f ? c * 1.8 + 32 : c).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 2, numberingSystem: 'latn' }) : '')
const tempLabel = (c) => `${tempNumber(c)} °${fahrenheit() ? 'F' : 'C'}`
const TEMP_MIN = 34, TEMP_MAX = 42
// '' gives null (nothing entered), a number out of range or no number gives undefined.
function parseTemp (text, f) {
  if (!text.trim()) return null
  const n = Number(text.trim().replace(',', '.'))
  const c = Math.round((f ? (n - 32) / 1.8 : n) * 1000) / 1000
  return c >= TEMP_MIN && c <= TEMP_MAX ? c : undefined
}
// Marks a day whose note a partner can read (share:notedDates). Next to the date
// rather than the note, since the lists show no note text.
function NoteSharedMark () {
  return <Eye size={14} color={colors.primary} weight='bold' aria-label='Your partner can read this note' style={{ flexShrink: 0 }} />
}

function DaySummaryBar ({ date, row, noteShared, onOpen }) {
  const summary = daySummaryText(row)
  const isToday = date === todayIso()
  return (
    <button onClick={() => { haptic('light'); onOpen() }} style={{ ...card, padding: spacing.md, display: 'flex', alignItems: 'center', gap: spacing.md, textAlign: 'left', width: '100%', cursor: 'pointer' }}>
      <span style={{ width: 12, height: 12, borderRadius: radius.full, background: row?.flow ? flowColor(row.flow) : colors.track, flexShrink: 0 }} />
      <span style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1, minWidth: 0 }}>
        <span style={{ color: colors.text.primary, fontWeight: 500, display: 'flex', alignItems: 'center', gap: spacing.xs }}>{isToday ? 'Today' : fmtDate(date)}{noteShared && <NoteSharedMark />}</span>
        <span style={{ color: summary ? colors.text.secondary : colors.text.muted, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {summary || 'Nothing logged'}
        </span>
      </span>
      <span style={{ display: 'flex', alignItems: 'center', gap: spacing.xs, color: colors.primary, fontSize: 13, fontWeight: 500, flexShrink: 0 }}>
        {summary ? 'Edit' : 'Log'}<CaretRight size={14} color={colors.text.muted} weight='regular' />
      </span>
    </button>
  )
}

// The full editor, in a sheet. Saves per-tap as the inline card did (no Done-to-
// commit), so dismissing never loses an edit; notes still save on blur.
function DayEditorSheet ({ date, setDate, onSaved, onClose, onEditPeriod }) {
  const [row, setRow] = useState(null)
  const [notes, setNotes] = useState('')
  const [temp, setTemp] = useState('')
  const [inF, setInF] = useState(fahrenheit)
  const [tempErr, setTempErr] = useState(false)
  const [saved, setSaved] = useState(false)
  const [confirmDel, setConfirmDel] = useState(false)
  // Whether a partner can read THIS day's note: one is already on a live share, or
  // notes are on and the day is inside the window, so a note typed now would be
  // sent. The placeholder in the notes box is a promise about where this text
  // goes, so it has to be read from the shares rather than assumed.
  const [notedInfo, setNotedInfo] = useState(null)
  const notesShared = !!notedInfo && (notedInfo.dates.includes(date) || (notedInfo.notesOn && date >= notedInfo.windowStart))
  const [removing, setRemoving] = useState(false)
  const [delErr, setDelErr] = useState('')
  // A save that failed (e.g. this device was removed): put the chip back and say why.
  const [saveErr, setSaveErr] = useState('')

  const mounted = useRef(true)
  const loadSeq = useRef(0)
  const savingCount = useRef(0)
  const notesRef = useRef(notes)
  const bbt = parseTemp(temp, inF)
  const tempEdited = useRef(false)
  const bbtRef = useRef(bbt)
  bbtRef.current = bbt
  const rowRef = useRef(row)
  const dateRef = useRef(date)
  notesRef.current = notes
  rowRef.current = row
  dateRef.current = date
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  const showTemp = (c) => { tempEdited.current = false; setTemp(tempNumber(c)) }
  const load = useCallback(async () => {
    const seq = ++loadSeq.current
    const r = await call('day:get', { date }).catch(() => null)
    if (!mounted.current || seq !== loadSeq.current) return
    setRow(r || { date, flow: null, symptoms: [] })
    setNotes(r?.notes || '')
    showTemp(r?.bbt)
  }, [date])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    let dead = false
    call('share:notedDates').then((r) => { if (!dead && r) setNotedInfo(r) }).catch(() => {})
    return () => { dead = true }
  }, [date, saved])
  // Live-refresh the open day when another of your devices edits it. Reload flow +
  // symptoms always, but only adopt the remote note when the notes field is not
  // focused, so a sync never yanks text you are mid-typing (it saves on blur, LWW).
  useEffect(() => on('group:updated', async () => {
    if (savingCount.current > 0) return
    const seq = ++loadSeq.current
    const r = await call('day:get', { date }).catch(() => null)
    if (!mounted.current || seq !== loadSeq.current || savingCount.current > 0) return
    setRow(r || { date, flow: null, symptoms: [] })
    const typingNote = typeof document !== 'undefined' && document.activeElement && document.activeElement.tagName === 'TEXTAREA'
    if (!typingNote) setNotes(r?.notes || '')
    if (!tempEdited.current) showTemp(r?.bbt)
  }), [date])

  // One after the other: leaving a field and tapping a button save at nearly the
  // same moment, and each save rewrites the whole day.
  const lastSave = useRef(Promise.resolve())
  const save = async (patch, prev, targetDate = date) => {
    savingCount.current++
    try {
      const mine = lastSave.current.then(() => call('day:set', { date: targetDate, ...patch }))
      lastSave.current = mine.catch(() => {})
      await mine
      if (mounted.current) { setSaveErr(''); flash() }
    } catch (e) {
      if (mounted.current) { if (prev) setRow(prev); setSaveErr(e.message || 'Could not save that.') }
    } finally {
      savingCount.current--
    }
  }
  const setFlow = async (k) => {
    const flow = row.flow === k ? null : k
    const prev = row
    setRow({ ...row, flow }) // Chip fires the haptic tick on tap
    await save({ flow }, prev)
  }
  const toggleTag = async (field, s) => {
    const tags = row[field] || []
    const patch = { [field]: tags.includes(s) ? tags.filter((x) => x !== s) : [...tags, s] }
    const prev = row
    setRow({ ...row, ...patch }) // Chip fires the haptic tick on tap
    await save(patch, prev)
  }
  const saveTemp = () => {
    if (!tempEdited.current || !rowRef.current) return
    if (bbtRef.current === undefined) { setTempErr(true); return }
    const was = rowRef.current.bbt ?? null
    showTemp(bbtRef.current)
    if (bbtRef.current === was) return
    rowRef.current = { ...rowRef.current, bbt: bbtRef.current }
    setRow(rowRef.current)
    save({ bbt: bbtRef.current }, null, dateRef.current)
  }
  const switchUnit = () => {
    try { localStorage.setItem(TEMP_UNIT_KEY, inF ? 'C' : 'F') } catch {}
    setInF(!inF)
    // A number typed just now stays as typed, a saved one is converted.
    if (!tempEdited.current) setTemp(tempNumber(row?.bbt, !inF))
  }
  const flushNotes = () => {
    const curNotes = notesRef.current
    const savedNotes = rowRef.current?.notes || ''
    if (rowRef.current && curNotes !== savedNotes) {
      rowRef.current = { ...rowRef.current, notes: curNotes }
      save({ notes: curNotes }, null, dateRef.current)
    }
  }
  const saveNotes = async () => {
    const curNotes = notesRef.current
    if (rowRef.current) rowRef.current = { ...rowRef.current, notes: curNotes }
    await save({ notes: curNotes }, null, dateRef.current)
  }
  const handleSheetClose = useCallback(() => { flushNotes(); saveTemp(); onClose() }, [onClose])
  const flash = () => { setSaved(true); setTimeout(() => setSaved(false), 1200); onSaved && onSaved() }
  // Switching days inside the sheet must not leave a confirm armed for the day
  // you just left, which would remove the wrong one.
  useEffect(() => { setConfirmDel(false); setDelErr('') }, [date])
  // Blanking every field leaves the row behind saying nothing, so this is the
  // only way to take a day back out of the log. It tombstones the row rather
  // than clearing fields, so a linked device removes it too.
  const anythingLogged = !!(row && (row.flow || (row.symptoms || []).length || (row.mood || []).length || row.notes || typeof row.bbt === 'number'))
  const removeDay = async (close) => {
    setRemoving(true); setDelErr('')
    try {
      await call('day:delete', { date })
      haptic('success'); onSaved && onSaved(); close()
    } catch (e) { setDelErr(e.message || 'Could not remove it.') } finally { setRemoving(false) }
  }

  return (
    <>
    <BottomSheet onClose={handleSheetClose} locked={bbt === undefined} onLocked={() => setTempErr(true)}>
      {(close) => (
        <>
          {saveErr && <div style={{ color: colors.warn, fontSize: 13, textAlign: 'center' }}>{saveErr}</div>}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, position: 'sticky', top: -spacing.lg, zIndex: 1, background: colors.surface.card, margin: `-${spacing.lg}px 0 -${spacing.sm}px`, padding: `${spacing.lg}px 0 ${spacing.sm}px` }}>
            <input type='date' aria-label='Day' value={date} max={todayIso()} onChange={(e) => { if (e.target.value) { flushNotes(); saveTemp(); setDate(e.target.value) } }}
              style={{ background: colors.surface.input, color: colors.text.primary, border: `1px solid ${colors.edge}`, borderRadius: radius.md, padding: `6px 10px` }} />
            <span style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
              <span style={{ color: colors.success, fontSize: 13, opacity: saved ? 1 : 0, transition: 'opacity 200ms' }}>Saved</span>
              <button onClick={() => { haptic('light'); close() }} style={{ background: 'none', border: 'none', color: colors.primary, fontSize: 15, fontWeight: 500, padding: spacing.xs, cursor: 'pointer' }}>Done</button>
            </span>
          </div>
          {/* Reserve the body height while the row loads so the sheet does not
              jump right after it slides up. */}
          {!row ? <div style={{ minHeight: 240 }} /> : (
            <>
              <div>
                <div style={{ fontSize: 13, color: colors.text.muted, marginBottom: spacing.sm }}>Flow</div>
                <div style={{ display: 'flex', gap: spacing.sm, flexWrap: 'wrap' }}>
                  {FLOWS.map((f) => <Chip key={f.key} active={row.flow === f.key} color={flowColor(f.key)} textColor={colors.onFlow[f.key]} onClick={() => setFlow(f.key)}>{f.label}</Chip>)}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 13, color: colors.text.muted, marginBottom: spacing.sm }}>Symptoms</div>
                <div style={{ display: 'flex', gap: spacing.sm, flexWrap: 'wrap' }}>
                  {SYMPTOMS.map((s) => <Chip key={s} active={(row.symptoms || []).includes(s)} onClick={() => toggleTag('symptoms', s)}>{tagLabel(s)}</Chip>)}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 13, color: colors.text.muted, marginBottom: spacing.sm }}>Mood</div>
                <div style={{ display: 'flex', gap: spacing.sm, flexWrap: 'wrap' }}>
                  {MOODS.map((m) => <Chip key={m} active={(row.mood || []).includes(m)} onClick={() => toggleTag('mood', m)}>{tagLabel(m)}</Chip>)}
                </div>
              </div>
              <div>
                <label htmlFor='day-temp' style={{ display: 'block', fontSize: 13, color: colors.text.muted, marginBottom: spacing.sm }}>Temperature on waking (BBT)</label>
                <div style={{ display: 'flex', gap: spacing.sm }}>
                  <input id='day-temp' type='text' inputMode='decimal' value={temp} maxLength={6} placeholder={tempNumber(36.5, inF)} onChange={(e) => { tempEdited.current = true; setTemp(e.target.value) }} onBlur={saveTemp}
                    style={{ width: 104, background: colors.surface.input, color: colors.text.primary, border: `1px solid ${colors.edge}`, borderRadius: radius.md, padding: `6px 10px` }} />
                  {/* mousedown: the field keeps the focus, so it is not checked before the unit is right. */}
                  <button onMouseDown={(e) => e.preventDefault()} onClick={() => { haptic('light'); switchUnit() }} aria-label={inF ? 'Fahrenheit, change to Celsius' : 'Celsius, change to Fahrenheit'} style={{ background: 'none', color: colors.text.primary, border: `1px solid ${colors.edge}`, borderRadius: radius.md, padding: 0, fontSize: 15, fontWeight: 500 }}>°{inF ? 'F' : 'C'}</button>
                </div>
              </div>
              <div>
                <div style={{ fontSize: 13, color: colors.text.muted, marginBottom: spacing.sm }}>Notes</div>
                <textarea aria-label='Notes' value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={saveNotes} rows={2} placeholder={notesShared ? 'Shared with your partner' : 'Private to your devices'}
                  style={{ width: '100%', background: colors.surface.input, color: colors.text.primary, border: `1px solid ${colors.edge}`, borderRadius: radius.lg, padding: spacing.md, resize: 'none' }} />
                {notesShared && (
                  <div style={{ color: colors.text.muted, fontSize: 12, marginTop: spacing.xs, lineHeight: 1.45 }}>
                    A partner you share with can read what you write here. Turn it off under Sharing.
                  </div>
                )}
              </div>
              {/* Logging flow starts a period implicitly, so this is the correction
                  path (wrong dates, a period you never logged). Hands off to the
                  period sheet only once this one has slid away - never stacked. */}
              {/* One row, so the sheet keeps its height when the first entry
                  brings up the second link. */}
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between' }}>
                {onEditPeriod && (
                  <button onClick={() => { haptic('light'); onEditPeriod(); close() }} style={{ background: 'none', border: 'none', color: colors.primary, fontSize: 13, padding: spacing.xs, cursor: 'pointer' }}>Set period dates ›</button>
                )}
                {anythingLogged && !confirmDel && (
                  <button onClick={() => { haptic('light'); setDelErr(''); setConfirmDel(true) }} style={{ background: 'none', border: 'none', color: colors.error, fontSize: 13, padding: spacing.xs, cursor: 'pointer' }}>Remove this day</button>
                )}
              </div>
              {/* Confirmed in place rather than in a second sheet: the period
                  hand-off above closes this one first because stacked sheets
                  misbehave, and a confirm has to keep the day it belongs to on
                  screen. */}
              {anythingLogged && confirmDel && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm, borderTop: `1px solid ${colors.divider}`, paddingTop: spacing.md }}>
                  <div style={{ color: colors.text.secondary, fontSize: 13, textAlign: 'center', lineHeight: 1.5 }}>
                    {date === todayIso() ? 'Remove everything logged today?' : `Remove everything logged on ${fmtDate(date)}?`} The flow, symptoms, mood, temperature and notes on this day go.{notesShared && row.notes ? ' Your partner could read this note and may keep it.' : ''} A period you logged stays in Your periods. An encrypted old copy stays inside the app on each of your phones until you use Erase everything there, or remove a linked device and then delete the older copy.
                  </div>
                  <Btn onClick={() => removeDay(close)} disabled={removing} style={{ background: colors.error, opacity: removing ? 0.6 : 1 }}>{removing ? 'Removing…' : 'Remove'}</Btn>
                  <Btn kind='ghost' onClick={() => setConfirmDel(false)}>Keep it</Btn>
                </div>
              )}
              {delErr && <div style={{ color: colors.warn, fontSize: 13, textAlign: 'center' }}>{delErr}</div>}
            </>
          )}
        </>
      )}
    </BottomSheet>
    {tempErr && <Popup title='Check the temperature' text={`Enter a number between ${tempNumber(TEMP_MIN, inF)} and ${tempNumber(TEMP_MAX, inF)} °${inF ? 'F' : 'C'}, or leave the field empty. Tap °${inF ? 'F' : 'C'} next to it to change the unit.`} error onClose={() => setTempErr(false)} />}
    </>
  )
}

// --- recent days ------------------------------------------------------------
function RecentDays ({ days, notedDates, onPick }) {
  if (!days.length) return <div style={{ color: colors.text.muted, textAlign: 'center', padding: spacing.lg }}>No entries yet. Log your first day above.</div>
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
      {days.map((d) => (
        <button key={d.date} onClick={() => onPick(d.date)} style={{ ...card, padding: spacing.md, display: 'flex', alignItems: 'center', gap: spacing.md, textAlign: 'left' }}>
          <span style={{ width: 12, height: 12, borderRadius: radius.full, background: d.flow ? flowColor(d.flow) : colors.track, flexShrink: 0 }} />
          <span style={{ color: colors.text.primary, fontWeight: 500, minWidth: 104, whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: spacing.xs }}>{d.date === todayIso() ? 'Today' : fmtDate(d.date)}{notedDates?.has(d.date) && <NoteSharedMark />}</span>
          <span style={{ color: colors.text.secondary, fontSize: 13, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {[d.flow && FLOW_LABEL[d.flow], ...(d.symptoms || []).map(tagLabel), ...(d.mood || []).map(tagLabel), typeof d.bbt === 'number' && tempLabel(d.bbt)].filter(Boolean).join(' · ') || '-'}
          </span>
        </button>
      ))}
    </div>
  )
}

// --- viewer-only home (a device that only watches partners, no own cycle) ---
function ViewerHome ({ onOpenPartner, onBecomeOwner }) {
  const [partners, setPartners] = useState([])
  const [joinOpen, setJoinOpen] = useState(false)
  const load = useCallback(async () => setPartners(await call('partner:list').catch(() => [])), [])
  useSynced(load)
  return (
    <div style={{ maxWidth: 460, margin: '0 auto', padding: spacing.xl, paddingTop: screenPadTop, display: 'flex', flexDirection: 'column', gap: spacing.lg }}>
      <Wordmark size={24} />
      <div style={{ fontSize: 13, color: colors.text.muted, textAlign: 'center' }}>Shared with you</div>
      {partners.map((p) => (
        <button key={p.groupId} onClick={() => onOpenPartner(p.groupId)} style={{ ...card, padding: spacing.md, textAlign: 'left', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: spacing.md, minWidth: 0 }}>
            <Avatar src={p.ownerAvatar} name={p.ownerName} size={32} />
            <span style={{ color: colors.text.primary, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.ownerName ? `${p.ownerName}'s cycle` : "A partner's cycle"}</span>
          </span>
          <span style={{ display: 'flex', alignItems: 'center', gap: spacing.xs, color: p.available === false ? colors.error : p.revoked ? colors.text.secondary : colors.text.muted, fontSize: 12, flexShrink: 0, textTransform: (p.available === false || p.revoked) ? 'none' : 'capitalize' }}>{p.available === false ? 'Will not open' : p.revoked ? 'Sharing ended' : (p.scope || '...')}<CaretRight size={14} color={colors.text.muted} weight='regular' /></span>
        </button>
      ))}
      <WaitingJoins />
      {/* Accept a NEW invite (paste link / scan QR) - a viewer can be shared with by
          more than one owner, so this is always available, not just at first join. */}
      <Btn onClick={() => setJoinOpen(true)}>View a partner's cycle</Btn>
      <Btn kind='ghost' onClick={onBecomeOwner}>Start tracking my own cycle</Btn>
      {joinOpen && <JoinPartnerSheet onClose={() => setJoinOpen(false)} onJoined={(groupId) => { setJoinOpen(false); load(); if (groupId) onOpenPartner(groupId) }} />}
    </div>
  )
}

// Top padding that clears the Dial/Month toggle floating over the card's top
// band. Both cards use it so the toggle sits the same distance above their
// content and the two views cannot drift apart.
const TOGGLE_INSET = 74

// --- cycle summary (owner's own prediction) ---------------------------------
const PHASE_COLOR = { menstrual: colors.period, follicular: colors.accent, fertile: colors.primary, luteal: colors.text.secondary }
// The year only when it is not this one.
const yearOf = (iso) => (iso.slice(0, 4) === todayIso().slice(0, 4) ? {} : { year: 'numeric' })
function fmtDate (iso) { try { return new Date(iso + 'T00:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...yearOf(iso), timeZone: 'UTC' }) } catch { return iso } }
// When a partner's phone last wrote what this screen shows, in words.
function updatedAgo (ms) {
  if (!ms) return ''
  const mins = Math.max(0, Math.round((Date.now() - ms) / 60000))
  if (mins < 2) return 'just now'
  if (mins < 60) return `${mins} minutes ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`
  const days = Math.round(hours / 24)
  return `${days} day${days === 1 ? '' : 's'} ago`
}
// What a share is called in a list: the joiner name(s), or whether anyone joined.
// Just the name(s): the section header ("People you share with") already supplies
// "shared with", and dropping the prefix stops long names from being truncated on
// narrow screens.
function shareTitle (s) {
  const joiners = s.joiners || []
  const named = joiners.map((j) => j.name).filter(Boolean)
  return named.length ? named.join(', ')
    : joiners.length ? (joiners.length === 1 ? 'Someone joined' : `${joiners.length} people joined`)
      : 'Not joined yet'
}

function sharedAt (ms) { try { return new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) } catch { return '' } }

function sharedOn (ms) { try { return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...yearOf(String(new Date(ms).getFullYear())) }) } catch { return '' } }

// Pregnancy (gestational) hero: replaces the cycle summary when the goal is
// Pregnant. Shows the bloom-by-gestation dial + weeks/trimester/due-date.
const TRIMESTER_LABEL = { 1: 'First trimester', 2: 'Second trimester', 3: 'Third trimester' }
function PregnancyView ({ preg, flower, onSettings }) {
  if (!preg?.active) return null
  const { weeks, days, trimester, dueDate, daysUntilDue, progress } = preg
  const dueLabel = daysUntilDue > 0 ? `in ${daysUntilDue} day${daysUntilDue === 1 ? '' : 's'}` : daysUntilDue === 0 ? 'today' : `${-daysUntilDue} day${daysUntilDue === -1 ? '' : 's'} ago`
  return (
    <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: spacing.md, alignItems: 'stretch' }}>
      <PregnancyDial progress={progress} weeks={weeks} days={days} flower={flower} />
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'center', gap: spacing.sm, marginTop: `-${spacing.sm}px` }}>
        <span style={{ fontSize: 26, fontWeight: 600, color: colors.primary }}>{weeks}w {days}d</span>
        <span style={{ color: colors.text.muted, fontSize: 14 }}>· {TRIMESTER_LABEL[trimester]}</span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm, borderTop: `1px solid ${colors.divider}`, paddingTop: spacing.md }}>
        <Row label='Due date' value={`${fmtDate(dueDate)} · ${dueLabel}`} />
        <Row label='Progress' value={`${Math.round(progress * 100)}% of ~40 weeks`} />
      </div>
      <div style={{ color: colors.text.muted, fontSize: 12, textAlign: 'center' }}>A calendar estimate. Follow your provider's dates.</div>
    </div>
  )
}

function CycleSummary ({ pred, today, dayText, flower, onSettings, onConditions, onScrub, selected, onEditPeriod, onInfo, onFlowerTap, onHistory, historyStats }) {
  if (!pred) return null
  const days = pred.daysUntilNextPeriod
  const nextLabel = days <= 0 ? 'expected today' : days === 1 ? 'in 1 day' : `in ${days} days`
  const late = pred.late || 0
  const longLate = late > pred.cycleLen // a whole extra cycle: most likely one was never logged
  return (
    <div style={{ ...card, paddingTop: TOGGLE_INSET, position: 'relative', display: 'flex', flexDirection: 'column', gap: spacing.md, alignItems: 'stretch' }}>
      <button onClick={() => { haptic('light'); onFlowerTap && onFlowerTap() }} aria-label='Change flower' style={{ position: 'absolute', top: spacing.base, left: spacing.xs, zIndex: 1, background: 'none', border: 'none', padding: 0, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><FlowerThumb flower={flower} size={26} /></button>
      <button onClick={() => { haptic('light'); onInfo && onInfo() }} aria-label='How to read the dial' style={{ position: 'absolute', top: spacing.base, right: spacing.xs, zIndex: 1, background: 'none', border: 'none', padding: 0, color: colors.text.muted, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Info size={20} /></button>
      <PetalDial pred={pred} today={today} flower={flower} onDayTap={onScrub} dayText={dayText} selected={selected} hideFertile={pred.birthControl || late > 0} />
      {!pred.known ? (
        <>
          <div style={{ fontSize: 20, fontWeight: 600, textAlign: 'center' }}>Learning your cycle</div>
          <div style={{ color: colors.text.secondary, fontSize: 14, textAlign: 'center' }}>Log a period start or two and the flower will track your phase, next period, and fertile window. Everything is computed on this device.</div>
          <Btn onClick={onEditPeriod} style={{ alignSelf: 'center', padding: `8px 20px` }}>Add period</Btn>
          <button onClick={() => { haptic('light'); onSettings && onSettings() }} style={{ alignSelf: 'center', background: 'none', border: 'none', color: colors.primary, fontSize: 13, padding: 0 }}>Set your average cycle length ›</button>
        </>
      ) : (
        <>
          {late > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: spacing.sm, marginTop: `-${spacing.sm}px`, textAlign: 'center' }}>
              <span style={{ fontSize: 22, fontWeight: 600, color: colors.text.primary }}>{longLate ? `No period logged since ${fmtDate(pred.lastPeriodStart)}` : `Period ${late} day${late === 1 ? '' : 's'} late`}</span>
              <span style={{ color: colors.text.muted, fontSize: 14 }}>Day {pred.dayOfCycle} of this cycle</span>
              <Btn onClick={onEditPeriod} style={{ padding: `8px 20px` }}>Log period</Btn>
            </div>
          ) : (
            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'center', gap: spacing.sm, marginTop: `-${spacing.sm}px` }}>
              <span style={{ fontSize: 26, fontWeight: 600, color: PHASE_COLOR[pred.phase] || colors.text.primary }}>{PHASE_LABEL[pred.phase] || pred.phase}</span>
              <span style={{ color: colors.text.muted, fontSize: 14 }}>· day {pred.dayOfCycle}</span>
            </div>
          )}
          {!late && !pred.birthControl && pred.goal === 'conceive' && <div style={{ textAlign: 'center', color: colors.primary, fontSize: 12 }}>Your fertile window is your best chance to conceive.</div>}
          {!pred.birthControl && pred.goal === 'avoid' && <div style={{ textAlign: 'center', color: colors.warn, fontSize: 12, fontWeight: 500 }}>Not contraception. Do not rely on this to avoid pregnancy.</div>}
          {/* No Add/Adjust period button here once the cycle is known: day-to-day
              use is logging flow, which starts a period implicitly. Correcting a
              period by date range is rare, so it lives in the day sheet with the
              rest of the "fix my data" actions. The learning state above still
              offers it up front - there it IS the primary action. */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm, borderTop: `1px solid ${colors.divider}`, paddingTop: spacing.md }}>
            {!longLate && <Row label='Next period' value={late ? `Expected ${fmtDate(pred.nextPeriodStart)}` : `${fmtDate(pred.nextPeriodStart)} · ${nextLabel}`} />}
            {!late && !pred.birthControl && <Row label='Fertile window' value={`${fmtDate(pred.fertileStart)} - ${fmtDate(pred.fertileEnd)}`} accent={pred.goal === 'conceive'} />}
            {!late && !pred.birthControl && <Row label={pred.ovulationSource === 'bbt' ? 'Ovulation (from BBT)' : 'Ovulation (est.)'} value={fmtDate(pred.ovulationEst)} />}
            {onHistory && (
              <button onClick={onHistory} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'none', border: 'none', padding: 0, margin: 0, cursor: 'pointer', width: '100%', textAlign: 'left' }}>
                <span style={{ color: colors.text.secondary, fontSize: 14 }}>Your cycles</span>
                <span style={{ display: 'flex', alignItems: 'center', gap: spacing.xs, color: colors.text.primary, fontWeight: 500 }}>
                  {/* Straight from cycle:history, the same figure the history
                      screen prints. Never pred.cycleLen: it is defaulted to 28
                      when there is nothing to average, and clamped to 21..60
                      before the dial uses it, so it would claim an average she
                      does not have and then contradict the screen it links to. */}
                  {historyStats?.medianLength != null ? `Usually ${historyStats.medianLength} days` : 'See them'}<CaretRight size={14} color={colors.text.muted} weight='regular' />
                </span>
              </button>
            )}
          </div>
          {late > 0
            ? <div style={{ color: colors.text.muted, fontSize: 12, textAlign: 'center' }}>Your next dates come back once you log a period.</div>
            : pred.birthControl
            ? <div style={{ color: colors.text.muted, fontSize: 12, textAlign: 'center' }}>On hormonal birth control, ovulation is usually suppressed, so fertile-window estimates are hidden.</div>
            : <div style={{ color: colors.text.muted, fontSize: 12, textAlign: 'center', lineHeight: 1.45 }}>
                {pred.uncertain
                  ? <>Your fertile window is estimated to be wider than normal due to your <LinkSpan onClick={onConditions}>tracked conditions</LinkSpan>.</>
                  : pred.confidence === 'high' ? 'Based on your recent cycles.' : pred.confidence === 'medium' ? 'Sharpens as you log more cycles.' : 'Early estimate.'}
              </div>}
        </>
      )}
    </div>
  )
}

// What the log adds up to. Everything here is derived on demand from the cycle
// starts the dial already uses (cycle:history), so the two cannot tell different
// stories about how long her cycles are - a screen claiming "usually 31 days"
// beside a dial predicting from 28 would be worse than no screen.
function CycleHistory ({ onClose, onEditPeriods }) {
  const [data, setData] = useState(null)
  const load = useCallback(async () => { try { setData(await call('cycle:history')) } catch { setData({ cycles: [], stats: {} }) } }, [])
  useSynced(load)
  if (!data) return null
  const { cycles, stats } = data
  const dayWord = (n) => `${n} day${n === 1 ? '' : 's'}`

  return (
    <div style={{ maxWidth: 460, margin: '0 auto', padding: spacing.xl, paddingTop: screenPadTop, display: 'flex', flexDirection: 'column', gap: spacing.lg }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm }}>
        <div style={{ fontSize: 20, fontWeight: 600 }}>Your cycles</div>
        <Btn kind='ghost' onClick={onClose}>Back</Btn>
      </div>

      {!cycles.length && (
        <div style={{ ...card, color: colors.text.secondary, fontSize: 14, lineHeight: 1.6 }}>
          Nothing to show yet. Once you have logged a couple of periods, this is where you will see how long your cycles run and how much they vary.
        </div>
      )}

      {stats.medianLength != null && (
        <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: spacing.md }}>
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: 32, fontWeight: 600, color: colors.primary }}>{dayWord(stats.medianLength)}</div>
            <div style={{ color: colors.text.muted, fontSize: 13 }}>Your usual cycle</div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm, borderTop: `1px solid ${colors.divider}`, paddingTop: spacing.md }}>
            {stats.shortest != null && stats.shortest !== stats.longest && <Row label='Shortest to longest' value={`${stats.shortest} - ${stats.longest} days`} />}
            {stats.medianPeriodLength != null && <Row label='Period usually lasts' value={dayWord(stats.medianPeriodLength)} />}
            <Row label='Cycles counted' value={`${stats.usable} of ${stats.cycles}`} />
          </div>
          <div style={{ color: colors.text.muted, fontSize: 12, textAlign: 'center', lineHeight: 1.5 }}>
            {stats.predictsFrom != null && stats.predictsFrom !== stats.medianLength && (
              <span style={{ display: 'block', marginBottom: spacing.sm }}>
                Predictions are worked out from {dayWord(stats.predictsFrom)} rather than {dayWord(stats.medianLength)}, because PearPetal does not predict cycles shorter than 21 days. Treat these dates as a rough guide.
              </span>
            )}
            {stats.regular
              ? (stats.variation === 0
                  ? 'Every cycle you have logged has been exactly the same length.'
                  : `Your cycles vary by ${dayWord(stats.variation)}, which is steady.`) + (stats.predictsFrom === stats.medianLength ? ' Predictions from this are as good as they get.' : '')
              // Nought is the GOOD case, and the caution below reads as nonsense
              // against it: "Your cycles vary by 0 days. The more they vary, the
              // rougher the predictions are." Seen on the TCL with two identical
              // cycles, which is not yet enough to call somebody regular but is
              // certainly not a warning sign.
              : stats.variation === 0
                ? 'Your cycles have been the same length so far. A couple more and PearPetal will know how steady they really are.'
                : stats.variation != null
                ? `Your cycles vary by ${dayWord(stats.variation)}. The more they vary, the rougher the predictions are, and that is normal for plenty of people.`
                // One usable cycle IS an average, just a thin one. Saying "an
                // average will appear here" under a number that is already
                // showing contradicts the card above it.
                : 'Based on a single cycle so far, so treat it as a rough guide. It sharpens with every period you log.'}
          </div>
        </div>
      )}

      {cycles.length > 0 && stats.medianLength == null && (
        <div style={{ ...card, color: colors.text.secondary, fontSize: 14, lineHeight: 1.6 }}>
          {stats.completed === 0
            ? 'This is your first cycle, so there is nothing to average yet. Once your next period starts, its length appears here.'
            : 'Not enough complete cycles to average yet. One more period and you will see your usual length.'}
        </div>
      )}

      {cycles.length > 0 && (
        <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: 0 }}>
          {cycles.map((c, i) => (
            <div key={c.start} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, padding: `${spacing.sm}px 0`, borderTop: i === 0 ? 'none' : `1px solid ${colors.divider}` }}>
              <span style={{ minWidth: 0 }}>
                <span style={{ display: 'block', color: colors.text.primary, fontSize: 14 }}>{fmtDate(c.start)}{c.nextStart ? ` - ${fmtDate(c.nextStart)}` : ''}</span>
                <span style={{ display: 'block', color: colors.text.muted, fontSize: 12 }}>
                  {c.periodLength != null ? `Period ${dayWord(c.periodLength)}` : 'No bleeding logged'}
                </span>
              </span>
              <span style={{ flexShrink: 0, textAlign: 'right' }}>
                {c.current
                  ? <span style={{ color: colors.primary, fontSize: 13, fontWeight: 500 }}>You are here</span>
                  : <>
                      <span style={{ display: 'block', color: colors.text.primary, fontWeight: 500 }}>{dayWord(c.length)}</span>
                      {/* Say WHY a cycle is not in the average, rather than quietly
                          dropping it - an implausible gap is nearly always a
                          mistyped date she can go and fix. */}
                      {(c.length < 15 || c.length > 60) && <span style={{ display: 'block', color: colors.warn, fontSize: 12 }}>Not counted</span>}
                    </>}
              </span>
            </div>
          ))}
        </div>
      )}

      {cycles.some((c) => c.length != null && (c.length < 15 || c.length > 60)) && (
        <Explainer title='One of these does not look like a real cycle.'>
          A gap under 15 days or over 60 is left out of your average, because it is usually a date logged by mistake. You can correct or remove it under Your periods in settings.
        </Explainer>
      )}

      <Btn kind='ghost' onClick={onEditPeriods}>Correct a period</Btn>
      <div style={{ color: colors.text.muted, fontSize: 12, textAlign: 'center', lineHeight: 1.5 }}>
        Worked out on this phone from what you have logged. None of it is stored anywhere or sent to anyone.
      </div>
    </div>
  )
}

// How much room the floating view toggle must leave on each side of the dial
// card, so it never lands on the two buttons that share that top band.
// Horizontal clearance - distinct from TOGGLE_INSET above, which is the
// VERTICAL padding the cards use to sit clear of the same toggle.
//
// Measured, not guessed. The flower and info buttons are 44px wide, 4px from the
// edge, so 52 clears them with 4px to spare.
//
// This is why a fixed 240px toggle broke on a 360dp phone: content there is
// 360 - 2*24 padding = 312px, so a centred 240 spans 36..276 and ran straight
// under the flower thumb (12..46) and the info button (272..300).
const TOGGLE_SIDE_CLEAR = 52

// Toggle between the dial ("today at a glance") and the calendar ("the month").
function ViewToggle ({ value, onChange }) {
  const opts = [['dial', 'Dial', Flower], ['calendar', 'Month', CalendarBlank]]
  return (
    // maxWidth, not width: on a narrow phone the toggle has to give way to the
    // flower and info buttons it floats between (see TOGGLE_SIDE_CLEAR), and a
    // 240 overlapped them. It still renders at 240 wherever there is room.
    <div style={{ display: 'flex', alignSelf: 'center', width: '100%', maxWidth: 240, margin: '0 auto', background: colors.surface.input, border: `1px solid ${colors.border}`, borderRadius: radius.full, padding: 3, gap: 2 }}>
      {opts.map(([k, l, Icon]) => {
        const on = value === k
        return (
          <button key={k} onClick={() => { haptic('light'); onChange(k) }} style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, border: 'none', borderRadius: radius.full, padding: '7px 0', fontSize: 13, fontWeight: 500, cursor: 'pointer', background: on ? colors.primary : 'transparent', color: on ? colors.text.onPrimary : colors.text.secondary }}>
            <Icon size={16} weight={on ? 'fill' : 'regular'} />{l}
          </button>
        )
      })}
    </div>
  )
}

// Month grid: color-coded period / fertile / ovulation / logged days. Tap a past or
// today cell to select it for the day editor. Predicted marks come from
// projectCalendar; logged bleeding days are period too (the log is authoritative
// for the past).
// The first day of the week as set on the phone, 0 is Sunday (see app/index.tsx).
const WEEK_START = ((typeof window !== 'undefined' && window.__pearFirstWeekday) || 1) - 1
const WEEKDAYS = Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(2026, 0, 4 + WEEK_START + i)).toLocaleDateString(undefined, { weekday: 'narrow', timeZone: 'UTC' }))
// Each kind of day has its own shape, not only its own colour.
const CAL_MARK = {
  period: { background: colors.period, border: `2px solid ${colors.period}`, color: colors.onPeriod },
  expected: { background: colors.periodSoft, border: `2px solid ${colors.period}`, color: colors.text.primary },
  fertile: { border: `2px dashed ${colors.primary}` },
}
const OvulationRing = () => <span style={{ width: 9, height: 9, borderRadius: '50%', border: `2px solid ${colors.accent}` }} />
const LoggedDot = () => <span style={{ width: 6, height: 6, borderRadius: '50%', background: colors.text.secondary }} />
function LegendSwatch ({ mark, children, label }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: colors.text.muted, fontSize: 12 }}>
      <span style={{ minWidth: mark ? 16 : 0, height: 16, borderRadius: radius.sm, display: 'flex', alignItems: 'center', ...CAL_MARK[mark] }}>{children}</span>{label}
    </span>
  )
}
// One month's 7x6 day grid. Split out of MonthCalendar so a transition can render
// the outgoing and incoming months at the same time (see the cross-slide below).
function MonthGrid ({ monthIso, pred, daysByIso, selected, today, onPick, swiped }) {
  const [y, m] = monthIso.split('-').map(Number)
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const startWeekday = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() - WEEK_START + 7) % 7
  const marks = projectCalendar(pred, `${monthIso.slice(0, 7)}-01`, `${monthIso.slice(0, 7)}-${pad2(daysInMonth)}`)
  const cells = []
  for (let i = 0; i < startWeekday; i++) cells.push(null)
  for (let d = 1; d <= daysInMonth; d++) cells.push(d)
  // Always render 6 week rows (42 cells) so the grid - and the whole calendar
  // container - is the same height every month (some months span 5 rows, some 6);
  // otherwise the content below shifts when you change month. It also lets the
  // outgoing month overlay the incoming one exactly during a transition.
  while (cells.length < 42) cells.push(null)
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', padding: '4px 2px' }}>
      {WEEKDAYS.map((w, i) => <div key={i} aria-hidden='true' style={{ textAlign: 'center', fontSize: 12, color: colors.text.muted, paddingBottom: 2 }}>{w}</div>)}
      {cells.map((d, i) => {
        if (d == null) return <div key={`b${i}`} style={{ minHeight: 46 }} />
        const iso = `${y}-${pad2(m)}-${pad2(d)}`
        const logged = daysByIso[iso]
        const bleeding = logged && BLEEDING.has(logged.flow)
        const mark = bleeding ? 'period' : marks.period.has(iso) ? 'expected' : marks.fertile.has(iso) ? 'fertile' : null
        const isOvul = marks.ovulation.has(iso)
        const isToday = iso === today
        const isSel = iso === selected
        const isFuture = iso > today
        return (
          <button key={iso} aria-label={dayWords(iso, { pred, row: logged, today, marks })} aria-pressed={isSel} onClick={() => { if (swiped.current || isFuture) return; haptic('light'); onPick(iso) }} disabled={isFuture} style={{ background: 'none', border: 'none', padding: 2, minWidth: 0, minHeight: 46, display: 'flex', cursor: isFuture ? 'default' : 'pointer' }}>
            <span style={{
              flex: 1, alignSelf: 'stretch', borderRadius: radius.lg, border: '2px solid transparent',
              display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 1,
              color: isFuture ? colors.text.muted : colors.text.primary, ...CAL_MARK[mark],
              boxShadow: isSel ? `0 0 0 2px ${colors.surface.card}, 0 0 0 4px ${colors.text.primary}` : 'none',
            }}>
              <span style={{ fontSize: 14, lineHeight: '18px', fontWeight: isToday ? 700 : 500, ...(isToday && { background: colors.text.primary, color: colors.surface.card, borderRadius: radius.full, padding: '0 6px' }) }}>{d}</span>
              <span style={{ height: 9, display: 'flex', alignItems: 'center', gap: 3 }}>
                {isOvul && <OvulationRing />}
                {logged && !bleeding && !isOvul && <LoggedDot />}
              </span>
            </span>
          </button>
        )
      })}
    </div>
  )
}

// How long a month change takes, and its curve. Decelerating (fast out, settling
// in) rather than `ease`, which starts slowly and reads as a snap at this length.
const MONTH_SLIDE_MS = 340
const MONTH_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'
function MonthCalendar ({ monthIso, pred, daysByIso, selected, today, onPick, onPrev, onNext, onToday, dir }) {
  const [y, m] = monthIso.split('-').map(Number)
  const monthLabel = new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })
  // The Today button hides only when there is nothing for it to do. onToday sets
  // BOTH the month and the selected day, so being on the current month is not
  // enough - a day other than today is still selected, and the button still has
  // work (it is what deselects it).
  const atToday = monthIso.slice(0, 7) === today.slice(0, 7) && selected === today
  const navBtn = { background: 'none', border: 'none', color: colors.text.secondary, cursor: 'pointer', padding: spacing.xs, display: 'flex', alignItems: 'center', justifyContent: 'center' }
  // Keep the month we just left mounted for the length of the transition so it can
  // slide out while the new one slides in. Without this only the incoming month
  // moves and the outgoing one just vanishes, which reads as a snap, not a slide.
  // useLayoutEffect, NOT useEffect: the new month renders offscreen at the start of
  // its slide, so until the outgoing copy mounts there is nothing in place. After
  // paint (useEffect) that gap paints as a one-frame blank flash; before paint it
  // never shows.
  const [outgoing, setOutgoing] = useState(null)
  const shownIso = useRef(monthIso)
  useLayoutEffect(() => {
    if (shownIso.current === monthIso) return undefined
    const from = shownIso.current
    shownIso.current = monthIso
    setOutgoing({ monthIso: from, dir })
    const t = setTimeout(() => setOutgoing(null), MONTH_SLIDE_MS)
    return () => clearTimeout(t)
  }, [monthIso, dir])
  // Swipe left/right to change month. A tap on a day has near-zero travel, so it
  // never trips the swipe; a real swipe sets `swiped` so the day's click is ignored.
  const touch = useRef(null); const swiped = useRef(false)
  const onTouchStart = (e) => { const t = e.touches[0]; touch.current = { x: t.clientX, y: t.clientY }; swiped.current = false }
  const onTouchEnd = (e) => {
    if (!touch.current) return
    const t = e.changedTouches[0]; const dx = t.clientX - touch.current.x; const dy = t.clientY - touch.current.y
    touch.current = null
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      swiped.current = true; if (dx < 0) onNext(); else onPrev()
      setTimeout(() => { swiped.current = false }, 400)
    }
  }
  const grid = { pred, daysByIso, selected, today, onPick, swiped }
  return (
    <div style={{ ...card, paddingTop: TOGGLE_INSET, display: 'flex', flexDirection: 'column', gap: spacing.md }} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <button onClick={() => { haptic('light'); onPrev() }} aria-label='Previous month' style={navBtn}><CaretLeft size={20} /></button>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: spacing.sm }}>
          <div aria-live='polite' style={{ fontSize: 16, fontWeight: 600 }}>{monthLabel}</div>
          {/* Always in layout (reserves height) so the header does not jump; fades in
              only when off the current month. */}
          <button onClick={() => { haptic('light'); onToday() }} aria-hidden={atToday} tabIndex={atToday ? -1 : 0} style={{ background: 'none', border: 'none', padding: 0, margin: '-10px 0', cursor: 'pointer', opacity: atToday ? 0 : 1, pointerEvents: atToday ? 'none' : 'auto', transition: 'opacity 200ms' }}>
            <span style={{ background: colors.surface.input, border: `1px solid ${colors.border}`, borderRadius: radius.full, padding: '3px 12px', fontSize: 12, fontWeight: 500, color: colors.primary }}>Today</span>
          </button>
        </div>
        <button onClick={() => { haptic('light'); onNext() }} aria-label='Next month' style={navBtn}><CaretRight size={20} /></button>
      </div>
      {/* The outgoing month is taken out of flow so the container keeps the incoming
          month's height throughout (both are always 6 rows tall) - no reflow
          mid-slide. overflow hidden clips both to the card, so they slide fully out
          and in like one strip rather than fading through each other in place. */}
      <div style={{ position: 'relative', overflow: 'hidden', margin: `0 -${spacing.lg}px` }}>
        {outgoing && (
          <div key={`out-${outgoing.monthIso}`} aria-hidden='true' style={{ position: 'absolute', top: 0, left: 0, right: 0, pointerEvents: 'none', animation: `${outgoing.dir >= 0 ? 'pearpetal-month-out-l' : 'pearpetal-month-out-r'} ${MONTH_SLIDE_MS}ms ${MONTH_EASE} forwards` }}>
            <MonthGrid monthIso={outgoing.monthIso} {...grid} />
          </div>
        )}
        <div key={monthIso} style={{ animation: `${dir >= 0 ? 'pearpetal-month-in-r' : 'pearpetal-month-in-l'} ${MONTH_SLIDE_MS}ms ${MONTH_EASE}` }}>
          <MonthGrid monthIso={monthIso} {...grid} />
        </div>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: `${spacing.xs}px ${spacing.md}px`, justifyContent: 'center', borderTop: `1px solid ${colors.divider}`, paddingTop: spacing.sm }}>
        <LegendSwatch mark='period' label='Period' />
        <LegendSwatch mark='expected' label='Expected' />
        <LegendSwatch mark='fertile' label='Fertile' />
        <LegendSwatch label='Ovulation'><OvulationRing /></LegendSwatch>
        <LegendSwatch label='Logged'><LoggedDot /></LegendSwatch>
      </div>
    </div>
  )
}

// Profile card (top of Cycle settings): name + avatar. The name and avatar are
// shown to partners you share with (owner-written into share:meta); otherwise
// they stay on your devices. See proposals/2026-07-08-user-profile.md.
function ProfileCard () {
  const [profile, setProfile] = useState(null)
  const [name, setName] = useState('')
  const [msg, setMsg] = useState('')
  const fileRef = useRef(null)
  const editingName = useRef(false)
  // Live-refresh on sync (a profile changed on another device), but never yank the
  // name field out from under active typing.
  const load = useCallback(async () => {
    try { const p = await call('profile:get'); setProfile(p || {}); if (!editingName.current) setName(p?.displayName || '') } catch { setProfile((prev) => prev || {}) }
  }, [])
  useSynced(load)
  if (!profile) return null
  const saveName = async () => {
    const dn = name.trim(); if (dn === (profile.displayName || '')) return
    try { const p = await call('profile:set', { displayName: dn }); setProfile(p); haptic('light') } catch (e) { setMsg(e.message) }
  }
  const onFile = async (e) => {
    const f = e.target.files && e.target.files[0]; e.target.value = ''
    if (!f) return
    setMsg('')
    try {
      const dataUrl = await fileToAvatarDataUrl(f)
      const p = await call('profile:set', { displayName: name.trim(), avatar: dataUrl }); setProfile(p); haptic('success')
    } catch (err) { setMsg(err?.message || 'Could not set that photo') }
  }
  const clearPhoto = async () => { try { const p = await call('profile:set', { displayName: name.trim(), avatar: null }); setProfile(p); haptic('light') } catch (e) { setMsg(e.message) } }
  return (
    <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: spacing.base }}>
        {/* Avatar column: the picker, with Remove bounded directly beneath it. */}
        <div style={{ width: 56, flexShrink: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: spacing.xs }}>
          <button onClick={() => fileRef.current?.click()} aria-label='Change your photo' style={{ padding: 0, border: 'none', background: 'none', borderRadius: '50%', position: 'relative' }}>
            <Avatar src={profile.avatar} name={name} size={56} />
            <span style={{ position: 'absolute', right: -2, bottom: -2, width: 20, height: 20, borderRadius: '50%', background: colors.primary, color: colors.text.onPrimary, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Camera size={12} weight='fill' />
            </span>
          </button>
          {profile.avatar && <button onClick={clearPhoto} style={{ marginTop: spacing.sm, background: colors.surface.input, border: `1px solid ${colors.border}`, color: colors.text.secondary, fontSize: 12, padding: '4px 12px', borderRadius: radius.full, lineHeight: 1.2, cursor: 'pointer' }}>Remove</button>}
        </div>
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: spacing.xs }}>
          <input value={name} onChange={(e) => setName(e.target.value)} onFocus={() => { editingName.current = true }} onBlur={() => { editingName.current = false; saveName() }} placeholder='Your name' maxLength={64}
            style={{ background: colors.surface.input, color: colors.text.primary, border: `1px solid ${colors.edge}`, borderRadius: radius.md, padding: `8px 10px`, fontSize: 16 }} />
          <span style={{ color: colors.text.muted, fontSize: 12 }}>Shown to partners you share with. Otherwise stays on your devices.</span>
        </div>
      </div>
      {msg && <div style={{ color: colors.error, fontSize: 12 }}>{msg}</div>}
      <input ref={fileRef} type='file' accept='image/*' onChange={onFile} style={{ display: 'none' }} />
    </div>
  )
}

// Pregnancy mode pauses every share, so switching it on or off with someone to share
// with asks first. ask: { patch, on, shares }.
function GoalSharingSheet ({ ask, onSave, onClose }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const go = async (close, end) => {
    setBusy(true); setErr('')
    try {
      if (end) for (const sh of ask.shares) await call('share:revoke', { groupId: sh.groupId })
      await onSave(ask.patch)
      close(true)
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }
  const full = ask.shares.some((sh) => sh.scope === 'full')
  return (
    <BottomSheet locked={busy} onClose={onClose}>
      {(close) => (
        <>
          <div style={{ fontSize: 16, fontWeight: 600, textAlign: 'center' }}>{ask.on ? 'What about sharing?' : 'Start sharing again?'}</div>
          <div style={{ color: colors.text.secondary, fontSize: 13, textAlign: 'center', lineHeight: 1.5 }}>
            {ask.on
              ? 'You share your cycle with someone. In pregnancy mode there is no phase to send. With a pause they see "Paused", not why. Ending takes your cycle off their screen for good.'
              : `Sharing is paused. Start again and they see your phase and dates${full ? ', and the days you logged in the last three weeks' : ''}.`}
          </div>
          {err && <div style={{ color: colors.error, fontSize: 13, textAlign: 'center' }}>{err}</div>}
          <Btn onClick={() => go(close, false)} disabled={busy}>{ask.on ? 'Pause sharing' : 'Start sharing again'}</Btn>
          <Btn kind='ghost' onClick={() => go(close, true)} disabled={busy} style={{ color: colors.error }}>End sharing</Btn>
          <Btn kind='ghost' onClick={() => close()} disabled={busy}>{ask.on ? 'Cancel' : 'Stay in pregnancy mode'}</Btn>
        </>
      )}
    </BottomSheet>
  )
}

// Pregnancy date setup, revealed under the goal chips when goal is Pregnant.
// The user enters the first day of their last period (LMP); the due date is the
// standard 40 weeks (280 days) later. All device-local; never shared.
function PregnancySetup ({ prefs, save }) {
  const lmp = prefs.pregnancy?.lmp || ''
  const due = lmp ? addDaysIso(lmp, 280) : (prefs.pregnancy?.dueDate || '')
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm }}>
        <span style={{ color: colors.text.secondary, fontSize: 14 }}>First day of your last period</span>
        <input type='date' value={lmp} max={todayIso()} onChange={(e) => save({ pregnancy: { lmp: e.target.value } })}
          style={{ background: colors.surface.input, color: colors.text.primary, border: `1px solid ${colors.edge}`, borderRadius: radius.md, padding: `6px 10px` }} />
      </div>
      {due
        ? <div style={{ color: colors.text.secondary, fontSize: 13 }}>Estimated due date: <span style={{ color: colors.text.primary, fontWeight: 500 }}>{fmtDate(due)}</span> (about 40 weeks). The dial now tracks your pregnancy.</div>
        : <div style={{ color: colors.text.muted, fontSize: 12 }}>Enter the first day of your last period to see how far along you are and your estimated due date.</div>}
      <div style={{ color: colors.text.muted, fontSize: 12 }}>A calendar estimate. Your provider's dating is what counts.</div>
      <button onClick={() => save({ goal: 'track', pregnancy: null })} style={{ alignSelf: 'center', marginTop: spacing.xs, background: colors.surface.input, border: `1px solid ${colors.border}`, color: colors.text.secondary, fontSize: 13, fontWeight: 500, padding: `8px 16px`, borderRadius: radius.lg, cursor: 'pointer' }}>No longer pregnant</button>
    </div>
  )
}

// Horizontal flower picker with edge fades that appear only when there is content
// scrolled off that side, so a fade never covers the first or last flower.
function FlowerPicker ({ value, onPick }) {
  const scrollRef = useRef(null)
  const [edges, setEdges] = useState({ left: false, right: false })
  const update = () => {
    const el = scrollRef.current; if (!el) return
    setEdges({ left: el.scrollLeft > 2, right: el.scrollLeft < el.scrollWidth - el.clientWidth - 2 })
  }
  useEffect(() => { update() }, [])
  const fade = { position: 'absolute', top: 0, bottom: spacing.xs, width: 32, pointerEvents: 'none', transition: 'opacity 150ms' }
  return (
    <div style={{ position: 'relative' }}>
      <div ref={scrollRef} onScroll={update} style={{ display: 'flex', gap: spacing.sm, overflowX: 'auto', paddingBottom: spacing.xs }}>
        {FLOWER_KEYS.map((key) => {
          const active = (value || 'rose') === key
          return (
            <button key={key} onClick={() => onPick(key)} aria-pressed={active} style={{
              flex: '0 0 auto', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4,
              background: active ? 'rgba(232,133,155,0.10)' : 'transparent',
              border: `1px solid ${active ? colors.primary : colors.border}`, borderRadius: radius.lg, padding: `${spacing.sm}px ${spacing.md}px`,
            }}>
              <FlowerThumb flower={key} size={52} />
              <span style={{ fontSize: 12, color: active ? colors.text.primary : colors.text.muted, fontWeight: active ? 600 : 400, whiteSpace: 'nowrap', width: FLOWER_NAME_CH, textAlign: 'center' }}>{flowerLabel(key)}</span>
            </button>
          )
        })}
      </div>
      <div style={{ ...fade, left: 0, opacity: edges.left ? 1 : 0, background: `linear-gradient(to left, transparent, ${colors.surface.card})` }} />
      <div style={{ ...fade, right: 0, opacity: edges.right ? 1 : 0, background: `linear-gradient(to right, transparent, ${colors.surface.card})` }} />
    </div>
  )
}

// Collapsible settings card for the occasional / advanced sections. A left-aligned
// phosphor icon + title with a caret on the right, matching PearCircle's Settings
// list; independent open/close (not one-at-a-time, unlike About) since you may
// adjust several. `icon` is optional so non-settings uses (e.g. Recent days) can
// omit the glyph.
// `right` is an optional control pinned to the header, outside the expand button
// - a switch that must be flippable WITHOUT opening the section (Reminders,
// Connect anywhere). It cannot go inside the button: a button nested in a button
// is invalid, and the click would toggle both.
function CollapsibleCard ({ title, open, onToggle, children, id, icon: Icon, right }) {
  const ref = useRef(null)
  // When a section opens, once the expand has finished, scroll it into view so its
  // content clears the fixed bottom nav (block:'nearest' + the root's scroll-padding
  // does the minimum needed; a no-op if it is already fully visible).
  useEffect(() => {
    if (!open || !ref.current) return undefined
    const t = setTimeout(() => { ref.current && ref.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) }, 380)
    return () => clearTimeout(t)
  }, [open])
  return (
    <div id={id} ref={ref} style={{ ...card, padding: 0, overflow: 'hidden', scrollMarginTop: screenPadTop }}>
      <div style={{ display: 'flex', alignItems: 'center', paddingRight: right ? spacing.base : 0 }}>
        <button onClick={() => { haptic('light'); onToggle() }} aria-expanded={open} style={{ flex: 1, minWidth: 0, background: 'none', border: 'none', padding: `${spacing.md}px ${spacing.base}px`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, cursor: 'pointer', color: colors.text.secondary }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, fontSize: 13, fontWeight: 400, textAlign: 'left' }}>
            {Icon ? <Icon size={17} weight='regular' color={colors.text.muted} style={{ flexShrink: 0 }} /> : null}
            {title}
          </span>
          <CaretRight size={15} color={colors.text.muted} weight='regular' style={{ flexShrink: 0, transition: 'transform 0.3s', transform: open ? 'rotate(90deg)' : 'rotate(0deg)' }} />
        </button>
        {right}
      </div>
      <div style={{ maxHeight: open ? 2500 : 0, overflow: 'hidden', transition: 'max-height 0.35s cubic-bezier(0.4,0,0.2,1)' }}>
        <div style={{ padding: `0 ${spacing.lg}px ${spacing.lg}px`, display: 'flex', flexDirection: 'column', gap: spacing.md }}>{children}</div>
      </div>
    </div>
  )
}

// One reminder-category row (label + description + toggle).
function NotifRow ({ label, desc, on, onClick }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md }}>
      <div style={{ flex: 1 }}>
        <div style={{ color: colors.text.secondary, fontSize: 14 }}>{label}</div>
        <div style={{ color: colors.text.muted, fontSize: 12 }}>{desc}</div>
      </div>
      <Toggle on={on} label={label} onClick={onClick} />
    </div>
  )
}

// Opt-in to-self cycle reminders (period due + fertile window / ovulation). The
// prefs + scheduling live in the shell/worklet (proposals/2026-07-09-notifications.md);
// this card drives shell:notifications:get/set. Enabling prompts the OS once; the
// OS then delivers the reminders even when the app is closed. Inert in a browser
// preview. Default OFF (opt-in). Discreet mode hides cycle wording on the lock
// screen; period/fertility are goal-aware + confidence-gated downstream.
function NotificationsCard () {
  const [n, setN] = useState(null)
  const [open, setOpen] = useState(false)
  const setSeq = useRef(0)
  useEffect(() => {
    const load = () => call('shell:notifications:get').then(setN).catch(() => setN((n) => n || { enabled: false }))
    load()
    return on('notifications:changed', load) // turning on the app lock turns on Discreet
  }, [])
  if (!n) return null
  const set = async (patch) => {
    const seq = ++setSeq.current
    setN((p) => ({ ...p, ...patch })) // optimistic
    const next = await call('shell:notifications:set', patch).catch(() => null)
    if (next && seq === setSeq.current) setN(next)
    haptic('light')
  }
  const denied = n.enabled && n.osGranted === false
  const input = { background: colors.surface.input, color: colors.text.primary, border: `1px solid ${colors.edge}`, borderRadius: radius.md, padding: '6px 10px', fontSize: 16 }
  return (
    <CollapsibleCard
      title='Reminders' icon={Bell} open={open} onToggle={() => setOpen((o) => !o)}
      right={<Toggle on={!!n.enabled} label='Reminders' onClick={() => set({ enabled: !n.enabled })} />}
    >
      <div style={{ color: colors.text.muted, fontSize: 12 }}>Gentle nudges on your own phone. Private to this device, never sent to anyone.</div>
      {denied && <Explainer title='Notifications are off in system settings.'>Turn notifications on for PearPetal in your phone settings to start receiving reminders.</Explainer>}
      {n.enabled && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.md, borderTop: `1px solid ${colors.divider}`, paddingTop: spacing.md }}>
          <NotifRow label='Period approaching' desc='The day before and the day your period is predicted.' on={n.period !== false} onClick={() => set({ period: !(n.period !== false) })} />
          <NotifRow label='Fertile window' desc='When your fertile window opens and on your predicted ovulation day.' on={n.fertility !== false} onClick={() => set({ fertility: !(n.fertility !== false) })} />
          <NotifRow label='Daily flower note' desc='A short line from the garden each day, written for where you are in your cycle.' on={!!n.dailyNote} onClick={() => set({ dailyNote: !n.dailyNote })} />
          {n.dailyNote && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md }}>
              <span style={{ color: colors.text.secondary, fontSize: 14 }}>Note style</span>
              <div style={{ display: 'flex', gap: spacing.sm }}>
                <Chip active={(n.noteTone || 'playful') === 'playful'} onClick={() => set({ noteTone: 'playful' })}>Playful</Chip>
                <Chip active={n.noteTone === 'gentle'} onClick={() => set({ noteTone: 'gentle' })}>Gentle</Chip>
              </div>
            </div>
          )}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md }}>
            <span style={{ color: colors.text.secondary, fontSize: 14 }}>Time of day</span>
            <input type='time' value={n.time || '09:00'} onChange={(e) => set({ time: e.target.value })} style={input} />
          </div>
          <NotifRow label='Discreet' desc='Hide cycle details on the lock screen - reminders just read "PearPetal".' on={!!n.discreet} onClick={() => set({ discreet: !n.discreet })} />
          <div style={{ color: colors.text.muted, fontSize: 12 }}>Period and fertile-window reminders only appear once PearPetal is confident in your prediction. Everything here pauses while you are pregnant, and the fertile ones pause on birth control.</div>
        </div>
      )}
    </CollapsibleCard>
  )
}

// The off-LAN relay toggle (proposals/2026-07-23-blind-relay.md). Some mobile
// networks will not let two phones connect straight to each other; when that
// happens the relay forwards the already-encrypted stream so the connection
// still lands. Default ON, and the copy is deliberately honest about what the
// relay can see (that two devices are talking, and how much) versus what it
// cannot (anything you logged). Hidden entirely in a build with no relay key.
function ConnectionCard () {
  const [net, setNet] = useState(null)
  const [open, setOpen] = useState(false)
  useEffect(() => { call('network:get').then(setNet).catch(() => setNet(null)) }, [])
  if (!net || !net.relayConfigured) return null
  const toggle = async () => {
    const next = !net.useRelay
    setNet((p) => ({ ...p, useRelay: next })) // optimistic
    haptic('light')
    const saved = await call('network:set', { useRelay: next }).catch(() => null)
    if (saved) setNet(saved)
  }
  return (
    <CollapsibleCard
      title='Connect anywhere' icon={WifiHigh} open={open} onToggle={() => setOpen((o) => !o)}
      right={<Toggle on={!!net.useRelay} label='Connect anywhere' onClick={toggle} />}
    >
      <div style={{ color: colors.text.muted, fontSize: 12 }}>Helps your devices reach each other on networks that block a direct connection.</div>
      {net.useRelay
        ? <Explainer>Some mobile networks will not let two phones talk to each other directly. When that happens, PearPetal passes the connection through a PeerLoom helper server so your phone and your partner's can still find each other. It only steps in <strong style={{ color: colors.text.secondary, fontWeight: 500 }}>after</strong> a direct connection has already failed. Your cycle data stays scrambled the whole way and the helper cannot read any of it. It can see that two devices are talking, and how much data passes between them.</Explainer>
        : <Explainer>Your devices will only ever connect straight to each other. On a network that blocks that, pairing and syncing may never finish.</Explainer>}
      <ConnectionDetails />
    </CollapsibleCard>
  )
}

// The opt-in seeder (proposals/2026-10-14-opt-in-seeder.md). Collapsed and unused
// until the person opens it and pairs one. Same section and modals as the other
// PeerLoom apps; one plain warning before pairing about what the seeder's owner
// can see.
// The pairing warning's switch: whether the seeder's dashboard shows PearPetal's
// name (and icon). On by default; off sends no app label, so the device is listed
// under "Other devices". Kept in a ref so the choice reaches pair().
function ShowNameSwitch ({ valueRef }) {
  const [on, setOn] = useState(valueRef.current)
  const flip = () => { valueRef.current = !on; setOn(!on) }
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md, textAlign: 'left', borderTop: `1px solid ${colors.divider}`, paddingTop: spacing.sm }}>
      <div style={{ flex: 1, color: colors.text.secondary, fontSize: 13 }}>Show PearPetal's name on the seeder's dashboard. Turn it off if someone else runs the seeder.</div>
      <Toggle on={on} label="Show PearPetal's name on the seeder" onClick={flip} />
    </div>
  )
}

const SEEDER_WARNING = 'A seeder can never read your cycle log or what you share. Whoever runs it can see when your log grows, which shows roughly when you log, and the internet addresses of your devices when they connect. Pair only with a seeder you run or trust.'

// A centred modal: a question with two buttons, a spinner while something runs,
// or a result with one button. Portaled to <body> so a card's overflow cannot clip it.
// Asked on the new phone before it links to somebody's log.
function AskLink ({ onLink, onClose }) {
  return (
    <SeederModal title='Link this phone to another device?'
      text='This phone will share one log with the device that made this link. Only continue if that device is yours.'
      confirmLabel='Link' onConfirm={() => { onClose(); onLink() }} onClose={onClose} />
  )
}

function SeederModal ({ title, text, extra = null, busy = false, confirmLabel, danger = false, onConfirm, onClose, closeLabel = 'Cancel' }) {
  useBackHandler(true, () => { if (!busy && onClose) onClose() })
  return createPortal(
    <div data-testid='seeder-modal' style={{ position: 'fixed', inset: 0, zIndex: 80, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: spacing.lg }}>
      <div style={{ ...card, maxWidth: 400, width: '100%', textAlign: 'center', display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
        {busy && <span style={{ width: 28, height: 28, margin: '0 auto', borderRadius: '50%', border: `3px solid ${colors.border}`, borderTopColor: colors.primary, animation: 'pearpetal-spin 0.8s linear infinite' }} />}
        <div style={{ color: colors.text.primary, fontSize: 17, fontWeight: 500 }}>{title}</div>
        {text && <div style={{ color: colors.text.secondary, fontSize: 14, lineHeight: 1.45 }}>{text}</div>}
        {!busy && extra}
        {!busy && (onConfirm || onClose) && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm, marginTop: spacing.sm }}>
            {onConfirm && <Btn onClick={onConfirm} style={danger ? { background: colors.error } : undefined}>{confirmLabel}</Btn>}
            {onClose && <Btn kind='ghost' onClick={onClose}>{closeLabel}</Btn>}
          </div>
        )}
      </div>
    </div>,
    document.body
  )
}

// Linking another phone. The old phone asks before it hands anything over, and both
// phones show the same number. At the top of the app: the question can come on any
// screen, and the page may have been loaded again since (link:status).
const LINK_FAILED = {
  update: 'Update PearPetal on your other device, then try again with a new code. Nothing was shared.',
  tries: 'That code was tried too many times, so it no longer works. Try again with a new code.',
  lost: 'The connection was lost. Try again with a new code.',
}
function LinkConfirm () {
  const [ask, setAsk] = useState(null) // old phone: { id, name, number }
  const [number, setNumber] = useState(null) // new phone
  const [info, setInfo] = useState(null)
  useEffect(() => {
    call('link:status').then((s) => { if (s?.confirm) setAsk(s.confirm); if (s?.number) setNumber(s.number) }).catch(() => {})
    const offs = [
      on('pairingConfirm', (q) => { haptic('light'); setInfo(null); setAsk(q) }),
      on('pairingConfirmGone', (d) => setAsk((a) => (a && a.id === d.id ? null : a))),
      on('pairingNumber', (d) => setNumber(d.number)),
      on('paired', (d) => { if (d?.role === 'primary') haptic('success') }),
      on('pairingFailed', (d) => { if (LINK_FAILED[d?.code]) setInfo({ title: 'Could not link', text: LINK_FAILED[d.code] }) }),
    ]
    return () => offs.forEach((off) => off())
  }, [])
  const answer = async (yes) => {
    const { id } = ask
    setAsk(null)
    const r = await call('link:answer', { id, yes }).catch(() => null)
    if (!yes) setInfo({ title: 'Code closed', text: 'Nothing was shared. Someone else may have seen the code, so it no longer works. You can show a new one under Your devices in Settings.' })
    else if (!r?.ok) setInfo({ title: 'Could not link', text: 'The other device is no longer waiting. Try again.' })
  }
  const digits = (n) => <div data-testid='link-number' style={{ color: colors.text.primary, fontSize: 34, fontWeight: 600, letterSpacing: 2, fontVariantNumeric: 'tabular-nums' }}>{n.slice(0, 3)} {n.slice(3)}</div>
  if (ask) return <SeederModal title='Link this device?' text={`${ask.name || 'Another device'} wants to join your PearPetal. Only tap Link if it shows the same number:`} extra={digits(ask.number)} confirmLabel='Link' onConfirm={() => answer(true)} onClose={() => answer(false)} />
  if (number) return <SeederModal title='Almost done' text='Check that your other device shows the same number, then tap Link there.' extra={digits(number)} onClose={() => { setNumber(null); call('link:cancel').catch(() => {}) }} />
  if (info) return <SeederModal {...info} onClose={() => setInfo(null)} closeLabel='OK' />
  return null
}

// A device was linked to this person's log. Stays until OK, also after the app was
// closed (src/deviceNotice.js), and shows on every one of their devices.
function NewDevices ({ onShow }) {
  const [list, setList] = useState([])
  useEffect(() => {
    const load = () => call('device:new').then((l) => setList(l || [])).catch(() => {})
    load()
    return on('deviceLinked', load)
  }, [])
  if (!list.length) return null
  const seen = () => { call('device:seen', { pubkeys: list.map((d) => d.pubkey) }).catch(() => {}); setList([]) }
  const many = list.length > 1
  return (
    <SeederModal title={many ? 'New devices linked' : 'New device linked'}
      text={`${many ? joinNames(list.map((d) => d.name || 'another device')) : list[0].name || 'Another device'} can now read and change your whole log. If ${many ? 'one of them' : 'it'} is not yours, remove it under Your devices.`}
      confirmLabel='Show my devices' onConfirm={() => { seen(); onShow() }} onClose={seen} closeLabel='OK' />
  )
}

function SeederCard () {
  const showNameRef = useRef(true) // the pairing warning's "show the name" switch
  const [open, setOpen] = useState(false)
  const [list, setList] = useState([])
  const [shares, setShares] = useState([])
  const [modal, setModal] = useState(null)
  const [msg, setMsg] = useState(null)
  const [pasting, setPasting] = useState(false)
  const [link, setLink] = useState('')
  const [scanning, setScanning] = useState(false)
  const [pending, setPending] = useState({}) // groupId -> the switch's new state
  const load = useCallback(async () => {
    try { setList(await call('seeder:list')) } catch {}
    // A share made on another of this person's devices is changed there.
    try { setShares(((await call('share:list')) || []).filter((sh) => !sh.revoked && sh.madeHere !== false)) } catch {}
  }, [])
  useEffect(() => { if (open) load() }, [open, load])
  useEffect(() => on('group:updated', () => { if (open) load() }), [open, load])

  const close = () => setModal(null)
  const pair = async (text) => {
    const clean = String(text || '').trim().replace(/^[a-z]+:/i, (m) => m.toLowerCase())
    if (!clean) return
    setMsg(null)
    setModal({ busy: true, title: 'Pairing...', text: 'This can take up to a minute.' })
    try {
      await call('seeder:pair', { link: clean, showName: showNameRef.current })
      setLink(''); setPasting(false); close()
      setMsg('Paired. Your cycle log is backing up to it.')
      haptic('success')
    } catch (e) {
      const m = String(e?.message ?? e)
      const t = /pairing link|not a .*link|invalid/i.test(m)
        ? 'That is not a seeder pairing code.'
        : /timed out|did not answer/i.test(m)
          ? 'Could not reach the seeder. Check that its dashboard still shows the code, then try again.'
          : m
      setModal({ title: 'Could not pair', text: t, onClose: close, closeLabel: 'OK' })
    }
    load()
  }
  // The one warning, before any pairing.
  const warnThen = (go) => {
    showNameRef.current = true
    setModal({ title: 'Before you pair', text: SEEDER_WARNING, extra: <ShowNameSwitch valueRef={showNameRef} />, confirmLabel: 'Pair', onConfirm: () => { close(); go() }, onClose: close })
  }
  const stop = (seederKey) => setModal({
    title: 'Stop using this seeder?',
    text: 'Your devices and shares stop backing up to it, and it is asked to delete what it holds in 7 days.',
    confirmLabel: 'Stop using', danger: true, onClose: close,
    onConfirm: async () => {
      setModal({ busy: true, title: 'Stopping...' })
      try { await call('seeder:stop', { seederKey }); close(); setMsg('Stopped using this seeder.') } catch (e) { setModal({ title: 'Could not stop', text: String(e?.message ?? e), onClose: close, closeLabel: 'OK' }) }
      load()
    },
  })
  const setShare = async (groupId, on) => {
    setPending((p) => ({ ...p, [groupId]: on }))
    try { await call('seeder:share:set', { groupId, on }) } catch (e) { setMsg(String(e?.message ?? e)) }
    await load()
    setPending((p) => { const { [groupId]: _, ...rest } = p; return rest })
  }
  // Title as on the Share tab, and below it the scope and date, with the time
  // when two shares would otherwise read the same.
  const shareLine = (sh) => {
    const twin = shares.some((o) => o.groupId !== sh.groupId && shareTitle(o) === shareTitle(sh) && sharedOn(o.createdAt) === sharedOn(sh.createdAt))
    return `${sh.scope || 'phase'} · shared ${sharedOn(sh.createdAt)}${twin ? ', ' + sharedAt(sh.createdAt) : ''}`
  }
  const linkBtn = { background: 'none', border: 'none', padding: 0, color: colors.primary, fontSize: 13, cursor: 'pointer' }

  return (
    <CollapsibleCard title='Seeder' icon={HardDrives} open={open} onToggle={() => setOpen((o) => !o)}>
      <div style={{ color: colors.text.muted, fontSize: 12 }}>A seeder is an always-on computer that keeps your cycle log in sync while your phones sleep. It stores it scrambled and cannot read it. Off until you pair one.</div>
      <Btn onClick={() => warnThen(() => setScanning(true))}>Scan seeder QR</Btn>
      {pasting && (
        <div style={{ display: 'flex', gap: spacing.sm }}>
          <input value={link} onChange={(e) => setLink(e.target.value)} placeholder='Paste the seeder link' aria-label='Seeder pairing link' autoCapitalize='none' autoCorrect='off' spellCheck={false}
            style={{ flex: 1, minWidth: 0, background: colors.surface.input, color: colors.text.primary, border: `1px solid ${colors.edge}`, borderRadius: radius.md, padding: '8px 10px', fontSize: 16 }} />
          <Btn kind='ghost' disabled={!link.trim()} onClick={() => warnThen(() => pair(link))} style={{ padding: '8px 14px' }}>Pair</Btn>
        </div>
      )}
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: spacing.sm }}>
        <button onClick={() => setPasting((v) => !v)} style={linkBtn}>{pasting ? 'Cancel' : 'Paste a link instead'}</button>
        <button onClick={() => openUrl('https://peerloomllc.com/seeder')} style={{ ...linkBtn, display: 'flex', alignItems: 'center', gap: 4 }}>Get PeerLoom Seeder <ArrowSquareOut size={13} /></button>
      </div>
      {msg && <div style={{ color: colors.text.muted, fontSize: 12 }}>{msg}</div>}
      {list.map((sd) => (
        <div key={sd.seederKey} style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, borderTop: `1px solid ${colors.divider}`, paddingTop: spacing.md }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ color: colors.text.secondary, fontSize: 13, fontFamily: MONO, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sd.seederKey.slice(0, 16)}...</div>
            <div style={{ color: colors.text.muted, fontSize: 12 }}>{sd.paired ? 'Backs up your cycle log' : 'Added on another of your devices'}</div>
          </div>
          <button onClick={() => stop(sd.seederKey)} style={{ padding: '4px 10px', fontSize: 12, borderRadius: radius.md, cursor: 'pointer', border: `1px solid ${colors.error}`, background: 'transparent', color: colors.error }}>Stop using</button>
        </div>
      ))}
      {list.length > 0 && shares.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm, borderTop: `1px solid ${colors.divider}`, paddingTop: spacing.md }}>
          <div style={{ color: colors.text.secondary, fontSize: 13 }}>Partner shares</div>
          <div style={{ color: colors.text.muted, fontSize: 12 }}>Keeps a partner's view current while your phone sleeps. Off unless you turn it on.</div>
          {shares.map((sh) => {
            const p = pending[sh.groupId]
            return (
              <div key={sh.groupId} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, opacity: p !== undefined ? 0.6 : 1 }}>
                <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                  <span style={{ color: colors.text.secondary, fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{shareTitle(sh)}</span>
                  <span style={{ color: colors.text.muted, fontSize: 12, textTransform: 'capitalize' }}>{shareLine(sh)}</span>
                </span>
                <span style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
                  {p !== undefined && <span style={{ color: colors.text.muted, fontSize: 12 }}>{p ? 'Adding...' : 'Removing...'}</span>}
                  <Toggle on={p !== undefined ? p : !!sh.seeder} label={'Seeder for ' + shareTitle(sh)} onClick={() => { if (p === undefined) setShare(sh.groupId, !sh.seeder) }} />
                </span>
              </div>
            )
          })}
        </div>
      )}
      <ScannerView open={scanning} onClose={() => setScanning(false)} onDecode={(txt) => { setScanning(false); pair(txt) }} />
      {modal && <SeederModal {...modal} />}
    </CollapsibleCard>
  )
}

// A row of the details panel: a plain-language label and a number.
function StatRow ({ label, value, hint }) {
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: spacing.md }}>
      <div style={{ flex: 1 }}>
        <div style={{ color: colors.text.secondary, fontSize: 13 }}>{label}</div>
        {hint && <div style={{ color: colors.text.muted, fontSize: 12 }}>{hint}</div>}
      </div>
      <span style={{ color: colors.text.primary, fontSize: 14, fontFamily: MONO, textAlign: 'right', wordBreak: 'break-all', minWidth: 0 }}>{value}</span>
    </div>
  )
}

// What this device's connections actually did, since the app started. The point
// is to tell "it connected" apart from "it connected THROUGH the relay" - both
// for a user wondering whether the relay is earning its keep, and for the
// off-LAN hardware verification, which is otherwise unfalsifiable.
//
// Collapsed by default: nobody opens Settings wanting hole-punch counters.
function ConnectionDetails () {
  const [open, setOpen] = useState(false)
  const [s, setS] = useState(null)
  const [copied, setCopied] = useState(false)
  const load = () => call('network:stats').then(setS).catch(() => setS(null))
  // Poll while open so the numbers move during a live pairing attempt.
  useEffect(() => {
    if (!open) return
    load()
    const t = setInterval(load, 2000)
    return () => clearInterval(t)
  }, [open])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(s, null, 2))
      setCopied(true); haptic('success'); setTimeout(() => setCopied(false), 1500)
    } catch { call('shell:share', { text: JSON.stringify(s, null, 2) }).catch(() => {}) }
  }
  if (!open) {
    return (
      <button onClick={() => { haptic('light'); setOpen(true) }} style={{ background: 'none', border: 'none', padding: 0, color: colors.text.muted, fontSize: 12, textAlign: 'left', cursor: 'pointer', textDecoration: 'underline' }}>
        Connection details
      </button>
    )
  }
  const p = s?.policy || {}
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm, borderTop: `1px solid ${colors.divider}`, paddingTop: spacing.md }}>
      {!s
        ? <div style={{ color: colors.text.muted, fontSize: 12 }}>No connection info yet.</div>
        : (
          <>
            <StatRow label='Connected right now' value={s.connections} hint='Other devices this phone is talking to.' />
            <StatRow label='Direct connections tried' value={p.direct ?? 0} hint='Straight to the other device, no helper involved.' />
            <StatRow label='Times the helper was offered' value={p.offered ?? 0} hint='A direct connection had already failed, so this phone asked to route around it.' />
            <StatRow label='Connections sent through the helper' value={s.relayDials ?? 0} hint='Dials from this phone that went through the helper.' />
            {/* The code stays in the text on purpose: a user copying this into an
                email tells us exactly which direct attempt failed. */}
            {s.lastDirectFailure && <StatRow label='Last direct try failed' value={s.lastDirectFailure.code} hint='Why the newest direct connection did not work. After this the phone uses the helper for that device.' />}
            {p.suppressed > 0 && <StatRow label='Times it was needed but off' value={p.suppressed} hint='A direct connection failed and the helper was switched off, so nothing was tried.' />}
            <StatRow label='Connections we helped relay' value={s.relaying ? `${s.relaying.successes}/${s.relaying.attempts}` : '-'} hint='The other device asked to route through the helper to reach this one. Counted separately from the row above.' />
            {s.randomizedNat && <Explainer title='This network never allows a direct connection.'>Every connection from this phone will use the helper. Switching it off means nothing will sync here.</Explainer>}
            <div style={{ display: 'flex', gap: spacing.sm, marginTop: spacing.xs }}>
              <Btn kind='ghost' onClick={copy} style={{ flex: 1, fontSize: 13 }}>{copied ? 'Copied' : 'Copy details'}</Btn>
              <Btn kind='ghost' onClick={() => { haptic('light'); setOpen(false) }} style={{ flex: 1, fontSize: 13 }}>Hide</Btn>
            </div>
          </>
        )}
    </div>
  )
}

// A group heading in Settings. Small, muted and uppercase so it reads as a
// divider between groups of rows rather than as another row.
function SectionLabel ({ children }) {
  return (
    <div style={{ color: colors.text.muted, fontSize: 12, fontWeight: 600, letterSpacing: 0.8, textTransform: 'uppercase', padding: `${spacing.md}px ${spacing.xs}px 0` }}>
      {children}
    </div>
  )
}

// The Dark / Light / System segmented control on its own, so it can sit inside a
// section (owner Settings) or in its own card (viewer Settings).
function ThemeRow ({ themePref = 'dark', onTheme }) {
  return (
    <div style={{ display: 'flex', background: colors.surface.input, border: `1px solid ${colors.border}`, borderRadius: radius.full, padding: 3, gap: 2 }}>
      {[['dark', 'Dark'], ['light', 'Light'], ['system', 'System']].map(([k, l]) => {
        const on = (themePref || 'dark') === k
        return (
          <button key={k} onClick={() => onTheme && onTheme(k)} aria-pressed={on} style={{ flex: 1, border: 'none', borderRadius: radius.full, padding: '8px 0', fontSize: 13, fontWeight: 500, cursor: 'pointer', background: on ? colors.primary : 'transparent', color: on ? colors.text.onPrimary : colors.text.secondary }}>{l}</button>
        )
      })}
    </div>
  )
}

// Appearance (theme) picker as a standalone card - the viewer's Settings, which
// has no sections to slot ThemeRow into. The owner's Settings uses ThemeRow
// directly inside its "How it looks" section.
function AppearanceCard ({ themePref = 'dark', onTheme }) {
  return (
    <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
      <div style={{ color: colors.text.secondary, fontSize: 14, textAlign: 'center' }}>Appearance</div>
      <ThemeRow themePref={themePref} onTheme={onTheme} />
    </div>
  )
}

// Settings for a partner (viewer). A viewer has no cycle of their own, so this is
// scoped to the device-local bits that still apply: their profile (name + photo,
// shown to the people whose cycle they view), appearance, the app lock, the relay and
// erasing. Cycle prefs, reminders and backup are owner-only - a viewer has no private
// base to predict from or export.
function ViewerSettings ({ themePref, onTheme, onErased }) {
  return (
    <div style={{ maxWidth: 460, margin: '0 auto', padding: spacing.xl, paddingTop: screenPadTop, display: 'flex', flexDirection: 'column', gap: spacing.md }}>
      <div style={{ fontSize: 20, fontWeight: 600, textAlign: 'center' }}>Settings</div>
      <ProfileCard />
      <AppearanceCard themePref={themePref} onTheme={onTheme} />
      <AppLockCard viewer />
      <ConnectionCard />
      <EraseEverythingCard viewer onErased={onErased} />
    </div>
  )
}

// After the private log has moved onto an encrypted copy
// (proposals/2026-10-12-encrypt-private-log.md), the old unencrypted copy stays on
// this phone until the person deletes it. Shown only then. Each phone asks for its
// own copy.
function OldCopyNotice () {
  const [st, setSt] = useState(null)
  const [hidden, setHidden] = useState(false)
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => { setSt(await call('privateLog:status').catch(() => null)) }, [])
  useSynced(load)
  if (hidden || !st || st.state !== 'moved' || !st.legacyPresent) return null
  const remove = async () => {
    setBusy(true)
    try { const r = await call('privateLog:deleteOldCopy'); haptic(r && r.deleted ? 'success' : 'light') } catch {}
    setBusy(false)
    load()
  }
  return (
    <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
      <div style={{ color: colors.text.primary, fontWeight: 600 }}>Your log has moved</div>
      <div style={{ fontSize: 13, color: colors.text.secondary }}>
        {st.canDeleteLegacy
          ? 'An older copy of your log is still on this phone. Delete it?'
          : 'An older copy of your log is still on this phone. It can be deleted once your other linked phones have updated and moved over too.'}
      </div>
      {st.canDeleteLegacy && (
        <div style={{ display: 'flex', gap: spacing.sm }}>
          <Btn onClick={remove} disabled={busy} style={{ flex: 1 }}>Delete</Btn>
          <Btn kind='ghost' onClick={() => setHidden(true)} style={{ flex: 1 }}>Not now</Btn>
        </div>
      )}
    </div>
  )
}

// Give this device its phone model as a name when it has none, so the
// person's devices can be told apart (PearCare does the same, its PRs #29 and
// #32). Done only once the list shows the name: a save made before linking goes
// to a base the link replaces, so it is retried at most every 30 s.
let _named = false
let _namedSavedAt = 0
let _namingBusy = false
async function nameSelfOnce () {
  if (_named || _namingBusy || Date.now() - _namedSavedAt < 30000) return
  _namingBusy = true
  try {
    const list = await call('device:getAll').catch(() => null)
    const me = Array.isArray(list) ? list.find((d) => d.self) : null
    if (!me) return
    if (me.named || (me.label && me.label !== 'Device')) { _named = true; return }
    const r = await call('shell:deviceModel').catch(() => null)
    if (!r || !r.model) return
    await call('device:setLabel', { label: r.model })
    _namedSavedAt = Date.now()
  } catch {} finally { _namingBusy = false }
}

// The people in these shares, by name. Somebody without a name is not in `joiners`.
const partnersOf = (shares) => shares.flatMap((sh) => (sh.joiners?.length ? sh.joiners.map((j) => j.name || 'your partner') : ['your partner']))
const joinNames = (names) => [...new Set(names)].join(', ').replace(/, ([^,]*)$/, ' and $1')
// A removed device can read new entries until every device that stays can move the log.
const stillReads = (label, waitingFor) => (waitingFor?.length
  ? `It can still read new entries until PearPetal is updated on ${joinNames(waitingFor)}. After that this finishes by itself.`
  : 'It can still read new entries for now. PearPetal tries again by itself.')

// Linked devices, as a collapsible settings card (consistent with the other
// settings sections; keeps the Settings tab active, unlike a separate screen).
// Shows the roster (rename your own device - it self-attests + syncs), plus the
// QR/link to add another device. The shell asks for the phone's unlock before it gives
// the code, so each code is shown on a tap and goes away once it stops working.
function DevicesCard ({ show = false }) {
  const [devices, setDevices] = useState([])
  const [invite, setInvite] = useState('')
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState('')
  const [removing, setRemoving] = useState(null) // { ...device, names, follows } awaiting a remove confirmation
  const [unfinished, setUnfinished] = useState([]) // removed devices that can still read (device:unfinished)
  const [done, setDone] = useState(null) // the pop-up after a removal
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    if (!open) return
    const list = await call('device:getAll').catch(() => [])
    list.sort((a, b) => (b.self ? 1 : 0) - (a.self ? 1 : 0)) // this device always on top
    setDevices(list)
    setUnfinished(await call('device:unfinished').catch(() => null) || [])
    if (!(await call('link:status').catch(() => null))?.codeOpen) setInvite('')
  }, [open])
  useSynced(load)
  useEffect(() => { if (show) setOpen(true) }, [show])
  const codeTimer = useRef(null)
  useEffect(() => () => clearTimeout(codeTimer.current), [])
  const showCode = async () => {
    try {
      const r = await call('link:invite')
      setInvite(r.inviteKey)
      clearTimeout(codeTimer.current)
      if (r.expiresAt) codeTimer.current = setTimeout(() => setInvite(''), r.expiresAt - Date.now())
    } catch {}
  }
  // What a removal touches: who shares end and start again for, and whose cycle the
  // removed device can still see.
  const askRemoveDevice = async (d) => {
    const [shares, partners] = await Promise.all([call('share:list').catch(() => []), call('partner:list').catch(() => [])])
    const live = shares.filter((s) => !s.revoked)
    setRemoving({ ...d, shares: live.length, names: [...new Set(live.flatMap((s) => (s.joiners || []).map((j) => j.name).filter(Boolean)))], follows: partners.filter((p) => !p.revoked).map((p) => p.ownerName || 'your partner') })
  }
  const removeDevice = async (close) => {
    setBusy(true)
    let next = null
    try {
      const r = await call('device:remove', { pubkey: removing.pubkey })
      haptic('success')
      if (r.moved === false) next = { title: 'Almost done', text: `${removing.label} can no longer change your log. ${stillReads(removing.label, r.waitingFor)}` }
      else if (r.renewed?.length) next = { title: 'Send a new link', text: `${joinNames(r.renewed.flatMap((x) => x.names || []).filter(Boolean)) || 'Your partner'} needs a new link to keep seeing your cycle. You find it in Sharing.` }
    } catch (e) { next = { title: 'Could not remove it', text: e.message } }
    setBusy(false); close(true); setDone(next); load()
  }
  const inviteLink = linkUrl(invite)
  const share = () => call('shell:share', { title: 'Link a device to PearPetal', text: inviteLink }).catch(() => {})
  const copy = async () => { try { await navigator.clipboard.writeText(inviteLink); haptic('success') } catch { share() } }
  const startEdit = (label) => { setName((label && label !== 'This device' && label !== 'Device') ? label : ''); setEditing(true) }
  const saveName = async () => {
    const clean = name.trim()
    if (clean) { try { await call('device:setLabel', { label: clean }); haptic('success') } catch {} }
    setEditing(false); load()
  }
  return (
    <CollapsibleCard id='devices-section' title='Your devices' icon={DevicesIcon} open={open} onToggle={() => { setOpen(!open); setInvite('') }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
        {devices.map((d) => (
          <div key={d.pubkey} style={{ ...card, padding: spacing.md, display: 'flex', alignItems: 'center', gap: spacing.sm }}>
            {d.self && editing ? (
              <>
                <input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} autoFocus placeholder='Name this device'
                  style={{ flex: 1, minWidth: 0, background: colors.surface.input, color: colors.text.primary, border: `1px solid ${colors.edge}`, borderRadius: radius.md, padding: '8px 10px', fontSize: 16 }} />
                <Btn onClick={saveName} style={{ flexShrink: 0 }}>Save</Btn>
              </>
            ) : (
              <>
                <span style={{ color: colors.text.primary, fontWeight: 500, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.label}</span>
                {d.self && <span style={{ color: colors.text.muted, fontSize: 12 }}>this device</span>}
                {d.self && (
                  <button onClick={() => startEdit(d.label)} aria-label='Rename this device' style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 4, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    <PencilSimple size={16} color={colors.text.muted} />
                  </button>
                )}
                {!d.self && (
                  <button onClick={() => { haptic('light'); askRemoveDevice(d) }} aria-label='Remove this device' style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 4, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    <Trash size={16} color={colors.text.muted} />
                  </button>
                )}
              </>
            )}
          </div>
        ))}
      </div>
      <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: spacing.md }}>
        {!invite ? (
          <>
            <div style={{ fontSize: 13, color: colors.text.secondary }}>Link another of your devices with a code. It then reads and changes this same log.</div>
            <Btn onClick={showCode}>Show the code</Btn>
          </>
        ) : (
          <>
            <div style={{ fontSize: 13, color: colors.text.secondary }}>Scan this QR on your other device, or paste this link into "Link to my other device".</div>
            <QrImage text={inviteLink} />
            <div style={{ background: colors.surface.input, border: `1px solid ${colors.border}`, borderRadius: radius.lg, padding: spacing.md, fontFamily: 'ui-monospace, monospace', fontSize: 12, color: colors.text.secondary, wordBreak: 'break-all', maxHeight: 96, overflow: 'auto' }}>{inviteLink}</div>
            <div style={{ display: 'flex', gap: spacing.sm }}>
              <Btn onClick={copy} style={{ flex: 1 }}>Copy</Btn>
              <Btn kind='ghost' onClick={share} style={{ flex: 1 }}>Share</Btn>
            </div>
          </>
        )}
      </div>
      {unfinished.map((d) => (
        <div key={d.pubkey} style={{ ...card, padding: spacing.md, borderLeft: `3px solid ${colors.warn}`, color: colors.text.secondary, fontSize: 13, lineHeight: 1.45 }}>
          {d.label} is removed. {stillReads(d.label, d.waitingFor)}
        </div>
      ))}
      {done && <SeederModal {...done} onClose={() => setDone(null)} closeLabel='OK' />}
      {removing && (
        <BottomSheet locked={busy} onClose={() => setRemoving(null)}>
          {(close) => (
            <>
              <div style={{ fontSize: 16, fontWeight: 600, textAlign: 'center' }}>Remove {removing.label && removing.label !== 'Device' ? removing.label : 'this device'}?</div>
              <div style={{ color: colors.text.secondary, fontSize: 13, textAlign: 'center', lineHeight: 1.5 }}>
                It can no longer read or change your cycle log. It keeps what is already on it. To link it again later, clear PearPetal's data on it first.
              </div>
              {removing.shares > 0 && (
                <div style={{ color: colors.text.secondary, fontSize: 13, textAlign: 'center', lineHeight: 1.5 }}>
                  It could also read what you share, so sharing{removing.names.length ? ` with ${joinNames(removing.names)}` : ''} ends and starts again with a new link. You send that link yourself.
                </div>
              )}
              {removing.follows.length > 0 && (
                <div style={{ color: colors.text.secondary, fontSize: 13, textAlign: 'center', lineHeight: 1.5 }}>
                  It still sees the cycle of {joinNames(removing.follows)}, until they share it with you again.
                </div>
              )}
              <Btn onClick={() => removeDevice(close)} disabled={busy} style={{ background: colors.error, opacity: busy ? 0.6 : 1 }}>{busy ? 'Removing…' : 'Remove'}</Btn>
              <Btn kind='ghost' onClick={() => close()} disabled={busy}>Keep it</Btn>
            </>
          )}
        </BottomSheet>
      )}
    </CollapsibleCard>
  )
}

// The logged periods, with a way to correct or remove one. Until this existed
// nothing in the app called period:getAll, so a period logged on the wrong date
// was permanent: every start feeds the cycle-length median, and there was no
// screen that could even show you the mistake, let alone undo it.
function PeriodHistory ({ onChanged }) {
  const [rows, setRows] = useState(null)
  const [editing, setEditing] = useState(null)   // the row being edited
  const [adding, setAdding] = useState(false)   // the add sheet
  const [confirm, setConfirm] = useState(null)   // the row awaiting a delete confirmation
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const load = useCallback(async () => { try { setRows(await call('period:getAll')) } catch { setRows([]) } }, [])
  useSynced(load)

  const remove = async (row) => {
    setBusy(true); setErr('')
    try {
      await call('period:delete', { start: row.start })
      haptic('success'); setConfirm(null); await load(); onChanged && onChanged()
    } catch (e) { setErr(e.message || 'Could not remove it.') } finally { setBusy(false) }
  }

  const span = (row) => {
    const from = fmtDate(row.start)
    if (row.end === row.start) return from
    if (row.end) return `${from} - ${fmtDate(row.end)}`
    // No end was recorded. Only call it ONGOING while it could still be running:
    // period:log deliberately stores end:null when the end is unknown, so a
    // period entered two months ago was reading "Jul 7 · ongoing" - seen on the
    // TCL with three past periods all claiming to be in progress at once.
    return isoDiff(row.start, todayIso()) <= 15 ? `${from} · ongoing` : `${from} · end not recorded`
  }
  const lengthOf = (row) => {
    if (!row.end) return ''
    const n = isoDiff(row.start, row.end) + 1
    return `${n} day${n === 1 ? '' : 's'}`
  }

  return (
    <>
      {rows && rows.length === 0 && (
        <div style={{ color: colors.text.muted, fontSize: 13 }}>No periods yet. Log one and it appears here, ready to correct or remove.</div>
      )}
      {rows && rows.map((row) => (
        <div key={row.start} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, padding: `${spacing.sm}px 0`, borderBottom: `1px solid ${colors.divider}` }}>
          <span style={{ minWidth: 0 }}>
            <span style={{ display: 'block', color: colors.text.primary, fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{span(row)}</span>
            <span style={{ display: 'block', color: colors.text.muted, fontSize: 12 }}>
              {[lengthOf(row), row.inferred ? 'From the days you logged' : ''].filter(Boolean).join(' · ')}
            </span>
          </span>
          <span style={{ display: 'flex', alignItems: 'center', gap: spacing.xs, flexShrink: 0 }}>
            <button aria-label={`Edit the period starting ${fmtDate(row.start)}`} onClick={() => { haptic('light'); setEditing(row) }} style={{ background: 'none', border: 'none', padding: spacing.xs, cursor: 'pointer', color: colors.text.muted }}><PencilSimple size={18} weight='regular' /></button>
            <button aria-label={`Remove the period starting ${fmtDate(row.start)}`} onClick={() => { haptic('light'); setErr(''); setConfirm(row) }} style={{ background: 'none', border: 'none', padding: spacing.xs, cursor: 'pointer', color: colors.error }}><Trash size={18} weight='regular' /></button>
          </span>
        </div>
      ))}
      {err && <div style={{ color: colors.warn, fontSize: 13 }}>{err}</div>}
      {/* Adding belongs here too. The main screen only offers "Add period" while
          the cycle is still unknown, and the day sheet's route is for the day you
          are looking at, so once a cycle was known there was nowhere to enter an
          OLD period - which is exactly what somebody does to sharpen predictions
          when they start using the app. */}
      <Btn kind='ghost' onClick={() => { haptic('light'); setAdding(true) }}>Add a past period</Btn>
      <div style={{ color: colors.text.muted, fontSize: 12 }}>Removing a period also clears the bleeding logged on its days. Symptoms, mood, notes and temperatures on those days are kept. Ones marked "From the days you logged" were worked out from your calendar rather than added here, and they count towards your cycle just the same.</div>

      {editing && (
        <PeriodSheet
          editing={{ start: editing.start, end: editing.end || '' }}
          onClose={() => setEditing(null)}
          onSaved={async () => { setEditing(null); await load(); onChanged && onChanged() }}
        />
      )}
      {adding && (
        <PeriodSheet
          onClose={() => setAdding(false)}
          onSaved={async () => { setAdding(false); await load(); onChanged && onChanged() }}
        />
      )}
      {confirm && (
        <BottomSheet onClose={() => setConfirm(null)}>
          {(close) => (
            <>
              <div style={{ fontSize: 16, fontWeight: 600, textAlign: 'center' }}>Remove this period?</div>
              <div style={{ color: colors.text.secondary, fontSize: 13, textAlign: 'center', lineHeight: 1.5 }}>
                {span(confirm)}. The bleeding logged on those days is cleared too, so your predictions stop counting this as a cycle. Anything else you noted on them stays.
              </div>
              <Btn onClick={async () => { await remove(confirm); close() }} disabled={busy} style={{ background: colors.error, opacity: busy ? 0.6 : 1 }}>{busy ? 'Removing…' : 'Remove'}</Btn>
              <Btn kind='ghost' onClick={close}>Keep it</Btn>
            </>
          )}
        </BottomSheet>
      )}
    </>
  )
}

// Why the lock was not turned on, for the person.
const lockRefused = (r) => (r?.reason === 'no-auth'
  ? 'Set up Face ID, a fingerprint or a passcode on your phone first, then this can be turned on.'
  : `Not turned on: your phone did not accept the unlock${r?.why ? ` (${r.why})` : ''}. PearPetal only switches the lock on once it has seen you can get back in.`)

// Ask for the phone's own unlock before showing the cycle. Off by default; the
// SHELL owns it (app/index.tsx), because only the shell can cover the screen
// before the first frame and before the app-switcher snapshot is taken.
function AppLockCard ({ viewer = false }) {
  const [state, setState] = useState(null) // { enabled, available }
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState('')
  useEffect(() => { call('shell:lock:get').then(setState).catch(() => setState({ enabled: false, available: false })) }, [])
  // Anything worth saying opens the card. The note used to render inside the
  // collapsed body, so tapping the toggle and having it refuse looked exactly like
  // tapping a dead control - seen on the TCL.
  //
  // ABOVE the early return, with every other hook. Putting it below cost a React
  // error #310 ("rendered more hooks than during the previous render") the moment
  // `state` arrived, which took the whole Settings screen down.
  useEffect(() => { if (note) setOpen(true) }, [note])
  if (!state) return null

  const toggle = async () => {
    if (busy) return
    setBusy(true); setNote('')
    try {
      const want = !state.enabled
      const r = await call('shell:lock:set', { enabled: want })
      setState({ enabled: !!r.enabled, available: r.available !== false })
      if (r.reason) setNote(want ? lockRefused(r) : 'Still on: turning it off needs your phone\'s unlock.')
      else if (r.enabled) haptic('success')
    } catch (e) { setNote(e.message || 'Could not change the lock.') } finally { setBusy(false) }
  }

  return (
    <CollapsibleCard
      title='Lock the app' icon={Lock} open={open} onToggle={() => setOpen((o) => !o)}
      right={<Toggle on={!!state.enabled} label='Lock the app' onClick={toggle} />}
    >
      <div style={{ color: colors.text.muted, fontSize: 12 }}>
        Ask for Face ID, your fingerprint or your phone's passcode before PearPetal opens.{!viewer && ' Turning this on also makes your reminders discreet.'}
      </div>
      {!state.available && (
        <Explainer title='Your phone has no unlock set up.'>Add Face ID, a fingerprint or a passcode in your phone's settings, then come back and turn this on.</Explainer>
      )}
      {state.enabled && (
        <div style={{ color: colors.text.muted, fontSize: 12, borderTop: `1px solid ${colors.divider}`, paddingTop: spacing.md, lineHeight: 1.5 }}>
          It asks again once PearPetal has been closed for a minute or so, so nipping out to share a link or pick a photo will not keep prompting you.
          <br /><br />
          Worth knowing: this uses your phone's own unlock, so anyone who knows your passcode can still get in. It stops someone picking up an unlocked phone, not someone who can unlock it themselves.
        </div>
      )}
      {note && <div style={{ color: colors.warn, fontSize: 13 }}>{note}</div>}
    </CollapsibleCard>
  )
}

// Erase everything on this phone. Irreversible: no account, no server, so a
// backup file is the only way anything comes back. Two deliberate steps, the
// destructive one is not the default, and the sheet says plainly what happens to
// a partner's copy - because it does NOT come back either, and a person deleting
// their cycle data deserves to know that before rather than after. Sharing that was
// set up on this phone ends first, so the partner's app says so.
// The moment between erasing and the app restarting itself. It takes the WHOLE
// screen deliberately: swapping only the card left the Settings page around it
// still rendering the name, the goal and the cycle lengths that had just been
// deleted, which reads as though nothing happened. The shell rebuilds the worklet
// and remounts the WebView a second or two later, which drops the app on
// onboarding, so this is a hand-over rather than a dead end.
function ErasedScreen ({ filesGone, viewer }) {
  return (
    <div style={{ maxWidth: 460, margin: '0 auto', padding: spacing.xl, paddingTop: screenPadTop, display: 'flex', flexDirection: 'column', gap: spacing.lg, alignItems: 'center', justifyContent: 'center', minHeight: '70vh', textAlign: 'center' }}>
      <Wordmark size={26} />
      <div style={{ fontSize: 20, fontWeight: 600 }}>Everything is erased</div>
      <div style={{ color: colors.text.secondary, fontSize: 14, lineHeight: 1.6 }}>
        {viewer ? 'What was shared with you' : 'Your cycle'}, your settings and this phone's identity are gone{filesGone ? ', and the files have been deleted from this phone' : ''}.
      </div>
      <div style={{ color: colors.text.muted, fontSize: 13, lineHeight: 1.6 }}>
        Starting fresh…{!viewer && ' Anyone you shared with keeps whatever already reached their phone.'}
      </div>
    </div>
  )
}

function EraseEverythingCard ({ viewer = false, onBackup, onErased }) {
  const [open, setOpen] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [unheard, setUnheard] = useState('') // whose phone does not know yet that sharing ended
  const [kept, setKept] = useState({ devices: [], partners: [], seeder: false, ending: false })

  // Where a copy stays, and which sharing ends with this phone.
  useEffect(() => {
    if (viewer || !open) return
    Promise.all(['device:getAll', 'share:list', 'seeder:list'].map((m) => call(m).catch(() => []))).then(([devices, shares, seeders]) => setKept({
      devices: (devices || []).filter((d) => !d.self).map((d) => (d.named === false ? 'your other device' : d.label)),
      partners: partnersOf(shares || []),
      seeder: !!seeders?.length,
      ending: (shares || []).some((sh) => sh.madeHere !== false && !sh.revoked),
    }))
  }, [open, confirming])
  const stays = [
    kept.devices.length > 0 && `Your log stays on ${joinNames(kept.devices)}.`,
    kept.partners.length > 0 && `What already reached ${joinNames(kept.partners)} stays on their phone.`,
    kept.seeder && 'Your seeder keeps its scrambled copy unless you stop using it first.',
  ].filter(Boolean)

  // A share made here can only be ended from here, so that comes first. Returns whose
  // phones do not know it yet after 20 seconds.
  const endShares = async () => {
    const mine = async () => ((await call('share:list')) || []).filter((sh) => sh.madeHere !== false)
    let left = await mine()
    for (const sh of left) if (!sh.revoked) await call('share:revoke', { groupId: sh.groupId })
    const until = Date.now() + 20000
    while ((left = await mine()).length && Date.now() < until) await new Promise((r) => setTimeout(r, 1000))
    return partnersOf(left)
  }
  const erase = async (close, anyway) => {
    setErr('')
    try {
      if (!viewer && !anyway) {
        setBusy('Ending your sharing…')
        const left = await endShares().catch(() => ['your partner'])
        if (left.length) { setUnheard(joinNames(left)); return }
      }
      setBusy('Erasing…')
      const r = await call('shell:erase', {})
      if (!r?.ok) { setErr(r?.reason || 'Could not erase everything. Nothing has been changed.'); close(true); return }
      haptic('success')
      onErased({ ...r, viewer })
    } catch (e) { setErr(e.message || 'Could not erase everything.'); close(true) } finally { setBusy('') }
  }

  return (
    <CollapsibleCard title='Erase everything' icon={Trash} open={open} onToggle={() => setOpen((o) => !o)}>
      <div style={{ color: colors.text.muted, fontSize: 12, lineHeight: 1.5 }}>
        {viewer
          ? "Deletes what is shared with you, your settings and this phone's identity. To see a partner's cycle again you need a new link from them."
          : `Deletes your whole cycle log, your settings and this phone's identity from this phone. ${stays.length
              ? stays.join(' ')
              : 'There is no account behind PearPetal and nothing is stored anywhere else, so this cannot be undone and we cannot recover it for you.'}`}
      </div>
      {!viewer && <Btn kind='ghost' onClick={onBackup}>Save a backup first</Btn>}
      <Btn onClick={() => { haptic('light'); setErr(''); setUnheard(''); setConfirming(true) }} style={{ background: colors.error }}>Erase everything</Btn>
      {err && <div style={{ color: colors.warn, fontSize: 13 }}>{err}</div>}

      {confirming && (
        <BottomSheet locked={!!busy} onClose={() => setConfirming(false)}>
          {(close) => (unheard
            ? (
              <>
                <div style={{ fontSize: 16, fontWeight: 600, textAlign: 'center' }}>Not everyone knows yet</div>
                <div style={{ color: colors.text.secondary, fontSize: 13, textAlign: 'center', lineHeight: 1.6 }}>
                  Your sharing has ended, but {unheard} could not be reached. If you erase now, the last thing you shared stays on their screen as if sharing goes on. To pass it on first, keep PearPetal open until they open theirs.
                </div>
                <Btn onClick={() => erase(close, true)} disabled={!!busy} style={{ background: colors.error, opacity: busy ? 0.6 : 1 }}>{busy || 'Erase anyway'}</Btn>
                <Btn kind='ghost' onClick={() => close()} disabled={!!busy}>Not now</Btn>
              </>
              )
            : (
              <>
                <div style={{ fontSize: 16, fontWeight: 600, textAlign: 'center' }}>Erase everything?</div>
                <div style={{ color: colors.text.secondary, fontSize: 13, textAlign: 'center', lineHeight: 1.6 }}>
                  {viewer ? 'Everything shared with you, your settings and your name go from this phone. This cannot be undone. The person who shares with you is not told.' : (
                    <>
                      Every day you have logged, every period, your settings and your name go from this phone.{stays.length > 0 && ` ${stays.join(' ')}`}
                      {kept.ending && ' Your sharing ends first, which can take a moment.'}
                      {kept.devices.length === 0 && (
                        <>
                          <br /><br />
                          Without a backup file this cannot be undone by anyone, including us.
                        </>
                      )}
                    </>
                  )}
                </div>
                <Btn onClick={() => erase(close)} disabled={!!busy} style={{ background: colors.error, opacity: busy ? 0.6 : 1 }}>{busy || 'Yes, erase everything'}</Btn>
                <Btn kind='ghost' onClick={() => close()} disabled={!!busy}>{viewer ? 'Keep it' : 'Keep my data'}</Btn>
              </>
              )
          )}
        </BottomSheet>
      )}
    </CollapsibleCard>
  )
}

function CycleSettings ({ onClose, onSaved, onFlower, scrollTo, onScrolled, themePref = 'dark', onTheme, onErased, picked, onPickedDone }) {
  const [prefs, setPrefs] = useState(null)
  const [exportPw, setExportPw] = useState('') // optional backup password (blank = plaintext)
  const [exportPw2, setExportPw2] = useState('') // typed again
  const [showPw, setShowPw] = useState(false)
  const [notice, setNotice] = useState(null) // { title, message, error } -> what came of an export or import
  const [healthBusy, setHealthBusy] = useState(false) // health-export import in flight
  const [goalAsk, setGoalAsk] = useState(null) // GoalSharingSheet, before pregnancy mode goes on or off
  const [appleHealth, setAppleHealth] = useState(false) // iOS: HealthKit usable on this device
  // The advanced/occasional sections collapse independently (collapsed by default).
  const [openSection, setOpenSection] = useState({})
  const toggleSection = (id) => setOpenSection((s) => ({ ...s, [id]: !s[id] }))
  // Device-link surfaces (linked devices) show only when the
  // device-link path is active; hidden in production until the flag flips.
  const [dlEnabled, setDlEnabled] = useState(false)
  useEffect(() => { call('deviceLink:status').then((r) => setDlEnabled(!!(r && r.enabled))).catch(() => {}) }, [])
  // Live-refresh prefs on sync so settings changed on another device appear
  // without leaving the screen. Controlled chips/steppers only (no free-text tied
  // to prefs), so re-reading is safe; an optimistic save re-reads the same value.
  const loadPrefs = useCallback(async () => { try { setPrefs(await call('prefs:get')) } catch { setPrefs({}) } }, [])
  useSynced(loadPrefs)
  // Deep-link: when opened via the "tracked conditions" link, expand the health
  // section and scroll to it once prefs have rendered, then clear the request. The
  // scroll is delayed so the expand has committed first - scrolling mid-animation
  // (while the section grows from 0) lands short.
  useEffect(() => {
    if (!prefs || !scrollTo) return
    setOpenSection((s) => ({ ...s, [scrollTo]: true }))
    const t = setTimeout(() => { document.getElementById(`${scrollTo}-section`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); onScrolled && onScrolled() }, 140)
    return () => clearTimeout(t)
  }, [prefs, scrollTo])
  const restore = useBackupImport((r) => { haptic('success'); setNotice(importResult(r)); loadPrefs(); onSaved && onSaved() })
  // The page reloaded while a file picker was open, see answerPick in app/index.tsx.
  const ready = !!prefs
  useEffect(() => {
    if (!picked || !ready) return
    const { method, filename, result } = picked
    if (method === 'shell:import') restore.open(result)
    else if (method === 'shell:health:importFile') applyHealthResult(result)
    else if (!result.canceled) savedNotice(result, filename.includes('-encrypted-'))
    onPickedDone()
  }, [picked, ready])
  if (!prefs) return null
  const save = async (patch) => { setPrefs((p) => ({ ...p, ...patch })); await call('prefs:set', patch).catch(() => {}); onSaved && onSaved() }
  const setGoal = async (patch) => {
    const on = patch.goal === 'pregnant'
    if (on !== (prefs.goal === 'pregnant')) {
      const shares = (await call('share:list').catch(() => [])).filter((s) => !s.revoked)
      if (shares.length) { setGoalAsk({ patch, on, shares }); return }
    }
    await save(patch)
  }
  const pickFlower = (key) => { save({ flower: key }); onFlower && onFlower(key); haptic('light') }

  const inShell = typeof window !== 'undefined' && !!window.ReactNativeWebView
  // Bring in temperatures and period days from a file exported by another health
  // app. Files are the primary import path (DECISIONS.md 2026-07-30): no
  // permission, no vendor, no network, so it works wherever PearPetal was
  // installed from. The merge is gaps-only, so nothing typed here is overwritten.
  const applyHealthResult = (r) => {
    if (!r || r.ok === false) {
      const why = {
        cancelled: null, // the user backed out; say nothing
        unreadable: 'That file could not be opened.',
        toolarge: 'That file is too large to open. If your other app can export a shorter period, try that.',
        unrecognised: 'That does not look like a health export. Try the file your other app produced, not a screenshot or a report.',
      }[(r && r.reason) || 'unreadable']
      if (why !== null) setNotice({ title: 'Could not import', message: why || 'That file could not be read.', error: true })
      return
    }
    const wrote = (r.added || 0) + (r.updated || 0)
    const kept = r.keptManual ? ' Your own entries were left as they are.' : ''
    if (!r.read) { setNotice({ title: 'Nothing found', message: 'That file had no temperatures or period days in it.', error: true }); return }
    setNotice({
      title: wrote ? 'Imported' : 'Nothing new to add',
      message: wrote
        ? `Added ${wrote} ${wrote === 1 ? 'entry' : 'entries'} from your file.${kept}`
        : `Everything in that file was already in your log.${kept}`,
    })
  }
  // iOS only. HealthKit cannot tell us a read was DENIED - Apple hides that on
  // purpose - so an empty result says "nothing found", never "you denied us".
  const doAppleImport = async () => {
    setHealthBusy(true)
    try {
      const r = await call('shell:health:importApple', { days: 180 })
      if (!r || r.ok === false) { setNotice({ title: 'Could not import', message: 'Apple Health could not be read on this device.', error: true }); return }
      if (!r.read) { setNotice({ title: 'Nothing found', message: 'No temperatures or period days were found in Apple Health. If you expected some, check PearPetal is allowed to read them in Health, under Sharing.', error: true }); return }
      const wrote = (r.added || 0) + (r.updated || 0)
      const kept = r.keptManual ? ' Your own entries were left as they are.' : ''
      setNotice({
        title: wrote ? 'Imported' : 'Nothing new to add',
        message: wrote
          ? `Added ${wrote} ${wrote === 1 ? 'entry' : 'entries'} from Apple Health.${kept}`
          : `Everything in Apple Health was already in your log.${kept}`,
      })
    } catch { setNotice({ title: 'Could not import', message: 'That import could not be completed.', error: true }) }
    finally { setHealthBusy(false) }
  }
  const doHealthImport = async () => {
    setHealthBusy(true)
    try {
      if (inShell) { applyHealthResult(await call('shell:health:importFile')) } else {
        const input = document.createElement('input'); input.type = 'file'; input.accept = '.xml,.csv,.txt,text/csv,text/xml'
        input.onchange = () => {
          const f = input.files && input.files[0]
          if (!f) { setHealthBusy(false); return }
          const rd = new FileReader()
          rd.onload = async () => {
            try { applyHealthResult(await call('health:importFile', { text: String(rd.result) })) } catch { setNotice({ title: 'Could not import', message: 'That file could not be read.', error: true }) }
            setHealthBusy(false)
          }
          rd.readAsText(f)
        }
        input.click()
        return // the picker is async; busy clears in onload
      }
    } catch { setNotice({ title: 'Could not import', message: 'That import could not be completed.', error: true }) }
    setHealthBusy(false)
  }
  const savedNotice = (r, pw) => setNotice(r?.ok
    ? { title: pw ? 'Encrypted backup saved' : 'Backup saved', message: `Your backup was saved${r.folder ? ` to ${r.folder}` : ''} and checked.${pw ? ' Keep its password safe: it cannot be recovered.' : ''}` }
    : { title: 'Backup not saved', message: 'The file could not be saved there. Your older backups were not changed. Try again, or choose another folder.', error: true })
  const doExport = async () => {
    const pw = exportPw.trim()
    if (exportPw && pw.length < MIN_BACKUP_PASSWORD) { setNotice({ title: 'Password too short', message: `Use ${MIN_BACKUP_PASSWORD} characters or more, or leave it empty to save without a password. Spaces at the start and end do not count.`, error: true }); return }
    if (pw !== exportPw2.trim()) { setNotice({ title: 'Passwords are different', message: 'Type the same password in both fields.', error: true }); return }
    try {
      const data = await call('export:data', pw ? { password: pw } : {})
      const json = JSON.stringify(data, null, 2)
      const filename = `pearpetal-backup-${pw ? 'encrypted-' : ''}${fileStamp()}.json`
      let folder = ''
      if (inShell) {
        const r = await call('shell:export', { filename, json })
        if (r?.canceled) return
        if (!r?.ok) { savedNotice(r); return }
        folder = r.folder
      } else {
        const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
        const a = document.createElement('a'); a.href = url; a.download = filename; a.click(); URL.revokeObjectURL(url)
      }
      setExportPw(''); setExportPw2(''); setShowPw(false)
      savedNotice({ ok: true, folder }, pw)
      haptic('success')
    } catch (e) { if (!/not unlocked/.test(e?.message)) setNotice({ title: 'Backup not saved', message: 'Something went wrong. Your older backups were not changed. Please try again.', error: true }) }
  }
  const Stepper = ({ label, value, def, min, max, field }) => (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
      <span style={{ color: colors.text.secondary, fontSize: 14 }}>{label}</span>
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
        <Btn kind='ghost' style={{ padding: '4px 12px' }} onClick={() => save({ [field]: Math.max(min, (value ?? def) - 1) })}>-</Btn>
        <span style={{ width: 28, textAlign: 'center', color: colors.text.primary, fontWeight: 500 }}>{value ?? def}</span>
        <Btn kind='ghost' style={{ padding: '4px 12px' }} onClick={() => save({ [field]: Math.min(max, (value ?? def) + 1) })}>+</Btn>
      </div>
    </div>
  )
  return (
    <div style={{ maxWidth: 460, margin: '0 auto', padding: spacing.xl, paddingTop: screenPadTop, display: 'flex', flexDirection: 'column', gap: spacing.md }}>
      <div style={{ fontSize: 20, fontWeight: 600, textAlign: 'center' }}>Settings</div>
      {/* Identity stays pinned and open - it is who you are, not a setting you
          go looking for, and it is the one thing a partner sees. */}
      <ProfileCard />

      <SectionLabel>Your cycle</SectionLabel>
      <CollapsibleCard title="What you're tracking for" icon={Target} open={openSection.goal} onToggle={() => toggleSection('goal')}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: spacing.sm }}>
          {GOAL_OPTS.map(([k, l]) => (
            <Chip key={k} active={(prefs.goal || 'track') === k} onClick={() => setGoal({ goal: k })} style={{ width: '100%' }}>{l}</Chip>
          ))}
        </div>
        {goalAsk && <GoalSharingSheet ask={goalAsk} onSave={save} onClose={() => setGoalAsk(null)} />}
        {prefs.goal === 'pregnant'
          ? <PregnancySetup prefs={prefs} save={(patch) => (patch.goal ? setGoal(patch) : save(patch))} />
          : <Explainer>{(GOAL_OPTS.find(([k]) => k === (prefs.goal || 'track')) || [])[2]}</Explainer>}
      </CollapsibleCard>
      <CollapsibleCard title='Cycle lengths' icon={CalendarBlank} open={openSection.lengths} onToggle={() => toggleSection('lengths')}>
        <Stepper label='Average cycle length' value={prefs.avgCycleLength} def={28} min={21} max={60} field='avgCycleLength' />
        <Stepper label='Average period length' value={prefs.avgPeriodLength} def={5} min={2} max={10} field='avgPeriodLength' />
        <Stepper label='Luteal phase length' value={prefs.lutealLength} def={14} min={9} max={18} field='lutealLength' />
        <div style={{ color: colors.text.muted, fontSize: 12 }}>These help predictions before you have logged many cycles. Once you have history, PearPetal learns your real numbers.</div>
      </CollapsibleCard>
      <AppLockCard />
      <CollapsibleCard id='periods-section' title='Your periods' icon={Drop} open={openSection.periods} onToggle={() => toggleSection('periods')}>
        <div style={{ color: colors.text.muted, fontSize: 12 }}>Every period you have logged. These anchor your cycle, so a wrong date changes what PearPetal predicts - correct or remove one here.</div>
        <PeriodHistory onChanged={() => { loadPrefs(); onSaved && onSaved() }} />
      </CollapsibleCard>
      <CollapsibleCard id='health-section' title='Health & birth control' icon={Pill} open={openSection.health} onToggle={() => toggleSection('health')}>
        <div style={{ color: colors.text.muted, fontSize: 12 }}>Conditions that affect your cycle. These stay on your device and are never shared. They widen prediction estimates and tailor the guidance you see. Tap one to see how it changes your estimates.</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: spacing.sm }}>
          {CONDITION_OPTS.map(([k, l]) => {
            const on = (prefs.conditions || []).includes(k)
            return <Chip key={k} active={on} onClick={() => { const cur = prefs.conditions || []; save({ conditions: on ? cur.filter((x) => x !== k) : [...cur, k] }) }} style={{ width: '100%' }}>{l}</Chip>
          })}
        </div>
        {CONDITION_OPTS.filter(([k]) => (prefs.conditions || []).includes(k)).map(([k, l, explain]) => (
          <Explainer key={k} title={`${l}.`}>{explain}</Explainer>
        ))}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, borderTop: `1px solid ${colors.divider}`, paddingTop: spacing.md }}>
          <span style={{ color: colors.text.secondary, fontSize: 14 }}>On hormonal birth control</span>
          <Toggle on={!!prefs.birthControl} label='On hormonal birth control' onClick={() => save({ birthControl: !prefs.birthControl })} />
        </div>
        {prefs.birthControl && <Explainer>On hormonal birth control, ovulation is usually suppressed, so the fertile-window and ovulation estimates may not apply. PearPetal hides them and leads with your period dates.</Explainer>}
      </CollapsibleCard>

      <SectionLabel>How it looks</SectionLabel>
      {/* Theme and flower are one question - "what does the app look like" - so
          they share a section rather than owning two always-open cards. */}
      <CollapsibleCard title='Appearance & your flower' icon={Palette} open={openSection.look} onToggle={() => toggleSection('look')}>
        <ThemeRow themePref={themePref} onTheme={onTheme} />
        <FlowerPicker value={prefs.flower} onPick={pickFlower} />
      </CollapsibleCard>

      <SectionLabel>Alerts & connection</SectionLabel>
      <NotificationsCard />
      <ConnectionCard />

      <SectionLabel>Your data</SectionLabel>
      {dlEnabled && <OldCopyNotice />}
      {dlEnabled && <DevicesCard show={scrollTo === 'devices'} />}
      {/* With the data: a seeder holds a copy of the log, so it sits where people
          look to see what leaves the phone. */}
      <SeederCard />
      <CollapsibleCard title='Backup & restore' icon={Database} open={openSection.data} onToggle={() => toggleSection('data')}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
          <div style={{ color: colors.text.muted, fontSize: 12 }}>Your phone's own backup (iCloud or Google) does <strong style={{ color: colors.text.secondary, fontWeight: 500 }}>not</strong> include your cycle log. That is deliberate: it keeps your log off servers you do not control. A backup you make here is how you keep a copy, and you choose where it goes. A new phone starts empty: link it under Your devices, or import a backup there, before you reset the old one.</div>
          <PasswordField label='Backup password (optional)' value={exportPw} onChange={setExportPw} show={showPw} onShow={setShowPw} autoComplete='new-password' />
          {exportPw && <PasswordField label='Repeat the password' value={exportPw2} onChange={setExportPw2} show={showPw} autoComplete='new-password' />}
          {exportPw && <div style={{ color: colors.text.muted, fontSize: 12 }}>{MIN_BACKUP_PASSWORD} characters or more. A forgotten password cannot be recovered.</div>}
          <div style={{ display: 'flex', gap: spacing.sm }}>
            <Btn onClick={doExport} style={{ flex: 1, minHeight: 44 }}>Export</Btn>
            <Btn kind='ghost' onClick={restore.pick} style={{ flex: 1, minHeight: 44 }}>Import</Btn>
          </div>
          <div style={{ color: colors.text.muted, fontSize: 12 }}>Set a password to save an <strong style={{ color: colors.text.secondary, fontWeight: 500 }}>encrypted</strong> backup; leave it blank for a plain file. Every backup is a new file with the date in its name, so older ones stay as they are. Keep the file somewhere private. Import adds what is missing here and asks before it replaces anything.</div>
          <div style={{ borderTop: `1px solid ${colors.divider}`, paddingTop: spacing.md, display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
            <div style={{ color: colors.text.secondary, fontSize: 14 }}>Bring in from another app</div>
            <div style={{ color: colors.text.muted, fontSize: 12 }}>Have temperatures or period days recorded in another app? Export them there, then pick that file here. It only fills gaps: anything you entered in PearPetal is never changed, and nothing is sent anywhere.</div>
            <Btn kind='ghost' onClick={doHealthImport} disabled={healthBusy} style={{ minHeight: 44 }}>{healthBusy ? 'Reading...' : 'Import from a file'}</Btn>
            {appleHealth && <Btn kind='ghost' onClick={doAppleImport} disabled={healthBusy} style={{ minHeight: 44 }}>{healthBusy ? 'Reading...' : 'Import from Apple Health'}</Btn>}
          </div>
        </div>
      </CollapsibleCard>
      <EraseEverythingCard onBackup={() => setOpenSection((o) => ({ ...o, data: true }))} onErased={onErased} />
      {restore.ui}
      {notice && <Popup title={notice.title} text={notice.message} error={notice.error} onClose={() => setNotice(null)} />}
    </div>
  )
}

// Map the worklet's terse import errors to friendly, non-technical copy. The
// error arrives as a full stack string (the engine serializes err.stack over
// IPC), so match on substrings, and always fall back to a generic line rather
// than surfacing any raw/technical text.
function friendlyImportError (e) {
  const m = (e && e.message) || String(e || '')
  if (m.includes('wrong password')) return { title: 'Wrong password', message: 'This password does not open the backup. Check it and try again.' }
  if (m.includes('corrupt backup') || m.includes('unsupported backup format')) return { title: 'Could not open the backup', message: 'The file may be damaged, or it is not a PearPetal backup.' }
  if (m.includes('not a PearPetal export')) return { title: 'Not a PearPetal backup', message: 'Choose a file that PearPetal saved. Its name starts with pearpetal-backup.' }
  if (m.includes('backup too large')) return { title: 'File too large', message: 'This file is much larger than a PearPetal backup can be, so it was not opened.' }
  return { title: 'Import failed', message: 'Please try again with a PearPetal backup file.' }
}

// What an import did, for the pop-up after it.
function importResult (r) {
  const n = (k, one) => `${k} ${one}${k === 1 ? '' : 's'}`
  const kept = r.clash === 'mine' ? ' Where the two differed, your own entries were kept.' : r.clash === 'backup' ? ' Where the two differed, the backup was used.' : ''
  const what = [r.days && n(r.days, 'day'), r.periods && n(r.periods, 'period')].filter(Boolean)
  if (what.length) return { title: 'Backup imported', message: `${what.join(' and ')} ${r.days + r.periods === 1 ? 'was' : 'were'} added or updated.${kept}` }
  if (r.settings || r.profile) return { title: 'Backup imported', message: `Your settings were updated. All days and periods were already in your log.${kept}` }
  return { title: 'Nothing new to add', message: kept ? 'Your own entries were kept, and there was nothing else to add.' : 'Everything in this backup is already in your log.' }
}

const MIN_BACKUP_PASSWORD = 8 // the engine checks it too
const MAX_BACKUP_BYTES = 20 * 1024 * 1024 // same as in app/index.tsx
// "2026-12-30-1405", for a file name.
function fileStamp () {
  const d = new Date(); const p = (x) => String(x).padStart(2, '0')
  return `${todayIso()}-${p(d.getHours())}${p(d.getMinutes())}`
}

// Importing a backup, the same from Settings and during setup: pick a file, ask for
// its password, ask what to keep where it differs from this phone. Put `ui` on the
// screen and call pick() to begin; onDone gets what import:data answered.
function useBackupImport (onDone) {
  const [locked, setLocked] = useState(null) // an encrypted file, waiting for its password
  const [ask, setAsk] = useState(null) // { data, password, clashes }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [slow, setSlow] = useState(false) // only a long import gets a pop-up of its own
  useEffect(() => { if (!busy) { setSlow(false); return undefined } const t = setTimeout(() => setSlow(true), 1000); return () => clearTimeout(t) }, [busy])
  const run = async (data, password, clash) => {
    setBusy(true)
    try {
      const r = await call('import:data', { data, password, clash })
      setLocked(null); setAsk(r.clashes ? { data, password, clashes: r.clashes } : null)
      if (!r.clashes) await onDone(r)
    } catch (e) { haptic('warn'); setError(friendlyImportError(e)) } finally { setBusy(false) }
  }
  const open = (r) => {
    if (r?.tooLarge) { setError(friendlyImportError('backup too large')); return }
    if (!r?.json) return
    let data
    try { data = JSON.parse(r.json) } catch { setError(friendlyImportError('corrupt backup')); return }
    if (data?.enc) setLocked(data); else run(data)
  }
  const pick = async () => {
    if (typeof window !== 'undefined' && window.ReactNativeWebView) {
      try { open(await call('shell:import')) } catch { setError(friendlyImportError('corrupt backup')) }
      return
    }
    const input = document.createElement('input'); input.type = 'file'; input.accept = 'application/json,.json'
    input.onchange = async () => { const f = input.files && input.files[0]; if (f) open(f.size > MAX_BACKUP_BYTES ? { tooLarge: true } : { json: await f.text() }) }
    input.click()
  }
  const ui = (
    <>
      {locked && <ImportPasswordSheet busy={busy} onSubmit={(pw) => run(locked, pw)} onClose={() => setLocked(null)} />}
      {ask && !slow && <ImportClash clashes={ask.clashes} busy={busy} onSubmit={(clash) => run(ask.data, ask.password, clash)} onClose={() => setAsk(null)} />}
      {slow && <Popup title='Importing your backup' text='This can take a minute for a long log.' busy />}
      {error && <Popup title={error.title} text={error.message} error onClose={() => setError(null)} />}
    </>
  )
  return { pick, open, ui }
}

// Asked when a day, a period or a setting is not the same in the backup and here.
function ImportClash ({ clashes, busy, onSubmit, onClose }) {
  const [keep, setKeep] = useState('mine')
  const n = (k, one) => k ? `${k} ${one}${k === 1 ? '' : 's'}` : null
  const what = [n(clashes.days, 'day'), n(clashes.periods, 'period'), n(clashes.settings, 'setting'), clashes.name && 'your name', clashes.picture && 'your picture'].filter(Boolean)
  const list = what.length > 1 ? `${what.slice(0, -1).join(', ')} and ${what[what.length - 1]}` : what[0]
  const single = what.length === 1 && (clashes.name || clashes.picture || [clashes.days, clashes.periods, clashes.settings].includes(1))
  const option = (k, label, sub) => (
    <button role='radio' aria-checked={keep === k} onClick={() => { haptic('light'); setKeep(k) }} style={{ display: 'flex', alignItems: 'center', gap: spacing.md, minHeight: 44, width: '100%', textAlign: 'left', background: colors.surface.input, border: `1px solid ${keep === k ? colors.primary : colors.edge}`, borderRadius: radius.md, padding: `${spacing.sm}px ${spacing.md}px`, color: colors.text.primary }}>
      <span style={{ flexShrink: 0, width: 20, height: 20, borderRadius: '50%', border: `2px solid ${keep === k ? colors.primary : colors.edge}`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        {keep === k && <span style={{ width: 10, height: 10, borderRadius: '50%', background: colors.primary }} />}
      </span>
      <span><span style={{ display: 'block', fontSize: 15, fontWeight: 500 }}>{label}</span><span style={{ display: 'block', fontSize: 12, color: colors.text.secondary }}>{sub}</span></span>
    </button>
  )
  return (
    <Popup title='Which entries do you want to keep?' busy={busy} confirmLabel='Import' onConfirm={() => onSubmit(keep)} onClose={onClose}
      text={`${list[0].toUpperCase()}${list.slice(1)} ${single ? 'is' : 'are'} different in this backup and on this phone. Everything that is only in the backup is added too.`}>
      <div role='radiogroup' aria-label='Which entries to keep' style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
        {option('mine', 'Keep mine', 'What is on this phone stays as it is.')}
        {option('backup', 'Use the backup', 'It replaces what is different on this phone.')}
      </div>
    </Popup>
  )
}

// The one kind of pop-up (DESIGN-RULES.md, 9 and 10): a centered card with a title,
// centered text and one button, or two of equal size with Cancel on the left. Esc,
// Back and Cancel do the same, Tab stays inside, and focus returns to where it was.
function Popup ({ title, text, error, busy = false, confirmLabel, onConfirm, onClose, children }) {
  const box = useRef(null)
  const close = useRef(null); close.current = () => { if (!busy && onClose) onClose() }
  const id = useId()
  useBackHandler(true, () => close.current())
  useEffect(() => {
    const before = document.activeElement
    box.current?.focus()
    const onKey = (e) => {
      if (!box.current || [...document.querySelectorAll('[data-popup]')].pop() !== box.current) return
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close.current() }
      if (e.key !== 'Tab') return
      const all = [...box.current.querySelectorAll('button:not(:disabled)')]
      const at = all.indexOf(document.activeElement)
      if (!all.length || (e.shiftKey ? at <= 0 : at === all.length - 1 || at < 0)) { e.preventDefault(); (e.shiftKey ? all[all.length - 1] : all[0])?.focus() }
    }
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('keydown', onKey, true); if (before?.isConnected && before !== document.body) before.focus() }
  }, [])
  return createPortal(
    <div style={{ position: 'fixed', inset: 0, zIndex: 80, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: spacing.lg }}>
      <div ref={box} data-popup tabIndex={-1} role={error ? 'alertdialog' : 'dialog'} aria-modal='true' aria-labelledby={id + 't'} aria-describedby={id + 'd'} style={{ ...card, outline: 'none', maxWidth: 400, width: '100%', maxHeight: '100%', overflowY: 'auto', textAlign: 'center', display: 'flex', flexDirection: 'column', gap: spacing.md }}>
        {busy
          ? <span style={{ width: 28, height: 28, margin: '0 auto', borderRadius: '50%', border: `3px solid ${colors.border}`, borderTopColor: colors.primary, animation: 'pearpetal-spin 0.8s linear infinite' }} />
          : !onConfirm && (error ? <WarningCircle size={40} weight='fill' color={colors.error} style={{ margin: '0 auto' }} /> : <CheckCircle size={40} weight='fill' color={colors.success} style={{ margin: '0 auto' }} />)}
        <div id={id + 't'} style={{ color: colors.text.primary, fontSize: 18, fontWeight: 600 }}>{title}</div>
        {text && <div id={id + 'd'} style={{ color: colors.text.secondary, fontSize: 14, lineHeight: 1.5 }}>{text}</div>}
        {children}
        {onClose && (
          <div style={{ display: 'flex', gap: spacing.sm }}>
            <Btn kind={onConfirm ? 'ghost' : 'primary'} disabled={busy} onClick={() => close.current()} style={{ flex: 1, minHeight: 44 }}>{onConfirm ? 'Cancel' : 'OK'}</Btn>
            {onConfirm && <Btn disabled={busy} onClick={onConfirm} style={{ flex: 1, minHeight: 44 }}>{confirmLabel}</Btn>}
          </div>
        )}
      </div>
    </div>,
    document.body
  )
}

// A password field with its own Show button. Two fields can share one: only the field
// that gets onShow has the button.
function PasswordField ({ label, value, onChange, show, onShow, onEnter, ...rest }) {
  return (
    <div style={{ position: 'relative' }}>
      <input
        type={show ? 'text' : 'password'} aria-label={label} placeholder={label} value={value}
        onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && onEnter) onEnter() }}
        autoCapitalize='none' autoCorrect='off' spellCheck={false} {...rest}
        style={{ width: '100%', minHeight: 44, background: colors.surface.input, color: colors.text.primary, border: `1px solid ${colors.edge}`, borderRadius: radius.md, padding: `10px ${onShow ? 52 : 12}px 10px 12px`, fontSize: 16 }}
      />
      {onShow && (
        <button type='button' aria-label={show ? 'Hide password' : 'Show password'} onClick={() => { haptic('light'); onShow(!show) }} style={{ position: 'absolute', right: 0, top: 0, width: 48, height: '100%', minHeight: 44, background: 'none', border: 'none', color: colors.text.secondary, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          {show ? <EyeSlash size={20} /> : <Eye size={20} />}
        </button>
      )}
    </div>
  )
}

// Password prompt for importing an encrypted backup. It stays open on a wrong
// password; the pop-up over it says so.
function ImportPasswordSheet ({ busy, onSubmit, onClose }) {
  const [pw, setPw] = useState('')
  const [show, setShow] = useState(false)
  const go = () => { if (pw && !busy) onSubmit(pw) }
  return (
    <BottomSheet onClose={onClose} locked={busy}>
      {(close) => (
        <div onKeyDown={(e) => { if (e.key === 'Escape') close() }} style={{ display: 'flex', flexDirection: 'column', gap: spacing.md }}>
          <div style={{ fontSize: 16, fontWeight: 600, textAlign: 'center' }}>Encrypted backup</div>
          <div style={{ color: colors.text.secondary, fontSize: 14, textAlign: 'center' }}>Enter the password this backup was saved with.</div>
          <PasswordField label='Backup password' value={pw} onChange={setPw} show={show} onShow={setShow} onEnter={go} autoFocus autoComplete='off' />
          <Btn onClick={go} disabled={!pw || busy} style={{ minHeight: 44 }}>{busy ? 'Opening...' : 'Import'}</Btn>
          <Btn kind='ghost' onClick={close} disabled={busy} style={{ minHeight: 44 }}>Cancel</Btn>
        </div>
      )}
    </BottomSheet>
  )
}

// --- root -------------------------------------------------------------------
// --- About + Bitcoin donation -----------------------------------------------
// Collapsible card: left-aligned phosphor icon + title with a caret, tap to expand.
// Matches PearCircle's Settings list (same treatment as CycleSettings's
// CollapsibleCard). Accordion (one open at a time) is managed by AboutScreen.
function AboutSection ({ title, open, onToggle, children, icon: Icon }) {
  return (
    <div style={{ ...card, padding: 0, overflow: 'hidden' }}>
      <button onClick={() => { haptic('light'); onToggle() }} aria-expanded={open} style={{ width: '100%', background: 'none', border: 'none', padding: `${spacing.md}px ${spacing.base}px`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', color: colors.text.secondary }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, fontSize: 13, fontWeight: 400 }}>
          {Icon ? <Icon size={17} weight='regular' color={colors.text.muted} /> : null}
          {title}
        </span>
        <CaretRight size={15} color={colors.text.muted} weight='regular' style={{ flexShrink: 0, transition: 'transform 0.3s', transform: open ? 'rotate(90deg)' : 'rotate(0deg)' }} />
      </button>
      <div style={{ maxHeight: open ? 640 : 0, overflow: 'hidden', transition: 'max-height 0.35s cubic-bezier(0.4,0,0.2,1)' }}>
        <div style={{ padding: `0 ${spacing.base}px ${spacing.base}px`, display: 'flex', flexDirection: 'column', gap: spacing.sm }}>{children}</div>
      </div>
    </div>
  )
}
function AboutText ({ children }) {
  return <div style={{ color: colors.text.secondary, fontSize: 14, lineHeight: 1.5 }}>{children}</div>
}
function AboutLink ({ onClick, children, primary }) {
  return <Btn kind={primary ? 'primary' : 'ghost'} onClick={onClick} style={{ flex: 1, fontSize: 14 }}>{children}</Btn>
}

// Flower species picker as a bottom sheet, reached from the pill under the dial so
// choosing a flower is not buried in Settings. Same picker widget as Settings.
function FlowerPickerSheet ({ value, onPick, onClose }) {
  return (
    <BottomSheet onClose={onClose}>
      {(close) => (
        <>
          <div style={{ fontSize: 16, fontWeight: 600, textAlign: 'center' }}>Your flower</div>
          <div style={{ color: colors.text.muted, fontSize: 13, textAlign: 'center' }}>The species that blooms on your dial. Private to this device.</div>
          <FlowerPicker value={value} onPick={onPick} />
          <Btn kind='ghost' onClick={close}>Done</Btn>
        </>
      )}
    </BottomSheet>
  )
}

// Explains what the petal dial represents. The dial is a single-cycle, forward-
// looking view (not a whole-history scrubber), which is not self-evident; this is
// reached from a small info icon on the dial card.
function DialInfoSheet ({ onClose }) {
  const Line = ({ children }) => <div style={{ color: colors.text.secondary, fontSize: 14, lineHeight: 1.5 }}>{children}</div>
  return (
    <BottomSheet onClose={onClose}>
      {(close) => (
        <>
          <div style={{ fontSize: 16, fontWeight: 600, textAlign: 'center' }}>How to read your flower</div>
          <Line>One lap of the ring is <b>one cycle</b>. The top is <b>day 1</b> - your last period start - and the highlighted marker is <b>today</b>.</Line>
          <Line>The <b>filled</b> part of the ring is your period, the <b>open</b> part your estimated fertile days.</Line>
          <Line>The flower <b>furls and blooms</b> across the cycle, fullest around <b>ovulation</b>, so a glance tells you roughly where you are.</Line>
          <Line><b>Tap or drag</b> a past day on the ring to open and edit it.</Line>
          <Line>Tap the <b>flower's centre</b> to jump back to today.</Line>
          <Line>The dial shows your <b>current</b> cycle only. To browse other months or your history, switch to <b>Month</b> view.</Line>
          <Btn kind='ghost' onClick={close}>Got it</Btn>
        </>
      )}
    </BottomSheet>
  )
}

// Add / adjust a period span (start + optional end) via native date pickers.
// Calls the existing period:set; the projection (dial, next-period, calendar) then
// recomputes on refresh. A period start also anchors the cycle, so setting the last
// period here is the direct way to correct "day N" without logging flow day-by-day.
// Adds a period, or edits one that is already logged. `editing` carries the row
// being changed; its start is sent as `from` so the worklet MOVES that row rather
// than writing a second one - the row is keyed by its start date, which is how a
// mistyped start used to become permanent.
function PeriodSheet ({ defaultStart, editing, onClose, onSaved }) {
  const [start, setStart] = useState(editing?.start || defaultStart || todayIso())
  const [end, setEnd] = useState(editing?.end || '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const movedStart = !!editing && start !== editing.start
  const field = { background: colors.surface.input, color: colors.text.primary, border: `1px solid ${colors.edge}`, borderRadius: radius.md, padding: `8px 10px`, fontSize: 16 }
  return (
    <BottomSheet onClose={onClose}>
      {(close) => {
        const save = async () => {
          if (!start) { setErr('Pick a start date.'); return }
          if (end && end < start) { setErr('End date is before the start date.'); return }
          setBusy(true); setErr('')
          try {
            await call('period:log', { start, end: end || null, from: editing?.start, today: todayIso() })
            haptic('success'); onSaved && onSaved(start); close()
          } catch (e) { setErr(e.message || 'Could not save.'); setBusy(false) }
        }
        return (
          <>
            <div style={{ fontSize: 16, fontWeight: 600, textAlign: 'center' }}>{editing ? 'Edit period' : 'Period dates'}</div>
            <div style={{ color: colors.text.muted, fontSize: 13, textAlign: 'center' }}>When did your last period start? Leave the end blank if it is ongoing. Those days are logged with a medium flow - tap any day afterward to adjust the amount.</div>
            <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md }}>
              <span style={{ color: colors.text.secondary, fontSize: 14 }}>Start</span>
              <input type='date' value={start} max={todayIso()} onChange={(e) => setStart(e.target.value)} style={field} />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md }}>
              <span style={{ color: colors.text.secondary, fontSize: 14 }}>End <span style={{ color: colors.text.muted }}>(optional)</span></span>
              <input type='date' value={end} min={start} max={todayIso()} onChange={(e) => setEnd(e.target.value)} style={field} />
            </label>
            {movedStart && (
              <div style={{ color: colors.text.muted, fontSize: 12, textAlign: 'center', lineHeight: 1.5 }}>
                Moving the start date re-logs this period on the new dates. Days inside it go back to a medium flow, so any amounts you set by hand will need setting again.
              </div>
            )}
            {err && <div style={{ color: colors.warn, fontSize: 13, textAlign: 'center' }}>{err}</div>}
            <Btn onClick={save} disabled={busy} style={{ opacity: busy ? 0.6 : 1 }}>{busy ? 'Saving…' : 'Save'}</Btn>
            <Btn kind='ghost' onClick={close}>Cancel</Btn>
          </>
        )
      }}
    </BottomSheet>
  )
}

// A tap-to-copy address row that flashes "Copied" for 1.6s. Copies via the
// WebView clipboard (same path as the invite-code copy elsewhere), falling back
// to the share sheet if the clipboard API is unavailable.
function CopyField ({ value, hint }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      haptic('light'); setCopied(true); setTimeout(() => setCopied(false), 1600)
    } catch { call('shell:share', { text: value }).catch(() => {}) }
  }
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, background: colors.surface.input, border: `1px solid ${colors.border}`, borderRadius: radius.lg, padding: `${spacing.sm + 2}px ${spacing.md}px`, minHeight: DONATE_OPTION_MIN_H, boxSizing: 'border-box' }}>
        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: MONO, fontSize: 13, color: colors.text.primary }}>{value}</span>
        <button onClick={copy} style={{ flexShrink: 0, background: 'transparent', border: 'none', cursor: 'pointer', fontSize: 13, fontWeight: 500, color: copied ? colors.success : colors.primary, display: 'flex', alignItems: 'center', gap: 4 }}>
          {copied ? <><CheckCircle size={14} weight='fill' /> Copied</> : 'Copy'}
        </button>
      </div>
      {hint && <p style={{ color: colors.text.muted, fontSize: 12, margin: `${spacing.xs}px 0 0`, lineHeight: 1.5, textAlign: 'center' }}>{hint}</p>}
    </div>
  )
}

// BTC donation sheet (always a chooser). `detected` reflects whether an installed
// app claims the lightning: scheme. When true the hero is a one-tap handoff to that
// wallet; either way the sheet offers copy-to-paste addresses (Lightning + optional
// on-chain) and the Strike QR/browser page, plus an install list when no wallet was
// detected. Fiat is handled by the separate USD button, so this stays BTC-only.
function DonationSheet ({ detected = false, onClose }) {
  const primaryBtn = { width: '100%', padding: `${spacing.md}px ${spacing.base}px`, minHeight: DONATE_OPTION_MIN_H, boxSizing: 'border-box', background: colors.primary, color: colors.text.onPrimary, border: 'none', borderRadius: radius.lg, cursor: 'pointer', fontSize: 15, fontWeight: 500, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: spacing.sm }
  const secLabel = { color: colors.text.secondary, fontSize: 13, fontWeight: 500, margin: `${spacing.lg}px 0 ${spacing.sm}px`, textAlign: 'center' }
  const body = { color: colors.text.secondary, fontSize: 14, lineHeight: 1.6 }
  return (
    <BottomSheet onClose={onClose}>
      {(close) => (
        <div style={{ maxHeight: '78vh', overflowY: 'auto' }}>
          <div style={{ fontSize: 18, fontWeight: 600, color: colors.text.primary, marginBottom: spacing.xs, textAlign: 'center', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: spacing.sm }}>
            <Lightning size={18} weight='fill' /> Bitcoin Lightning <Lightning size={18} weight='fill' />
          </div>
          <p style={{ ...body, marginBottom: spacing.base, textAlign: 'center' }}>
            Support PearPetal with Bitcoin over Lightning (fast and low-fee){BTC_ONCHAIN_ADDRESS ? ' or on-chain' : ''}.
          </p>

          {detected && (
            <>
              <button onClick={() => { haptic('light'); openUrl('lightning:' + LIGHTNING_ADDRESS); close() }} style={primaryBtn}>
                <Lightning size={16} weight='fill' /> Open in your Lightning wallet <Lightning size={16} weight='fill' />
              </button>
              <p style={{ ...body, textAlign: 'center', margin: `${spacing.base}px 0 0` }}>or use another method:</p>
            </>
          )}

          <p style={{ ...secLabel, marginTop: detected ? spacing.base : spacing.md }}>Lightning address</p>
          <CopyField value={LIGHTNING_ADDRESS} hint='Paste into any Lightning, ecash or web wallet.' />

          <div style={{ marginTop: spacing.base }}>
            <button onClick={() => { haptic('light'); openUrl(STRIKE_TIP_URL); close() }} style={primaryBtn}>
              <Lightning size={16} weight='fill' /> Show a QR / pay in a browser <Lightning size={16} weight='fill' />
            </button>
            <p style={{ color: colors.text.muted, fontSize: 12, margin: `${spacing.xs}px 0 0`, textAlign: 'center', lineHeight: 1.5 }}>Scan from another device or on desktop.</p>
          </div>

          {BTC_ONCHAIN_ADDRESS && (
            <>
              <p style={secLabel}>On-chain Bitcoin</p>
              <CopyField value={BTC_ONCHAIN_ADDRESS} hint='On-chain BTC. Higher fees, so Lightning is cheaper for small tips.' />
            </>
          )}

          {!detected && (
            <>
              <p style={{ ...body, textAlign: 'center', margin: `${spacing.lg}px 0 ${spacing.sm}px` }}>Don't have a Lightning wallet?</p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm + 2 }}>
                {LIGHTNING_WALLETS.map((w) => (
                  <button key={w.name} onClick={() => { haptic('light'); openUrl(w.url) }} style={{ background: colors.surface.input, border: `1px solid ${colors.border}`, borderRadius: radius.lg, padding: `${spacing.sm + 2}px ${spacing.base}px`, minHeight: DONATE_OPTION_MIN_H, boxSizing: 'border-box', display: 'flex', alignItems: 'center', gap: spacing.md, cursor: 'pointer', width: '100%', textAlign: 'left' }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 14, fontWeight: 500, color: colors.text.primary }}>{w.name}</div>
                      <div style={{ fontSize: 12, color: colors.text.muted }}>{w.desc}</div>
                    </div>
                    <ArrowSquareOut size={14} weight='regular' color={colors.text.muted} />
                  </button>
                ))}
              </div>
              <p style={{ ...body, textAlign: 'center', marginTop: spacing.base, marginBottom: 0 }}>After installing, return here and tap Bitcoin again.</p>
            </>
          )}

          <Btn kind='ghost' onClick={close} style={{ marginTop: spacing.lg, width: '100%' }}>Close</Btn>
        </div>
      )}
    </BottomSheet>
  )
}

// What's new (../proposals/2026-12-22-whats-new.md in the suite folder): the
// notes since the last version this phone saw, once after an update, and every
// version from About. whats-new.json is written by scripts/release.sh,
// whatsNew.js decides what to show.
const WHATS_NEW_KEY = 'pearpetal:whatsNewSeen'
function readWhatsNew (used) {
  if (SCREENSHOT_SCENE != null) return null
  try {
    const seen = localStorage.getItem(WHATS_NEW_KEY)
    const next = whatsNew(RELEASE_NOTES, { version: APP_VERSION, seen, used })
    if (!next.sections && next.seen) localStorage.setItem(WHATS_NEW_KEY, next.seen)
    return next.sections
  } catch { return null }
}

function NoteSections ({ sections }) {
  return sections.map((s) => (
    <div key={s.title}>
      <div style={{ fontSize: 16, fontWeight: 600, textAlign: 'center', color: colors.primary, margin: `${spacing.md}px 0 ${spacing.sm}px` }}>{s.title}</div>
      <ul style={{ margin: 0, paddingLeft: 20, color: colors.text.secondary, fontSize: 14, lineHeight: 1.5 }}>
        {s.items.map((item, i) => (
          <li key={i} style={{ marginBottom: spacing.sm }}>
            {boldParts(item).map((p, j) => p.bold ? <span key={j} style={{ color: colors.text.primary, fontWeight: 600 }}>{p.text}</span> : p.text)}
          </li>
        ))}
      </ul>
    </div>
  ))
}

function WhatsNewModal ({ sections, all = false, onClose }) {
  useBackHandler(true, onClose)
  // Seen once it is on screen.
  useEffect(() => { try { localStorage.setItem(WHATS_NEW_KEY, APP_VERSION) } catch {} }, [])
  return (
    <div onClick={(e) => { if (e.target === e.currentTarget) onClose() }} style={{ position: 'fixed', inset: 0, zIndex: 60, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: spacing.xl }}>
      <div role='dialog' aria-label="What's new in PearPetal" style={{ background: colors.surface.card, border: `1px solid ${colors.border}`, borderRadius: radius.xl, padding: spacing.xl, maxWidth: 360, width: '100%', maxHeight: '80vh', display: 'flex', flexDirection: 'column' }}>
        <div style={{ fontSize: 20, fontWeight: 600, textAlign: 'center', color: colors.text.primary }}>What's new in PearPetal</div>
        <div style={{ overflowY: 'auto', minHeight: 0, margin: `${spacing.sm}px 0 ${spacing.lg}px` }}>
          {all
            ? RELEASE_NOTES.map((e) => (
              <div key={e.version} style={{ marginBottom: spacing.lg }}>
                <div style={{ fontSize: 18, fontWeight: 600, textAlign: 'center', color: colors.text.primary, marginTop: spacing.md }}>{e.version}</div>
                <NoteSections sections={e.sections} />
              </div>
            ))
            : <NoteSections sections={sections} />}
        </div>
        <Btn onClick={onClose}>OK</Btn>
      </div>
    </div>
  )
}

// Two-week donation nudge (suite pattern). Shown once ever; the caller gates it
// off on iOS (App Store 3.1.1) and marks it shown as soon as it surfaces.
function DonationReminderModal ({ open, onDonate, onDismiss }) {
  useBackHandler(open, onDismiss)
  if (!open) return null
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 60, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: spacing.xl }}>
      <div style={{ background: colors.surface.card, border: `1px solid ${colors.border}`, borderRadius: radius.xl, padding: spacing.xl, maxWidth: 360, width: '100%', textAlign: 'center', display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
        <div style={{ fontSize: 40 }}>⚡</div>
        <div style={{ fontSize: 20, fontWeight: 600, color: colors.text.primary }}>Enjoying PearPetal?</div>
        <div style={{ color: colors.text.secondary, fontSize: 14, lineHeight: 1.5, marginBottom: spacing.sm }}>PearPetal is free and open source, with no ads, accounts, or subscriptions. If it has brought you value, consider sending a little back to support development.</div>
        <Btn onClick={onDonate}>Support development</Btn>
        <Btn kind='ghost' onClick={onDismiss}>Maybe later</Btn>
        <button onClick={onDismiss} style={{ marginTop: spacing.xs, background: 'none', border: 'none', color: colors.text.muted, fontSize: 14, cursor: 'pointer' }}>Already donated ✓</button>
      </div>
    </div>
  )
}

function AboutScreen ({ onClose }) {
  // The BTC button always opens the donation chooser (never auto-fires into an
  // installed wallet), so a donor who prefers on-chain, or whose web/ecash wallet
  // the scheme probe missed, always has a path. `detected` only decides whether the
  // sheet leads with a one-tap wallet handoff or the install list.
  const [donateSheet, setDonateSheet] = useState(null) // null | { detected }
  const [allNotes, setAllNotes] = useState(false)
  const [open, setOpen] = useState(null)
  const toggle = (id) => setOpen((o) => (o === id ? null : id))
  const donateBTC = async () => {
    let detected = false
    try { const r = await call('shell:canOpenURL', { url: 'lightning:test' }); detected = !!r?.can } catch {}
    setDonateSheet({ detected })
  }
  const share = () => { const p = call('shell:share', { title: 'PearPetal', text: 'PearPetal - a private, peer-to-peer cycle tracker. No account, no server.\n\nhttps://peerloomllc.com/pearpetal/' }); if (p && p.catch) p.catch(() => {}) }
  return (
    <div style={{ maxWidth: 460, margin: '0 auto', padding: spacing.xl, paddingTop: screenPadTop, display: 'flex', flexDirection: 'column', gap: spacing.md }}>
      <div style={{ fontSize: 20, fontWeight: 600, textAlign: 'center' }}>About</div>
      <div style={{ textAlign: 'center' }}>
        <Wordmark size={28} />
        <div style={{ color: colors.text.muted, fontSize: 14, marginTop: spacing.xs }}>Private cycle tracking. No account, no server.</div>
      </div>

      <div style={{ background: colors.surface.input, border: `1px solid ${colors.border}`, borderRadius: radius.lg, padding: spacing.base, color: colors.text.secondary, fontSize: 13, lineHeight: 1.5 }}>
        <span style={{ fontWeight: 600, color: colors.text.primary }}>Not medical advice.</span> PearPetal gives calendar-based estimates for your information only. It is not a medical device and not contraception. Do not rely on it to prevent pregnancy, and talk to a healthcare provider for medical decisions.
      </div>

      <AboutSection title='How it works' icon={Info} open={open === 'how'} onToggle={() => toggle('how')}>
        <AboutText>PearPetal keeps your cycle on your own devices and syncs it peer-to-peer over the Hypercore Protocol - no account, no server, no cloud, no data collection. You choose exactly what a partner sees; your full log and notes never leave your devices.</AboutText>
        <AboutLink onClick={() => openUrl('https://pears.com/')}>Learn about P2P ↗</AboutLink>
      </AboutSection>

      <AboutSection title='Support development' icon={Heart} open={open === 'support'} onToggle={() => toggle('support')}>
        <AboutText>PearPetal is free and open source. If it brings you value, consider sending a little back.</AboutText>
        <div style={{ display: 'flex', gap: spacing.sm }}>
          <AboutLink primary onClick={donateBTC}>⚡ Bitcoin ⚡</AboutLink>
          <AboutLink onClick={() => openUrl(BUYMEACOFFEE_URL)}>$ USD $</AboutLink>
        </div>
      </AboutSection>

      <AboutSection title='Learn about Bitcoin' icon={CurrencyBtc} open={open === 'btc'} onToggle={() => toggle('btc')}>
        <AboutText>New to Bitcoin? The Satoshi Nakamoto Institute has a free, concise crash course on how it works and why it matters.</AboutText>
        <AboutLink onClick={() => openUrl('https://nakamotoinstitute.org/crash-course/')}>Bitcoin Crash Course ↗</AboutLink>
      </AboutSection>

      <AboutSection title='Open source' icon={Code} open={open === 'oss'} onToggle={() => toggle('oss')}>
        <AboutText>PearPetal is open source under the MIT license. Read the code, file an issue, or contribute.</AboutText>
        <AboutLink onClick={() => openUrl('https://github.com/peerloomllc/pearpetal')}>View on GitHub ↗</AboutLink>
      </AboutSection>

      <AboutSection title='Share the app' icon={ShareNetwork} open={open === 'share'} onToggle={() => toggle('share')}>
        <AboutText>Know someone who'd want a private, serverless cycle tracker? Share PearPetal.</AboutText>
        <AboutLink onClick={share}>Share PearPetal</AboutLink>
      </AboutSection>

      <AboutSection title='Contact' icon={EnvelopeSimple} open={open === 'contact'} onToggle={() => toggle('contact')}>
        <div style={{ display: 'flex', gap: spacing.sm }}>
          <AboutLink onClick={() => openUrl('mailto:peerloomllc@proton.me?subject=%5BPearPetal%5D%20Feedback')}>Email</AboutLink>
          <AboutLink onClick={() => openUrl('https://github.com/peerloomllc/pearpetal/issues')}>Issue</AboutLink>
        </div>
      </AboutSection>

      <div style={{ textAlign: 'center', color: colors.text.muted, fontSize: 13 }}>
        v{APP_VERSION} · <button onClick={() => setAllNotes(true)} style={{ background: 'none', border: 'none', padding: '8px 4px', color: colors.primary, font: 'inherit', cursor: 'pointer' }}>What's new</button>
      </div>
      {allNotes && <WhatsNewModal all onClose={() => setAllNotes(false)} />}

      {donateSheet && <DonationSheet detected={donateSheet.detected} onClose={() => setDonateSheet(null)} />}
    </div>
  )
}

// Persistent bottom navigation (owner mode). Phosphor glyph + label per tab, with a
// top accent line on the active tab. Sits above the home-indicator via the
// safe-bottom inset. The active tab fills its glyph for extra weight.
const NAV_TABS = [
  { key: 'main', label: 'Cycle', Icon: Flower },
  { key: 'share', label: 'Share', Icon: ShareNetwork },
  { key: 'settings', label: 'Settings', Icon: Gear },
  { key: 'about', label: 'About', Icon: Info },
]
// A viewer (partner) has no cycle of their own and cannot share, so their shell is
// Shared (the cycles shared with them) / Settings / About.
const VIEWER_NAV_TABS = [
  { key: 'main', label: 'Shared', Icon: Flower },
  { key: 'settings', label: 'Settings', Icon: Gear },
  { key: 'about', label: 'About', Icon: Info },
]
function BottomNav ({ active, onTab, tabs = NAV_TABS }) {
  const theme = useContext(ThemeContext)
  const activeIndex = Math.max(0, tabs.findIndex((t) => t.key === active))
  const pct = 100 / tabs.length // tab width (owner has 4 tabs, viewer 3)
  return (
    <div style={{ position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 40, display: 'flex', background: theme === 'light' ? 'rgba(253,247,249,0.94)' : 'rgba(20,15,17,0.94)', backdropFilter: 'blur(12px)', WebkitBackdropFilter: 'blur(12px)', borderTop: `1px solid ${colors.border}`, paddingBottom: 'var(--pear-safe-bottom)' }}>
      {/* A single accent that slides to the active tab (centered over it). */}
      <div style={{ position: 'absolute', top: 0, height: 2, width: 26, borderRadius: 2, background: colors.primary, left: `calc(${(activeIndex + 0.5) * pct}% - 13px)`, transition: 'left 280ms cubic-bezier(0.4,0,0.2,1)' }} />
      {tabs.map((t) => {
        const on = active === t.key
        const Icon = t.Icon
        return (
          <button key={t.key} onClick={() => { haptic('light'); onTab(t.key) }} aria-current={on ? 'page' : undefined} style={{ flex: 1, background: 'none', border: 'none', padding: `${spacing.sm}px 0`, cursor: 'pointer', position: 'relative', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, color: on ? colors.primary : colors.text.muted, transition: 'color 240ms' }}>
            <span style={{ display: 'flex', transform: on ? 'scale(1.12)' : 'scale(1)', transition: 'transform 220ms cubic-bezier(0.2,0.8,0.2,1)' }}>
              <Icon size={22} weight={on ? 'fill' : 'regular'} />
            </span>
            <span style={{ fontSize: 12, fontWeight: on ? 600 : 400 }}>{t.label}</span>
          </button>
        )
      })}
    </div>
  )
}

// --- boot states ------------------------------------------------------------
// What the app shows before it knows who this device is. It used to show a bare
// empty div, which is indistinguishable from a broken app: no wordmark, no
// spinner, no nav. The spinner is delayed so a normal fast boot still goes
// straight to the real screen with no flash of loading chrome.
function BootSplash () {
  const [slow, setSlow] = useState(false)
  useEffect(() => { const t = setTimeout(() => setSlow(true), 700); return () => clearTimeout(t) }, [])
  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: spacing.base, opacity: slow ? 1 : 0, transition: 'opacity 300ms ease' }}>
      <span style={{ width: 22, height: 22, borderRadius: '50%', border: `2px solid ${colors.border}`, borderTopColor: colors.primary, animation: 'pearpetal-spin 0.8s linear infinite' }} />
      <div style={{ color: colors.text.muted, fontSize: 13 }}>Opening your cycle…</div>
    </div>
  )
}

// The engine did not answer. Anything is better than the blank screen this
// replaces: say what happened in plain words, offer a retry, and show the raw
// reason underneath so a support message can quote it.
function BootError ({ detail, onRetry }) {
  const [busy, setBusy] = useState(false)
  const retry = async () => { setBusy(true); try { await onRetry() } finally { setBusy(false) } }
  return (
    <div style={{ maxWidth: 460, margin: '0 auto', padding: spacing.xl, paddingTop: screenPadTop, display: 'flex', flexDirection: 'column', gap: spacing.base }}>
      <div style={{ fontSize: 20, fontWeight: 600, color: colors.text.primary }}>PearPetal could not start</div>
      <div style={{ color: colors.text.secondary, fontSize: 14, lineHeight: 1.6 }}>
        Something went wrong while opening your cycle data, so there is nothing to show yet. Nothing has been lost: your data is still on this phone.
      </div>
      <Btn onClick={retry} disabled={busy}>{busy ? 'Trying…' : 'Try again'}</Btn>
      <div style={{ color: colors.text.muted, fontSize: 13, lineHeight: 1.6 }}>
        If it keeps happening, fully close the app and open it again. Still stuck? Send us the line below and we will fix it.
      </div>
      {detail && (
        <pre style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', background: colors.surface.card, border: `1px solid ${colors.border}`, borderRadius: radius.lg, padding: spacing.md, color: colors.text.muted, font: '12px/1.5 ui-monospace, monospace' }}>{detail}</pre>
      )}
    </div>
  )
}

export default function App () {
  const [mode, setMode] = useState(null) // null (loading) | 'onboard' | 'setup' | 'owner' | 'viewer'
  const [screen, setScreen] = useState('main') // 'main' | 'devices' | 'share'
  const [partnerGroup, setPartnerGroup] = useState(null)
  const [date, setDate] = useState(todayIso())
  const [days, setDays] = useState([])
  const [notedDates, setNotedDates] = useState(() => new Set())
  const [pred, setPred] = useState(null)
  const [flower, setFlower] = useState('rose')
  const [notice, setNotice] = useState('')
  const [bootError, setBootError] = useState('')
  const [donateReminder, setDonateReminder] = useState(false)
  // The notes to show after an update, or null. Decided once, by where the first
  // start lands: a phone that was in use goes straight to its cycle.
  const [newNotes, setNewNotes] = useState(null)
  const notesRead = useRef(false)
  useEffect(() => {
    if (notesRead.current || mode === null || mode === 'error') return
    notesRead.current = true
    setNewNotes(readWhatsNew(mode === 'owner' || mode === 'viewer'))
  }, [mode])
  // Removed on another of the person's devices (device:status), shown on the
  // main screen so a removed device does not look like it still saves.
  const [removedHere, setRemovedHere] = useState(false)
  const [periodSheet, setPeriodSheet] = useState(false)
  const [daySheet, setDaySheet] = useState(false)
  const dayToPeriod = useRef(false) // day sheet -> period sheet handoff, run on the day sheet's close
  const [dialInfo, setDialInfo] = useState(false)
  const [flowerSheet, setFlowerSheet] = useState(false)
  const [recentsOpen, setRecentsOpen] = useState(false) // Recents is collapsed by default (declutter the main page)
  // Theme: `themePref` is the user's choice (dark/light/system), `theme` the
  // resolved dark|light that drives CSS + the flower palette. main.jsx already
  // applied the saved pref pre-paint; keep React in sync so flowers re-render.
  const [themePref, setThemePref] = useState(() => loadThemePref())
  const [theme, setThemeResolved] = useState(() => resolveTheme(loadThemePref()))
  const changeTheme = (pref) => { setThemePref(pref); setThemeResolved(applyThemePref(pref)); haptic('light') }
  useEffect(() => {
    if (themePref !== 'system') return undefined
    // Re-apply through applyThemePref so the OS flip re-stamps data-theme on <html>
    // (which drives the CSS-var colours), not just the React theme state.
    return onSystemThemeChange(() => setThemeResolved(applyThemePref('system')))
  }, [themePref])
  // Tell the shell our resolved theme so it persists it and paints the pre-JS
  // background to match on the next cold start (no dark flash for light users).
  useEffect(() => { call('shell:theme', { theme }).catch(() => {}) }, [theme])
  // Android hardware/gesture Back: pop the in-app stack instead of exiting. The
  // shell consumes Back only while canBack is true (shell:navState) and emits a
  // 'back' event we handle here, closing the topmost overlay / walking screens ->
  // main; at the root (main, nothing open) canBack is false so Back exits normally.
  // Overlays (bottom sheets, scanner, onboarding sub-mode) self-register a dismiss
  // handler; App handles the rest (partner view, owner sub-screen -> main).
  const backHandlers = useRef([])
  const [backCount, setBackCount] = useState(0)
  const registerBack = useCallback((fn) => {
    backHandlers.current.push(fn); setBackCount(backHandlers.current.length)
    return () => { const i = backHandlers.current.indexOf(fn); if (i >= 0) backHandlers.current.splice(i, 1); setBackCount(backHandlers.current.length) }
  }, [])
  const backCtx = useMemo(() => ({ register: registerBack }), [registerBack])
  const canBack = !!(backCount > 0 || partnerGroup || ((mode === 'owner' || mode === 'viewer') && screen !== 'main'))
  useEffect(() => { call('shell:navState', { canBack }).catch(() => {}) }, [canBack])
  useEffect(() => on('back', () => {
    for (let i = backHandlers.current.length - 1; i >= 0; i--) { if (backHandlers.current[i]()) return } // deepest overlay first
    if (partnerGroup) return setPartnerGroup(null)
    if ((mode === 'owner' || mode === 'viewer') && screen !== 'main') return setScreen('main')
  }), [partnerGroup, mode, screen])
  const [settingsAnchor, setSettingsAnchor] = useState(null) // e.g. 'health' -> scroll there on open
  const [picked, setPicked] = useState(null) // from a file picker that outlived the page
  const [cycleView, setCycleView] = useState(() => { try { return localStorage.getItem('pearpetal:cycleView') === 'calendar' ? 'calendar' : 'dial' } catch { return 'dial' } })
  const setView = (v) => { setCycleView(v); try { localStorage.setItem('pearpetal:cycleView', v) } catch {} }
  // The summary's "Your cycles" row reads its number from HERE, not from
  // pred.cycleLen. pred.cycleLen is clamped to 21..60 before the dial predicts
  // from it, so on a short cycle the row said "Usually 21 days" while the history
  // screen said 18 - the two surfaces disagreeing about her own cycles, which is
  // the one thing this feature must never do.
  const [history, setHistory] = useState(null)
  const [erased, setErased] = useState(null) // set once, terminal: the app has no data left
  const [calMonth, setCalMonth] = useState(() => monthStart(todayIso()))
  const [calDir, setCalDir] = useState(1) // slide direction for the month transition
  const goMonth = (n) => { setCalDir(n); setCalMonth((cur) => shiftMonthIso(cur, n)) }
  const goToday = () => { const t = monthStart(todayIso()); setCalDir(t < calMonth ? -1 : 1); setCalMonth(t); setDate(todayIso()) }

  const daysByIso = useMemo(() => Object.fromEntries(days.map((d) => [d.date, d])), [days])

  // A failed read keeps what is already on screen and tries again a few seconds
  // later. Seen once on an iPhone SE right after deleting the old unencrypted copy
  // (2026-10-13): a cold start showed Today as "Nothing logged" until the app was
  // reopened, though the log was intact. A failure used to land as an empty list,
  // and nothing asked again until the next change. See TODO.md.
  const refreshSeq = useRef(0)
  const retryTimer = useRef(null)
  useEffect(() => () => { if (retryTimer.current) clearTimeout(retryTimer.current) }, [])
  const refresh = useCallback(async (attempt) => {
    if (!Number.isInteger(attempt)) attempt = 0 // also passed as onSaved, with its own arguments
    const seq = ++refreshSeq.current
    if (retryTimer.current) { clearTimeout(retryTimer.current); retryTimer.current = null }
    let failed = false
    const miss = () => { failed = true; return undefined }
    const [d, pr, p, h, n] = await Promise.all([call('day:getAll').catch(miss), call('cycle:prediction').catch(miss), call('prefs:get').catch(() => null), call('cycle:history').catch(miss), call('share:notedDates').catch(() => undefined)])
    if (seq !== refreshSeq.current) return
    if (d !== undefined) setDays(d)
    if (pr !== undefined) setPred(pr)
    if (h !== undefined) setHistory(h)
    if (n !== undefined) setNotedDates(new Set(n?.dates || []))
    if (p && p.flower) setFlower(p.flower) // keep the dial's flower in sync when prefs change (incl. synced from another device)
    if (failed && attempt < 4) retryTimer.current = setTimeout(() => { retryTimer.current = null; refreshRef.current(attempt + 1) }, 3000)
  }, [])
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh

  // ONE call, and it decides everything the first paint needs.
  //
  // This used to swallow its own failure (`.catch(() => ({ hasBase: false }))`)
  // and then await partner:list before it could tell a viewer from a fresh
  // install. Both were fatal: mode stays null until boot() finishes, and mode null
  // renders an empty background with no bottom nav, so a single call that never
  // came back left the app blank with nothing to tap and no way to reach About.
  // partner:list does base.update() per shared base, which waits on a peer, so a
  // viewer whose partner was offline could sit there forever. cycle:status now
  // carries the partner count and reads only local state, and a failure lands on a
  // screen that says so and offers Retry.
  const boot = useCallback(async () => {
    let s
    try {
      s = await call('cycle:status')
    } catch (e) {
      setBootError(e?.message || String(e))
      setMode('error')
      return
    }
    setBootError('')
    if (s.hasBase) {
      setMode('owner')
      call('prefs:get').then((p) => setFlower(p.flower || 'rose')).catch(() => {})
      // Fire-and-forget: publishing this device's roster entry appends to the
      // personal base and is not something the first paint should wait behind.
      call('device:publish').catch(() => {})
      refresh()
      return
    }
    setMode(s.partners > 0 ? 'viewer' : 'onboard')
  }, [refresh])

  useEffect(() => { boot() }, [boot])
  useEffect(() => on('group:updated', () => { if (mode === 'owner') refresh() }), [mode, refresh])
  // The notes switch lives on the Share tab, and flipping it does not always fire
  // group:updated here, so re-read the marks on the way back to the cycle.
  useEffect(() => {
    if (mode !== 'owner' || screen !== 'main') return undefined
    let dead = false
    call('share:notedDates').then((n) => { if (!dead) setNotedDates(new Set(n?.dates || [])) }).catch(() => {})
    return () => { dead = true }
  }, [mode, screen])

  // Screenshot mode: once booted into owner, open the screen/sheet this scene
  // wants (see screenshot-fixtures.js) so each capture lands on the right frame.
  const shotApplied = useRef(false)
  useEffect(() => {
    if (SCREENSHOT_SCENE == null || shotApplied.current || mode !== 'owner') return
    shotApplied.current = true
    const r = SCREENSHOT_ROUTE || {}
    if (r.view) setView(r.view)
    if (r.screen) setScreen(r.screen)
    if (r.partner) setPartnerGroup(r.partner)
    if (r.sheet === 'flower') setFlowerSheet(true)
    if (r.sheet === 'period') setPeriodSheet(true)
  }, [mode])

  // Invite deep link: the shell forwards the opened URL (https://peerloomllc.com/
  // petal/link|join#<blob> or pear://pearpetal/link|join?...). Route by path -
  // /link adds THIS device to a cycle, /join opens a partner's shared cycle - then
  // re-boot into the right mode. Errors (e.g. already tracking) surface as a notice.
  const [askLink, setAskLink] = useState(null) // the code, while asking before it links
  const openInvite = useCallback(async (method, inviteKey) => {
    try {
      const r = await call(method, { inviteKey })
      if (r?.cancelled) return
      haptic('success'); await boot()
      if (r?.waiting) setNotice('Their cycle opens once they have PearPetal open too.')
    } catch (e) { setNotice(e?.message || 'Could not open that invite.') }
  }, [boot])
  useEffect(() => on('deeplink:invite', async ({ url }) => {
    const key = parseInvite(url)
    if (!key) { setNotice('That invite link looks empty or malformed.'); return }
    if (!isLinkInvite(url)) return openInvite('partner:join', key)
    // A phone with a log of its own cannot link: link:join says so.
    if ((await call('cycle:status').catch(() => null))?.hasBase) return openInvite('link:join', key)
    setAskLink(key)
  }), [openInvite])
  useEffect(() => on('shell:picked', (d) => { setPicked(d); setScreen('settings') }), [])
  // A deep link can swap in a fresh WebView while link:join is still running, so
  // the reply above may never arrive. Re-boot when the worklet reports the pair
  // instead (see pairedReboot.js).
  useEffect(() => on('paired', (data) => { if (rebootAfterPaired(mode, data)) boot() }), [mode, boot])
  useEffect(() => { if (!notice) return undefined; const t = setTimeout(() => setNotice(''), 5000); return () => clearTimeout(t) }, [notice])

  // Two-week donation nudge: once the owner is set up, check the device-local due
  // flag once and show the modal a single time ever (mark shown as soon as it
  // surfaces). Never crosses the wire.
  useEffect(() => {
    if (mode !== 'owner') return undefined
    let done = false
    call('donation:status', {}).then((s) => {
      if (!done && s?.due) { setDonateReminder(true); call('donation:dismiss', {}).catch(() => {}) }
    }).catch(() => {})
    return () => { done = true }
  }, [mode])

  // Own devices: name this one after its model, and notice if it was removed.
  useEffect(() => {
    if (mode !== 'owner') return undefined
    const tick = () => {
      nameSelfOnce()
      call('device:status').then((r) => setRemovedHere(!!r?.removed)).catch(() => {})
    }
    const first = setTimeout(tick, 4000)
    const iv = setInterval(tick, 30000)
    const off = on('group:updated', tick)
    return () => { clearTimeout(first); clearInterval(iv); off() }
  }, [mode])

  let content
  // Before everything else: there is nothing left to render from.
  if (erased) content = <ErasedScreen filesGone={erased.filesGone} viewer={erased.viewer} />
  else if (mode === null) content = <BootSplash />
  else if (mode === 'error') content = <BootError detail={bootError} onRetry={() => { setMode(null); boot() }} />
  else if (mode === 'onboard') content = <Onboarding onReady={boot} onViewerReady={boot} onStartSetup={() => setMode('setup')} />
  else if (mode === 'setup') content = <SetupWizard onDone={boot} />
  else if (partnerGroup) content = <PartnerView groupId={partnerGroup} onClose={() => setPartnerGroup(null)} onLeft={() => { setPartnerGroup(null); boot() }} />
  else if (mode === 'viewer') {
    if (screen === 'settings') content = <ViewerSettings themePref={themePref} onTheme={changeTheme} onErased={setErased} />
    else if (screen === 'about') content = <AboutScreen onClose={() => setScreen('main')} />
    else content = <ViewerHome onOpenPartner={setPartnerGroup} onBecomeOwner={async () => { try { await call('cycle:create'); setScreen('main'); setMode('setup') } catch (e) { setNotice(e?.message || 'Could not start tracking.') } }} />
  }
  else if (screen === 'share') content = <Sharing onClose={() => setScreen('main')} onOpenPartner={setPartnerGroup} />
  else if (screen === 'settings') content = <CycleSettings onClose={() => setScreen('main')} onSaved={refresh} onFlower={setFlower} scrollTo={settingsAnchor} onScrolled={() => setSettingsAnchor(null)} themePref={themePref} onTheme={changeTheme} onErased={setErased} picked={picked} onPickedDone={() => setPicked(null)} />
  else if (screen === 'about') content = <AboutScreen onClose={() => setScreen('main')} />
  else if (screen === 'history') content = <CycleHistory onClose={() => setScreen('main')} onEditPeriods={() => { setSettingsAnchor('periods'); setScreen('settings') }} />
  else content = (
    <div style={{ maxWidth: 460, margin: '0 auto', padding: spacing.xl, paddingTop: screenPadTop, display: 'flex', flexDirection: 'column', gap: spacing.lg }}>
      {removedHere && (
        <div style={{ ...card, color: colors.warn, fontSize: 14, textAlign: 'center', lineHeight: 1.5 }}>
          This device was removed from your PearPetal on another device, so it cannot save anything. Use your other device.
        </div>
      )}
      {pred?.pregnancy?.active ? (
        <PregnancyView preg={pred.pregnancy} flower={flower} onSettings={() => setScreen('settings')} />
      ) : (
        <>
          {/* The toggle floats in the card's top band rather than taking a row of
              its own: the dial card already has empty space above the ring (the
              flower thumb + info button sit there), so this costs no height. It is
              positioned against the wrapper, not either card, so it does not move
              or remount when you switch views - only the card under it changes.
              key forces a remount so the fade replays on each toggle, softening the
              height change between the (taller) dial and the calendar. */}
          <div style={{ position: 'relative' }}>
            {/* Inset from both edges rather than centred at a fixed width, so the
                toggle can never overlap the flower thumb or the info button that
                share this band. See TOGGLE_SIDE_CLEAR. */}
            <div style={{ position: 'absolute', top: spacing.md, left: TOGGLE_SIDE_CLEAR, right: TOGGLE_SIDE_CLEAR, zIndex: 2, display: 'flex', justifyContent: 'center' }}>
              <ViewToggle value={cycleView} onChange={setView} />
            </div>
            <div key={cycleView} style={{ animation: 'pearpetal-fade 220ms ease' }}>
              {cycleView === 'calendar'
                ? <MonthCalendar monthIso={calMonth} dir={calDir} pred={pred} daysByIso={daysByIso} selected={date} today={todayIso()} onPick={setDate} onPrev={() => goMonth(-1)} onNext={() => goMonth(1)} onToday={goToday} />
                : <CycleSummary pred={pred} today={todayIso()} dayText={(d) => dayWords(d, { pred, row: daysByIso[d], today: todayIso() })} flower={flower} onSettings={() => setScreen('settings')} onConditions={() => { setSettingsAnchor('health'); setScreen('settings') }} onScrub={(date) => { if (date <= todayIso()) setDate(date) }} selected={date} onEditPeriod={() => setPeriodSheet(true)} onInfo={() => setDialInfo(true)} onFlowerTap={() => setFlowerSheet(true)} onHistory={() => setScreen('history')} historyStats={history?.stats} />}
            </div>
          </div>
        </>
      )}
      <DaySummaryBar date={date} row={daysByIso[date]} noteShared={notedDates.has(date)} onOpen={() => setDaySheet(true)} />
      {((!pred?.pregnancy?.active && cycleView === 'calendar') || !days.length) ? null : (
        <CollapsibleCard title={`Recent days (${days.length})`} open={recentsOpen} onToggle={() => setRecentsOpen((o) => !o)}>
          <RecentDays days={days} notedDates={notedDates} onPick={setDate} />
        </CollapsibleCard>
      )}
    </div>
  )

  // No nav once the data is gone: every tab it offers reads from a store that no
  // longer exists, so tapping one would show an empty Settings page or a dial with
  // nothing in it, right after telling the person everything was erased.
  const showNav = !erased && !partnerGroup && (mode === 'owner' || mode === 'viewer')
  const navTabs = mode === 'viewer' ? VIEWER_NAV_TABS : NAV_TABS
  const navActive = (mode === 'viewer' ? ['settings', 'about'] : ['share', 'settings', 'about']).includes(screen) ? screen : 'main'
  return (
    <ThemeContext.Provider value={theme}>
     <BackContext.Provider value={backCtx}>
      <div style={showNav ? { paddingBottom: 'calc(64px + var(--pear-safe-bottom))' } : undefined}>{content}</div>
      <LinkConfirm />
      {askLink && <AskLink onLink={() => openInvite('link:join', askLink)} onClose={() => setAskLink(null)} />}
      {mode === 'owner' && !erased && <NewDevices onShow={() => { setPartnerGroup(null); setSettingsAnchor('devices'); setScreen('settings') }} />}
      {showNav && <BottomNav active={navActive} onTab={setScreen} tabs={navTabs} />}
      {/* Not over anything else that is open: it waits. */}
      {newNotes && showNav && screen === 'main' && !periodSheet && !daySheet && !dialInfo && !flowerSheet && <WhatsNewModal sections={newNotes} onClose={() => setNewNotes(null)} />}
      <DonationReminderModal open={donateReminder && !newNotes} onDonate={() => { setDonateReminder(false); setScreen('about') }} onDismiss={() => setDonateReminder(false)} />
      {periodSheet && <PeriodSheet defaultStart={pred?.known && pred.daysUntilNextPeriod > 0 ? addDaysIso(todayIso(), -((pred.dayOfCycle || 1) - 1)) : todayIso()} onClose={() => setPeriodSheet(false)} onSaved={(start) => { setView('dial'); setDate(start <= todayIso() ? start : todayIso()); refresh() }} />}
      {/* A ref, not state: BottomSheet's close captures onClose at click time, so a
          state flag set in the same handler would still read stale here. */}
      {daySheet && <DayEditorSheet date={date} setDate={setDate} onSaved={refresh} onEditPeriod={() => { dayToPeriod.current = true }}
        onClose={() => { setDaySheet(false); if (dayToPeriod.current) { dayToPeriod.current = false; setPeriodSheet(true) } }} />}
      {dialInfo && <DialInfoSheet onClose={() => setDialInfo(false)} />}
      {flowerSheet && <FlowerPickerSheet value={flower} onPick={(key) => { setFlower(key); call('prefs:set', { flower: key }).catch(() => {}); haptic('light') }} onClose={() => setFlowerSheet(false)} />}
      {notice && (
        <div onClick={() => setNotice('')} style={{ position: 'fixed', left: 12, right: 12, bottom: `calc(16px + 64px + var(--pear-safe-bottom))`, zIndex: 50, background: colors.surface.card, border: `1px solid ${colors.border}`, borderRadius: radius.lg, padding: spacing.md, color: colors.text.primary, fontSize: 13, boxShadow: '0 6px 24px rgba(0,0,0,0.4)' }}>
          {notice}
        </div>
      )}
     </BackContext.Provider>
    </ThemeContext.Provider>
  )
}
