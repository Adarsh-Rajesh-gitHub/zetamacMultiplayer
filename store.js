'use strict';

// Run history persistence (Firestore).
//
// Configured with either FIREBASE_SERVICE_ACCOUNT (the service-account JSON as
// a single-line string, which is what Render's env var UI wants) or
// GOOGLE_APPLICATION_CREDENTIALS (a path to that JSON on disk, easier locally).
// With neither set, every call is a no-op so the game still runs — useful for
// local dev and so a bad credential can never take the site down.

let db = null;
let status = 'disabled';
let detail = 'no credentials configured';

function init() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  const keyPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (!raw && !keyPath) return;

  let appMod, firestoreMod;
  try {
    appMod = require('firebase-admin/app');
    firestoreMod = require('firebase-admin/firestore');
  } catch (e) {
    status = 'error';
    detail = 'firebase-admin is not installed (run npm install)';
    return;
  }

  try {
    let credential;
    let projectId = process.env.FIREBASE_PROJECT_ID || undefined;
    if (raw) {
      const parsed = JSON.parse(raw);
      // Env var UIs commonly turn the private key's real newlines into "\n".
      if (typeof parsed.private_key === 'string') {
        parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
      }
      credential = appMod.cert(parsed);
      projectId = projectId || parsed.project_id;
    } else {
      credential = appMod.applicationDefault();
      // Pull the project id out of the key file so Firestore never has to guess.
      try {
        projectId = projectId
          || JSON.parse(require('fs').readFileSync(keyPath, 'utf8')).project_id;
      } catch (e) { /* fall back to whatever the SDK can infer */ }
    }
    const app = appMod.initializeApp({ credential, projectId });
    db = firestoreMod.getFirestore(app);
    status = 'ready';
    detail = `project ${projectId || 'default'}`;
  } catch (e) {
    db = null;
    status = 'error';
    detail = e.message;
  }
}

init();
console.log(status === 'ready'
  ? `[store] Firestore enabled (${detail})`
  : `[store] run history not persisted — ${detail}`);

function storeStatus() {
  return { status, detail };
}

// Returns the new document id, or null when storage is off / the write failed.
// Never throws: losing a practice log should not break the results screen.
async function saveRun(run) {
  if (!db) return null;
  try {
    const ref = await db.collection('runs').add(run);
    return ref.id;
  } catch (e) {
    console.error('[store] saveRun failed:', e.message);
    return null;
  }
}

module.exports = { saveRun, storeStatus };
