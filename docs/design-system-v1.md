# Drevanta — defined design system v1.0

**Authored specification and reference implementation · 2 December 2026.**

This release completes the UI contract around the visual identity in the supplied Drevanta prototype. Every included component has a defined appearance, state policy and interaction model. The supplied original HTML remains the source of the brand direction; v1 is a new design proposal with working reference components, not a claim that these rules existed in that file.

## 1. Core decisions

- Keep Inter for UI text and JetBrains Mono for technical text. Bundle the font faces into the CSS and visual reference, including the licenses; no font download is needed to view them.
- Keep the five palette identities and their light/dark modes. Define all semantic roles in every mode. The JSON contains 57 foundation properties and 74 properties per theme, with the original source colors retained separately for comparison.
- Use **100% layout scale**, root 16px, body 14/21px. Remove the prototype’s 90% body zoom.
- Standardize single-line controls at **40px**; small actions at 32px; large actions at 48px; coarse-pointer actions and field controls at least 44px. All sizes are expressed in rem where practical.
- Replace in-app select menus with a custom **select-only combobox and listbox**. The hidden named select remains the form value; the trigger, popup, options, icons, focus and selection are styled by this system.
- Explicitly style checkboxes, radios, switches, sliders, disclosure markers, input chrome, validation text, menus and dialog surfaces. Retain their useful HTML semantics and text-editing behavior.
- Use role-specific action/link/feedback colors. Adjust their lightness when necessary for the contrast checks described in section20; retain original accents for the palette identity.

System file pickers, permission sheets, browser chrome and password-manager suggestion panels are platform surfaces. They are intentionally outside the application’s visual contract. File-selection buttons, filenames, selection errors and upload progress inside Drevanta are defined here. Forced-colors mode intentionally accepts the user’s system colors.

## 2. Typography

Every size, weight, line height, letter spacing and margin below is explicit. No heading or semantic-bold weight comes from a user-agent stylesheet.

UI stack: `Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`. Code stack: `"JetBrains Mono", "Fira Code", Menlo, monospace`. `font-synthesis:none`; root size 16px; body weight 400, size 14px, line height 21px. The bundled faces are Inter 400/500/600/700 normal, Inter 400 italic, JetBrains Mono 400/500 normal, Latin subset, `@fontsource`5.2.8, `font-display:swap`.

| Role | Size / line height | Weight | Tracking | Bottom margin |
| --- | --- | --- | --- | --- |
| H1 / page title | 36 /40px;30 /36px at ≤600px | 700 | −.05em | 8px |
| H2 / section | 24 /32px | 700 | −.025em | 16px |
| H3 / subsection | 20 /28px | 700 | −.025em | 8px |
| H4 | 18 /26px | 600 | −.02em | 8px |
| H5 | 16 /24px | 600 | −.01em | 8px |
| H6 | 14 /21px | 600 | 0 | 8px |
| Dialog title | 22 /32px | 700 | −.025em | 4px |
| KPI | 30 /36px | 700 | −.04em | 0; tabular numerals |
| Body / paragraph | 14 /21px | 400 | 0 | 16px |
| Control text | 14 /20px | 400 | 0 | 0 |
| Label | 14 /21px | 500 | 0 | 8px control gap |
| Button | 14 /20px; small 12 /18px | 600 | 0 | 0 |
| Helper / validation / tooltip | 12 /18px | 400 | 0 | 0 |
| Eyebrow / table head | 11 /16px | 600 | .08em / .055em | 0 |
| Status pill | 12 /16px | 500 | 0 | 0 |
| Code | 12 /20px | 400; emphasis500 | 0 | 0 |
| Semantic strong / b | Surrounding size / line height | 600 | Surrounding tracking | 0 |
| Prose emphasis | Surrounding size / line height | 400 italic | Surrounding tracking | 0 |


Code emphasis uses weight 500 normal; code has no synthesized italic. Heading top margins are0. Lists have 20px inline indentation and16px bottom margin; list items have 4px vertical margins. Links are underlined with 1px stroke,3px underline offset and explicit rest/hover/pressed colors. Disabled links expose `aria-disabled="true"` and the behavior module blocks activation. Technical values can opt into `.tabular` for tabular numerals.

## 3. Theme contract and colors

