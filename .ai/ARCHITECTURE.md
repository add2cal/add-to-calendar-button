# Architecture

How the add-to-calendar-button source is organized, how data flows through it, and which
behaviors are contracts versus internals. Written for anyone (human or AI agent) making
changes; kept evergreen - update it when the architecture changes, never reference
work-in-progress here.

## The big picture

The package is a self-contained web component plus an imperative API. Everything a button
needs beyond the core - button styles beyond the default, languages beyond English - is a
small on-demand asset resolved relative to wherever the script itself is served from, or
registered explicitly by the consumer. There is no server dependency in the OSS scope.
PRO features are proprietary and license-gated: a normal button can load its configuration
by `proKey`, while group overview mode fetches a public event range for that group.

Four consumption paths, one code base:

1. **Script tag** (`dist/atcb.js` / `dist/atcb.min.js`): IIFE, everything bundled (lit,
   timezones-ical-library), exposes `window.atcb_action`, registers the element.
2. **npm module** (`dist/module/index.js` ESM, `dist/commonjs/index.js` CJS): registers the
   element on import and exports the `atcb_*` API plus public types. lit stays external in
   the ES build (dedupe/tree-shake in the consumer bundler) and is bundled into the CJS
   build through its `node` export condition (the browser build of lit touches
   `HTMLElement` at module scope and would crash a plain Node `require`).
3. **Server entry** (`dist/ssr/`): DOM-free shell renderer (see SSR below).
4. **Utility entry** (`dist/utils/`): DOM-free date decoration and time-string helpers.

## Module map (src/)

| Area       | Modules                                                                                 | Role                                                                                                                                                         |
| ---------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| element    | `element/index.ts`                                                                      | The `AddToCalendarButton` LitElement: attribute scan, init pipeline, PRO fetch, css loading, global listeners, cleanup                                       |
| action     | `action/index.ts`                                                                       | `atcb_action` - the same pipeline for custom triggers, without component markup                                                                              |
| compat     | `compat/attributes.ts`                                                                  | Official kebab-case attribute names + legacy alias resolution (official wins)                                                                                |
| core       | `globals`, `store`, `decorate*`, `validate`, `dates`, `sizes`, `text`, `util`, `events` | Env detection and constants, per-instance state, config normalization, validation, date/RRULE math, size parsing, sanitizers, misc helpers, analytics events |
| ui         | `templates`, `generate`, `control`, `positioning`, `pro`, `group-overview`              | lit-html templates for the button; imperative DOM for list/modal/overlay and the PRO group overview; controls, positioning, and PRO/RSVP surfaces            |
| generators | `index`, `google`, `outlook`, `msteams`, `yahoo`, `ical`, `rich-data`                   | Per-service link/ICS construction and dispatch; schema.org JSON-LD                                                                                           |
| i18n       | `i18n/index.ts`, `i18n/locales/*.json`                                                  | Locale registry and translation chain; one nested JSON per language                                                                                          |
| styles     | `styles/css-template.ts`, `styles/css/*.css`                                            | Style registry; split css sources (tokens + core + per-style deltas)                                                                                         |
| ssr        | `ssr/index.ts`                                                                          | DOM-free declarative-shadow-DOM shell renderer                                                                                                               |
| entries    | `index.ts`, `entry-browser.ts`, `utils/index.ts`                                        | Package entry (module builds), classic-script entry (IIFE), DOM-free utility entry                                                                           |

## Data flow: initialization

```
attributes / JSON / atcb_action argument
  -> compat/attributes (official name wins, legacy aliases resolve)
  -> atcb_secure_content (field-aware cleanup + prototype-pollution key strip)
  -> atcb_check_required
  -> atcb_decorate_data (normalize: booleans, options, dates, recurrence,
     sizes, light mode, i18n locale fields; per-instance store entry)
  -> atcb_ensure_locale (await: labels render synchronously)
  -> atcb_validate
  -> render (lit template into the shadow root) + atcb_load_css (style registry)
  -> global listeners, schema.org injection, ready state
```

