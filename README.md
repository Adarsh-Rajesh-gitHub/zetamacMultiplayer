# Zetamac Multiplayer

A faithful clone of the [zetamac](https://arithmetic.zetamac.com/) arithmetic
game, plus real-time multiplayer rooms where you and your friends race the same
game and a running scoreboard keeps track of who's winning.

- **Solo:** exact zetamac — same settings (addition / subtraction / multiplication
  / division with the same default ranges), same durations, auto-advancing answers.
- **Multiplayer:** create a room, share the code (or invite link), everyone races
  together. Live scores appear across the top during the race, and cumulative
  standings (points, wins, best score) persist in the room across rounds.

## Game modes

Pick a mode on the home screen:

- **Arithmetic (zetamac):** the original speed game described above.
- **Probability (AMC / AIME / Green Book):** pre-loaded competition probability
  problems rendered with KaTeX. Choose a difficulty (Easy = grades 1–3, Medium =
  4–6, Hard = 7–10 on a 1–10 human scale). One problem at a time; you must stay on
  a problem **30 seconds** before **Skip** unlocks. Each round is **5 minutes** and
  whoever solves the most wins. Answers are free-response and accept fractions,
  decimals, or integers (multiple-choice problems are graded on the correct value).
  The results page keeps the score-over-time graph and additionally lists the
  problems each player skipped, by title.

### Problem set & attribution

Problems live in [`public/data/probability.json`](public/data/probability.json)
(`{ id, source, title, statement, answer, answerValue, difficulty, tier }`). Each
was read and graded 1–10 per the difficulty rubric above.

The same file also has a `retired` array: problems that were once in `problems`
and were pulled back out as off-target for quant-trading OA/interview prep. Each
carries a one-line `removedReason`. The game only ever reads `problems` — the
`retired` list exists so the history is visible and they don't get re-added.

- **AIME** problems are verbatim from an open dataset, titled by year/part/number.
- **Green Book** problems are transcribed from *A Practical Guide to Quantitative
  Finance Interviews* © Xinfeng Zhou (the repo owner's personal copy — the PDF is
  **gitignored and never redistributed**).
- **AMC 12:** verbatim, exactly-titled AMC 12 probability problems are hard to
  source programmatically (AoPS blocks scraping; the MATH dataset is gated), so the
  set is currently anchored by Green Book + AIME. To add AMC 12 problems, drop them
  into `probability.json` following the same schema.

AMC & AIME problems are © the Mathematical Association of America (MAA), included
here for personal/educational practice only.

## Run locally

```bash
npm install
npm start
# open http://localhost:3000
```

To race a friend on the same machine/network you can open two browser tabs, but
to play with someone remote you need to deploy (below) — WebSockets need a real
host.

## Run history (Firebase)

Every finished run — solo or multiplayer, either mode — is POSTed to
`/api/runs` and written to a Firestore collection called `runs`.

- **Arithmetic** runs store just the name, score, duration and timestamps.
- **Probability** runs additionally store **every problem the player saw**, in
  order, each with an outcome of `solved`, `skipped`, or `timeout` (`timeout` is
  whatever was still on screen when the clock ran out). Each entry carries the
  problem's id, title, source, tier, difficulty and how long it was on screen.

Each probability run doc also has flat `seenProblemIds` / `solvedProblemIds` /
`failedProblemIds` arrays, so `array-contains` can answer "which runs did I miss
the drunk-passenger problem in?" without unpacking every entry.

Answer checking happens in the browser, so this is self-reported. That's fine
for a personal practice log; don't treat it as tamper-proof.

### Setup

1. Create a project at <https://console.firebase.google.com> and enable
   **Firestore Database** (production mode is fine — only the server writes).
2. **Project settings → Service accounts → Generate new private key.** This
   downloads a JSON file. Never commit it; `.gitignore` already covers the usual
   filenames.
3. Point the server at it:

   ```bash
   # locally — path to the file
   export GOOGLE_APPLICATION_CREDENTIALS=/absolute/path/to/serviceAccount.json
   npm start
   ```

   ```bash
   # hosted — paste the file's contents as one line into an env var
   FIREBASE_SERVICE_ACCOUNT={"type":"service_account","project_id":"...",...}
   ```

   On Render: **Environment → Add Environment Variable**, key
   `FIREBASE_SERVICE_ACCOUNT`, value the whole JSON blob.

With neither variable set the app runs normally and simply doesn't persist
anything — handy for local dev. `GET /healthz` reports which state you're in:

```json
{ "ok": true, "store": { "status": "ready", "detail": "project my-project" } }
```

### Reading it back

In the Firestore console, or with any client:

```js
// every run for one player, newest first
db.collection('runs').where('clientId', '==', id).orderBy('recordedAt', 'desc');

// runs where a specific problem was missed
db.collection('runs').where('failedProblemIds', 'array-contains', 'gb-drunk-passenger-p62');
```

## Deploy (free) — Render

1. Push this repo to GitHub (already at `Adarsh-Rajesh-gitHub/zetamacMultiplayer`).
2. Go to <https://dashboard.render.com> → **New** → **Web Service** → connect the repo.
3. Render auto-detects `render.yaml`. Otherwise set:
   - **Runtime:** Node
   - **Build command:** `npm install`
   - **Start command:** `node server.js`
   - **Plan:** Free
4. To keep run history, add the `FIREBASE_SERVICE_ACCOUNT` env var (see
   [Run history](#run-history-firebase)). Without it the app still works, it
   just doesn't record anything — Render's free tier has an ephemeral disk, so
   there's nowhere local to write.
5. Deploy. You'll get a URL like `https://zetamac-multiplayer.onrender.com`.
6. Share that URL with a friend, click **Create room**, send them the invite link
   (or the 4-letter code), and race.

> Note: Render's free tier sleeps after inactivity, so the first load after a
> while takes ~30s to wake up.

## Deploy (free) — Railway

1. <https://railway.app> → **New Project** → **Deploy from GitHub repo**.
2. Railway detects Node and runs `npm install` then `npm start`.
3. Under the service **Settings → Networking**, generate a public domain.
4. Share the domain and race.

## How multiplayer works

- One server (`server.js`) runs Express + Socket.IO and serves the frontend from
  `public/`.
- Each player gets a persistent `clientId` (localStorage), so standings survive
  reconnects.
- The host starts a race; the server schedules a synchronized start (3-2-1),
  everyone plays the same duration with the same settings (independent problem
  streams, like real zetamac), and scores are compared at the end.
- After each race, players are placed (ties allowed). Points = `N - place + 1`
  (1st place earns the most). Points, first-place **wins**, and **best** score
  accumulate in the room's standings.
