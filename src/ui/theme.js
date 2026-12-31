// PearPetal design tokens. Suite conventions (CSS variables under [data-theme],
// spacing/radius scales), with a soft floral palette (rose primary) instead of
// PearList's green. Dark is the default. Font is Manrope (embedded via fonts.js),
// matching the rest of the PeerLoom suite: body weight 300, headings 500/600.

import { FONT_CSS } from './fonts.js'

export const FONT = "'Manrope', -apple-system, BlinkMacSystemFont, sans-serif"
export const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace'

export const spacing = { xs: 4, sm: 8, md: 12, base: 16, lg: 20, xl: 24, xxl: 32, xxxl: 48 }
export const radius = { sm: 4, md: 8, lg: 10, xl: 14, sheet: 20, full: 9999 }

const v = (n) => `var(--color-${n})`
export const colors = {
  primary: v('primary'), primaryDark: v('primary-dark'), accent: v('accent'),
  error: v('error'), warn: v('warn'), success: v('success'),
  text: { primary: v('text-primary'), secondary: v('text-secondary'), muted: v('text-muted'), onPrimary: v('text-on-primary') },
  surface: { base: v('surface-base'), card: v('surface-card'), elevated: v('surface-elevated'), input: v('surface-input') },
  border: v('border'), edge: v('edge'), divider: v('divider'), track: v('track'),
  period: v('period'), periodSoft: v('period-soft'), onPeriod: v('on-period'),
  // Flow intensity ramp (menstrual reds), reused by the day log dots.
  flow: { spotting: '#e8a0b0', light: '#e06377', medium: '#c8384f', heavy: '#96122b' },
  onFlow: { spotting: '#2a1119', light: '#2a1119', medium: '#ffffff', heavy: '#ffffff' },
}

const THEME_VARS = `
:root, :root[data-theme="dark"]{
  --color-primary:#e8859b; --color-primary-dark:#c85c74; --color-accent:#c9a0d8;
  --color-error:#f05c59; --color-warn:#ffb74d; --color-success:#7ec77a;
  --color-text-primary:#f4eef0; --color-text-secondary:#c6b8bd; --color-text-muted:#978b90; --color-text-on-primary:#2a1119;
  --color-surface-base:#140f11; --color-surface-card:#211a1d; --color-surface-elevated:#2c2328; --color-surface-input:#241c20;
  --color-border:#42353a; --color-divider:#352a2e; --color-track:#4a3b41; --color-edge:#846974; --color-period:#e8718a; --color-period-soft:rgba(232,113,138,0.3); --color-on-period:#2a1119;
}
:root[data-theme="light"]{
  --color-primary:#b63d58; --color-primary-dark:#a63e57; --color-accent:#8a5aa0;
  --color-error:#c62828; --color-warn:#945d0c; --color-success:#2c7730;
  --color-text-primary:#241a1d; --color-text-secondary:#5a4a4f; --color-text-muted:#72656a; --color-text-on-primary:#ffffff;
  --color-surface-base:#faf4f5; --color-surface-card:#ffffff; --color-surface-elevated:#f2e9eb; --color-surface-input:#f3eaec;
  --color-border:#e2d3d7; --color-divider:#ece0e3; --color-track:#d8c7cc; --color-edge:#a37b87; --color-period:#c8384f; --color-period-soft:rgba(200,56,79,0.25); --color-on-period:#ffffff;
}`

