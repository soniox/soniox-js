#!/usr/bin/env node

/**
 * Post-processes TypeDoc markdown output into two consolidated MDX files:
 *   - classes.mdx   (all Class.*.md)
 *   - types.mdx     (TypeAlias.*.md + Interface.*.md)
 *
 * Fixes internal links, strips HTML anchors, removes implementation details,
 * and reshapes heading hierarchy.
 *
 * Usage:
 *   node scripts/consolidate-docs.mjs <package>
 *
 * Where <package> is one of: node, client, react
 *
 * MDX angle-bracket sanitisation is handled by TypeDoc's `sanitizeComments`
 * option — see typedoc.*.json.
 */

import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, basename } from 'node:path';

// ── per-package configuration ───────────────────────────────────────────────

const PACKAGE_CONFIGS = {
  node: {
    sdkLabel: 'Soniox Node SDK',
    /** Classes whose constructors are internal (users access via client properties or catch them) */
    internalAPIs: new Set([
      'SonioxFilesAPI',
      'SonioxSttApi',
      'SonioxModelsAPI',
      'SonioxWebhooksAPI',
      'SonioxAuthAPI',
      'SonioxConcurrencyLimitsAPI',
      'SonioxUsageLogsAPI',
      'SonioxRealtimeApi',
      'SonioxTtsApi',
      'SonioxVoicesAPI',
      'SonioxInteractionsAPI',
      'SonioxInteraction',
      'FileListResult',
      'VoiceListResult',
      'InteractionListResult',
      'InteractionTranscriptResult',
      // Error classes — users catch these but don't construct them
      'SonioxError',
      'SonioxHttpError',
      'RealtimeError',
      'AuthError',
      'BadRequestError',
      'QuotaError',
      'ConnectionError',
      'NetworkError',
      'AbortError',
      'StateError',
    ]),
    /** Desired class ordering in classes.mdx */
    classOrder: [
      'Class.SonioxNodeClient.md',
      'Class.SonioxFilesAPI.md',
      'Class.SonioxSttApi.md',
      'Class.SonioxModelsAPI.md',
      'Class.SonioxWebhooksAPI.md',
      'Class.SonioxAuthAPI.md',
      'Class.SonioxConcurrencyLimitsAPI.md',
      'Class.SonioxUsageLogsAPI.md',
      'Class.SonioxRealtimeApi.md',
      'Class.SonioxFile.md',
      'Class.SonioxTranscription.md',
      'Class.SonioxTranscript.md',
      'Class.FileListResult.md',
      'Class.TranscriptionListResult.md',
      'Class.UsageLogListResult.md',
      'Class.RealtimeSttSession.md',
      'Class.RealtimeSegmentBuffer.md',
      'Class.RealtimeUtteranceBuffer.md',
      'Class.SonioxInteractionsAPI.md',
      'Class.SonioxInteraction.md',
      'Class.InteractionListResult.md',
      'Class.InteractionTranscriptResult.md',
      'Class.InteractionWebhookTools.md',
      'Class.Conversation.md',
      'Class.InteractionSession.md',
      'Class.PacedAudioSink.md',
      'Class.ReportedAudioSink.md',
      // Error classes
      'Class.SonioxError.md',
      'Class.SonioxHttpError.md',
      'Class.RealtimeError.md',
      'Class.AuthError.md',
      'Class.BadRequestError.md',
      'Class.QuotaError.md',
      'Class.ConnectionError.md',
      'Class.NetworkError.md',
      'Class.AbortError.md',
      'Class.StateError.md',
    ],
  },
  client: {
    sdkLabel: 'Soniox Client SDK',
    /** Classes whose constructors are internal (users access via client methods or catch them) */
    internalAPIs: new Set([
      'Recording',
      // Error classes — users catch these but don't construct them
      'SonioxError',
      'SonioxHttpError',
      'RealtimeError',
      'AuthError',
      'BadRequestError',
      'NetworkError',
      'ConnectionError',
      'AbortError',
      'StateError',
      'AudioPermissionError',
      'AudioDeviceError',
      'AudioUnavailableError',
    ]),
    /** Desired class ordering in classes.mdx */
    classOrder: [
      'Class.SonioxClient.md',
      'Class.Recording.md',
      'Class.MicrophoneSource.md',
      'Class.BrowserPermissionResolver.md',
      // Error classes
      'Class.AudioPermissionError.md',
      'Class.AudioDeviceError.md',
      'Class.AudioUnavailableError.md',
    ],
  },
  react: {
    sdkLabel: 'Soniox React SDK',
    /** Classes whose constructors are internal */
    internalAPIs: new Set([]),
    /** Desired class ordering in classes.mdx */
    classOrder: [],
  },
};