Themes are selected by the existing root `dark` class and `data-palette` attribute. Original removes `data-palette`; Slate/Sand/Sage/Mauve use their respective lower-case IDs. Default is Original light. `color-scheme` is explicitly light or dark. Theme following is a user choice; v1 does not automatically change the theme based on OS preference. The reference keeps palette/mode for the current document session; an application may persist those preferences.

| Palette / mode | Page | Text | Action rest | Hover | Pressed | On action | Focus |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Original · Teal / Slate · light | #fff | #0f172a | #0c857b | #0b7a71 | #0a7067 | #ffffff | #0d9488 |
| Original · Teal / Slate · dark | #020617 | #f1f5f9 | #2dd4bf | #3ed7c4 | #4fdbc9 | #0f172a | #2dd4bf |
| 01 · Slate & Charcoal · light | #d9d9d9 | #0f172a | #333333 | #2f2f2f | #2b2b2b | #ffffff | #333333 |
| 01 · Slate & Charcoal · dark | #141621 | #d3d3d3 | #8c8e90 | #959799 | #9ea0a2 | #0f172a | #909191 |
| 02 · Sand & Saddle · light | #f8e5ce | #0f172a | #8b4513 | #803f11 | #753a10 | #ffffff | #8b4513 |
| 02 · Sand & Saddle · dark | #331d16 | #f7e1c7 | #b9947a | #bf9d85 | #c4a58f | #0f172a | #bc967a |
| 04 · Sage & Burgundy · light | #f0f3ef | #0f172a | #65000b | #5d000a | #550009 | #ffffff | #65000b |
| 04 · Sage & Burgundy · dark | #260413 | #a8b8a3 | #ac7d84 | #b3878e | #b99298 | #0f172a | #ad7b81 |
| 12 · Mauve Meadow · light | #f6f1f2 | #110f19 | #677233 | #5f692f | #57602b | #ffffff | #7e8a38 |
| 12 · Mauve Meadow · dark | #070918 | #ccaeb5 | #88963d | #929e4d | #9ba75c | #0f172a | #88963d |


All literal values, including every surface, border, disabled, feedback and shadow color, are in `Drevanta_Design_Tokens_v1.json` and displayed in the visual reference. There are no undefined palette-specific properties or per-component hex fallbacks.

| Role | Properties | Binding |
| --- | --- | --- |
| Identity | `--primary` | Original accent retained for palette identity; functional text uses --link. |
| Action | `--action-fill/hover/pressed/text/border` | Primary buttons, checked controls, progress fills and selected accents. |
| Links | `--link`, `--link-hover`, `--link-pressed` | Text actions with color and underline state. |
| Body surfaces | `--bg`, `--raised`, `--overlay`, `--sunken` | Page, raised panels, popup/control surface, inset surface. |
| Interaction surfaces | `--surface-hover`, `--surface-pressed`, `--surface-selected`, `--on-selected` | Neutral hover/press, selection and selected text. |
| Text | `--text`, `--secondary`, `--muted`, `--placeholder` | Heading/control, body, supporting text and placeholders; explicit opacity1. |
| Control borders | `--control-border`, `--control-border-hover`, `--focus-ring` | Rest, hover and2px keyboard focus. Structural --border can remain more subtle. |
| Disabled / readonly | `--disabled-bg/text/border`, `--readonly-bg/text` | Explicit colors; no opacity-based button disabling. |
| Feedback | `--success/warning/danger/info` and corresponding `-bg`, `-border`, `-fill`, `-hover`, `-pressed` | Inline messages, pills, callouts and destructive action states. |
| Utility surfaces | `--tooltip-bg/text`, `--scrollbar-thumb/track`, `--skeleton-base/highlight`, `--scrim` | Tooltips, scrollbars, loading and overlays. |
| Elevation | `--shadow-sm/md/lg` | Cards, floating panels, dialogs; explicitly defined in dark and light. |
| Compatibility aliases | `--palette-button/text`, `--palette-on-tint`, `--primary-hover/active`, `--border-default/strong`, `--disabled`, `--shadow` | Resolved aliases to the new action/selected/control/elevation roles in every theme. |


## 4. Foundation measurements

Spacing scale:0,4,8,12,16,20,24,32,40,48,64px (`--space-0/1/2/3/4/5/6/8/10/12/16`). Component exceptions are explicit:6px pill gap;14px callout/toast vertical padding;18px mobile card padding;22px modal header top;42px icon box. These are component geometry, not extra universal spacing tokens.

