# Browser Auth & Silent Refresh Flow

## Token Storage

The web client keeps the short-lived EdDSA access token in memory only (never `localStorage`). Refresh tokens arrive strictly via `HttpOnly; Secure; SameSite=Lax` cookies.

## Silent Refresh (`silentRefresh`)

A single in-flight promise deduplicates concurrent `401 Unauthorized` responses across tabs, calling `POST /auth/refresh` once before replaying queued API requests.