// ── resolve package from CLI ────────────────────────────────────────────────

const pkg = process.argv[2];
if (!pkg || !PACKAGE_CONFIGS[pkg]) {
  console.error(`Usage: node scripts/consolidate-docs.mjs <package>`);
  console.error(`  package: ${Object.keys(PACKAGE_CONFIGS).join(', ')}`);
  process.exit(1);
}

const config = PACKAGE_CONFIGS[pkg];
const ROOT = import.meta.dirname;
const INPUT_DIR = join(ROOT, `../generated/docs/${pkg}/api-reference`);
const OUTPUT_DIR = join(ROOT, `../generated/docs/${pkg}`);

// ── helpers ──────────────────────────────────────────────────────────────────

/** Map from original filename → { target, anchor, classSlug? } */
function buildLinkMap(classFiles, typeFiles) {
  const map = new Map();
  for (const f of classFiles) {
    const name = extractName(f);
    const slug = slugify(name);
    map.set(basename(f), { target: 'classes', anchor: slug, classSlug: slug, hidesConstructor: hidesConstructor(f) });
  }
  for (const f of typeFiles) {
    const name = extractName(f);
    const slug = slugify(name);
    map.set(basename(f), { target: 'types', anchor: typeAnchor(f, typeFiles), typeSlug: slug });
  }
  return map;
}

/** Extract the display name from the first heading of a file */
function extractName(filePath) {
  const content = readFileSync(filePath, 'utf-8');
  const m = content.match(/^#\s+(?:~~)?(?:Class|Type Alias|Interface|Function):\s*(.+?)(?:~~)?$/m);
  return m ? m[1].trim() : basename(filePath, '.md');
}

/**
 * The anchor of a section of types.mdx. A function can differ from a type only in case, such as
 * `conversationPhase()` and `ConversationPhase`, and then needs an anchor of its own.
 */
function typeAnchor(filePath, typeFiles) {
  const slug = slugify(extractName(filePath));
  const isFunction = basename(filePath).startsWith('Function.');
  const taken = typeFiles.some((f) => f !== filePath && slugify(extractName(f)) === slug);
  return isFunction && taken ? `${slug}-function` : slug;
}

/** Whether the class's constructor is hidden. Generic parameters (`Foo\<T\>`) are not part of its name. */
function hidesConstructor(filePath) {
  return config.internalAPIs.has(extractName(filePath).replace(/\\?<.*$/, ''));
}

/** GitHub-flavored markdown slug */
function slugify(text) {
  return text
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/\s+/g, '-')
    .trim();
}

/**
 * Strip a markdown h2 section (heading + body) up to the next h2 or EOF.
 * No `m` flag so `$` means true end-of-string.
 */
function stripH2Section(content, heading) {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`\\n## ${escaped}\\n[\\s\\S]*?(?=\\n## |$)`, 'g');
  return content.replace(re, '\n');
}

// ── shared pre-processing ───────────────────────────────────────────────────

