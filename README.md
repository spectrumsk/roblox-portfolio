# roblox-portfolio

## Local preview

Run `node scripts/preview.mjs`, then open http://127.0.0.1:3000.
The preview serves the website and the local stats API, which fetches current
Roblox data. Reload the page after edits. Stop the server with Ctrl+C.

Football Peak CCU is the highest player count sampled on uncached stats requests,
persisted in the existing Redis storage under `football:peak-concurrent`. Its
initial record is the owner's previously confirmed 200. It cannot recover older
Roblox history or capture spikes between requests. If storage is unavailable,
the card shows `--`; local previews without storage credentials cannot track it.