Radii:4px XS,6px small,8px medium,10px large,999px pill/circle. Border width 1px. Focus2px plus3px offset. Icon16/18/24px sizes; SVG24×24 coordinate system,1.8 stroke, rounded caps/joins, no fill, currentColor. Avatar34px circle, icon box42px with 22px inner icon. Long names wrap with `overflow-wrap:anywhere` where needed; select triggers ellipsize their single-line value, while the popup displays the full label.

Motion:120ms fast,180ms normal,240ms slow; easing `cubic-bezier(.2,0,0,1)`. Animate colors/borders for controls, spinner rotation800ms and skeleton shimmer1400ms. Pressed primary/secondary/destructive buttons translate1px vertically; no content/layout resizing. Reduced-motion mode removes movement/shimmer and keeps the loading text visible.

## 5. State precedence

Resolve overlapping states deliberately: **disabled → busy → read-only → invalid with focus → invalid → selected/valid with focus → focus → pressed → hover → rest**. Focus outlines remain visible around invalid/valid/selected controls; their semantic borders stay red/green/selected. Disabled and read-only controls do not acquire error-colored borders. Disabled controls do not respond to hover or press. A busy button retains its variant colors, exposes `aria-busy` and `aria-disabled`, keeps focus, and blocks repeat activation.

Informational components such as a pill, paragraph, callout, skeleton or progress display are static: they are not pressable, selected, read-only or disabled. Their applicable states are the semantic variants or progress values in their own contract. This is an explicit rule, not an omitted state.

## 6. Buttons and text actions

Standard button: min-height 40px, padding 9px 16px,1px border,6px radius,14/20px 600 text,8px icon gap. Small:32px,6px 10px,12/18px. Large:48px,13px 20px. Icon action:40px square,18px icon; coarse-pointer target44px. Multi-line button labels may grow vertically without clipping.

| Variant | Rest | Hover | Pressed | Disabled / busy |
| --- | --- | --- | --- | --- |
| Primary | Action fill / on-action text / action border | Action hover | Action pressed +1px shift | Disabled uses disabled-bg/text/border; busy keeps rest colors and adds spinner + progress verb. |
| Secondary | Raised / text / control border | Hover surface + hover border | Pressed surface +1px shift | Same disabled policy; busy keeps raised/text/control border. |
| Ghost | Transparent / link / transparent border | Hover surface / link-hover | Pressed surface / link-pressed | Same disabled policy; busy keeps transparent/link. |
| Danger | Danger fill / on-action / danger border | Danger hover | Danger pressed +1px shift | Same disabled policy; busy keeps danger fill. |
| Icon | Transparent / secondary | Hover surface / link-hover | Pressed surface / link-pressed | Disabled explicit colors and no activation. |
| Text action | Underlined link / no fill | Link-hover | Link-pressed | Disabled text, underline removed, activation blocked. |


All enabled interactive actions use the focus outline. The primary forward action is visually prominent; destructive actions use the filled danger variant. In confirmation dialogs, Cancel receives initial focus. Do not substitute native browser `confirm()` or `prompt()` for application actions. Buttons with no action are rendered as disabled, rather than receiving empty event handlers.

## 7. Text inputs, number, email, URL, textarea and search

Field anatomy: visible label 14/21px 500;8px gap; control; helper/error12/18px 400. Use explicit `<label for>` associations. Standard input:40px high,1px control border,6px radius,9px 12px padding,14/20px 400, overlay background, text foreground. Placeholder uses placeholder color at opacity1. Unlike the extracted prototype, field controls do not inherit a500 label weight or an accidental43px height.

- Hover: hover border. Keyboard focus: focus border plus global2px outline/3px offset.
- Read-only: sunken surface, secondary text, normal control border; text stays selectable and focusable. Do not disable Copy just because a field is read-only.
- Disabled: disabled surface/text/border, cursor not-allowed, opacity1, removed from tab sequence through native disabled semantics.
- Invalid: danger border, visible inline error; `aria-invalid="true"`; helper and error IDs in `aria-describedby`; focus keeps danger border and adds the focus outline.
- Valid after validation: success border and optional text feedback; no green state before a field has been checked. Read-only/disabled do not turn green.
- Numeric entry: the same shell, no native spinner chrome. Use explicit minus/plus action buttons if a stepper is required. Arrow-key numeric editing remains available for number inputs; min/max/step errors are textual.
- Search: custom wrapper with 18px search icon,8px gap,12px horizontal padding; input shell border removed; wrapper owns hover/focus outline. Hide browser search-cancel decoration; an application Clear action must have its own named button if supplied.
- Textarea: minimum 112px,10px 12px padding, vertical resize only; normal or explicit12/20px monospace text; same state colors and errors.
- Autofilled content uses overlay background, text color and the same dimensions. Password reveal, when provided, is an explicit named trailing action; password-manager suggestion panels remain platform UI.
- Date entry uses an ISO text field (`YYYY-MM-DD`) and validates the actual date. Time entry uses a24-hour text value (`HH:mm`) with an explicit format validator when used. This release does not open a native calendar or color chooser. Color entry uses a text hexadecimal value when needed.