function preProcess(content, filePath) {
  // Strip "## Implements"
  content = stripH2Section(content, 'Implements');

  // Strip constructors for internal API classes (users don't construct them)
  if (hidesConstructor(filePath)) {
    content = stripH2Section(content, 'Constructors');
  }

  // Strip "#### Implementation of" blocks
  content = content.replace(/\n#### Implementation of\n[\s\S]*?(?=\n#{1,5} |\n\*\*\*|$)/g, '');

  // Strip <a id="..."></a> HTML tags
  content = content.replace(/<a id="[^"]*"><\/a>\s*/g, '');

  // Rewrite top heading: "# Class: Foo" or "# ~~Type Alias: Foo~~" → "## Foo"
  content = content.replace(/^#\s+(?:~~)?(?:Class|Type Alias|Interface|Function):\s*(.+?)(?:~~)?$/m, '## $1');

  return content;
}

function rewriteLinks(content, linkMap) {
  return content.replace(/\[([^\]]*)\]\(([^)]+\.md)(?:#([^)]*))?\)/g, (_match, text, file, fragment) => {
    const entry = linkMap.get(file);
    if (!entry) {
      // Constants have no section of their own
      return file.startsWith('Variable.') ? text : _match;
    }
    if (fragment === 'constructor' && entry.hidesConstructor) {
      return `[${text}](${entry.target}#${entry.anchor})`;
    }
    // For class files, prefix method-level fragments with the class slug
    if (fragment && entry.classSlug) {
      return `[${text}](${entry.target}#${entry.classSlug}-${fragment})`;
    }
    // Consolidated type pages also need scoped anchors for interface/type members
    // such as Interface.Foo.md#bar, otherwise common member names collide.
    if (fragment && entry.typeSlug) {
      return `[${text}](${entry.target}#${entry.typeSlug}-${slugify(fragment)})`;
    }
    return `[${text}](${entry.target}#${fragment || entry.anchor})`;
  });
}

/** Gives a row of a properties table an anchor, so links to the property land on it. */
function addPropertyAnchor(line, slug) {
  const m = line.match(/^\|\s+(?:~~)?`([^`]+)`/);
  return m ? line.replace(/^\|\s+/, `| <a id="${slug}-${slugify(m[1])}"></a> `) : line;
}

/**
 * Links within a class or type, such as `[start](#start)`, and links to a member can name an anchor
 * that the consolidated page does not have, or has several times. Points each link at the anchor of
 * the member in its own section, or at the section if the member has no anchor.
 */
function resolveAnchors(section, target, slug, anchors) {
  return section.replace(/\]\((classes|types)?#([^)]+)\)/g, (match, page, fragment) => {
    const link = (p, anchor) => `](${p === target && !page ? '' : p}#${anchor})`;
    if (!page) {
      const own = `${slug}-${slugify(fragment)}`;
      return link(target, anchors[target].has(own) ? own : slug);
    }
    if (anchors[page].has(fragment)) return match;
    // A member without an anchor: the longest section name that the fragment starts with
    const owner = [...anchors[page]].filter((a) => fragment.startsWith(`${a}-`)).sort((a, b) => b.length - a.length)[0];
    if (!owner) throw new Error(`No anchor ${page}#${fragment}, linked from ${target}#${slug}`);
    return link(page, owner);
  });
}

/** The anchors of a section: its heading, and every `<a id>` in it. */
function sectionAnchors(section) {
  const heading = section.match(/^## (.+)$/m);
  return [...(heading ? [slugify(heading[1])] : []), ...[...section.matchAll(/<a id="([^"]+)">/g)].map((m) => m[1])];
}

function cleanUp(content) {
  return content.replace(/\n{4,}/g, '\n\n\n').trim();
}

// ── class file processing ───────────────────────────────────────────────────
//
// Target hierarchy:
//   ## ClassName
//   ### Constructor | ### methodName() | ### propertyName
//   **Parameters** / **Returns** / **Throws** / **Example**
//
// Group headings (Constructors, Methods, Accessors) are removed.
// Properties / Example keep their ### heading.

const STRIP_H2 = new Set(['Constructors', 'Methods', 'Accessors']);
const STRIP_H4 = new Set(['Get Signature', 'Set Signature']);

function processClassFile(filePath, linkMap) {
  let content = preProcess(readFileSync(filePath, 'utf-8'), filePath);

  const lines = content.split('\n');
  let classSlug = '';
  let firstH2 = false;
  let inProperties = false;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(#{2,6})\s+(.+)$/);
    if (!m) {
      if (inProperties) lines[i] = addPropertyAnchor(lines[i], classSlug);
      continue;
    }
    const level = m[1].length;
    const text = m[2];

    // First ## is the class name — keep as-is
    if (!firstH2 && level === 2) {
      firstH2 = true;
      classSlug = slugify(text);
      continue;
    }

    inProperties = level === 2 && text === 'Properties';
    if (level === 2) {
      if (STRIP_H2.has(text)) {
        lines[i] = ''; // remove group headings
      } else {
        // Section headings (Properties, Example) → ### with anchor
        const anchor = `${classSlug}-${slugify(text)}`;
        lines[i] = `<a id="${anchor}"></a>\n\n### ${text}`;
      }
    } else if (level === 3) {
      // Individual method / constructor / accessor → ### with anchor
      const anchor = `${classSlug}-${slugify(text)}`;
      lines[i] = `<a id="${anchor}"></a>\n\n### ${text}`;
    } else if (level === 4 && STRIP_H4.has(text)) {
      lines[i] = ''; // drop "Get Signature" / "Set Signature"
    } else {
      // Parameters, Returns, Throws, Example, Type Parameters, etc. → bold
      lines[i] = `**${text}**`;
    }
  }

  content = rewriteLinks(lines.join('\n'), linkMap);
  return cleanUp(content);
}

// ── type file processing ────────────────────────────────────────────────────
//
// Target hierarchy:
//   ## TypeName
//   **everything else bold**

function processTypeFile(filePath, linkMap) {
  let content = preProcess(readFileSync(filePath, 'utf-8'), filePath);

  const lines = content.split('\n');
  let firstH2 = false;
  let typeSlug = '';
  let inProperties = false;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(#{2,6})\s+(.+)$/);
    if (!m) {
      if (inProperties) lines[i] = addPropertyAnchor(lines[i], typeSlug);
      continue;
    }

    if (!firstH2 && m[1].length === 2) {
      firstH2 = true;
      typeSlug = slugify(m[2]);
      const anchor = linkMap.get(basename(filePath)).anchor;
      if (anchor !== typeSlug) lines[i] = `<a id="${anchor}"></a>\n\n${lines[i]}`;
      continue;
    }
    inProperties = m[1].length === 2 && m[2] === 'Properties';
    if (m[1].length <= 3) {
      const anchor = `${typeSlug}-${slugify(m[2])}`;
      lines[i] = `<a id="${anchor}"></a>\n\n**${m[2]}**`;
    } else {
      lines[i] = `**${m[2]}**`;
    }
  }

  content = rewriteLinks(lines.join('\n'), linkMap);
  return cleanUp(content);
}

// ── main ────────────────────────────────────────────────────────────────────

const allFiles = readdirSync(INPUT_DIR)
  .filter((f) => f.endsWith('.md') && f !== 'README.md')
  .map((f) => join(INPUT_DIR, f))
  .sort();

const classFiles = allFiles.filter((f) => basename(f).startsWith('Class.'));
const typeAliasFiles = allFiles.filter((f) => basename(f).startsWith('TypeAlias.'));
const interfaceFiles = allFiles.filter((f) => basename(f).startsWith('Interface.'));
const functionFiles = allFiles.filter((f) => basename(f).startsWith('Function.'));
const typeFiles = [...typeAliasFiles, ...interfaceFiles, ...functionFiles].sort();

const linkMap = buildLinkMap(classFiles, typeFiles);

// ── Desired class order ─────────────────────────────────────────────────────

const orderedClassFiles = config.classOrder.map((name) => classFiles.find((f) => basename(f) === name)).filter(Boolean);
for (const f of classFiles) {
  if (!orderedClassFiles.includes(f)) orderedClassFiles.push(f);
}

// ── Build classes.mdx ───────────────────────────────────────────────────────

const orderedTypeFiles = [...typeAliasFiles.sort(), ...interfaceFiles.sort(), ...functionFiles.sort()];
const rawClassSections = orderedClassFiles.map((f) => processClassFile(f, linkMap));
const rawTypeSections = orderedTypeFiles.map((f) => processTypeFile(f, linkMap));

const anchors = {
  classes: new Set(rawClassSections.flatMap(sectionAnchors)),
  types: new Set(rawTypeSections.flatMap(sectionAnchors)),
};
const resolve = (target) => (section) =>
  resolveAnchors(section, target, slugify(section.match(/^## (.+)$/m)[1]), anchors);

const classSections = rawClassSections.map(resolve('classes'));

const classesContent = `---
title: "Classes"
description: "${config.sdkLabel} — Class Reference"
---

${classSections.join('\n\n---\n\n')}
`;

// ── Build types.mdx ─────────────────────────────────────────────────────────

const typeSections = rawTypeSections.map(resolve('types'));

const typesContent = `---
title: "Types"
description: "${config.sdkLabel} — Types Reference"
---

${typeSections.join('\n\n---\n\n')}
`;

// ── Write ───────────────────────────────────────────────────────────────────

writeFileSync(join(OUTPUT_DIR, 'classes.mdx'), classesContent);
writeFileSync(join(OUTPUT_DIR, 'types.mdx'), typesContent);

console.log(
  `[${pkg}] ✓ classes.mdx  (${orderedClassFiles.length} classes, ${(classesContent.length / 1024).toFixed(1)} KB)`
);
console.log(
  `[${pkg}] ✓ types.mdx    (${orderedTypeFiles.length} types, ${(typesContent.length / 1024).toFixed(1)} KB)`
);
