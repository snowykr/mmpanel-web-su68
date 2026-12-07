// Studio reads the keyboard by itself: when it opens with a keyboard, when a
// granted SU68 appears, and (in later steps) after a write that was not
// confirmed and when the window regains focus. `?autoread=0` (URL only, nothing
// stored) turns all of that off and keeps every read on its button; the browser
// tests run with it by default, as they do with `?autosave=0`.
export function autoReadEnabled(search = location.search) {
  return new URLSearchParams(search).get('autoread') !== '0';
}
