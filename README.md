# Correspondence Database Interface

Alyssa's private editor for the correspondence database (Supabase). Plain HTML, CSS and JS, mobile-first, no build step.

## Files
- `index.html` — the page shell: header, login form, and the tab bar (Browse, Gaps, Manage; along the bottom on phones, under the header with the add buttons on wide screens).
- `app.js` — all the editor's logic: sign-in, loading the data once after login, search, browse, item pages, gap checks, editing, the Manage forms, the wide-screen side list, and the theme settings.
- `config.js` — Supabase project URL and publishable key. Never put the secret or service_role key here.
- `styles.css` — the editor's look: the default Herbarium palette (pine, moss, ivory, rose, teal, gold, and lilac), the other themes, and the wide-screen layout.
- `favicon.svg`, `apple-touch-icon.png` — tab and home-screen icons.

## Layout
Mobile-first. Windows 900px or wider (including an iPad in landscape) get the wide layout:
- Tabs sit under the header, with **+ Add item**, **+ Add source** and **+ Add type** beside them.
- The list (Browse, a type, a gap check or Manage) stays on the left while the item or form opens on the right.
- Edit forms place shorter fields side by side, the description box is taller, and Save and Cancel stay pinned at the bottom.

The 900px breakpoint is set in both `styles.css` and `app.js`; change them together.

## Themes
The gear button in the header opens Settings (`#/settings`), with Herbarium (default), Dark academia, Dark forest, Midnight magic and Rose Court. The choice is saved on the device (browser storage, key `editor-theme`). To add a theme: add an `html[data-theme="..."]` block in `styles.css`, an entry in `THEMES` in `app.js`, and its key in the early script in `index.html`.

## Unsaved changes
With unsaved typing in an item, source or type form, clicking a link in the editor or Reload asks before discarding it. The browser's Back button, closing or refreshing the tab, and Sign out do not ask.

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
- The header and tab bar sit in a `.topbar` wrapper that is `position: sticky; top: 0` (the reference site's header is sticky the same way). That is what keeps the iPhone status bar strip solid green with no fade. Fallback if a fade comes back: give `html` a pine background in `styles.css`.
- Editing never changes an item's slug, even if the name changes. Festival dates are still view-only.
- Changing the source is how an entry stops being a "Claude draft". Adding a brand-new source from the editor comes later.
- Every table needs `grant select, insert, update, delete ... to authenticated` as well as an owner-only policy, or requests fail with a permission error.
- Data is loaded once after login. Use the Reload button in the header after changing data in the Supabase dashboard.
