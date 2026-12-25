# Krikbuzz Live
Node, Express, ws, Postgres, plain HTML client.

## Run
    npm install
    DATABASE_URL=postgres://... JWT_SECRET=long-random-string npm start
    BASE_URL=http://localhost:3000 npm test

Optional: ADMIN_EMAIL, ADMIN_PASSWORD (creates the admin); LLM_URL (OpenAI-compatible chat completions URL), LLM_KEY, LLM_MODEL.

## Deploy
Render Blueprint (render.yaml) with a Neon Postgres database. Health check: /api/health.

## Design
- Reconnect: live messages are queued while missed balls are read from Postgres, then duplicates are skipped by seq.
- No invented stats: the LLM only picks a question type; SQL supplies every number.
- Without an LLM: template commentary, word-list moderation, fixed question phrasings. Moderation falls back to the word list if the LLM fails.
- Free-plan limits: AI commentary runs at most once every 30 minutes (other balls use the template). The simulator pauses when no one is connected, so the database can sleep.
- At 100k fans: one Node process is the first limit (sockets and fan-out). Next step: several instances with Redis pub/sub and a single simulator.

## Limits
Run one instance only. Balls older than 20 games are deleted. No Redis, innings summary or bonus features. No login rate limit.