Key properties of the pipeline:

- **Decoration is the single normalization point.** After `atcb_decorate_data`, flags are
  real booleans, `dates[]` is populated (root date fields are consumed into it), options
  are lowercase keys, `identifier` carries the `atcb-btn-` prefix.
- **The element defers initialization** (`setTimeout(..., 0)` in `connectedCallback`); any
  code needing the finished button must `await el.whenInitialized()`.
- **Re-initialization on attribute change** destroys and rebuilds the button content
  in place (lit render root survives; foreign children are removed). Changes before a
  scheduled render starts are coalesced; changes during it schedule a follow-up render.
- **Group overview branches after the PRO config fetch.** The server-side
  `public_event_overview` flag enables the branch. Non-subscription groups always render
  the list; subscription groups render the button by default and a truthy `group-overview`
  selects the list together with the configured group-level subscription button. The list
  reads its display settings from the component attributes, fetches the public group event
  range, and renders into the existing Lit shell.

## Date dependencies

`core/dates.ts` provides date, timezone, and recurrence primitives without importing
configuration decoration. `core/decorate-dates.ts` and `core/decorate-recurrence.ts`
consume those primitives. `core/date-display.ts` owns localized time-string formatting
and its optional decoration step, depending on both `dates` and `decorate-dates`.
The root and DOM-free utility entries export `atcb_generate_timestring` directly from
`date-display`; do not re-export it from `dates`, which would recreate the import cycle.

## HTML handling

`core/text.ts` owns the shared HTML handling. `escape_html_text` encodes literal text
nodes, including existing entities. `escape_html` shares that implementation and
unconditionally escapes quotes for attributes; use it at attribute interpolation
boundaries in browser UI and SSR. Separate entry points avoid an optional text mode
being mistaken for attribute-safe output by callers or static analysis.

`safe_html` renders untrusted rich text with the supported pseudo tags and plain breaks,
while preserving text entities.
It wraps `rewrite_html_elements`, which is a format converter rather than a sanitizer;
its clear modes produce plain text or ICS text without HTML encoding.

`secure_content` removes unsafe object keys and retains legacy tag stripping outside
descriptions, variables, and label fields. The DOM-free `core/label.ts` policy
converts labels to text and fixed tokens when effective config and locale packs are
ingested. Compiled labels are stored privately alongside their source objects so
public locale strings and serialized configuration remain available. Translation
lookup resolves these tokens; renderers choose plain accessible text, fixed HTML
fragments for SSR and PRO templates, or `ui/label.ts` DOM nodes. Explicit `label`
uses only text and breaks. Rich labels flatten lists in phrasing-only contexts.
The playground binds the attribute to the web component and does not format it itself.
DOM-free `atcb_action` output uses registered locale packs and fallback text;
locale asset loading is browser-only and separate from PRO configuration fetching.
Descriptions remain literal through ingestion. Variables are substituted before all
description copies are derived; other variable destinations retain legacy cleanup.
`description_html` recognizes formatting on the original input, then decodes named/numeric
character references once in literal spans and link labels using `entities/decode` before
HTML text encoding. Plain description copies decode once after pseudo formatting is removed.
Decoded angle brackets and pseudo tokens remain text, never markup or formatting; navigation
attributes are not entity-decoded. Unknown references remain literal, and double-encoded
references are not recursively decoded. The strict decoder requires semicolons and stays
DOM-free; its entity table is bundled to preserve full named-reference compatibility.
Script tags in field values are rejected rather than silently stripped, including
entity-encoded opening brackets and nested configuration values. Validation repeats
this check after decoration/custom-variable substitution; SSR applies the same policy.
URLs cannot contain literal CR/LF. ICS TEXT values escape real CRLF, CR, and LF as
`\\n`; parameter values are quoted and use RFC 6868 caret encoding so punctuation
and newlines cannot alter the property's structure. Pseudo breaks become actual LF
before serialization; literal backslash+n is escaped as a literal backslash followed
by n, never interpreted as a break. Raw `<br>` remains a supported legacy break.
Structured attributes and inline JSON text are parsed before field-aware cleanup;
SSR attribute encoding is decoded once by HTML parsing before client ingestion.
Both SSR renderers normalize aliases and serialize only the client config inventory
and supported host controls; metadata used only to select the shell is not emitted.
SSR stylesheet overrides are checked for HTML raw-text end-tag prefixes after CSS
cleanup; a rejected override is omitted from the shell but its host attribute is escaped as usual.
Attribute parsing/security errors are not swallowed by inline JSON fallback. Missing
attribute-field errors are retained when no inline JSON is provided.

