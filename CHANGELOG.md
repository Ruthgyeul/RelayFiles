# Changelog

What changed in each release, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/). `npm run check:changelog` fails when the version in `package.json` has no section here. Steps an operator has to take for a release are in [docs/upgrade/](docs/upgrade/README.md).

## [Unreleased]

### Added

- File history: Properties shows what happened to a file or folder (uploads, replacements, renames, moves, copies, deletes, restores, restored versions, visibility changes and link resets), newest first with who did it when it was not you through the app (API token, WebDAV, upload link, automatic cleanup); a folder's history includes what is inside it and what was moved or deleted from it. Kept 90 days (`GET /api/nodes/:id/history`)
- Move and Copy dialog: search folders by name, open and close folders (arrow keys too), jump to the destinations you used last on this device, and make a new folder in place; the tree opens down to the items' own folder
- GPU video encoding: conversions of videos browsers cannot play use the Intel/AMD GPU through VAAPI when it works (`VIDEO_HWACCEL=auto`, `VAAPI_DEVICE`), with the low-power encoder of N95-class GPUs, and fall back to the CPU on their own; the Server page's "Media tools" row shows which encoder runs. Compose passes the GPU to the app and worker when the device exists (`deploy/docker-compose.vaapi.yml`)
- File Manager, All Files and Favorites keep the search, type filter and sort in the page URL (`?q=`, `?type=`, `?sort=`), so a reload, a shared link or the back button finds the list as it was; the back button (or a phone's back gesture) closes the media viewer instead of leaving the folder
- Phones and tablets: hold a file or folder to select it (then taps select too), swipe in the photo viewer for the next or previous picture or down to close, share links through the system share sheet, and links shared to the installed app are saved as `.url` files
- Paste to upload: Ctrl/Cmd+V with files or a screenshot on the clipboard uploads them into the open folder (on Home, into a new linked folder); a screenshot is named "Pasted image <date time>". F2 renames the selected item and Esc clears the selection
- Integrity check: the worker reads stored files again every night (`SCRUB_CRON`, a slice at a time, least recently checked first) and compares them with the checksum recorded at upload. Damaged files get a DAMAGED badge, the Server page and `/metrics` count them, and owners with notifications on are alerted; `npm run storage:scrub` runs it by hand. Stored bytes and checksums are never changed
- Right-click a file or folder for its menu at the pointer; right-clicking one of several selected items offers the selection's actions (File Manager, All Files, Favorites). Shift+right-click keeps the browser's menu
- Folder covers in grid view: a folder card shows the thumbnail of a photo or video inside it (the first one uploaded, up to three levels down) with a folder badge in the corner, instead of the plain folder icon, in folders, search, Favorites, Shared by me and share pages (visitors only see covers from files they can open)
- Choose a folder's cover: "Set as folder cover" on a photo or video, "Automatic cover" to go back to the first upload, or "Show folder icon" to keep the plain icon; the choice carries over to copies and survives a restore from Recently deleted
- Rollbacks check first that the earlier release runs on the current database: `rollback.sh` and the new `k3s/deploy.sh --rollback <tag>` stop when a contract migration it does not know was applied, or a storage volume is on a newer layout (`ROLLBACK_FORCE=1` after restoring the backup). The k3s rollback skips the backup and the migration Job
- All Files: an entry under Favorites at the top of the root folder lists every file of the account without folders, each with the folder it is in, with server-side sort, type filter, search (`#tags`, `type:`, `newer:`) and Load more (`GET /api/files/all`)
- Collection links: select files and folders and choose Collection to share them through one link with its own name, note, password, download limit and stream-only setting; Shared by me lists them with their settings (`/api/collections`, `POST /api/v1/collections`). Each item keeps its own settings, and items behind a password or expired are left out
- HEIC photos (iPhone) get thumbnails and a viewer preview, and share links give visitors a JPEG copy without metadata; this needs ffmpeg 7.1 or later (the Docker image has it), and the Server page's "Media tools" row shows the ffmpeg version and whether HEIC is supported. Run `npm run media:backfill` once for HEIC photos uploaded before
- File Manager and Favorites keyboard navigation: arrow keys move between items (by column in the grid), Home and End jump to the ends, Space selects (Shift+Space a range) and Enter opens
- Shared folder pages: visitors can search by name, sort (name, date, size, type) and switch to a grid of previews; the choice is remembered on their device
- Global search filters (`type:image`, `newer:30d`, `older:1y`, combined with `#tags` and words) and saved searches listed before typing (`/api/saved-searches`)
- Folder auto clean: a folder's menu can move files older than 7, 30, 90 or 365 days (by date added or date modified) to Recently deleted every day, with a count of what would move now and a tag on the folder (`/api/nodes/:id/auto-clean`)
- Recently deleted: select several items to restore or delete forever, "Restore all" and "Empty"; deleting items in the File Manager, Favorites or Storage offers Undo in its notice for a few seconds (`POST /api/trash/bulk`)
- Worker watch: `/api/health` reports the worker (`components.worker`, not part of the overall status), the app sends "Background worker stopped" and "running again" notifications itself, and the Docker Compose worker has a healthcheck (k3s: a liveness probe) that `npm run worker:health` runs
- Videos browsers cannot play (AVI, WMV, MPEG-TS, …) can be seeked anywhere while they convert: the viewer plays them over HLS (natively in Safari and recent Chrome, through hls.js elsewhere), converting from wherever the player jumps
- The File Manager link shows how many items expire within the next 24 hours (orange badge)
- File lists follow changes made elsewhere (another device, WebDAV, the CLI, an import, thumbnails and virus scans finishing) without a reload (`GET /api/events`)
- Photos (`/files/photos`, from the File Manager toolbar): every photo and video of the account by month, newest first by the date it was taken (else its file date), opened in the viewer and linked back to its folder
- Favorites: a folder at the top of the root that lists favorite files and folders where they are, with its own organizing folders, search, tag search, sort, filters and a grid view
- Earlier versions of replaced files are kept and can be downloaded or restored (version history dialog)
- Recently deleted: deleted items can be restored with their share links and settings; the retention is configurable (`TRASH_RETENTION_HOURS`)
- Storage page: what each top folder holds, the largest files and files nobody opened lately
- Shift-click range selection and renaming many items at once
- Shared by me: everything shared from the account, made private one by one or all at once
- Daily traffic limits per share link and per account (`SHARE_DAILY_BYTES_CAP_GB`)
- A choice of how much metadata shared photos and videos lose (`SHARE_METADATA_STRIP`)
- Link activity summary with CSV export, viewer subtitles (`.vtt`/`.srt`) and a slideshow
- WebDAV server (`npm run dav`): read and write with an API token
- Command-line client (`cli/`) and an OpenAPI document for API v1 generated from code
- API v1: rename, move, search, share settings and link reset
- Account export as one tar with a manifest (`storage:import -- --with-metadata` brings it back)
- A personal security log, API token health and warnings about stale tokens
- Admin: usage report per account with CSV export, audit log screen, invite codes with a use count and an expiry date
- Owner notifications through a webhook (generic JSON, ntfy, Discord, Telegram), including share link opens and used-up downloads
- Virus scan (ClamAV) of files received through upload links
- Installable app (web app manifest) with a web share target
- Uploads resume after a page reload, with a warning before leaving
- k3s: media jobs can run on the Pi nodes over NFS (`K3S_MEDIA_REPLICAS`)

### Changed

- The database itself now refuses an item outside a folder of its own account, a second root folder, upload links, folder rules or collection items pointing at another account's items, and negative sizes or counts; the upgrade stops with a message if existing rows break a rule
- `npm run test:integration` also refuses a PostgreSQL or Redis on another machine (only loopback addresses), a storage root that reaches a real disk through a symlink, and registered volumes outside the checkout or a temporary directory
- File Manager dialogs (Move, Tags, Settings, Activity, File requests and the folder tools) load when first opened, view settings stay in sync across tabs, status polling pauses while the tab is hidden, and skeletons respect reduced motion
- `.env.example` lists every key that has a default commented out with that default (`# KEY=value`), so a new `.env` follows later default changes; `npm run env:check` names the keys an existing `.env` only repeats at their default, which can be deleted
- Docker Compose releases are tagged with 12 characters of the commit, like the `sha-<12>` images k3s pulls, instead of git's shortest unique prefix; older tags in `releases.log` still roll back
- Server logs keep a logged error's code (`ECONNREFUSED`, `P2002`) and the error it wraps (`cause`), redacted like other fields
- A version tag no longer rebuilds the images: it gives the `sha-<commit>` images CI built, tested and attested for that commit their `vX.Y.Z` and `latest` tags. CI also starts the compose stack from its images (migrations, `volume:init`, `nginx -t`, `/api/health` through Nginx), caches image layers, and audits the CLI's dependencies
- `docs/openapi.json` takes the query parameters of `/api/v1` from the schemas the routes parse, so it now shows their real rules (folder ids, `"root"`); the enums of the contracts come from one list each in `src/domain/tree.ts`
- `release.sh` shows the maintenance page only when the new code has something to migrate (`npm run migrate:pending`: schema, data or storage layout). Otherwise the old containers keep serving until the new ones replace them
- `release.sh` refuses a checkout with uncommitted changes (`RELEASE_ALLOW_DIRTY=1` to go ahead), and `release.sh`/`rollback.sh` check health on the address compose publishes Nginx on (`NGINX_LISTEN_HOST`)
- The worker health check (`npm run worker:health`, compose healthcheck, k3s livenessProbe) is plain Node reading one Redis key instead of loading the app's code through tsx every minute
- PostgreSQL starts with memory sized for the server (1 GB shared buffers instead of the image's 128 MB, `POSTGRES_SHARED_BUFFERS` and three more keys), a 256 MB `/dev/shm` for parallel queries and 60 seconds to finish its shutdown checkpoint (compose and k3s)
- Redis reads its password from a config line instead of its command line, where every process on the host could see it. `REDIS_PASSWORD` may no longer contain spaces, quotes or backslashes (`npm run env:check` says so; `npm run env:secrets` never makes them)
- Uploads send up to 3 files of a batch at once (`UPLOAD.parallelFiles`), so folders of many small files finish sooner; pausing, resuming and cancelling work on every file being sent
- File lists re-render only the rows that change: selecting a file, or an upload making progress, no longer redraws every other row of a large folder
- The expiry clock of a file list ticks only the tags that show an expiry time, not the whole list; All Files and Photos keep the pages already loaded when the list refreshes after a change, instead of falling back to the first page
- `BACKUP_KEEP`, `IMAGE_KEEP` and `BUNDLE_KEEP` (backups, release images and systemd bundles kept) can be set in `.env`; a value given on the command line still wins
- `BACKUP_KEEP` and `IMAGE_KEEP` (backups and release images kept) can be set in `.env`; a value given on the command line still wins
- A video without a thumbnail loads its first frame only when its row comes near the screen, so a large folder of such videos no longer opens one request per row at once
- Tagging many items, and "apply to everything inside" in Sharing & access, write in one statement each instead of one per item (500 items: 502 queries → 7)
- Starting an upload into a large folder checks only the uploaded paths for duplicates instead of reading the folder's whole tree (50,000 files: 300 ms → 1.4 ms)
- Photos reads each page of the timeline from an index in its order (`Node_timeline_idx`, created by its migration) instead of sorting every photo and video of the account
- The daily cleanup finds old Status page samples through an index on their time (`HealthSample_at_idx`, created by its migration) instead of reading the whole table
- Pages re-render less while uploads run and notices come and go: only the transfers panel follows upload progress, and only the notice pill follows notices
- Pages load less JavaScript up front (14–21 kB gzip on every app page): the upload client and the QR encoder load when first used. `npm run check:bundle` keeps every page within its budget
- Name search uses a trigram index (`pg_trgm`, created by its migration) instead of reading every item of the account. Building it locks writes to the items table for a moment during the release
- Bulk operations, folder views and share pages run a constant number of queries
- Search (Ctrl/⌘ K) lists recent files from an index, in the same order every time (files added at the same moment used to swap)
- Every page reads the account's storage use from an index instead of every file row (`Node_accountId_type_size_idx` replaces two indexes it covers)

### Removed

- The reserved `S3` value of the storage driver enum, which no release implemented (a contract migration; it stops if a volume was registered with it)
- The "Disk health" row of the Server page and `DISK_DEVICE`: the app containers cannot read SMART data, so it always said "unavailable". `smartmontools` is no longer in the app image; check SMART on the host (`sudo smartctl -H <disk>`)
- The systemd deployment (`deploy/systemd`, `deploy/scripts/systemd`, the host Nginx templates, `docs/deploy-systemd.md`) and `BUNDLE_KEEP`: Docker Compose is the main deployment and k3s stays; `docs/upgrade/v1.6.0.md` moves a systemd server to Compose (`npm run env:check` warns if `BUNDLE_KEEP` is still set)
- The server color theme picker: every page uses Slate Sky, and `DEFAULT_THEME` is no longer read (`npm run env:check` warns if it is still set)

### Fixed

- Photos and videos that got no thumbnail because the worker or Redis was down for more than two days are now queued again by the daily cleanup, however long ago they were uploaded; files no decoder can read are marked and not tried every day
- Uploads no longer start over from the first byte when a folder on their way is moved or renamed at the moment they finish: the server places the received file again instead
- The daily cleanup no longer deletes an item whose expiry was extended while it ran, and links of expired items it deleted always answer "expired" instead of sometimes "not found"
- k3s: Nginx's probes ask Nginx for an answer (`/_nginx/health`) instead of only opening its port, a media worker with `K3S_MEDIA_CPUS` below 1 is no longer refused for requesting more CPU than its limit, and PostgreSQL's default memory request is 2G so it is not the first pod evicted (raise `K3S_POSTGRES_MEMORY_REQUEST` with `POSTGRES_SHARED_BUFFERS`)
- WebDAV answers 413 to a PROPFIND whose body is larger than 8 MB instead of answering it as if the body had been read
- Two folders moved into each other at the same moment no longer end in a server error or a loop (one move gets 409 or is refused), an item moved just before it is deleted is restored to where it was, and a folder whose path kept changing while an upload finished answers 409 instead of "folder deleted"
- Error notices are read once by VoiceOver on iOS (not twice), and an upload link created without copying its address shows the error notice instead of a confirmation
- Moving an account to another volume stops when it cannot read the account's kept versions (a mount I/O error), instead of treating them as absent and switching the account without them
- `volume:migrate` compares the SHA-256 of kept file versions after copying them, like the files themselves, instead of only copying them
- The app container no longer shows as unhealthy (Docker Compose) or fails its startup and liveness probes (k3s) while it runs fine: the healthcheck script's folder in the image let only root in, so the check could not open it
- Backup cron examples log to `DATA_DIR/logs` (made by `setup-docker.sh`), which the deploy user can write: logging to `/var/log/relayfiles` kept the daily backup from running at all. Release, rollback, k3s deploy, backup and offsite backup scripts take a lock (`DATA_DIR/locks`) and refuse to run twice at once
- The daily cleanup queues virus scans and thumbnails again when their job was lost (Redis down, attempts used up), runs each step on its own so one failure no longer skips the rest, and names failed steps on the Server page and after "Run cleanup now"; files still waiting for their scan or found infected are never decoded for thumbnails
- Changes no longer hang while a volume move or `storage:fsck --fix` waits for running writes: after 5 seconds they get "Changes are paused" (503 `STORAGE_BUSY`). App and WebDAV queries stop after 30 seconds, idle transactions end after 2 minutes, raw SQL timestamps are UTC whatever the database time zone, and `POSTGRES_POOL_MAX` sets the connections per process
- WebDAV: a request whose target is not a URL gets 400 instead of stopping the server, a PUT that takes longer than 5 minutes is no longer cut off (a silent connection closes after an hour instead), bodies the server throws away (PROPFIND, LOCK, PROPPATCH) are capped with 413, and an answer that leaves a body unread closes the connection
- k3s: every container asks the scheduler for CPU and memory (`K3S_*_REQUEST`), so the app, the worker and a rolling update fit on the storage node together, PostgreSQL and Redis get a priority class that keeps them from being evicted first, and Nginx runs with a read-only root, a memory limit and a liveness probe
- Error notices look like errors (warning mark instead of a check), stay longer, can be closed, wrap on narrow screens and are read out by screen readers; an error in an app page shows inside the app instead of replacing it with the uploads panel
- Dragging a selected item moves only the selected items the list shows: items a search or filter hides no longer move along with it
- Uploads, moves, copies, renames and deletes read where things are on disk only once the folders above them are locked: renaming a folder while a file was being hashed or copied could leave the file on the disk under the old folder name, out of step with the database
- Folder auto clean checks each file again once it is locked: a file moved out of the folder or changed after the daily run chose it stays where it is
- A download interrupted after it used a link's or file's last allowed download can be resumed by the same browser, and share pages no longer offer Download for files under a folder with no downloads left
- An item menu offers Preview for documents the viewer shows (PDF, text, code, Markdown, tables, …) in the File Manager too, and no longer for download-only files in Favorites
- Tag search hits (`#tag`) and Favorites show, copy and share with the visibility of the folder each item is in, and move or copy from that folder, instead of the folder being viewed; the full-screen viewer on phones keeps keyboard focus inside and gives it back when closed; the Favorites list no longer lights up as a drop zone for files it does not take
- A search (Ctrl/⌘ K, `#tag` in the File Manager and Favorites), link activity or the upload links of a folder that fail to load say so instead of showing an empty list
- A failed action shows the server's message or "Something went wrong.", never a browser exception's text (sign-in, account switching and the other account actions could show it)
- Copy buttons (links, tokens, IDs, invite codes, request references) say "Copy failed" when nothing reached the clipboard instead of "copied", and copying also works on a LAN address over http
- systemd deployment: the worker and WebDAV run from the release bundle (`.app/current/tools`) instead of the checkout, so `git pull` and `npm ci` no longer change a running worker and `rollback.sh` takes them back with the app; all three units run with `NODE_ENV=production`. After pulling this, run `sudo deploy/scripts/systemd/install.sh` once
- k3s deploys back up the database before migrating (`deploy/scripts/k3s/backup.sh`, also for the daily cron), like the Docker Compose and systemd releases; a failed backup run no longer leaves a cut-off dump behind in any deployment
- GHCR images for a `main` commit are published only after CI passes on it, and quick successive merges no longer cancel each other's CI or image builds (k3s deploys pin `sha-<commit>`)
- Folder zips and account exports go through the Docker Compose and k3s Nginx without being held in its temporary files first (up to 1 GB of memory per download in Compose); Nginx is back on the 1.30 stable branch
- Releases and rollbacks restart the WebDAV server too when it runs (Docker Compose `dav` container, systemd `relayfiles-dav`), so it no longer keeps running the previous code against the new schema
- A tag search in the File Manager (`#tag`) updates after deleting, renaming, moving or retagging its results instead of showing them as they were
- The account deletion notices (admin Accounts page, Manage dialog, My Profile) give the server's `ACCOUNT_TTL_DAYS` instead of always 14 days
- Dialogs keep focus in the field being typed in while the page updates (an upload in progress moved it to Close), return focus to the button that opened them, and Escape closes only the top dialog
- An open item menu keeps keyboard focus while the page updates
- A file's tags in the list are buttons, so searching by a tag works from the keyboard
- The navigation drawer and bottom sheets keep keyboard focus inside while open, give it back to their button when closed, and take Escape only when they are on top
- The Delete key deletes the selected items, as the shortcuts list says
- The viewer ignores letters typed into the search over it and shortcuts with Ctrl/⌘ (Ctrl+K no longer also plays or pauses)
- The failed-upload toast gives the right count
- Items with names close to the 255-byte limit can be deleted, and get a shortened "name (2)" instead of failing when the name is taken
- Moving or copying a folder tree under a deep folder is refused instead of leaving items that answer 500
- A copy or restore of a file still waiting for its virus scan is scanned and no longer stays "Scanning" forever
- The ClamAV client no longer crashes or blocks the worker when clamd drops the connection mid-file
- A counted share download is kept when its resume grant cannot be stored (a delete-after-download file was used up without being received)
- The daily cleanup goes on with the other volumes when one fails; an alert that could not be queued no longer holds back the next one
- Zips leave out files missing from the disk and list them in "Not included.txt" (such a zip used to hang); "Download all" of a busy share link is slowed down like single downloads
- Several uploads of one name into one folder that finish together are all kept ("name (2)", …) instead of failing with a 500 and losing the bytes
- A resumable upload still arriving after `UPLOAD_TMP_TTL_HOURS` keeps its state through the daily cleanup and can continue
- An upload whose batch, link or token is gone by the time it finishes gives its reserved space and received bytes back at once, not after `UPLOAD_TMP_TTL_HOURS`
- WebDAV COPY or MOVE with Overwrite no longer deletes the destination when the copy is then refused (quota, item limit, busy volume): the new item is put in place first
- Link activity of a folder with more than about 65,000 items inside no longer fails with a 500
- Video conversion slots are timed by Redis's clock, so k3s nodes whose clocks drift no longer stop each other's conversions
- Moving favorites answers 404 for another account's items
- An upload-only link's size limit is bounded (a huge value gave a 500)
- Security log "Load more" no longer appends an old page after a reload
- The CLI keeps downloads in the current folder, stops an upload whose file changes while it is read, and resumes a download only when the server names its content (ETag)
- Account export lists a tree in the same order every time
- Uploads: one file per batch slot, hidden characters in names are rejected, a resumable upload is no longer counted twice, share links survive a replace, and chunks are dropped when finalizing fails
- Storage writes are serialized with volume moves, layout migrations and fsck
- Viewer: every literal `>` in converted subtitle cues is escaped; a subtitle read is not logged as a view
- A file sent through an upload link is counted against the link in the same step that places it, so a failed count can no longer make the visitor's retry store the file twice as "name (2)"

### Security

- API token secrets are checked against a budget before hashing: 30 checks per network and 100 per token in 10 minutes, then 429 without running argon2, so guessing a known token id cannot keep the server's CPU busy
- Signed cookies name their purpose with separators in what they sign, so a value signed for one cookie can never pass as another; cookies signed before stay valid, and nobody is signed out. Stored account tokens are bound to their account (AES-GCM authenticated data); older values are rewritten at the next sign-in or by `npm run keys:rotate`
- Dependencies updated to their latest patch and minor releases (BullMQ, ioredis, sharp, DOMPurify, ESLint, Vitest, Playwright and others); `npm audit` reports nothing, including the minimatch advisories reached through ESLint and the zip library
- DOMPurify 3.5.1 (sanitizes SVG and Word previews in the viewer) fixes GHSA-hrxw-jjj6-2g2j
- Nginx accepts large request bodies only where files are uploaded (tus, `POST /api/v1/files`, WebDAV, the share sheet), caps the rest at `NGINX_REQUEST_BODY_MB` (2 MB), limits open connections per address (`NGINX_CONN_PER_ADDRESS`) and the container's memory (`NGINX_MEMORY_MAX`), and serves stored files with a sandboxing Content-Security-Policy, `X-Frame-Options: DENY` and `Referrer-Policy: no-referrer`
- Sign-ups are also limited per network (IPv4 /24, IPv6 /48, `SIGNUPS_PER_NETWORK_HOUR`, default 30 an hour), so changing addresses inside one range no longer gets around the per-address limit
- New share and upload link passwords need at least 8 characters; passwords set earlier keep working
- `npm run env:check` in production and the Server page's sign-up card warn when sign-ups are open and `ANON_TOTAL_QUOTA_GB` is empty
- Nginx access logs (all three deployments) no longer record share and upload link ids, WebDAV paths or query strings: those parts are logged as `:id` and `/dav/:path`
- `minimatch` under `archiver` (zip downloads) is held at 11.0.9 or later, past its pattern denial-of-service advisory
- Next.js 16.4.6: fixes the advisories for 16.4.4 and earlier (cache disclosure across root params and `use cache` arguments, the image optimizer's SVG check, response injection in self-hosted apps that forward fetched responses)
- `effect` (pulled in by Prisma's config loader) is held at 3.22.4 or later, past the ReDoS advisory in its template literal schemas
- Converted video playback (live or stored conversions) counts toward the link's and the account's daily traffic limits like the original; it went uncounted
- A folder's daily traffic limit also covers the links of files and folders inside it (another link no longer gets around it), and a private link that expired or ran out looks like a missing link to visitors
- Stopping an account export halfway through a file no longer crashes the app server (an uncaught error ended the process), and a WebDAV download that the client drops or that fails to read no longer leaves the file open or stops the DAV server
- WebDAV requests are rate limited per address in Nginx (`NGINX_DAV_RATE_PER_MIN`, `NGINX_DAV_BURST`) before the token check
- IPv4 addresses written in IPv6 form (`::ffff:a.b.c.d`) are masked like other IPv4 addresses
- Log redaction drops values nested too deep to check instead of logging them
- Share links: folder limits are counted inside zips, link ids are hardened, password guesses are budgeted per locked item, and a folder's password and access rules apply down the path
- API tokens are revoked together with the account token; token races are closed
- CSP reports, password guesses, live conversions and zip checks are bounded
- Deployment: the databases are isolated, the app trusts only its proxy, host secrets stay out of the app, and maintenance mode stays on after a failed release

### Changed

- Deleting, moving, renaming and adding to or removing from Favorites show in the File Manager, All Files and Favorites at once instead of after the page reloads its list; a delete, move or favorite the server refuses comes back with the error

## [1.5.0] - 2026-10-31

The first version recorded here. It holds everything built before this file existed: the file manager with folders, tags and search, resumable uploads (tus), upload-only links, share links with passwords and download limits, the media viewer with thumbnails and on-the-fly video conversion, metadata-stripped copies for public links, admin pages with live server metrics, several storage volumes with moves and `storage:fsck`, the public Status page and personal API tokens.

### Added

- Renumber files by the date a photo or video was taken, and Find duplicates ([upgrade notes](docs/upgrade/v1.5.0.md))

### Fixed

- The search and account buttons' accessible names match their text
