# ASK RHP: deployment guide

For whoever deploys this to the dev server (and later production). The developer does not have
access to the server, so everything needed is here. Allow about 1 to 2 hours the first time.

## What it is

A chat assistant ("Sandy") that answers questions from RHP's Manuals & Forms library.

| Part | What | Where it runs |
|---|---|---|
| Frontend | React single-page app (static files after `npm run build`) | IIS site |
| Backend | Node.js / Express service, port 3001, **not** exposed directly | Windows service on the same machine |
| Data | SQL Server (read-only, Windows authentication) | `ussrhpsql01.rhp.local` / `rhp_dev` |
| AI | Claude API (outbound HTTPS to `api.anthropic.com`) | Internet |

IIS serves the static files and forwards `/api/*` to the Node service (`public/web.config`).

## Questions to settle before starting

1. **Hostname.** The app expects to own the root of its site, for example
   `https://askrhp.intranetdev.rhp.com/`. Hosting under a sub-path such as
   `https://intranetdev.rhp.com/askrhp/` needs a code change (paths like `/api/chat` are absolute).
2. **Service account.** A domain/service account that can **read** `rhp_dev` (tables the manuals
   come from, plus `dbo.ms_users`). The Node service runs as this account.
3. **Outbound internet.** The server must reach `https://api.anthropic.com` on port 443
   (firewall/proxy allow-list). Without it the chat cannot answer. The Node service does not read
   a proxy setting yet; if the server needs one, tell the developer.
4. **TLS certificate** for the hostname.

## Server requirements

- Windows Server with **IIS**, plus the **URL Rewrite** and **Application Request Routing (ARR)**
  modules. Enable the proxy: IIS Manager > server node > *Application Request Routing Cache* >
  *Server Proxy Settings* > tick **Enable proxy**, and set **Response buffer threshold (KB) to 0**
  (otherwise answers arrive all at once instead of streaming).
- **Node.js** 22 LTS or newer (developed on v26.15). `msnodesqlv8` is a native module: if
  `npm ci` fails to build it, install the Visual Studio Build Tools or use the developer's Node
  version.
