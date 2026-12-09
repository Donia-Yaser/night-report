// App version. CHANGE THIS NUMBER EVERY TIME YOU PUBLISH A NEW VERSION.
// Phones compare it with what they have and offer "تحديث متاح".
// Shown in Settings, so you can check which version Ahmed has.
// (Used by both the page and the service worker, sw.js.)
const APP_VERSION = "1.3.0";
// Re-publishing under the same version number? Raise this so phones still
// get the update (it only changes the cache name, not the version shown).
const APP_BUILD = 1;
