#!/usr/bin/env node
// Builds library.generated.ts from the sources in ./src.
// Run from anywhere: node src/core/email/composer/library/build-library.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(DIR, 'src');
const OUT = path.join(DIR, 'library.generated.ts');
const require = createRequire(import.meta.url);
const BT = String.fromCharCode(96);

export const ASSETS = 'https://collabute-email-assets.s3.amazonaws.com/email/brand';
const FONT = "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";
const GMAIL_CLIP_BYTES = 102 * 1024;

const CATEGORIES = ['announcement', 'product_update', 'warning', 'incident', 'promotion', 'newsletter', 'welcome', 'transactional', 'lifecycle', 'imported'];
const PRESET_KEYS = ['welcome', 'activation_day2', 'trial_ending', 'subscription_activated', 'subscription_canceled', 'payment_failed', 'team_invite_reminder'];
const TAGS_ALL = ['first_name', 'email', 'unsubscribe_url', 'preferences_url', 'company_address', 'reply_to_email', 'current_year'];
const TAGS_AUTOMATION = ['plan_name', 'trial_end_date', 'next_charge', 'inviter_name', 'team_name', 'invite_url', 'integration_name', 'app_url'];
const TAG_PATTERN = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:\|([^}]*))?\}\}/g;

// ---------------------------------------------------------------- house style
// No ">" in selectors: grapesjs-mjml escapes it inside mj-style on export.

const STYLE = [
  ':root { color-scheme: light dark; supported-color-schemes: light dark; }',
  'a[x-apple-data-detectors] { color: inherit !important; text-decoration: none !important; font-size: inherit !important; font-family: inherit !important; font-weight: inherit !important; line-height: inherit !important; }',
  '.t-body strong, .t-body b { color: #111111; font-weight: 600; }',
  '.t-body a { color: #111111; text-decoration: underline; }',
  '.panel-warn .num { background-color: #f4e6c4 !important; color: #8a6212 !important; }',
  '@media only screen and (max-width: 620px) {',
  '  .card { margin: 0 10px !important; }',
  '  .px { padding-left: 0 !important; padding-right: 0 !important; }',
  '  .h1 div { font-size: 30px !important; line-height: 36px !important; }',
  '  .gap div { height: 12px !important; line-height: 12px !important; }',
  '}',
  '@media (prefers-color-scheme: dark) {',
  '  body, .bg-outer { background-color: #0c0c0d !important; }',
  '  .card, .card table { background-color: #19191b !important; }',
  '  .panel td { background-color: #232326 !important; border-color: #2c2c2f !important; }',
  '  .panel-warn td { background-color: #2a2416 !important; border-color: #4a3d1f !important; }',
  '  .panel-info td { background-color: #1a2230 !important; border-color: #2a3a52 !important; }',
  '  .t-ink div, .t-ink strong, .brand-name { color: #f5f5f7 !important; }',
  '  .t-body div { color: #c9c9ce !important; }',
  '  .t-body strong, .t-body b, .t-body a { color: #f5f5f7 !important; }',
  '  .t-muted div, .t-muted a { color: #8e8e93 !important; }',
  '  .t-accent div { color: #b9b0f5 !important; }',
  '  .t-warn div { color: #e6c172 !important; }',
  '  .t-info div { color: #9dbbe6 !important; }',
  '  .dot { background-color: #a99ff0 !important; }',
  '  .num { background-color: #2a2740 !important; color: #c9c1fa !important; }',
  '  .panel-warn .num { background-color: #3d331c !important; color: #ecd08f !important; }',
  '  .chip-info { background-color: #22324a !important; color: #b5cdf0 !important; }',
  '  .chip-warn { background-color: #3a311c !important; color: #ecd08f !important; }',
  '  .rule p { border-top-color: #2c2c2f !important; }',
  '  .hero img { border-color: #2c2c2f !important; }',
  '  .btn td, .btn a { background: #f5f5f7 !important; background-color: #f5f5f7 !important; }',
  '  .btn a { color: #111111 !important; }',
  '}',
  '[data-ogsb] .bg-outer { background-color: #0c0c0d !important; }',
  '[data-ogsb] .card, [data-ogsb] .card table { background-color: #19191b !important; }',
  '[data-ogsb] .panel td { background-color: #232326 !important; }',
  '[data-ogsb] .panel-warn td { background-color: #2a2416 !important; }',
  '[data-ogsb] .panel-info td { background-color: #1a2230 !important; }',
  '[data-ogsc] .t-ink div, [data-ogsc] .brand-name { color: #f5f5f7 !important; }',
  '[data-ogsc] .t-body div { color: #c9c9ce !important; }',
  '[data-ogsc] .t-body strong, [data-ogsc] .t-body a { color: #f5f5f7 !important; }',
  '[data-ogsc] .t-muted div, [data-ogsc] .t-muted a { color: #8e8e93 !important; }',
  '[data-ogsc] .t-accent div { color: #b9b0f5 !important; }',
  '[data-ogsc] .t-warn div { color: #e6c172 !important; }',
  '[data-ogsc] .t-info div { color: #9dbbe6 !important; }',
  '[data-ogsb] .btn td, [data-ogsb] .btn a { background-color: #f5f5f7 !important; }',
  '[data-ogsc] .btn a { color: #111111 !important; }',
].join('\n');