The time-field format is `([01]\d|2[0-3]):[0-5]\d`, with helper/error “Enter a24-hour time as HH:mm.” Color entry accepts exactly six hex digits after the hash: `#[a-fA-F0-9]{6}`, with helper/error “Enter a color as #RRGGBB.” Attach these via `pattern` plus `data-pattern-message` so the shared validation path presents the specified text.

Application forms opt into `data-ui-validate` and the shared validation messages; native validation bubbles are suppressed with `novalidate`. On blur, mark the field touched and show its error. While correcting a touched/invalid field, validate on input. On submit, validate every editable field, render a linked summary, and focus the summary (or first invalid field if there is no summary). Preserve entered values. On reset, clear messages and restore control values/selection. Empty required fields, type mismatches, min/max/step, maximum length, hostname patterns and date format have explicit messages in the behavior module; domain-specific rules are added using `pattern` and data message properties.

## 8. Dropdown / select-only combobox

The closed trigger uses the field shell:40px,12px horizontal padding, text 14/20px 400,16px chevron,12px value/chevron gap. Required/disabled/error/help metadata are copied to the trigger. Its accessible role is combobox with an accessible name, `aria-haspopup="listbox"`, `aria-expanded`, `aria-controls` and `aria-activedescendant` while open.

Popup: overlay background,1px control border,8px radius,4px inner padding, medium shadow,4px gap from trigger,8px viewport edge clearance. Width follows the trigger with a200px minimum and360px maximum, clamped to viewport width. Height at most 256px and further clamped to available viewport space. Open above when the space below is insufficient and more space is available above. Reposition on scrolling/resizing. The panel stays in its dialog’s top layer when opened from a dialog.

Option: minimum 40px,10px 12px padding,4px radius,14/20px 400. Hover/active: hover surface. Selected: selected surface/on-selected text,500 weight,16px check at the end. Selected + active:1px inset focus outline. Disabled: disabled colors, skipped by navigation, no selection. Optional group label:11/16px 600,8px 12px 4px padding. Scrollbar width 8px, explicit thumb/track colors.

| Keyboard / pointer input | Defined behavior |
| --- | --- |
| Enter / Space when closed | Open, keeping the committed selection as the active option; first enabled option if necessary. |
| Down / Up when closed | Open without committing a new value. Alt+Down also opens. |
| Down / Up while open | Move active option by 1, skip disabled options, clamp at list edges. |
| Home / End | Open if needed; move to first / last enabled option. |
| PageDown / PageUp | Move10 enabled options, clamp at edges. |
| Printable characters | Case-insensitive typeahead,500ms buffer; repeated character cycles through matches. No text editing field is inserted. |
| Enter / Space or Alt+Up while open | Commit the active value, dispatch input/change, close; focus remains on the trigger. |
| Tab | Commit active option, close, continue the document tab order. |
| Escape | Close and preserve the previously committed value; stop Escape propagation so an enclosing dialog stays open. |
| Option click/tap | Commit clicked enabled option, close and focus trigger. |
| Click outside / trigger blur | Close without committing an active-but-unconfirmed option. |
| Form reset / disabled change | Restore selected display on reset; close immediately when disabled. Programmatic option/value updates call refreshSelect. |


DOM focus stays on the trigger while navigating options. The hidden named select supplies `FormData`; its required check is handled by the custom validation path, avoiding an unfocusable native error. A placeholder is a labeled empty-value option. Disabled placeholder options are not navigable. If there are no enabled options, the list opens with no active descendant; no value can be committed. These interactive components require JavaScript; the reference includes a visible noscript message.

## 9. Checkbox, radio, switch and range