## Data flow: interaction

Trigger click/keyup -> `ui/control.atcb_toggle` -> either the dropdown/modal list
(`ui/generate`, imperative DOM in the same shadow root or a dedicated light-DOM modal host
`<div id="{identifier}-modal-host">` appended to `<body>`) or, for single options, straight
to `generators/index.atcb_generate_links` -> per-service generator builds the url or ICS ->
`atcb_open_cal_url` / file save -> success bookkeeping (checkmark, dataLayer event,
`atcb-last-event` attribute). Dynamically generated Apple/iCal downloads are the exception:
their controls render first, then asynchronously become native anchors with a precomputed
data URL so Apple browsers retain a real user-activation navigation. Static ICS files keep
the legacy direct-save path; subscription and other calendar-provider routes retain their
established dispatch paths.

Configured root and per-date `icsFile` values are rechecked by `static_ics_file` before
being returned to any download, native-anchor, WebView or result-channel consumer.
The existing HTTPS-only configured-file contract is enforced there as well as during
validation; unsafe selected values throw rather than falling back to another file.
Literal angle brackets and double quotes are percent encoded as URL data, without
HTML entity escaping, changing query separators or double encoding percent escapes.
Generated percent-encoded calendar data and browser-created iOS Blob URLs remain
separate from configured file URLs.

Proxy navigation and resolved native-anchor actions share `proxy_url`. Custom domains
are DNS hostnames, not URLs: userinfo, ports, paths, query and fragment syntax are
rejected. Keys and calendar types are encoded as individual path components; attendee,
custom variables and sub-event values are encoded as individual query values. This
preserves proxy routing without interpreting configuration text as URL structure.

Group overview controls filter the fetched range locally. Event links open the hosted
event page unless `no-details` routes the whole event action to adding it. Optional add
controls call `atcb_action` with the selected event, disable group overview for that call,
and request the normal add flow with modal list style. Subscription overviews always treat
their entries like `no-add`: no entry link, direct action, or add control is rendered.
Instead, the group subscription button described by the fetched PRO config is placed at
the top right of the filter row. The `no-subscribe-button` overview option disables this entire
subscription-specific overview treatment: it hides the group button and restores regular
per-event detail links and add actions. Unless `no-details` is set, RSVP events keep their
hosted-detail route instead of receiving a separate add control. `no-add` suppresses all
links, actions, and add controls.

## State

`core/store.ts` holds one entry per button instance (keyed by identifier): config snapshot,
per-option success counters, the active-button pointer. Disconnect teardown runs in a
microtask only if the element is still detached. A synchronous move keeps the render and
its state; reconnecting after teardown rebuilds from current configuration with the same
identifier. Automatic IDs are not recycled while previously detached elements may return.
Group overview fetches have a per-element `AbortController`; a rerender aborts the previous
request and teardown aborts the active one. The only
module-scope mutable state elsewhere: the global-listener init flag, the button counter,
the `lightModeMutationObserver` map (bodyScheme observers, disconnected on unmount), and
the style/i18n registries (caches by design).

## Style pipeline

- **Sources**: `src/styles/css/` - `tokens.css` (custom properties shared by all styles),
  `core.css` and `group-overview.css` (included with every style), and one delta per button
  style. Edit THESE.
