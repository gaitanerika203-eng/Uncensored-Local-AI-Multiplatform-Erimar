# ERIMAR Local AI Adapter

A small Node.js 20+ adapter that exposes the existing Uncensored Local AI OpenAI-compatible API to trusted ERIMAR/REA clients.

## What it does

- Proxies only `GET /v1/models` and `POST /v1/chat/completions` to the local app at `127.0.0.1:4891/v1`.
- Requires a constant-time checked `Authorization: Bearer ...` token on both API routes.
- Keeps the upstream target restricted to loopback, to prevent the adapter becoming an arbitrary HTTP proxy.
- Binds to `127.0.0.1` by default and enables CORS only for explicitly listed origins.
- Does not store prompts, messages, model files, or credentials.

## Run

```bash
cp .env.example .env
# Replace ERIMAR_ADAPTER_TOKEN with a random secret generated locally.
set -a && . ./.env && set +a
npm test
npm start
```

The Uncensored Local AI application must already be running with its Local API Server enabled. The adapter listens at `http://127.0.0.1:4892` by default.

## Connect a client

Use `http://127.0.0.1:4892/v1` as the OpenAI-compatible base URL and the value of `ERIMAR_ADAPTER_TOKEN` as the API key. The adapter forwards requests to the local app; tool calling remains subject to the capabilities of the upstream app (the current upstream endpoint rejects `tools`).

## Remote/REA access

Do not bind this adapter to `0.0.0.0` or expose port 4892 directly to the public internet. For a remote REA node, use an authenticated outbound tunnel or a private network, terminate HTTPS at a trusted gateway, rotate the bearer token, and keep the app's own API bound to loopback. No tunnel, VPS, domain, or cloud service is provisioned by this package.

## Environment

See `.env.example`. The adapter refuses to start unless the token is at least 32 characters and the upstream URL points to `localhost`, `127.0.0.1`, or `::1` and ends in `/v1`.

## License

This adapter package (`adapters/erimar-local-ai/`) is provided under Apache-2.0. That license applies to the new adapter files in this directory only; it does not change the license of the inherited Flutter application. The upstream README describes MIT, but this fork's root `LICENSE` file was not present in the repository when inspected, so verify the upstream licensing files before redistributing the full application.