function escapeXml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function head(meta) {
  return [
    '  <mj-head>',
    '    <mj-title>' + escapeXml(meta.subject) + '</mj-title>',
    '    <mj-preview>' + escapeXml(meta.preheader) + '</mj-preview>',
    '    <mj-font name="Plus Jakarta Sans" href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;600&display=swap"></mj-font>',
    '    <mj-attributes>',
    '      <mj-all font-family="' + FONT + '"></mj-all>',
    '      <mj-section padding="0"></mj-section>',
    '      <mj-text font-size="16px" line-height="24px" color="#3a3a3c" padding="0 24px 16px 24px" css-class="t-body px"></mj-text>',
    '      <mj-button background-color="#111111" color="#ffffff" font-size="16px" font-weight="600" line-height="20px" border-radius="10px" inner-padding="13px 22px" padding="8px 24px 8px 24px" align="left" css-class="btn px"></mj-button>',
    '      <mj-image padding="0"></mj-image>',
    '      <mj-divider border-color="#ececf0" border-width="1px" padding="24px 24px 24px 24px" css-class="rule px"></mj-divider>',
    '    </mj-attributes>',
    '    <mj-style>',
    STYLE,
    '    </mj-style>',
    '  </mj-head>',
  ].join('\n');
}

const BRAND = [
  '      <mj-section>',
  '        <mj-column>',
  '          <mj-text css-class="t-ink px" padding="0 24px 0 24px" font-size="18px" line-height="28px" font-weight="600" letter-spacing="-0.01em" color="#111111"><img src="' + ASSETS + '/logo.png" width="28" height="28" alt="" style="display:inline-block;width:28px;height:28px;vertical-align:middle;margin-right:10px;"><span class="brand-name" style="vertical-align:middle;color:#111111;">Collabute</span></mj-text>',
  '        </mj-column>',
  '      </mj-section>',
].join('\n');

const SOCIAL = [
  '        <mj-social align="center" mode="horizontal" icon-size="20px" padding="0 0 16px 0" inner-padding="0 8px">',
  '          <mj-social-element name="brand-x" src="' + ASSETS + '/x.png" href="https://x.com/collabute" alt="Collabute on X" background-color="transparent" icon-size="20px" padding="0 6px"></mj-social-element>',
  '          <mj-social-element name="brand-linkedin" src="' + ASSETS + '/linkedin.png" href="https://www.linkedin.com/company/collabute/" alt="Collabute on LinkedIn" background-color="transparent" icon-size="20px" padding="0 6px"></mj-social-element>',
  '        </mj-social>',
].join('\n');