- **Build**: `scripts/build.mjs` minifies them, inlines core+default into the bundles
  (core includes the group overview rules; string-injected into the `atcbCssTemplate` hook
  in `styles/css-template.ts`), emits
  `dist/styles/{name}.css` (fetchable delta) + `{name}.js`/`.cjs` (self-registering
  modules) + `.d.ts` stubs, and reconstructs the full per-style stylesheets in
  `assets/css/` for CDN hotlinks and `customCss` consumers (those files are GENERATED).
  An aggregate `dist/styles/all.js`/`.cjs`/`.d.ts` re-exports every style module so
  consumers can register all deltas in one import (`add-to-calendar-button/styles/all`);
  each style stays a separate import so bundlers keep them code-split.
- **Runtime**: `atcb_ensure_style` resolves a style from the registry, else fetches
  `{base}/styles/{name}.css` where base = the script's own origin (derived via string
  operations - never `new URL(rel, import.meta.url)`, which bundlers rewrite statically),
  overridable via `style-source`. `atcb_register_style` and `load-all-styles` complete the
  surface. Unknown styles render unstyled but functional.
- **Maintenance tool**: `scripts/split-css.mjs` re-derives the split sources from full
  stylesheets, with order-safety demotion and a cascade parity check. Only needed when
  importing style changes made against full stylesheets.

## i18n pipeline

- **Sources**: `src/i18n/locales/{lang}.json`, nested for editability, flattened to dotted
  keys at registration. Keys that double as group names use the `.title` leaf convention
  (`label.rsvp.title`). Leaf-vs-prefix conflicts are forbidden (registration would lose
  data); sibling keys use `_` suffixes instead (`cancelled_cta`).
- **Build**: English is statically imported into every bundle; every language is emitted to
  `dist/locales/{lang}.json` (fetchable) + `{lang}.js`/`.cjs` (self-registering) + `.d.ts`.
  An aggregate `dist/locales/all.js`/`.cjs`/`.d.ts` re-exports every non-English locale
  module so consumers can register all languages in one import
  (`add-to-calendar-button/i18n/all`); each locale stays a separate import so bundlers
  keep them code-split.
- **Runtime**: `atcb_ensure_locale` is awaited during init; it resolves from the registry,
  else fetches `{base}/locales/{lang}.json` (same base rules as styles). Full locales
  (`en_GB`) split into `language` (base, translations + rtl), `translationLocale` (regional
  pack key, wins over base) and `formatLocale` (date formatting; attribute region first,
  else browser region). Translation chain: `customLabels` -> regional pack -> base pack ->
  English -> the identifier itself.
- **Adding a language**: locale JSON + `availableLanguages` in `i18n/index.ts` + the
  `ATCBLanguage` union in `types.ts` + the demo configuration page list.

## SSR and hydration

`ssr/index.ts` renders the host element with all config attributes (official kebab names)
plus a `<template shadowrootmode="open">` shell: general layout css, core css + the ONE
requested style delta, and content shaped for the eventual client render. Normal buttons
use the real localized label; date-style parts and inline RSVP use specialized skeletons,
while group overview uses a generic list skeleton with one select-sized block plus two
event-sized blocks and no interactive controls. All style deltas and all default labels
are baked into the server-only bundle at build time. The synchronous renderer never
touches the DOM or fetches, so it treats an explicit group-overview request as an
optimistic loading hint. The async renderer resolves the PRO config and identifies both
automatic non-subscription overviews and subscription opt-ins exactly. When
`pastDateHandling="hide"` can be resolved from absolute,
non-recurring dates and every entry is overdue, it emits only the configured host and no
shell, except when the shell represents a group overview whose separate range is not
governed by that event-level setting. The async renderer uses the same closed override
allowlists as the client and separately preserves the two group-overview host controls.
Its import graph must stay lit-free - `core/sizes.ts` exists precisely so the shell can
share the size math without pulling ui modules (which import lit).