- Checkbox:18px square,1px control border,4px radius, overlay fill. Checked: action fill/border, explicit12px check in on-action color. Indeterminate:10×2px horizontal bar. Label gap 8px; full label target at least 32px/44px on coarse pointers. Space toggles using semantic HTML input behavior.
- Radio:18px circle,1px border; selected action fill with 8px on-action dot. Arrow keys and Space use the native radio group semantics; group name is explicit. Same label/disabled/focus policy as checkbox.
- Switch: semantic checkbox with `role="switch"`;36×20px track,1px border,14px thumb,2px interior positioning. Off sunken/control-border; on action/on-action. Thumb translates16px. Explicit text “On”/“Off” or a persistent label provides context. Disabled retains its on/off position with disabled colors. Space toggles.
- Range:32px high pointer area;4px track;16px circular thumb, action fill; completed segment action color, remaining segment control-border. Semantic range input retains Arrow/Home/End step behavior. Visible output and `aria-valuetext` include the unit. Disabled track/thumb use disabled colors. Focus outline is around the input area. No percentage value is inferred from pixels.

## 10. Tabs, navigation, breadcrumbs and disclosure

Tablist has role=tablist and a label; each tab has role=tab, aria-selected, aria-controls and one roving tabindex0; each panel has role=tabpanel and aria-labelledby. Standard tab minimum 40px, padding 8px 4px 10px,2px bottom border, gap 24px (16px mobile), font 14/20px 500. Selected: link color,600 weight, action bottom border. Hover/pressed use the neutral interaction surfaces; disabled uses disabled colors and is skipped.

Tabs use **manual activation**: Left/Right moves focus (Up/Down in vertical tablists), Home/End first/last; Enter/Space activates; Tab exits the tablist. Hidden panels have the hidden attribute. Disabled tabs are skipped. Async panels expose busy/loading inside the panel without changing the tab dimensions.

Navigation item:40px minimum,9px 12px padding,18px icon,12px gap,6px radius,14/20px 500. Rest secondary text; hover surface/text; pressed surface; selected primary tint with on-selected text and a1px action border at the start edge; `aria-current="page"`. Disabled uses explicit disabled colors and blocked activation. Mobile drawer uses the modal focus/dismissal rules in section14.

Breadcrumbs use a labeled nav with an ordered list,12/18px text,8px gaps and a styled slash separator; links use the link rules; current page is non-clickable text with aria-current=page, text foreground,500 weight.

Disclosure uses details/summary semantics with native markers removed. Summary minimum 44px,12px 16px padding,14/20px 500; custom8px chevron rotates180 degrees when open. Hover uses hover surface; keyboard focus uses the focus outline; Enter/Space toggles; body padding 0 16px 16px. Border 1px control-border, radius8px, overlay surface. No additional selected/error/loading disclosure state is assigned; those belong to content inside it.

## 11. Cards, choices, feedback and empty states

Card: raised surface,1px structural border,8px radius,24px padding (18px mobile), small shadow. Well: sunken surface,1px structural border,8px radius,16px padding. Final paragraph bottom margin0. Interactive choice/feature tiles use overlay,16px padding,12px gap,24px icon; hover gets interaction surface/hover border; selected `aria-pressed=true` uses selected surface/text and action border; disabled uses disabled colors. Every toggle-style tile must expose pressed state; navigation tiles use links instead.

Pill:12/16px 500;4px 8px padding;26px minimum height including transparent1px border;5px radius;6px dot/gap. Neutral uses sunken/muted; success, warning, danger, info use their explicit foreground/background pairs. Always include visible state text.

Callout:14px 16px padding;6px radius;1px semantic border with 3px start border;12px icon gap. Four semantic variants have matching background/foreground/border. Title 600; body 12/18px 400 with 4px top spacing. Callouts are informational unless a distinct named action button is included.

Checklist step:28px circular icon,1px control border; current numeric step uses muted text; complete uses success background/foreground/border; failed uses danger; in-progress includes spinner plus visible text. These are informational status elements, not buttons. Empty state: centered40px 16px padding;42px icon box;18/26px 600 title; description at most 440px wide;12px gaps; explicit primary next action when useful. A filtered empty state says “No matches” and offers Clear filters rather than implying the user has no projects.

## 12. Tables, sorting, selection, pagination and loading

Full-width, collapsed borders, left/start text. Headings11/16px 600 uppercase/.055em, padding 12px 16px, sunken surface. Body 14/21px 400, padding 16px, bottom1px structural border. Final row has no bottom border. Compact headings/cells8px 12px. Horizontal scrolling preserves the table on narrow screens; header controls remain reachable. Cell helper12/18px with 4px top margin.

