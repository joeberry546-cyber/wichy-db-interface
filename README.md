# Correspondence Database Interface

Alyssa's private editor for the correspondence database (Supabase). Plain HTML, CSS and JS, mobile-first, no build step.

## Files
- `index.html` — the page shell: header, login form, and the bottom tab bar (Browse, Gaps, Manage).
- `app.js` — all the editor's logic: sign-in, loading the data once after login, search, browse, item pages, gap checks, editing, and the Manage forms.
- `config.js` — Supabase project URL and publishable key. Never put the secret or service_role key here.
- `styles.css` — the editor's look (pine, moss, ivory, rose, teal, gold, and lilac).
- `favicon.svg`, `apple-touch-icon.png` — tab and home-screen icons.

## How it works
Login uses Supabase Auth (email and password). Database access is limited by owner-only row level security policies on all eight tables, so only Alyssa's account can read or write. Public sign-ups are turned off in Supabase.

## Deploying
Copy the files to the git repo, push, and let Netlify deploy from GitHub (blank build command, "/" as the publish directory). The editor only needs a redeploy when its code changes, not when data changes.

## Build order
1. Login and owner-only policies (done)
2. Browse, search, queries and gap checks, read-only (done; Gaps tab included)
3. Editing: edit an item, add and remove links (in progress)
   - Edit existing items: built, needs testing. Edit page at `#/item/ID/edit` (name, scientific name, description, text origin, source, type-specific details, aliases). Nothing saves until Save is pressed; Cancel asks before discarding changes.
   - Add and edit links: built and working. On an item page, "+ Add link" opens a panel: pick the relationship, search for the item (name or alias), optionally pick a source. Each link has a pencil button that opens an inline form to change the relationship (including direction) or source, or delete the link (asks first). To point a link at a different item, delete it and add a new one. The same pair can't be linked the same way twice, in either direction.
4. Add-item, add-source and add-type forms (built, needs testing)
   - Search now lives at the top of the Browse tab; the Manage tab holds the add forms and the lists of sources and types.
   - Items: Manage > Add an item (or "+ Add" on a type page). Type, name, slug (filled in from the name, must be unique within the type), scientific name, description, text origin, source, the type's own fields, and aliases. Delete lives at the bottom of an item's edit page (it also removes the item's links and aliases, and asks first).
   - Sources: add, edit and delete. A source that is still used by items or links can't be deleted. Renaming the "Claude draft" source turns the draft marking off.
   - Types: add, edit and delete. New types are allowed to use every relationship. Existing field names can't be renamed. A type with items, and the Festival and Intention types, can't be deleted.
   - Not built yet: festival dates, new relationships.
5. Publish button (later)

The full plan is in the project doc `claude/site-architecture-plan.md`.

## Notes
- The header is `position: sticky; top: 0` (same as the reference site). That is what keeps the iPhone status bar strip solid green with no fade. Fallback if a fade comes back: give `html` a pine background in `styles.css`.
- Editing never changes an item's slug, even if the name changes. Festival dates are still view-only.
- Changing the source is how an entry stops being a "Claude draft". Adding a brand-new source from the editor comes later.
- Every table needs `grant select, insert, update, delete ... to authenticated` as well as an owner-only policy, or requests fail with a permission error.
- Data is loaded once after login. Use the Reload button in the header after changing data in the Supabase dashboard.