const FOOT_LINK = 'style="color:#86868b;text-decoration:underline;"';
const SEP = '&nbsp;&nbsp;&middot;&nbsp;&nbsp;';
const SITE = '<a href="https://collabute.ai" ' + FOOT_LINK + '>collabute.ai</a>';
const PREFS = '<a href="{{preferences_url}}" ' + FOOT_LINK + '>Email preferences</a>';
const UNSUB = '<a href="{{unsubscribe_url}}" ' + FOOT_LINK + '>Unsubscribe</a>';
const FOOTERS = {
  marketing: [true, 'Collabute, {{company_address}}<br>You\'re getting this because you use Collabute.<br>' + SITE + SEP + PREFS + SEP + UNSUB],
  transactional: [true, 'Collabute, {{company_address}}<br>You\'re getting this because you have a Collabute account.<br>' + SITE + SEP + PREFS],
  invite: [false, 'Collabute, {{company_address}}<br>You\'re getting this because {{inviter_name}} invited {{email}} to Collabute.<br>' + SITE],
  plain: [false, 'Collabute, {{company_address}}<br>You\'re getting this because you use Collabute.<br>' + SITE + SEP + UNSUB],
};

function footer(kind) {
  const entry = FOOTERS[kind];
  if (!entry) throw new Error('Unknown footer "' + kind + '"');
  const [social, text] = entry;
  return [
    '    <mj-section padding="28px 24px 40px 24px">',
    '      <mj-column>',
    ...(social ? [SOCIAL] : []),
    '        <mj-text align="center" font-size="12px" line-height="18px" color="#86868b" css-class="t-muted px" padding="0 24px 0 24px">' + text + '</mj-text>',
    '      </mj-column>',
    '    </mj-section>',
  ].join('\n');
}

// Small macros so sources stay readable. Each expands to plain MJML:
//   <x-brand></x-brand>                 logo and name row
//   <x-bullets [mj-text attrs]><li>..</li></x-bullets>   lavender-dot list in one mj-text
//   <x-steps [mj-text attrs]><li>..</li></x-steps>       numbered list in one mj-text
function listRow(kind, item, index, last) {
  const marker = kind === 'steps'
    ? '<td width="36" valign="top" style="width:36px;"><div class="num" style="width:24px;height:24px;border-radius:12px;background-color:#efecf9;color:#5b4fc0;font-size:13px;line-height:24px;font-weight:600;text-align:center;">' + (index + 1) + '</div></td>'
    : '<td width="20" valign="top" style="width:20px;padding-top:8px;"><div class="dot" style="width:8px;height:8px;border-radius:4px;background-color:#8b7fd6;line-height:8px;font-size:0;">&nbsp;</div></td>';
  const gap = last ? 0 : kind === 'steps' ? 16 : 14;
  return '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-bottom:' + gap + 'px;"><tr>' + marker + '<td valign="top">' + item + '</td></tr></table>';
}

function expandMacros(body) {
  return body
    .replace(/<x-brand><\/x-brand>/g, BRAND.trim())
    .replace(/<x-(bullets|steps)((?:\s+[a-z-]+="[^"]*")*)>([\s\S]*?)<\/x-\1>/g, (_m, kind, attrs, inner) => {
      const items = [...inner.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => m[1].trim().replace(/\s*\n\s*/g, ' '));
      const rows = items.map((item, index) => listRow(kind, item, index, index === items.length - 1));
      const padding = /padding="/.test(attrs) ? '' : ' padding="0 24px 16px 24px"';
      return '<mj-text' + attrs + padding + '>' + rows.join('') + '</mj-text>';
    });
}

