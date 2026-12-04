// Should the app re-read its mode when the worklet says this phone was paired?
//
// A new phone links by deep link. On Android the link opens the /link route,
// which redirects to the shell, and that mounts a fresh WebView. The old page
// was the one waiting on link:join, so its reply has nowhere to go and the new
// page never re-boots: the phone stays on the welcome screen even though it is
// linked (seen 2026-12-04 on an emulator). The worklet still sends `paired` to
// whatever page is open, so the open page re-boots on that.
//
// Only the new phone (role 'secondary') needs it, and only while it is not
// already showing a cycle. Plain values, so the rule is testable without
// rendering.

function rebootAfterPaired (mode, data) {
  if (data && data.role === 'primary') return false
  return mode !== 'owner'
}

module.exports = { rebootAfterPaired }
