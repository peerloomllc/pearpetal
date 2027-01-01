// Expo config plugin: Android keeps no picture of the app for the app switcher.
//
// Android 13 and newer can be told not to take one. Before that, the window is marked
// secure while it is not in front. Screenshots the person takes inside the app keep
// working on both.
//
// Opened straight from PearPetal, the app switcher shows the running app, which is not
// paused: its window only loses the focus. app/index.tsx then puts its cover up
// (pearpetal:front). Not in split screen, where both apps are in use, and not for a date
// or time window, which is PearPetal's own.
//
// A plugin because android/ is regenerated on every prebuild.

const { withMainActivity } = require('expo/config-plugins')

const ON_CREATE = `    super.onCreate(null)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) setRecentsScreenshotEnabled(false)
  }

  override fun onPause() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    super.onPause()
  }

  override fun onResume() {
    super.onResume()
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) tellFront(true) else checkFront()
  }

  // Split screen starts from the app switcher, so the cover is up by then.
  override fun onMultiWindowModeChanged(isInMultiWindowMode: Boolean, newConfig: Configuration) {
    super.onMultiWindowModeChanged(isInMultiWindowMode, newConfig)
    if (isInMultiWindowMode) tellFront(true)
  }

  private fun tellFront(front: Boolean) {
    reactHost?.currentReactContext?.emitDeviceEvent("pearpetal:front", front)
  }

  // A date or time window gets the focus a moment after this one loses it, and the app
  // switcher can be opened from there too. Before Android 10 it cannot be told apart.
  private fun checkFront() {
    window.decorView.postDelayed({
      val own = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) WindowInspector.getGlobalWindowViews().find { it.hasWindowFocus() } else null
      if (own == null) tellFront(isInMultiWindowMode || window.decorView.hasWindowFocus())
      else if (own !== window.decorView) own.viewTreeObserver.addOnWindowFocusChangeListener { if (it) tellFront(true) else checkFront() }
    }, 100)
  }
`

module.exports = (config) => withMainActivity(config, (cfg) => {
  let src = cfg.modResults.contents
  if (src.includes('setRecentsScreenshotEnabled')) return cfg
  const out = src
    .replace('import android.os.Bundle\n', 'import android.content.res.Configuration\nimport android.os.Bundle\nimport android.view.WindowManager\nimport android.view.inspector.WindowInspector\n')
    .replace('    super.onCreate(null)\n  }\n', ON_CREATE)
  if (!out.includes('setRecentsScreenshotEnabled') || !out.includes('import android.view.WindowManager')) throw new Error('with-android-no-recents-picture: MainActivity looks different, update this plugin')
  cfg.modResults.contents = out
  return cfg
})
