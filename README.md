# Correspondence Database Interface

Alyssa's private editor for the correspondence database (Supabase). Plain HTML, CSS and JS, mobile-first, no build step.

## Files
- `index.html` — login screen, and a "Connected" check that lists row counts per table (replaced by the browse screens in step 2).
- `config.js` — Supabase project URL and publishable key. Never put the secret or service_role key here.
- `styles.css` — the editor's look (pine, moss, ivory, rose, teal, gold, and lilac).
- `favicon.svg`, `apple-touch-icon.png` — tab and home-screen icons.

## How it works
Login uses Supabase Auth (email and password). Database access is limited by owner-only row level security policies on all eight tables, so only Alyssa's account can read or write. Public sign-ups are turned off in Supabase.

## Deploying
Copy the files to the git repo, push, and let Netlify deploy from GitHub (blank build command, "/" as the publish directory). The editor only needs a redeploy when its code changes, not when data changes.

## Build order
1. Login and owner-only policies (this step)
2. Browse, search and queries (read-only)
3. Editing: edit an item, add and remove links
4. Add-item and add-type forms
5. Publish button (later)

The full plan is in the project doc `claude/site-architecture-plan.md`.