function composeMjml(meta, body) {
  return [
    '<mjml lang="en">',
    head(meta),
    '  <mj-body background-color="#f2f2f4" css-class="bg-outer" width="600px">',
    '    <mj-section>',
    '      <mj-column>',
    '        <mj-spacer height="32px" css-class="gap"></mj-spacer>',
    '      </mj-column>',
    '    </mj-section>',
    '    <mj-wrapper css-class="card" background-color="#ffffff" border-radius="20px" padding="40px 24px 44px 24px">',
    expandMacros(body).replace(/^\n+|\s+$/g, ''),
    '    </mj-wrapper>',
    footer(meta.footer || 'marketing'),
    '  </mj-body>',
    '</mjml>',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------- sources

function parseSource(raw, file) {
  const m = raw.match(/^<!--([\s\S]*?)-->[ \t]*\n?/);
  if (!m) throw new Error(file + ': missing front matter comment');
  const block = m[1].trim();
  let meta;
  if (block.startsWith('meta ')) {
    meta = JSON.parse(block.slice(5));
  } else {
    meta = {};
    for (const line of block.split('\n')) {
      const kv = line.match(/^\s*([a-z_]+):\s*(.*)$/);
      if (kv) meta[kv[1]] = kv[2].trim();
    }
  }
  return { meta, body: raw.slice(m[0].length) };
}

function readDir(dir) {
  const full = path.join(SRC, dir);
  if (!fs.existsSync(full)) return [];
  const files = fs.readdirSync(full).filter((f) => f.endsWith('.mjml') || f.endsWith('.html'));
  const rank = (f) => (f.endsWith('.mjml') ? 0 : 1);
  return files.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).map((f) => path.join(full, f));
}

export function loadLibrary() {
  const entries = [];
  const presets = {};
  const groups = [['layouts', 'layout'], ['imported', 'imported'], ['gateway', 'imported'], ['presets', 'preset']];
  for (const [dir, source] of groups) {
    for (const file of readDir(dir)) {
      const { meta, body } = parseSource(fs.readFileSync(file, 'utf8'), file);
      const format = file.endsWith('.mjml') ? 'mjml' : 'html';
      const content = format === 'mjml' ? composeMjml(meta, body) : body.trim() + '\n';
      if (source === 'preset') {
        presets[meta.preset] = { subject: meta.subject, preheader: meta.preheader, mjml: content, file };
        continue;
      }
      entries.push({
        slug: meta.slug,
        name: meta.name,
        description: meta.description,
        category: meta.category,
        source,
        format,
        subject: meta.subject,
        preheader: meta.preheader || null,
        origin: meta.origin || null,
        content,
        text: format === 'html' ? fs.readFileSync(file.replace(/\.html$/, '.txt'), 'utf8') : null,
        file,
      });
    }
  }
  const order = (e) => ['layouts', 'imported', 'gateway'].indexOf(path.basename(path.dirname(e.file)));
  const layoutOrder = ['announcement', 'product-update', 'newsletter', 'promotion', 'welcome', 'warning', 'incident'];
  entries.sort((a, b) => order(a) - order(b) || (a.source === 'layout' ? layoutOrder.indexOf(a.slug) - layoutOrder.indexOf(b.slug) : 0));
  return { entries, presets };
}

// ---------------------------------------------------------------- checks

const COPY_RULES = [
  [/\u2014/, 'em dash'],
  [/per seat/i, '"per seat"'],
  [/contact sales/i, '"contact sales"'],
  [/\bObve\b|\bObvie\b|\bObvy\b/, 'Obvee spelling'],
  [/\b(revolutionary|game[- ]chang\w*|supercharge\w*|seamless\w*|cutting[- ]edge|blazing|unleash\w*|next[- ]level|magical|effortless\w*)\b/i, 'hype word'],
];

export function compileMjml(mjml) {
  const mjml2html = require('mjml');
  return mjml2html(mjml, { validationLevel: 'strict', keepComments: false });
}

async function check(label, content, format, allowedTags, lintCopy) {
  const problems = [];
  let html = content;
  if (format === 'mjml') {
    let result;
    try {
      result = await compileMjml(content);
    } catch (error) {
      return [label + ': MJML strict validation failed: ' + error.message];
    }
    html = result.html;
    for (const err of result.errors) problems.push(label + ': ' + (err.formattedMessage || err.message));
  }
  const bytes = Buffer.byteLength(html, 'utf8');
  if (bytes > GMAIL_CLIP_BYTES) problems.push(label + ': compiled HTML is ' + bytes + ' bytes, over the 102 KB Gmail clip');
  if (/(?:src|href|background)\s*=\s*["']http:\/\/|url\(\s*['"]?http:\/\//i.test(html)) problems.push(label + ': http:// asset or link');
  for (const m of content.matchAll(TAG_PATTERN)) {
    if (!allowedTags.includes(m[1])) problems.push(label + ': merge tag {{' + m[1] + '}} is not allowed here');
  }
  if (lintCopy) {
    const visible = content.replace(/<mj-style>[\s\S]*?<\/mj-style>/, '').replace(/<[^>]+>/g, ' ');
    for (const [pattern, name] of COPY_RULES) if (pattern.test(visible)) problems.push(label + ': copy rule: ' + name);
  }
  return problems;
}

async function validate({ entries, presets }) {
  const problems = [];
  const slugs = new Set();
  for (const e of entries) {
    const label = path.relative(DIR, e.file);
    if (!e.slug || slugs.has(e.slug)) problems.push(label + ': missing or duplicate slug');
    slugs.add(e.slug);
    if (!CATEGORIES.includes(e.category)) problems.push(label + ': bad category ' + e.category);
    for (const k of ['name', 'description', 'subject']) if (!e[k]) problems.push(label + ': missing ' + k);
    if (e.format === 'html' && !(e.text || '').trim()) problems.push(label + ': missing text version');
    problems.push(...(await check(label, e.content, e.format, TAGS_ALL, e.source === 'layout')));
    for (const m of (e.text || '').matchAll(TAG_PATTERN)) if (!TAGS_ALL.includes(m[1])) problems.push(label + ' text: merge tag {{' + m[1] + '}} is not allowed');
  }
  const presetTags = [...TAGS_ALL, ...TAGS_AUTOMATION];
  for (const key of PRESET_KEYS) {
    const p = presets[key];
    if (!p) { problems.push('preset ' + key + ' is missing'); continue; }
    const label = path.relative(DIR, p.file);
    if (!p.subject || !p.preheader) problems.push(label + ': missing subject or preheader');
    problems.push(...(await check(label, p.mjml, 'mjml', presetTags, true)));
    problems.push(...(await check(label + ' subject', p.subject + ' / ' + p.preheader, 'text', presetTags, true)));
  }
  for (const key of Object.keys(presets)) if (!PRESET_KEYS.includes(key)) problems.push('unknown preset ' + key);
  return problems;
}

// ---------------------------------------------------------------- output

function literal(value) {
  if (value === null || value === undefined) return 'null';
  if (!value.includes('\n')) return JSON.stringify(value);
  const escaped = value.split('\\').join('\\\\').split(BT).join('\\' + BT).split('$' + '{').join('\\$' + '{');
  return BT + escaped + BT;
}

function render({ entries, presets }) {
  const quoteList = (list) => list.map((v) => "'" + v + "'").join(' | ');
  const out = [
    '// Generated by build-library.mjs from ./src. Do not edit by hand; see README.md.',
    '/* eslint-disable */',
    '',
    'export type LibraryCategory = ' + quoteList(CATEGORIES) + ';',
    '',
    'export interface LibraryEntry {',
    '  slug: string;',
    '  name: string;',
    '  description: string;',
    '  category: LibraryCategory;',
    "  source: 'layout' | 'imported';",
    "  format: 'mjml' | 'html';",
    '  subject: string;',
    '  preheader: string | null;',
    '  origin: string | null;',
    '  content: string;',
    '  text: string | null;',
    '}',
    '',
    'export type PresetKey = ' + quoteList(PRESET_KEYS) + ';',
    '',
    'export const EMAIL_LIBRARY: LibraryEntry[] = [',
  ];
  for (const e of entries) {
    out.push('  {');
    for (const k of ['slug', 'name', 'description', 'category', 'source', 'format', 'subject', 'preheader', 'origin']) out.push('    ' + k + ': ' + literal(e[k]) + ',');
    out.push('    content: ' + literal(e.content) + ',');
    out.push('    text: ' + literal(e.text) + ',');
    out.push('  },');
  }
  out.push('];', '', 'export const AUTOMATION_PRESET_EMAILS: Record<PresetKey, { subject: string; preheader: string; mjml: string }> = {');
  for (const key of PRESET_KEYS) {
    const p = presets[key];
    out.push('  ' + key + ': {', '    subject: ' + literal(p.subject) + ',', '    preheader: ' + literal(p.preheader) + ',', '    mjml: ' + literal(p.mjml) + ',', '  },');
  }
  out.push('};', '');
  return out.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const library = loadLibrary();
  const problems = await validate(library);
  if (problems.length) {
    console.error(problems.join('\n'));
    console.error('\n' + problems.length + ' problem(s); library.generated.ts not written.');
    process.exit(1);
  }
  fs.writeFileSync(OUT, render(library));
  console.log('Wrote ' + path.relative(process.cwd(), OUT) + ': ' + library.entries.length + ' library entries, ' + Object.keys(library.presets).length + ' presets.');
}
