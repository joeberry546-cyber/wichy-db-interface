# Correspondence Database Interface

Alyssa's private editor for the correspondence database (Supabase). Plain HTML, CSS and JS, mobile-first, no build step.

## Files
- `index.html` — the page shell: header, login form, and the tab bar (Browse, Review, Manage; along the bottom on phones, under the header with the add buttons on wide screens).
- `app.js` — all the editor's logic: sign-in, loading the data once after login, search, browse, item pages and notes, review checks, editing, the Manage forms, the wide-screen side list, and the theme settings.
- `config.js` — Supabase project URL and publishable key. Never put the secret or service_role key here.
- `styles.css` — the editor's look: the default Herbarium palette (pine, moss, ivory, rose, teal, gold, and lilac), the other themes, and the wide-screen layout.
- `favicon.svg`, `apple-touch-icon.png` — tab and home-screen icons.

## Layout
Mobile-first. Windows 900px or wider (including an iPad in landscape) get the wide layout:
- Tabs sit under the header, with **+ Add item**, **+ Add source** and **+ Add type** beside them.
- The list (Browse, a type, a review list or Manage) stays on the left while the item or form opens on the right.
- Edit forms place shorter fields side by side, the description box is taller, and Save and Cancel stay pinned at the bottom.

The 900px breakpoint is set in both `styles.css` and `app.js`; change them together.

## Themes
The gear button in the header opens Settings (`#/settings`), with Herbarium (default), Dark academia, Dark forest, Midnight magic and Rose Court. The choice is saved on the device (browser storage, key `editor-theme`). To add a theme: add an `html[data-theme="..."]` block in `styles.css`, an entry in `THEMES` in `app.js`, and its key in the early script in `index.html`.

## Unsaved changes
With unsaved typing in an item, note, source, type or relationship type form, clicking a link in the editor or Reload asks before discarding it. The browser's Back button, closing or refreshing the tab, and Sign out do not ask.

## How it works
Login uses Supabase Auth (email and password). Database access is limited by owner-only row level security policies on every table, so only Alyssa's account can read or write. Public sign-ups are turned off in Supabase.

## Deploying
Copy the files to the git repo, push, and let Netlify deploy from GitHub (blank build command, "/" as the publish directory). The editor only needs a redeploy when its code changes, not when data changes.

## What it does
- **Browse:** search by name or alias (searching an intention shows everything linked to it), or list every item of a type.
- **Item page:** details, aliases, notes and links. Edit opens `#/item/ID/edit`; nothing saves until Save is pressed. Delete is at the bottom of the edit page and also removes the item's links, aliases, notes and festival date. An item used by a working can't be deleted until it is removed from the working.
- **Links:** "+ Add link" picks a relationship, an item and an optional source. The pencil changes the relationship or source, or deletes the link. To point a link at a different item, delete it and add a new one.
- **Notes:** any number per item (table `item_notes`), each with a heading (Growing, Harvesting, Drying, Preparing or your own), text, an optional source, and whether it is in your own words or cited.
- **Festival dates:** set on a festival's edit page or when adding it. Choose no date, fixed (start month and day, optional end date and note) or calculated (a note saying how the date is worked out, required).
- **Review:** items with no description, herbs missing part of plant, other gap checks (such as no links or festivals with no date), recent items, and everything that uses a chosen source.

## Manage
- **Items:** type, name, slug (filled in from the name, unique within the type), details and aliases. A warning appears if the name or an alias is already in use. **Save and add another** keeps the type and source for the next one.
- **Sources:** add, edit, delete. A source still used by items, links or notes can't be deleted. Renaming the "Claude draft" source turns the draft marking off.
- **Types:** add, edit, delete. A new type can use every relationship type. Existing field names can't be renamed. A type with items, and the Festival and Intention types, can't be deleted.
- **Relationship types:** add, edit, delete. Each reads the same both ways, or has a wording for each side. Choose which item types can use it; both items in a new link must be one of them. One that is in use can't be deleted or switched between one-way and two-way.

## Not built yet
- Adding a new item from inside the link form.
- The Publish button, which goes with the reference site rework.

The full plan is in the project doc `claude/site-architecture-plan.md`.

## Notes
- The header and tab bar sit in a `.topbar` wrapper that is `position: sticky; top: 0` (the reference site's header is sticky the same way). That is what keeps the iPhone status bar strip solid green with no fade. Fallback if a fade comes back: give `html` a pine background in `styles.css`.
- Editing never changes an item's slug, even if the name changes. A festival has at most one date rule.
- Changing the source is how an entry stops being a "Claude draft".
- Every table needs `grant select, insert, update, delete ... to authenticated` as well as an owner-only policy, or requests fail with a permission error.
- Data is loaded once after login. Use the Reload button in the header after changing data in the Supabase dashboard.
