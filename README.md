# Zetamac Multiplayer

A faithful clone of the [zetamac](https://arithmetic.zetamac.com/) arithmetic
game, plus real-time multiplayer rooms where you and your friends race the same
game and a running scoreboard keeps track of who's winning.

- **Solo:** exact zetamac — same settings (addition / subtraction / multiplication
  / division with the same default ranges), same durations, auto-advancing answers.
- **Multiplayer:** create a room, share the code (or invite link), everyone races
  together. Live scores appear across the top during the race, and cumulative
  standings (points, wins, best score) persist in the room across rounds.

## Run locally

```bash
npm install
npm start
# open http://localhost:3000
```

To race a friend on the same machine/network you can open two browser tabs, but
to play with someone remote you need to deploy (below) — WebSockets need a real
host.

## Deploy (free) — Render

1. Push this repo to GitHub (already at `Adarsh-Rajesh-gitHub/zetamacMultiplayer`).
2. Go to <https://dashboard.render.com> → **New** → **Web Service** → connect the repo.
3. Render auto-detects `render.yaml`. Otherwise set:
   - **Runtime:** Node
   - **Build command:** `npm install`
   - **Start command:** `node server.js`
   - **Plan:** Free
4. Deploy. You'll get a URL like `https://zetamac-multiplayer.onrender.com`.
5. Share that URL with a friend, click **Create room**, send them the invite link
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
