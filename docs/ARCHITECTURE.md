# Architecture

## Overview

neulanc is a static Astro site with a small PHP relay for optional SpendFlow and CartTap synchronization. A single build produces directories used as separate Hostinger document roots.

```text
Astro source
├── main and legal pages ──────────────► neulanc.com
├── browser applications ─────────────► app.neulanc.com
└── profiles and portfolios ──────────► faces.neulanc.com
```

## Source layout

| Path | Purpose |
| --- | --- |
| `src/pages/` | File-based Astro routes |
| `src/components/` | Shared layouts, navigation, consent UI, and app implementations |
| `src/i18n/` | Locale detection and localized paths |
| `src/pages/faces/@neuhold-michael/assets/` | Assets owned by the Michael Neuhold profile |
| `public/` | Files copied unchanged into the build |
| `public/app/api/` | Encrypted sync endpoints and Apache rules |

The main reusable shells are:

- `AppLayout.astro` for browser applications
- `LegalLayout.astro` for legal pages
- `SiteFooter.astro`, `LanguageSwitcher.astro`, and `CookieConsent.astro` across sites

## Routes and localization

German is the default locale and has no URL prefix. English uses `/en/`.

Most English route files are thin wrappers that render the corresponding shared page. Text selection happens inside the shared page or component through the `Locale` helpers. This keeps behavior and markup synchronized across both languages.

During local development, use path-based routes:

- `/app/` and `/app/en/`
- `/app/meldpdf/`, `/app/spendflow/`, `/app/mealflow/` and `/app/carttap/`
- `/faces/` and `/faces/en/`
- `/faces/@neuhold-michael/`

On Hostinger, `/app` and `/faces` become the roots of their respective subdomains.

## Applications and data

### MeldPDF

`MeldPdfApp.astro` processes selected images and PDFs in the browser using `pdf-lib`. Files are not uploaded by the application.

### SpendFlow

`SpendFlowApp.astro` owns the interface and client-side application logic. Projects, categories, entries, device credentials, and encryption keys are stored in browser `localStorage`.

Synchronization is optional:

1. The browser encrypts a project with AES-GCM.
2. `/api/spendflow.php` receives only ciphertext and hashed device credentials.
3. The PHP relay stores private data outside the public document root.
4. Pairing invitations expire after 60 seconds and can only be used once.

The server cannot decrypt project content. Privacy behavior is documented publicly in the privacy page and must remain aligned with implementation changes.

### MealFlow and CartTap

The apps share browser storage on the app subdomain. MealFlow scales ingredients by the number of portions and sums matching units. Grams, millilitres, and pieces are kept separate through CartTap. For older saved recipes, the former base weight becomes one portion and existing plans are converted proportionally. CartTap lists have user-chosen names and can be created, reused, and deleted independently of MealFlow. Each week can contribute ingredient totals to an existing or newly created list. Totals from different weeks are tracked independently and combined with manual entries for display. Moving or disconnecting a week changes only its own contribution. An item's purchased state applies to the recorded requirement, so a change in amount or unit puts it back on the open list.

CartTap works locally by default. When an owner initiates sharing, the relay handles encrypted list data through `/api/korbklick.php` in its existing storage namespace. Either app can create and redeem a one-time invite. The list owner can add a MealFlow workspace to that list, making its recipes and plans accessible to all connected devices. The private MealFlow workspace is stored locally. Users can explicitly copy its recipes and scheduled meals into a list workspace. Copying a week already linked to that list transfers its ingredient source to the workspace to avoid duplicates.

The browser encrypts shopping items, recipes including notes, and weekly meal plans in one payload. Workspace quantities are derived from the merged recipe and plan records, so simultaneous additions to the same week remain visible on the shopping list. The PHP relay requires compatible browser code for lists with shared workspaces, recipe notes, or non-gram quantities so older pages cannot overwrite data they do not support.

## Build and hosting

Astro writes directory-style routes to `public_html/`. The build script then copies shared `_astro` assets and the custom 404 page into the app and faces roots.

Each document root includes its own `.htaccess` and `404.php`:

- HTTPS is enforced.
- directory-style Astro routes resolve to `index.html`.
- unknown paths use the branded page while retaining HTTP status `404`.

`public_html/` is generated and ignored by Git. Source-controlled deployment files belong in `public/`.

## Conventions

- Components use `PascalCase.astro`; route directories use lowercase URL names.
- Keep app-specific code in a clearly named component or component folder.
- Colocate page-owned images and documents with that page; place globally shared assets in `public/`.
- Preserve German and English feature parity.
- Avoid external processing for privacy-focused tools unless the user explicitly opts in.
- Never commit secrets, generated sync data, `.env` files, or `public_html/`.