Row hover uses hover surface; checked row uses selected surface. Selection uses labeled checkboxes; header checkbox supports unchecked/checked/indeterminate for the visible page, and its label says so. Sorting lives in named header buttons, reflects `aria-sort="ascending|descending|none"` on the th, and uses a visible direction icon. Unsorted data order is deterministic; sort toggles ascending/descending; filters/sort reset pagination to page1; selected row IDs survive a sort/filter while the selection summary reports the count.

Pagination uses explicit Previous/Next buttons, current page text and a live visible-range summary. Small actions32px/44px coarse,8px gaps. Boundary actions are disabled. Empty results disable both actions and show0–0. The reference page size is 3; an application sets its own documented page size rather than changing row heights to fit.

Loading preserves column headers and displays skeleton rows with `aria-busy=true` on the table region and a live “Loading…” text. Skeletons are not individually announced. Error replaces the body with a danger message and Retry while preserving filters. Empty uses the filtered empty state. Load/error examples are local demonstrations, not data requests.

## 13. Upload, progress and asynchronous actions

Drop area:2px dashed control-border,8px radius,32px 16px padding,12px centered gaps, raised fill,42px icon box. Dragging uses selected fill/action border; error danger background/border plus inline error text; disabled disabled colors with file action blocked. The custom Browse button invokes the platform picker; selected filenames and validation remain in the styled region. Use real buttons rather than non-focusable label buttons.

Progress bar:6px track,full-radius ends, control-border background; action fill represents aria-valuenow between aria-valuemin0 and aria-valuemax100. Show a visible percent or operation label; update on real progress events in an application. Indeterminate operations use a labeled spinner instead of invented progress. The reference’s progress values are demonstration controls.

Button loading uses an800ms spinner plus an action-progress verb, e.g. “Saving…”. Duplicate clicks are blocked, focus stays on the button and width should be reserved by the enclosing layout if label lengths differ. Completion restores the original button; failure restores it and displays inline error or error notification. Upload cancellation returns the previous selection without displaying a false success.

## 14. Dialog, confirmation and drawer

Use styled semantic dialog.showModal() for inert background and top-layer placement; all frame/backdrop/header/body/footer styles are explicitly set. Frame width 650px clamped to viewport minus32px; max-height min(90dvh,896px); border 1px control-border; radius10px; overlay surface; large shadow. Backdrop is explicitly defined per mode. Header22px 24px 16px with bottom structural border; title 22/32px 700; body 24px/grid20px, scrollable; footer16px 24px,12px gaps, right aligned. Header/footer do not shrink. On mobile header/footer16px and body 18px; actions wrap.

On opening, close floating panels, remember the trigger, lock background scrolling and focus the declared initial target (first control otherwise). Tab/Shift+Tab stay in the dialog; Escape closes; on close restore the trigger if it still exists. A dropdown/menu Escape is consumed by that popup before it can dismiss the dialog. One modal is open at a time; avoid nested modal chains.

Confirmation frame maximum 448px; role=alertdialog; title and description associations; Cancel initial focus; secondary Cancel then danger confirmation. Destructive confirmations do not dismiss on backdrop clicks. General informational dialogs opt into outside dismissal using `data-dismiss="outside"`; editing dialogs remain open on outside clicks. An application with unsaved changes asks through the same custom confirmation pattern before canceling.

Drawer is a dialog aligned to the start edge:maximum 288px, viewport minus48px,100dvh height, border at the far edge, radius0, same scrim/focus/scroll rules. Close via named button, Escape or an explicitly allowed outside click. After page navigation, close it and focus the page heading/main region. The application shell shows a fixed256px sidebar above 950px and a drawer trigger at 950px and below.

## 15. Action menu, non-modal popover and tooltip

Action menu: minimum 192px,maximum 360px/viewport minus16px; overlay fill,1px control border,8px radius,4px padding, medium shadow. Items minimum 40px,10px 12px padding,14/20px 400; hover/focus interaction surface and inset1px focus outline. Danger command has danger text; disabled commands have disabled colors and are skipped. Trigger exposes aria-haspopup=menu and aria-expanded; panel role=menu, items role=menuitem. Click or Down opens at first command; Up opens at last; arrows cycle enabled commands, Home/End endpoints, Enter/Space invokes, Escape closes and restores trigger, Tab closes and continues from trigger; outside click/focus closes. Command selection emits a named event; application code supplies the actual action.

