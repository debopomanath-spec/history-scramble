# HISTORY SCRAMBLE

**THINK FAST. ORDER HISTORY.**

Real-time multiplayer chronology game for 2–4 players.

## Run locally

Requires Node.js 22.5 or newer.

```bash
npm install
npm start
```

Open `http://localhost:3000`.

## Deploy

This app uses WebSockets and includes a Dockerfile. Use a Node or container host with WebSocket support, such as Render or Railway.

Set `PORT=3000` and, for persistent SQLite storage, set `DB_PATH` to a writable persistent path.
