# Security policy

RelayFiles is a self-hosted file sharing and streaming service. This document says how to report a vulnerability and what is in scope. The security model itself is in [docs/security.md](docs/security.md).

## Reporting a vulnerability

Report it privately through GitHub: **Security → Report a vulnerability** on this repository (a private security advisory). Do not open a public issue, pull request or discussion for it.

Include what you can of:

- the affected version (`package.json` version or commit) and deployment (Docker Compose or k3s)
- the steps to reproduce, or a proof of concept
- the impact you expect (whose data, what access)

You should get a first answer within 7 days. A fix is released as a patch version, and the advisory is published with it once servers have had time to update.

## Supported versions

Only the latest release (the newest `vX.Y.Z` tag) and `main` get security fixes. Update with the steps in [docs/upgrade](docs/upgrade/README.md).

## Scope

In scope:

- the app, the worker, the WebDAV server and the CLI in this repository
- the deployment files it ships (`deploy/`, `Dockerfile`, the Nginx templates)
- ways around the documented model: reading or changing another account's files, share links past their password, expiry or download limit, an admin action without an admin account, files reaching the disk outside an account's folder

Out of scope:

- servers someone else runs with RelayFiles: report to their operator
- weaknesses that need a misconfiguration the docs warn against (for example the app port opened past Nginx, or `.env` readable by other users)
- denial of service by volume alone, and missing hardening headers with no attack that uses them
- vulnerabilities in dependencies with no path to exploit them through RelayFiles (Dependabot and `npm audit` already track those)