Non-modal popover uses the same panel geometry with 16px padding; role=region and labeled heading; focus moves to its heading/first control on open. Escape restores trigger; outside click/focus closes; Tab is not trapped. It does not replace a modal editor.

Tooltip:12/18px 400;8px 10px padding;6px radius;maximum 280px/viewport minus16px; explicit inverse text/surface and medium shadow;8px trigger gap, viewport-clamped, above when space allows. Show400ms after hover, immediately on keyboard focus,100ms exit grace; remain while trigger or tooltip is hovered/focused; Escape dismisses until a fresh focus/hover. Connect via aria-describedby; remove native title attribute to prevent duplicate tooltips. Tooltips contain no interactive controls and no essential information available only on hover; persistent labels remain present. On touch, required help is ordinary visible helper text.

## 16. Notifications

Notification surface: overlay/text,1px control-border,3px semantic start border,8px radius,14px 16px padding, medium shadow,12px gap, explicit32px close action (44px coarse). Region fixed bottom/right24px, maximum 384px wide; mobile12px left/right/bottom. Stack gap 12px; at most 3 visible, additional messages FIFO queued.

Success 4000ms, info 6000ms, warning 8000ms; danger persists until dismissed. Pause countdown on hover or focus inside; resume with remaining time. Dismiss action is named and restores the invoking control when possible. Ordinary notifications use role=status; error role=alert. Do not steal focus when a notification appears. No critical action depends on a disappearing toast; errors also remain at the relevant form/content location. Notifications resulting from a modal submission appear after the modal closes.

## 17. Layout, responsive rules and elevation

Desktop shell:sidebar256px; header min64px with 12px 32px padding; content max1600px with 32px 40px 72px padding. Stacks20px;2-column grid20px gaps;3-column grid16px gaps; split1.7fr/1fr with 20px gap. Main and flexible content have min-width 0. Topbar layer20; sidebar40; dropdown/menu50; tooltip60; notifications70; skip link100; modal uses the native top layer. Floating content in a dialog is attached inside that dialog to remain visible above its scrim.

- ≤1200px:main padding 28px 24px;3-column grids become2 columns.
- ≤950px:fixed sidebar hidden, shell offset removed, drawer navigation used; split becomes1 column.
- ≤600px:main24px 16px 56px;H1 becomes30/36px;all content grids1 column;card padding 18px;header wraps;modal mobile paddings;notifications12px offsets;tabs16px gap.
- Coarse pointer:controls/actions at least 44px; selection labels44px high. Keyboard focus and semantics remain the same.
- Reduced motion:movement/shimmer disabled, loading text remains. Forced colors:system ButtonText/Highlight/GrayText replace appropriate surfaces/indicators; contrast remains under user control.

Three elevations are literal per-mode tokens:small card shadow, medium floating-panel shadow, large modal shadow. Dark themes receive explicit dark elevation values rather than relying solely on border changes. Scrollbars use explicit8px styling where supported; browser/OS accessibility overrides are permitted as a user preference, not an undefined design rule.

## 18. Component coverage and intentional boundaries

Included:typography, links, all four button variants, icon actions, inputs, textarea, search, select, checkbox, radio, switch, range, cards, wells, choices, features, callouts, pills, checklist/progress, empty state, skeleton, table, pagination, nav, tabs, breadcrumb, disclosure, file-selection/drop area, dialog, confirmation, drawer, action menu, popover, tooltip and notifications. `Drevanta_State_Coverage_v1.csv` gives an explicit state policy for each family.

This release supports a **single-value select with typeahead**. Multi-select/tag entry, rich-text editing, drag-sort, color-wheel controls, tree views, data-grid cell editing and calendar-grid picking require a separately versioned component contract before they enter the application. The defined alternatives are ordinary text entry, checkbox groups or the single-value select as appropriate; no native calendar/menu appearance is silently introduced. Date input is the ISO text pattern in section7. This boundary prevents unreviewed component behavior while allowing the specified system to be implemented consistently.

## 19. Reuse and reference API

Load `Drevanta_Components_v1.css`, then `Drevanta_Components_v1.js` with defer. CSS includes the10 fully resolved themes and7 bundled font faces; the module has no framework/network dependency. The standalone HTML bundles both and the full documentation.