const RESET = `
:root{--pear-safe-top:env(safe-area-inset-top,0px);--pear-safe-bottom:env(safe-area-inset-bottom,0px);--pear-safe-left:env(safe-area-inset-left,0px);--pear-safe-right:env(safe-area-inset-right,0px)}
*,*::before,*::after{box-sizing:border-box}
*{-webkit-tap-highlight-color:transparent;-webkit-user-select:none;user-select:none}
html,body,#root{height:100%;margin:0}
/* scrollIntoView keeps clear of the status bar (top) and the fixed bottom nav
   (bottom), so an expanded section is never tucked behind the nav bar. */
html,body,#root{scroll-padding-top:calc(var(--pear-safe-top) + 8px);scroll-padding-bottom:calc(76px + var(--pear-safe-bottom))}
html,body,#root{background:var(--color-surface-base)}
body{color:var(--color-text-primary);font-family:${FONT};font-weight:300;-webkit-font-smoothing:antialiased}
input::placeholder,textarea::placeholder{color:var(--color-text-muted);opacity:1}
input,textarea{-webkit-user-select:text;user-select:text;font-size:16px;min-height:44px;font-family:${FONT};font-weight:300}
button{font-family:${FONT};cursor:pointer;min-width:44px;min-height:44px;transition:transform 120ms cubic-bezier(0.2,0,0,1)}
button:active{transform:scale(0.97)}
@keyframes pearpetal-spin{to{transform:rotate(360deg)}}
@keyframes pearpetal-fade{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
/* Month change: the two months travel as one strip - the outgoing month slides
   fully out while the incoming one slides in behind it, clipped by the container.
   Deliberately NO opacity fade: fading them through each other superimposes two
   sets of dates mid-travel, which reads as ghosting. They never overlap. */
@keyframes pearpetal-month-in-r{from{transform:translateX(100%)}to{transform:none}}
@keyframes pearpetal-month-in-l{from{transform:translateX(-100%)}to{transform:none}}
@keyframes pearpetal-month-out-l{from{transform:none}to{transform:translateX(-100%)}}
@keyframes pearpetal-month-out-r{from{transform:none}to{transform:translateX(100%)}}
@keyframes pearpetal-sheet-up{from{transform:translateY(100%)}to{transform:none}}
@keyframes pearpetal-sheet-down{from{transform:none}to{transform:translateY(100%)}}
@keyframes pearpetal-overlay-in{from{opacity:0}to{opacity:1}}
@keyframes pearpetal-overlay-out{from{opacity:1}to{opacity:0}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:1ms!important;animation-iteration-count:1!important;transition-duration:1ms!important}}
`

export function injectGlobalStyles () {
  if (typeof document === 'undefined') return
  if (document.getElementById('pearpetal-styles')) return
  const el = document.createElement('style')
  el.id = 'pearpetal-styles'
  el.textContent = FONT_CSS + THEME_VARS + RESET
  document.head.appendChild(el)
}

// The stored value is a PREFERENCE: 'dark' | 'light' | 'system'. 'system' follows
// the OS via matchMedia; dark is the default. resolveTheme collapses a pref to the
// concrete 'dark'/'light' that drives the data-theme attribute (and the flowers).
const THEME_KEY = 'pearpetal:theme'
// The RN shell injects the real OS colour scheme as window.__pearColorScheme
// (reliable on Android, where the WebView's prefers-color-scheme is not). Prefer
// it; fall back to matchMedia for the browser preview; default to dark on error.
function systemIsDark () {
  try {
    const s = typeof window !== 'undefined' ? window.__pearColorScheme : null
    if (s === 'dark' || s === 'light') return s === 'dark'
    return typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches
  } catch { return true }
}
export function resolveTheme (pref) {
  if (pref === 'system') return systemIsDark() ? 'dark' : 'light'
  return pref === 'light' ? 'light' : 'dark'
}
export function loadThemePref () {
  try { const s = localStorage.getItem(THEME_KEY); if (s === 'light' || s === 'dark' || s === 'system') return s } catch {}
  return 'system'
}
// Apply a preference: stamp the resolved theme on <html> and persist the pref.
// Returns the resolved 'dark'/'light'.
export function applyThemePref (pref) {
  const resolved = resolveTheme(pref)
  if (typeof document !== 'undefined') document.documentElement.setAttribute('data-theme', resolved)
  try { localStorage.setItem(THEME_KEY, pref) } catch {}
  return resolved
}
// Subscribe to OS light/dark changes (only meaningful while the pref is 'system').
// Listens for the shell's injected `pearcolorscheme` event (Android-reliable) and,
// as a browser-preview fallback, matchMedia. Returns an unsubscribe fn.
export function onSystemThemeChange (cb) {
  const cleanups = []
  try {
    if (typeof window !== 'undefined') {
      const h = () => cb(window.__pearColorScheme === 'light' ? 'light' : 'dark')
      window.addEventListener('pearcolorscheme', h)
      cleanups.push(() => window.removeEventListener('pearcolorscheme', h))
    }
  } catch {}
  try {
    const mq = matchMedia('(prefers-color-scheme: dark)')
    const h = () => cb(mq.matches ? 'dark' : 'light')
    mq.addEventListener ? mq.addEventListener('change', h) : mq.addListener(h)
    cleanups.push(() => { mq.removeEventListener ? mq.removeEventListener('change', h) : mq.removeListener(h) })
  } catch {}
  return () => { for (const fn of cleanups) fn() }
}
// Back-compat helpers (pre-paint boot + any direct callers).
export function setTheme (mode) { applyThemePref(mode === 'light' ? 'light' : 'dark') }
export function loadTheme () { return resolveTheme(loadThemePref()) }
