// Where expo-router goes when the system hands the app a link.
//
// Every route in app/ besides the shell (link, join, screenshot, +not-found)
// only redirects home. On a WARM link that redirect mounts a second shell
// screen with a fresh WebView, and the page that was running is gone along
// with whatever it was waiting on. Seen 2026-12-04 on an emulator: a phone
// linked by deep link stayed on the welcome screen, and the "already
// tracking" error from a second link never showed. So a warm link does not
// navigate at all. app/index.tsx's own Linking listener hands the link to the
// running page instead, as it always has.
//
// A COLD link is left alone: nothing is running yet, and the shell reads the
// launch URL itself (Linking.getInitialURL).
function routeForSystemLink (path, initial) {
  return initial ? path : null
}

module.exports = { routeForSystemLink }
