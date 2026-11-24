# Email composer library

Built-in content for the admin email composer: house-style layouts, imported past emails, and the automation preset emails. The gateway reads only `library.generated.ts`; everything else here is source.

## Regenerate

From the gateway root (uses the gateway's own `mjml`):

```bash
node src/core/email/composer/library/build-library.mjs
```

The build compiles every MJML entry with the gateway's mjml at `validationLevel: 'strict'` and refuses to write the file if anything fails: a validation error, compiled HTML over 102 KB, an `http://` asset or link, a merge tag outside CONTRACT.md (layouts and imports may use only the `all` tags, presets may also use the automation tags), or a copy rule in layouts and presets (no em dashes, "per seat", "contact sales", hype words, misspelled Obvee).

## Sources

| Folder | What | Becomes |
|---|---|---|
| `src/layouts/*.mjml` | Category layouts with placeholder copy | `EMAIL_LIBRARY`, `source: 'layout'` |
| `src/imported/*.mjml` | Past emails rebuilt in the house style (iOS TestFlight, Flow launch, Free onboarding offer, Activate your workspace) | `EMAIL_LIBRARY`, `source: 'imported'`, format `mjml` |
| `src/imported/*.html` + `.txt` | Sent Resend broadcasts kept as HTML, merge tags converted, minified | `EMAIL_LIBRARY`, format `html` |
| `src/gateway/*.html` + `.txt` | The gateway's React Email notifications rendered once with sample data | `EMAIL_LIBRARY`, category `transactional` |
| `src/presets/*.mjml` | Automation emails, one per `PresetKey` | `AUTOMATION_PRESET_EMAILS` |

Each source starts with a comment holding its metadata: `key: value` lines for MJML (`slug`, `name`, `category`, `description`, `subject`, `preheader`, `origin`, `footer`, or `preset` for presets) and `<!--meta {json} -->` for HTML.

MJML sources hold only the card content. `build-library.mjs` wraps it in the shared head (Plus Jakarta Sans, `mj-attributes`, the light, mobile and dark-mode styles), the 600px card and a footer (`marketing`, `transactional`, `invite` or `plain`), so every generated entry is a self-contained MJML document with no `mj-include`. Three macros keep sources short and expand to plain MJML: `<x-brand></x-brand>` (logo row), `<x-bullets>` and `<x-steps>` (lists of `<li>` inside one `mj-text`).

## House style notes

- Assets live at `https://collabute-email-assets.s3.amazonaws.com/email/brand/`: `logo.png`, `x.png`, `linkedin.png`, `youtube.png` (40px icons shown at 20px) and `hero-default.jpg` (a neutral 1040x560 hero to replace per email).
- Dark mode uses `css-class` hooks (`card`, `panel`, `panel-warn`, `panel-info`, `t-ink`, `t-body`, `t-muted`, `t-accent`, `t-warn`, `t-info`, `btn`, `rule`, `hero`, `dot`, `num`) with `prefers-color-scheme` plus `[data-ogsc]`/`[data-ogsb]` rules for Outlook.com.
- Selectors in `mj-style` never use `>`: grapesjs-mjml escapes it to `&gt;` when it exports, which would break the CSS after one edit.
- Write every MJML element with a closing tag (`<mj-image ...></mj-image>`). grapesjs-mjml's default HTML parser does not handle self-closing MJML tags.
- grapesjs rewrites inline styles inside `mj-text` into longhand CSS when it saves (for example `border-radius` becomes four corner properties). The result renders the same.
