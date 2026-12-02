# Stremio Custom Links (v5.8.0)

A Stremio addon (works in Nuvio too) to attach your own video links to movies and series. Titles are found by **searching the name** (IMDb suggestions first, then Cinemeta). The addon has **no catalog and no poster of its own** — every link plays directly on the original movie/series card. Every user gets a personal page and install URL, protected by their own password. Built without the Stremio addon SDK.

## How it works

- `/` : if you are already logged in (cookie), you go straight to your page `/@username` — no username/password asked. Otherwise the login screen opens.
- `/@username` : login screen with two tabs, **Log in** and **Register**. The username field has a fixed `@` in front and shows your page URL live. You stay logged in with a 30-day cookie (renewed every visit) until you press **Logout**.
- `/@username/<key>/manifest.json` : your addon install URL — works in Stremio and Nuvio (the page has **Install in Stremio** and **Install in Nuvio** buttons). `<key>` is a secret 32-character key made for your account, so only people who have the full URL can see your links. **New URL** on the page makes a new key and the old URL stops working. (Accounts that never opened their page yet keep working without a key until they do.)

## Streams

On any movie or series page, the addon shows a card per link:

- **name** : the original title name (from Cinemeta, stored when the link was added)
- **description** : the text you pasted when adding the link
- **url** : your direct video link

A series link shows on every episode by default; turn off **All episodes** to pick a season and episode from dropdowns filled by Cinemeta (`/api/meta`, episode names included) — the link then shows only on that episode. If a title has no link, a card is always shown: name **"No links found"**, description **"Click here to add new links"**, and `externalUrl` = your page `https://<host>/@username` (tapping it opens the page).

## Login sessions

After the first password login the server sets an HttpOnly cookie (30 days). Page reloads, the bare `/` URL and later visits never ask for the password again (`/api/me` checks the cookie). **Logout** (or a missing cookie) brings the login form back. Password attempts are still rate-limited (10 per 15 minutes).

## Subtitles (file info)

Stremio passes `videoHash`, `videoSize` and `filename` to subtitle addons (OpenSubtitles etc.) so they can find subtitles for this exact file. After a link is saved, the server reads them from the video URL with HTTP **Range** requests (about 128 KB, never the whole file) and stores them on the link:

- **size** : from `Content-Range` / `Content-Length`
- **hash** : OpenSubtitles hash (first + last 64 KB of the file)
- **filename** : the description if it looks like a file name, else the name from `Content-Disposition` / the URL

The host must answer Range requests (most do). If it does not, only the size is saved ("No hash" tag). **Check file info** on the page reads the info for links that have none (older links). Private/local addresses are never fetched.

## Deploy

1. Fork or upload this repo to GitHub.
2. Import it on [Vercel](https://vercel.com) (framework: Other).
3. In the project's **Storage** tab, create an **Upstash Redis** database and connect it.
4. Redeploy.

## Stack

Vercel serverless functions, Upstash Redis, plain HTML. No dependencies.

## Notes

- Passwords are hashed with scrypt. Lost passwords can't be reset.
- Keep your install URL private: it contains the secret key, and anyone who has it can see your links (video URLs may contain tokens), but not change them.
- Search and meta results are cached in Redis for 10 minutes. No request limits — even one typed character searches.
- Each link stores the title's poster (for the manager page list only — the addon itself adds no catalog).

## Description filled in from the link

Paste the **Video link** first: the server takes a quick look at the file (`peek`, ~64 KB) and the description is filled with the file name and size; Quality, Language and Source are left empty for you to write:

```
🍿 <file name>
🎬 Quality:
🌐 Language:
🛰️ Source:
💾 File Size: 28.0 GB
```

Text you wrote yourself is never overwritten, and template lines you leave empty are dropped when the link is saved. If the host does not allow the check, nothing is filled in.

## Multi-line description

The description can have several lines (up to 600 characters), shown line by line on the page and in the Stremio stream card. A typed or pasted literal `\n` (as copied from another addon's JSON) is turned into a real line break. The file name sent to subtitle addons is the line that ends in a video extension (`.mkv`, `.mp4`, ...) with emoji in front removed.

## Export / import

**Export** (on the Your links card) downloads all attached links as a JSON file (`custom-links-<username>-<date>.json`; title, description, video URL, season/episode, and the size / hash / file name already read). **Import** reads such a file (or pasted JSON) into the logged-in account: invalid entries and links that already exist are skipped, and the 200-link limit still applies. Use it to copy your links to another account. The file contains your video URLs (some carry tokens), so keep it private.
