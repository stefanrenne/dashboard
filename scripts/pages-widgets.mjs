// Writes one documentation page per widget into the staged widgets part of the Pages site (see
// scripts/pages.sh, DOCS_PART=widgets; it is served under /widgets/): the widget's README.md
// (intro, fields, example) with its version, source, an example image (made by
// scripts/widget-images.mjs, when there is one, and one per docsImages entry) and an options
// table taken from widget.yaml, with a table of a list option's item keys (its `items:`).
// Widgets are split, as in homepage, into service widgets and header widgets (those whose
// example is a widgets.yaml entry), and all of them are listed on the part's home page. Links to
// the dashboard's docs are absolute (/configuration/...): they go to its latest version.
//   node scripts/pages-widgets.mjs <site> <collection repo dir> <tag>

import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { docsImages, exampleEntry } from './widget-images.mjs';

const COLLECTION = 'https://github.com/stefanrenne/dashboard-widgets';

export function widgetFolders(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((d) => fs.existsSync(path.join(dir, d, 'widget.yaml')))
    .sort()
    .map((d) => path.join(dir, d));
}

/** The line comments of the keys directly under a top-level `section:` of widget.yaml. */
function lineComments(yamlText, section) {
  const comments = {};
  let inside = false;
  for (const line of yamlText.split('\n')) {
    if (/^\S/.test(line)) inside = line.startsWith(`${section}:`);
    const m = inside && /^ {2}(\w+):.*?#\s*(.+)$/.exec(line);
    if (m) comments[m[1]] = m[2].trim().replace(/^\w/, (c) => c.toUpperCase());
  }
  return comments;
}

/** Attributes from widget.yaml (for a service's `filter:`), each with its line comment. */
export function attributeRows(yamlText) {
  const comments = lineComments(yamlText, 'attributes');
  return Object.entries(YAML.parse(yamlText).attributes ?? {}).map(([name, def]) => ({ name, type: def?.type, description: comments[name] ?? '' }));
}

/** Options from widget.yaml, each with the comment at the end of its line as description. */
export function optionRows(yamlText) {
  const manifest = YAML.parse(yamlText);
  const comments = lineComments(yamlText, 'options');
  return Object.entries(manifest.options ?? {}).map(([name, def]) => ({
    name,
    type: def.type === 'enum' ? def.values.join(' / ') : def.type,
    required: def.required === true,
    default: def.default,
    secret: def.secret === true,
    description: comments[name] ?? '',
  }));
}

