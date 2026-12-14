## About

Watch-AI-Gateway: a minimal Express 5 + TypeScript gateway for the watch AI client.
Node.js 22.18+ (22.x), 24.x, or 26+ is required; Node runs the TypeScript sources
directly, there is no build step.

## Setup

```sh
cp config.example.json config.json   # then fill in the real keys
npm install
npm run db:push
npm run dev
```

`config.json` is git-ignored because it holds payment keys. `.env` only holds
`PORT`, `LOG_LEVEL` and provider credentials referenced from `config.json`.

## Configuration

All provider and membership settings live in `config.json`:

```jsonc
{
    "providers": [
        {
            "id": "deepseek",
            "name": "DeepSeek",
            "baseUrl": "https://api.deepseek.com/v1",
            "apiKey": "${LLM_API_KEY}", // ${VAR} reads .env / process env
            "models": [{ "id": "deepseek-chat", "name": "DeepSeek Chat" }]
        }
    ],
    "tiers": {
        "user": {
            "models": [
                {
                    "id": "deepseek-chat",
                    "limits": {
                        "requestsPerMinute": 5,
                        "requestsPerDay": 30,
                        "tokensPerDay": 20000,
                        "maxMessages": 10,
                        "maxInputChars": 1000,
                        "maxOutputTokens": 512
                    }
                }
            ]
        }
        // vip / vvip / vvvip use the same shape; each model carries its own limits
    }
}
```

- Provider `id`s and model `id`s must be unique; every model listed in a tier must
  exist in a provider.
- The first model of a tier is the default for new sessions.
- Limits belong to each tier model entry, so the same model can have different
  quotas on different membership levels. They are enforced per user and per model
  on `POST /api/llm/chat`: requests per minute (in-memory sliding window),
  requests and tokens per UTC day (persisted in the `usage` table), conversation
  window (`maxMessages`), input length and upstream `max_tokens`.
- Payment settings (`pay`, `product`, `url`) stay in the same file.

## API

| Method | Path                            | Notes                                             |
| ------ | ------------------------------- | ------------------------------------------------- |
| POST   | `/api/user/register`            | `{ sn }`                                          |
| GET    | `/api/user/query/id/:id`        | user by id                                        |
| GET    | `/api/user/query/sn/:sn`        | user by serial number                             |
| GET    | `/api/user/tier/id/:id`         | level, allowed models with their limits           |
| GET    | `/api/user/tier/sn/:sn`         | same, by serial number                            |
| GET    | `/api/user/pay/qrcode`          | payment QR code                                   |
| GET    | `/api/user/pay/status/:id`      | order status                                      |
| POST   | `/api/session`                  | `{ user_id, title?, model? }` create session      |
| GET    | `/api/session?user_id=`         | list a user's sessions                            |
| GET    | `/api/session/:id?user_id=`     | session with full message history                 |
| PATCH  | `/api/session/:id`              | `{ user_id, title?, model? }` rename / switch model |
| DELETE | `/api/session/:id?user_id=`     | delete session and its messages                   |
| POST   | `/api/llm/chat`                 | `{ user_id, session_id, message }`                |
| GET    | `/health`                       | liveness, DB and provider configuration           |

Sessions are owned by their user; every read and write is scoped by
`user_id`, and chat history is loaded only from the requested `session_id`, so
contexts of different sessions never mix. The session's model must be allowed by
the user's current level, and the chat endpoint enforces that on every request.

```sh
curl -s -X POST localhost:3000/api/session \
  -H 'Content-Type: application/json' -d '{"user_id":1}'
# => {"result":"Succeeded","data":{"id":1,"model":"deepseek-chat", ...}}

curl -s -X POST localhost:3000/api/llm/chat \
  -H 'Content-Type: application/json' \
  -d '{"user_id":1,"session_id":1,"message":"你好"}'
```

## Docker

`config.json` is not baked into the image because it holds secrets. Mount it into
the container, together with a volume for the SQLite database:

```sh
npm run db:push   # first run only: create the SQLite tables
docker build -t watch-ai-gateway .
docker run -d --name watch-ai-gateway \
  -p 3000:3000 \
  -v "$PWD/config.json:/app/config.json:ro" \
  -v "$PWD/data:/app/data" \
  -e LLM_API_KEY=sk-... \
  watch-ai-gateway
```

The image runs as the `node` user (uid 1000), exposes `GET /health`, and stores
SQLite data in `/app/data`. If `config.json` uses a literal `apiKey`, the
`-e LLM_API_KEY` argument can be omitted. A fresh named volume has no tables; run
`npm run db:push` first or mount the initialized `data/` directory as above.

GitHub Actions (`.github/workflows/docker.yml`) runs the type check and pushes the
image to `ghcr.io/<owner>/<repo>` on pushes to `main`, version tags and manual
runs; pull requests only build it.

## Scripts

- `npm run dev` — start at http://localhost:3000 with `.env`, restart on changes
- `npm start` — start without watch mode
- `npm run typecheck` — type-check with `tsc`
- `npm run db:push` — apply `src/db/schema.ts` to `data/db.sqlite`