```html
<div class="field">
  <label for="framework">Application type</label>
  <select id="framework" name="framework" data-ui-select required aria-describedby="framework-help">
    <option value="" disabled selected>Choose an application type</option>
    <option value="static">Static website</option>
    <option value="next">Next.js</option>
  </select>
  <small id="framework-help">Choose the runtime for this project.</small>
</div>
```

The behavior module handles select ARIA/form wiring. Use `data-ui-validate` on the surrounding form to opt into custom validation. A form submit still belongs to your application; validation only prevents invalid submissions. Browser-native editing, semantic controls and form data remain useful foundations.

| API / hook | Contract |
| --- | --- |
| `DrevantaUI.init(root)` | Initialize newly inserted components. Repeated calls do not duplicate bindings. |
| `refreshSelect(select)` | Reflect programmatic value/option changes. `selectAPI(select)` exposes trigger/panel/open/close for integration/testing. |
| `validateForm(form)` | Return field/message objects; render field errors and linked summary. Application submission is separate. |
| `setBusy(button,true,label)` / false | Keep focus, add progress label/spinner, block duplicate action, then restore original contents. |
| `showDialog(dialog,opener)` | Open one modal, remember focus trigger. `[data-dialog-open]` and `[data-dialog-close]` are declarative equivalents. |
| `toast(message,kind)` | Queue success/info/warning/danger notifications with the durations in section16. |
| `refreshRange(input)` | Reflect programmatic numeric changes into the track and visible output. |
| `dv:menu-select`, `dv:tab-change`, `dv:files-selected` | Bubbling events with selected value/panel/files. Consumers implement domain actions. |


## 20. Validation and references

The generated palette roles were checked numerically using sRGB relative luminance:ordinary text/link/feedback/on-action combinations meet at least 4.5:1 for the explicitly tested surfaces; control/focus/feedback border combinations meet at least 3:1. This covers the literal token pairs in the generated report, not every possible composited page, image, opacity or application-level combination. Disabled text has an authored3:1 target on its disabled surface.

Automated verification for this release checks token completeness, CSS references, bundled fonts, state coverage and DOM-level component behavior, including combobox selection/rollback, disabled options, form submission data, validation, menus, tabs, notifications and busy actions. There is no installed browser engine in this workspace, so actual browser rendering, native-dialog integration and assistive-technology compatibility need application/browser QA; this is a reference implementation, not a conformance certification.

Keyboard and semantic decisions were informed by these primary references; the component-specific choices above are the Drevanta v1 contract:

- [W3C APG select-only combobox](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/examples/combobox-select-only/)
- [W3C APG modal dialog](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)
- [W3C APG tabs](https://www.w3.org/WAI/ARIA/apg/patterns/tabs/)
- [W3C contrast minimum](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)

## 21. Changes from the extraction

| Previously delegated or incomplete | Defined v1 decision |
| --- | --- |
| Heading/strong weights and root size | Explicit H1–H6/strong/em typography;root 16px;body 14/21px;100% scale. |
| External font availability | 7 font faces bundled into CSS/HTML with 2 font licenses. |
| Undefined palette-button/focus properties | All 74 theme properties resolved in all 10 modes; no per-component color fallbacks. |
| Primary pressed token unused | Dedicated primary/secondary/ghost/danger pressed states; explicit busy and disabled states. |
| Variable field dimensions and label-weight inheritance | 40px shell,14/20px 400 control text,8px label/helper gaps;44px coarse. |
| Native open-select menus and option visuals | Custom trigger/listbox/options, selection/checkmark, disabled behavior, viewport placement and keyboard contract. |
| Native checkbox/radio/disclosure chrome | Styled checkbox, indeterminate, radio, switch, range and custom disclosure chevron. |
| Form errors were message-only | Invalid/valid shells, helper/error associations, touched validation and focusable linked error summary. |
| Tab/nav appearance without full interaction model | ARIA tablist/panels, manual activation, roving focus and explicit disabled/selected states. |
| Native destructive confirmation | Styled448px alertdialog;Cancel initial focus;focus return and retained background inertness. |
| No table hover/selection/sort/paging/loading rules | Full row/control/loading/error/empty/pagination contract and working demonstration. |
| Missing floating help/menu and notification policies | Styled menu/popover/tooltip;semantic notifications with pause/queue/dismiss rules. |
| No reusable geometry/motion contract | 57 foundation properties, responsive/coarse-pointer/reduced-motion/forced-colors rules. |