Client side: the element constructor ADOPTS an existing declarative shadow root (calling
`attachShadow` would clear it), keeps the shell painted while initializing, and removes the
shell nodes in the same synchronous block that completes the real render - no intermediate
paint, no layout shift. The first hydrated render reuses the SSR root's exact style and
stylesheet-link nodes instead of requesting split assets again; it removes only the shell
content wrapper. Later attribute-driven rebuilds return to the normal client style pipeline
and replace those retained assets when a complete client stylesheet is available. The shell
wrapper carries `data-atcb-ssr` so client queries can exclude it while both exist. Browsers
without declarative shadow DOM leave the template as an inert child; the element drops it
and initializes client-only.

The SSR entry does not render group overview data. On upgrade, the client fetches and
builds the group range off-DOM while leaving the skeleton painted, then swaps the complete
overview into the existing shell atomically. Client-only overviews use the same skeleton
during explicit PRO-config loading and subsequent range loading. Recurrence expansion uses
the shared range iterator's abortable cooperative path, yielding between bounded work
slices so large groups do not monopolize the main thread.

## Build outputs and their consumers

| Output                                                            | Consumer                                                                                                                     |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `dist/atcb.js`, `dist/atcb.min.js`                                | CDN script tags (jsdelivr default: `dist/atcb.js`)                                                                           |
| `dist/atcb-{no-pro,unstyle,no-pro-unstyle}(.min).js`              | Deprecation shims at the old CDN file names (self-load `atcb(.min).js`)                                                      |
| `dist/module/`, `dist/commonjs/`                                  | npm `.` export (ESM / CJS); the variant subdirectories hold deprecation shim modules                                         |
| `dist/styles/`, `dist/locales/`                                   | On-demand fetch targets AND the npm `./styles/*` / `./i18n/*` exports (incl. `./styles/all`, `./i18n/all` aggregate modules) |
| `dist/ssr/`                                                       | npm `./ssr` export (ESM + CJS + types, module-type marker)                                                                   |
| `dist/utils/`                                                     | npm `./utils` export (DOM-free ESM + CJS + types, module-type marker)                                                        |
| `dist/index.d.ts`, `dist/ssr/index.d.ts`, `dist/utils/index.d.ts` | Flat type bundles generated from source (dts-bundle-generator); resolve under every moduleResolution                         |
| `assets/css/`                                                     | GENERATED full stylesheets for CDN hotlinks / `customCss`                                                                    |

Build hooks worth knowing: `scripts/build.mjs` string-replaces exact marker declarations in
the source (`atcbCssTemplate`, `atcbStyleRelPath`, `atcbLocaleRelPath` and the ssr data
hooks) - those constants must stay verbatim or the build throws.

## Contracts vs internals

**Contracts** (the behavior test suite pins these; changing them is a breaking change that
needs an explicit decision, test updates, and release notes):

- The attribute surface: every documented option, BOTH spellings (official kebab-case and
  legacy aliases), official-wins precedence, JSON-string values for objects/arrays.
- Group overview configuration, hosted-event links, add-routing behavior, and its
  documented classes and `::part` names.
- The `atcb_*` public API: `atcb_action`, `atcb_register_style`, `atcb_register_locale`,
  `atcb_generate_ty`, `atcb_generate_timestring`, `atcb_decorate_data_dates`,
  `i18nStrings`, `cssStyles` - and the public types exported from the package root.
- DOM observables: `atcb-btn-{identifier}` ids, `atcb-button-id` and `atcb-last-event`
  host attributes, the documented css classes and `::part` names, the light-DOM modal host
  (`{identifier}-modal-host`), the schema.org script (`atcb-schema-{identifier}`).
- Output: the per-service url shapes and ICS content, the dataLayer event shape.
- Package paths: the exports map entries, the CDN file names (including the shimmed
  deprecated ones), on-demand asset locations relative to the script.
- Translation keys (customLabels overrides target them by name).

**Internals** (free to change when tests stay green): module boundaries and file layout,
the store implementation, lit template composition, the registry cache shapes, the build
pipeline mechanics, comment/code style, everything not listed above.

When in doubt: if a test asserts it, it is a contract; if a consumer could observe it from
outside the package (DOM, network, exports), treat it as a contract until proven otherwise.
