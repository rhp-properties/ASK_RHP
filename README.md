# ASK RHP

Chat assistant ("Sandy") for RHP Properties. It answers questions from the Manuals & Forms
library using meaning-based search over the documents and the Claude API.

- `src/`: React + TypeScript frontend (chat page, and the admin page at `#/admin`)
- `server/`: Node/Express backend (chat streaming, search, admin API, chat history)
- `public/web.config`: IIS configuration, copied into the build

**Deploying:** see [DEPLOY.md](DEPLOY.md).

## Run locally

```
npm install && npm run dev                 # frontend, http://localhost:5173

cd server
npm install
cp .env.example .env                        # fill in the values
npm run dev                                 # backend, http://localhost:3001
```

Useful backend commands (in `server/`): `npm run ingest` (read the manuals), `npm run embed`,
`npm run eval` (score the search), `npm run feedback` (review 👎 answers).
Set `MOCK_LLM=true` in `.env` to run without a Claude API key.