// Addresses of the site before Configuration got a page per file; collection READMEs may still
// use them, and an anchor does not survive a redirect.
const MOVED = [
  [/\]\(\.\.\/\.\.\/configuration\.html#(settings|services|bookmarks|docker|kubernetes|proxmox)yaml\)/g, (_, f) => `](../../configuration/${f}.html)`],
  [/\]\(\.\.\/\.\.\/configuration\.html#widgetsyaml\)/g, () => '](../../configuration/header-widgets.html)'],
  [/\]\(\.\.\/\.\.\/configuration\.html(#[a-z-]+)?\)/g, (_, a) => `](../../configuration/${a ?? ''})`],
  [/\]\(\.\.\/\.\.\/discovery\.html#docker[a-z-]*\)/g, () => '](../../configuration/docker.html#discovery)'],
  [/\]\(\.\.\/\.\.\/discovery\.html#kubernetes\)/g, () => '](../../configuration/kubernetes.html#discovery)'],
];
/** A README's links, fixed for moved pages, then pointed at the dashboard's docs from wherever the widgets part is served. */
export const movedLinks = (markdown) => MOVED.reduce((md, [re, to]) => md.replace(re, to), markdown).replace(/\]\(\.\.\/\.\.\//g, '](/');

const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ');
const code = (value) => (value === undefined ? '' : `\`${cell(typeof value === 'string' ? value : JSON.stringify(value))}\``);

function attributesTable(rows) {
  const lines = ['| Attribute | Type | Description |', '|---|---|---|'];
  for (const r of rows) lines.push(`| \`${r.name}\` | ${cell(r.type)} | ${cell(r.description)} |`);
  return lines.join('\n') + '\n';
}

/**
 * The keys of a list option's items (`items:` under the option in widget.yaml, for the docs only),
 * with their line comments: { option: rows } for every option that has them.
 */
export function itemRows(yamlText) {
  const manifest = YAML.parse(yamlText);
  const comments = {};
  let inOptions = false;
  let option = null;
  let inItems = false;
  for (const line of yamlText.split('\n')) {
    if (/^\S/.test(line)) { inOptions = line.startsWith('options:'); option = null; inItems = false; continue; }
    if (!inOptions) continue;
    const top = /^ {2}(\w+):/.exec(line);
    if (top) { option = top[1]; inItems = false; continue; }
    if (/^ {4}items:/.test(line)) { inItems = true; continue; }
    if (/^ {4}\w/.test(line)) { inItems = false; continue; }
    const m = inItems && option && /^ {6}(\w+):.*?#\s*(.+)$/.exec(line);
    if (m) (comments[option] ??= {})[m[1]] = m[2].trim().replace(/^\w/, (c) => c.toUpperCase());
  }
  const out = {};
  for (const [name, def] of Object.entries(manifest.options ?? {})) {
    if (def?.type !== 'list' || !def.items || typeof def.items !== 'object') continue;
    out[name] = Object.entries(def.items).map(([key, d]) => ({
      name: key,
      type: d?.type === 'enum' ? d.values.join(' / ') : d?.type ?? '',
      required: d?.required === true,
      default: d?.default,
      secret: d?.secret === true,
      description: comments[name]?.[key] ?? '',
    }));
  }
  return out;
}

function optionsTable(rows) {
  if (rows.length === 0) return 'This widget has no options.\n';
  const lines = ['| Option | Type | Required | Default | Description |', '|---|---|---|---|---|'];
  for (const r of rows) {
    const description = [r.secret ? '**Secret**: stays on the server.' : '', cell(r.description)].filter(Boolean).join(' ');
    lines.push(`| \`${r.name}\` | ${cell(r.type)} | ${r.required ? 'yes' : ''} | ${code(r.default)} | ${description} |`);
  }
  return lines.join('\n') + '\n';
}

/**
 * The page for one widget folder of the collection at `source.tag`.
 * Returns { id, name, description, markdown } (markdown without front matter).
 */
const html = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** An image with an optional caption (options, in code) for a row of them. */
const figure = (src, alt, caption) => `<figure><img src="${html(src)}" alt="${html(alt)}">${caption ? `<figcaption><code>${html(caption)}</code></figcaption>` : ''}</figure>`;

export function widgetPage(dir, source, image = null, more = []) {
  const yamlText = fs.readFileSync(path.join(dir, 'widget.yaml'), 'utf8');
  const manifest = YAML.parse(yamlText);
  const readmeFile = path.join(dir, 'README.md');
  let readme = fs.existsSync(readmeFile) ? fs.readFileSync(readmeFile, 'utf8') : `# ${manifest.name}\n\n${manifest.description ?? ''}\n`;
  if (!/^# /.test(readme)) readme = `# ${manifest.name}\n\n${readme}`;
  readme = movedLinks(readme);

  const id = manifest.id;
  // the widget's own images (setup screenshots) in its docs/ folder are served next to its page
  readme = readme.replace(/\]\((?:\.\/)?docs\//g, `](${id}/`);
  const where = `[Widget collection](${COLLECTION}) ${source.tag} · [source](${COLLECTION}/tree/${source.tag}/widgets/${id})`;
  const also = (manifest.aliases ?? []).map((a) => ` (or \`${a}\`)`).join('');
  const info = `\`type: ${id}\`${also} · version ${manifest.version} · widget API ${manifest.apiVersion} · ${where}\n{: .fs-3 .text-grey-dk-000 }\n` +
    (image && !more.length ? `\n![${manifest.name} with example data](${image})\n` : '') +
    // docsImages: the same example with other options, side by side with the first image, each
    // with those options as its caption
    (more.length ? `\n<div class="widget-images">\n${[
      ...(image ? [figure(image, `${manifest.name} with example data`, null)] : []),
      ...more.map(({ src, options }) => {
        const what = Object.entries(options).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join(', ');
        return figure(src, `${manifest.name} with ${what}`, what);
      }),
    ].join('\n')}\n</div>\n` : '');
  const [title, ...rest] = readme.split('\n');
  let body = rest.join('\n').replace(/^## Fields$/m, '## Display fields');
  const fields = displayFields(body, manifest);
  if (fields.length) body = body.replace(/^## Display fields\n\n?([\s\S]*?)(?=^## |(?![\s\S]))/m, (all, text) =>
    `## Display fields\n\n${text.trimEnd()}\n\nPick them with \`fields:\` in the entry${manifest.defaultFields ? `; without it the widget shows ${manifest.defaultFields.map((f) => `\`${f}\``).join(', ')}` : ''}.\n\n`);
  let readmeAttributes = '';
  body = body.replace(/^## (?:Filter )?[Aa]ttributes\n([\s\S]*?)(?=^## |(?![\s\S]))/m, (all, text) => {
    readmeAttributes = text.trim();
    return '';
  });
  body = withFieldsInExample(body, [id, ...(manifest.aliases ?? [])], fields);

  const attributes = attributeRows(yamlText);
  const filterAttributes = attributes.length || readmeAttributes
    ? `\n## Filter attributes\n\nPublic values a service's \`filter:\` can read, as \`widget.<attribute>\`; see [Filters](/configuration/filters.html).\n\n` +
      (readmeAttributes ? `${readmeAttributes}\n\n` : '') + (attributes.length ? attributesTable(attributes) : '')
    : '';
  const items = Object.entries(itemRows(yamlText)).map(([name, rows]) => `\n### Each entry of \`${name}\`\n\n${optionsTable(rows).replace('| Option |', '| Key |')}`).join('');
  const options = `## Configuration options\n\n${optionsTable(optionRows(yamlText))}${items}\nEvery widget also takes \`refresh\` (or \`refreshInterval\` in ms), \`fields\` and \`hideErrors\`; see [Services](/configuration/services.html).\n${filterAttributes}`;

  const example = body.search(/^## Example/m);
  body = example === -1 ? `${body.trimEnd()}\n\n${options}` : `${body.slice(0, example)}${options}\n${body.slice(example)}`;
  const kind = exampleEntry(dir, 'http://example.lan')?.kind === 'header' ? 'header' : 'service';
  return { id, name: manifest.name, description: manifest.description ?? '', kind, markdown: `${title}\n\n${info}${body}` };
}

/** The block keys under the README's Display fields (backticked), or none. */
export function displayFields(body, manifest) {
  const section = /^## Display fields\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(body)?.[1] ?? '';
  return [...new Set([...section.matchAll(/`([A-Za-z0-9_.]+)`/g)].map((m) => m[1]))];
}

/**
 * The README's example with the display fields written out: `fields: [...]` after the first
 * `type: <id>` (a service widget) or under `- <id>:` (a header widget), unless it has `fields:`.
 */
export function withFieldsInExample(body, types, fields) {
  if (!fields.length) return body;
  const at = body.search(/^## Example/m);
  if (at === -1) return body;
  const head = body.slice(0, at);
  const example = body.slice(at).replace(/```ya?ml\n([\s\S]*?)```/, (block, yaml) => {
    if (/^\s*fields:/m.test(yaml)) return block;
    const lines = yaml.split('\n');
    const line = `fields: [${fields.join(', ')}]   # the display fields; leave out for the defaults`;
    for (let i = 0; i < lines.length; i++) {
      const service = /^(\s*)type: (\S+)\s*$/.exec(lines[i]);
      if (service && types.includes(service[2])) {
        lines.splice(i + 1, 0, `${service[1]}${line}`);
        return block.replace(yaml, lines.join('\n'));
      }
      const header = /^(\s*)- (\S+):\s*$/.exec(lines[i]);
      if (header && types.includes(header[2])) {
        lines.splice(i + 1, 0, `${header[1]}    ${line}`);
        return block.replace(yaml, lines.join('\n'));
      }
    }
    return block;
  });
  return head + example;
}

function writePage(file, frontMatter, markdown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // raw: {{DASHBOARD_VAR_*}} in the examples must reach the page as written
  fs.writeFileSync(file, `---\n${YAML.stringify(frontMatter)}---\n{% raw %}\n${markdown.trimEnd()}\n{% endraw %}\n`);
}

function table(pages, prefix) {
  const rows = ['| Widget | `type` | What it shows |', '|---|---|---|'];
  for (const p of pages) rows.push(`| [${cell(p.name)}](${prefix}${p.id}.html) | \`${p.id}\` | ${cell(p.description)} |`);
  return rows.join('\n');
}

// Pages stay at collection/<id>.html of the part (/widgets/collection/<id>.html) whatever their
// section: other sites link there.
function section(site, { folder, title, navOrder, intro, pages }) {
  writePage(path.join(site, folder, 'index.md'),
    { title, parent: 'Widgets', nav_order: navOrder, has_children: true, has_toc: false, permalink: `/${folder}/` },
    `# ${title}\n\n${intro}\n\n${table(pages, '../collection/')}`);
  for (const p of pages) {
    writePage(path.join(site, 'collection', `${p.id}.md`),
      { title: p.name, parent: title, grand_parent: 'Widgets', permalink: `/collection/${p.id}.html` }, p.markdown);
  }
}

const DOC_IMAGE = /\.(png|jpe?g|webp|gif|svg)$/i;

/** A widget's docs/ images (its setup screenshots) to <site>/collection/<id>/, where its page links them. */
function copyDocImages(dir, to) {
  const from = path.join(dir, 'docs');
  if (!fs.existsSync(from)) return;
  for (const f of fs.readdirSync(from).filter((f) => DOC_IMAGE.test(f))) {
    fs.mkdirSync(to, { recursive: true });
    fs.copyFileSync(path.join(from, f), path.join(to, f));
  }
}

/**
 * The widget pages, their two sections and the list on the part's home page (`README.md` of the
 * staged part, when there). `<site>/collection/images/<id>.png` is a widget's image.
 */
export function writeWidgetPages({ site, collectionDir, collectionTag }) {
  const images = path.join(site, 'collection', 'images');
  const all = widgetFolders(path.join(collectionDir, 'widgets')).map((d) => {
    const id = path.basename(d);
    copyDocImages(d, path.join(site, 'collection', id));
    const image = fs.existsSync(path.join(images, `${id}.png`)) ? `images/${id}.png` : null;
    const more = docsImages(d).filter(([name]) => fs.existsSync(path.join(images, `${id}--${name}.png`))).map(([name, options]) => ({ src: `images/${id}--${name}.png`, options }));
    return widgetPage(d, { kind: 'collection', tag: collectionTag }, image, more);
  });
  const service = all.filter((p) => p.kind === 'service');
  const header = all.filter((p) => p.kind === 'header');
  const from = `From the [widgets collection](${COLLECTION}) ${collectionTag}, always installed.`;
  section(site, { folder: 'collection', title: 'Service widgets', navOrder: 1, pages: service,
    intro: `Widgets on a service's card, under \`widget:\` in [services.yaml](/configuration/services.html). ${from}` });
  section(site, { folder: 'header', title: 'Header widgets', navOrder: 2, pages: header,
    intro: `Widgets in the page's header, in [widgets.yaml](/configuration/header-widgets.html). ${from}` });

  const index = path.join(site, 'README.md');
  if (fs.existsSync(index)) {
    const list = `\n{% raw %}\n## Service widgets\n\n${table(service, 'collection/')}\n\n## Header widgets\n\n${table(header, 'collection/')}\n{% endraw %}\n`;
    fs.appendFileSync(index, list);
  }
  return { collection: all.length, service: service.length, header: header.length, images: all.filter((p) => /\]\(images\/|src="images\//.test(p.markdown)).length };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [site, collectionDir, collectionTag] = process.argv.slice(2);
  const n = writeWidgetPages({ site, collectionDir, collectionTag });
  console.log(`widget pages: ${n.service} service and ${n.header} header widgets, ${n.images} with an image`);
}