- **ODBC Driver 18 for SQL Server** (the app is hard-coded to this driver).
- A way to run Node as a Windows service, for example [NSSM](https://nssm.cc).

## Deploy

### 1. Get the code

```
git clone https://github.com/rhp-properties/ASK_RHP.git
cd ASK_RHP
git checkout <branch to deploy>
```

### 2. Build

```
npm ci
npm run build            # frontend -> dist/ (includes web.config)

cd server
npm ci
npm run build            # backend  -> server/dist/
```

### 3. Place the files, for example under `D:\apps\ask-rhp\`

| Copy | To |
|---|---|
| `dist\*` (the contents) | `D:\apps\ask-rhp\web\` (the IIS site's physical path) |
| `server\dist`, `server\package.json`, `server\package-lock.json` | `D:\apps\ask-rhp\server\` |

Then in `D:\apps\ask-rhp\server\` run `npm ci --omit=dev`.

### 4. Create `D:\apps\ask-rhp\server\.env`

Copy `server\.env.example` and fill it in. Never commit this file or put it in a synced folder.

```
ANTHROPIC_API_KEY=<from the developer, via a secure channel>
CLAUDE_MODEL=claude-sonnet-5-5
PORT=3001
ALLOWED_ORIGINS=https://<the dev site hostname>
MOCK_LLM=false
SQL_SERVER=ussrhpsql01.rhp.local
SQL_DATABASE=rhp_dev
ADMIN_TOKEN=<new long random value>          # for the /#/admin page
CHAT_SSO_SECRET=<new long random value>      # shared with the intranet page (see below)
TRUST_PROXY=1                                # we are behind IIS
# Do NOT set DEV_USER on a shared server.
```

Generate a random value: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

### 5. Search data (`server\cache\`)

The chat searches a local index of the manuals. Either:

- **Build it on the server (recommended):** in `server\` run `npm run ingest` (reads the manuals
  library from SQL, downloads each PDF over HTTPS, builds the index; this takes a while). The
  first run also downloads a small embedding model (up to about 110 MB) from huggingface.co, so the server
  needs outbound access to it once, or
- **Copy it:** the developer can hand over a zip of `server\cache\` (about 140 MB: index, model,
  and admin-uploaded PDFs). Unzip it into `D:\apps\ask-rhp\server\cache\`.

This folder also stores `history.jsonl` (the chat history shown on the admin page) and uploaded
PDFs. **Back it up, and don't wipe it when redeploying.**

### 6. Run the backend as a service

With NSSM (`nssm install AskRhp`):

- Path: `C:\Program Files\nodejs\node.exe`
- Startup directory: `D:\apps\ask-rhp\server`
- Arguments: `--env-file=.env dist/index.js`
- Log on as: the service account from the questions above
- Startup type: Automatic; on the I/O tab send stdout and stderr to a log file

Check: `curl http://localhost:3001/api/health` on the server returns `"ok":true` and the SQL target.

### 7. IIS site

- New site (or the agreed hostname) with physical path `D:\apps\ask-rhp\web`, HTTPS binding and
  certificate. Anonymous authentication is fine.
- The `web.config` in that folder already contains the rules: `/api/*` goes to
  `http://localhost:3001`, everything else serves `index.html`.
- **Block direct access to port 3001 from other machines** (Windows Firewall: allow only
  localhost). Otherwise the user identity in the chat history can be faked.

### 8. Smoke test

1. Open the site, open the chat, ask "how does the employee bonus request process work".
   The answer should appear gradually (if it appears all at once, ARR response buffering is on).
2. Ask "hi": answered, and no thumbs up/down shown.
3. Open `https://<site>/#/admin`, sign in with `ADMIN_TOKEN`, check the **History** tab lists
   the question, and **Documents** lists the uploads.

## Identifying users (chat history shows who asked)

The chat has no login of its own. The intranet page that links to it signs a short-lived token
containing the user's `ms_users.name_domain` login, using `CHAT_SSO_SECRET`, and opens the chat
with `?t=<token>`. PHP example:

```php
function chat_token(string $login, string $secret, int $ttl = 28800): string {
    $b64 = fn($s) => rtrim(strtr(base64_encode($s), '+/', '-_'), '=');
    $payload = $b64($login . '|' . (time() + $ttl));
    return $payload . '.' . $b64(hash_hmac('sha256', $payload, $secret, true));
}
$url = 'https://<chat site>/?t=' . urlencode(chat_token($login, CHAT_SSO_SECRET));
```

Keep the secret in server-side config only. Without a token, chats are saved as "anonymous".
Tokens longer than 24 hours or with a bad signature are ignored.

## Updating

1. Stop the service, `git pull`, rebuild (step 2), copy the new `web\` and `server\dist` files
   over the old ones, run `npm ci --omit=dev` if `package.json` changed, start the service.
2. **Do not overwrite** `server\.env` or `server\cache\`.
3. Rollback: keep the previous `web\` and `server\dist` folders as `.old` before copying.

## Settings that can be changed later (all in `server\.env`)

| Setting | Default | Purpose |
|---|---|---|
| `CHAT_LIMIT_PER_MINUTE` | 10 | Questions per person per minute (0 = off) |
| `CHAT_LIMIT_PER_DAY` | 200 | Questions per person per day |
| `CHAT_LIMIT_CONCURRENT` | 2 | Answers being generated at once per person |
| `HISTORY_FILE` | `cache/history.jsonl` | Where chat history is stored |
| `UPLOAD_DIR` | `cache/uploads` | Where admin-uploaded PDFs are stored |

## Known limits (dev release)

- Chat history, uploads and the search index are files on this server, not in SQL: single
  server only, and they need backing up.
- Rate-limit counters reset when the service restarts.
- The admin page uses one shared token, not per-person login.
