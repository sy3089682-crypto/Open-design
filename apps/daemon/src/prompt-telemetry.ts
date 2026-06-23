import { createHash } from 'node:crypto';
import path from 'node:path';

import { redactSecrets } from './redact.js';

export const PROMPT_STACK_REDACTION_VERSION = 'prompt-stack-redaction-v1';
export const PROMPT_STACK_PATH_MARKER = '[REDACTED:path]';

const KIB = 1024;
const DAEMON_SYSTEM_PROMPT_MAX_BYTES = 128 * KIB;
const SECTION_MAX_BYTES = 64 * KIB;
const TOTAL_REDACTED_CONTENT_MAX_BYTES = 512 * KIB;

export type PromptTelemetrySectionKind =
  | 'formOverride'
  | 'daemonSystemPrompt'
  | 'runtimeToolPrompt'
  | 'researchCommandContract'
  | 'runContextPrompt'
  | 'browserUsePromptGuard'
  | 'titleGenerationPrompt'
  | 'clientSystemPrompt'
  | 'echoGuard'
  | 'userRequest'
  | 'skillPrompt'
  | 'designSystemPrompt'
  | 'pluginStagePrompt'
  | 'cwdHint'
  | 'linkedDirsHint'
  | 'attachments'
  | 'commentAttachments'
  | 'promptImagePaths';

/**
 * Cacheable-prefix classification (#4679, reliability epic #3408).
 *
 * Every prompt-stack section is declared `stable` or `volatile` at the point it
 * is added to the union — there is no implicit default. `stable` sections are
 * the cacheable prefix the model provider can reuse across turns of a
 * conversation (daemon system prompt, tool contract, and the big system prompt =
 * design system / skills / memory). `volatile` sections change per turn (run
 * context, research contract, browser-use guard, title task, the user request,
 * attachments, cwd) and MUST sit after the stable block so they never split it.
 *
 * Because this is a `Record` over the full `PromptTelemetrySectionKind` union,
 * adding a new section kind without classifying it is a compile error — the
 * one-choke-point guard #3408 asks for. The runtime fingerprint
 * (`cacheablePrefixFingerprint`) plus `cacheablePrefixContiguous` then prove the
 * stable block actually stayed contiguous in the composed byte order.
 */
export type PromptSectionCacheClass = 'stable' | 'volatile';

export const PROMPT_SECTION_CACHE_CLASS: Record<
  PromptTelemetrySectionKind,
  PromptSectionCacheClass
> = {
  // Stable cacheable prefix: identical across turns in the common case.
  daemonSystemPrompt: 'stable',
  runtimeToolPrompt: 'stable',
  clientSystemPrompt: 'stable',
  skillPrompt: 'stable',
  designSystemPrompt: 'stable',
  pluginStagePrompt: 'stable',
  // Volatile tail: per-turn inputs that must not break the stable prefix.
  formOverride: 'volatile',
  researchCommandContract: 'volatile',
  runContextPrompt: 'volatile',
  browserUsePromptGuard: 'volatile',
  titleGenerationPrompt: 'volatile',
  echoGuard: 'volatile',
  userRequest: 'volatile',
  cwdHint: 'volatile',
  linkedDirsHint: 'volatile',
  attachments: 'volatile',
  commentAttachments: 'volatile',
  promptImagePaths: 'volatile',
};

/**
 * Classify a section kind, throwing on an unknown kind. The throw is the
 * runtime mirror of the compile-time exhaustiveness of
 * `PROMPT_SECTION_CACHE_CLASS`: a fixture or caller that invents a kind outside
 * the declared union fails loudly instead of silently landing in the cacheable
 * prefix.
 */
export function classifyPromptSectionCacheClass(
  kind: PromptTelemetrySectionKind,
): PromptSectionCacheClass {
  const cacheClass = PROMPT_SECTION_CACHE_CLASS[kind];
  if (cacheClass === undefined) {
    throw new Error(`unclassified prompt-stack section kind: ${String(kind)}`);
  }
  return cacheClass;
}

export interface PromptTelemetryInputSection {
  kind: PromptTelemetrySectionKind;
  content?: string | null;
  captureContent?: boolean;
  metadata?: unknown;
}

export interface PromptTelemetrySection {
  kind: PromptTelemetrySectionKind;
  ordinal: number;
  present: boolean;
  contentMode: 'redacted-section-content' | 'metadata-only';
  rawBytes: number;
  redactedBytes: number;
  fingerprint: string;
  truncated: boolean;
  truncationReason?: 'section_byte_limit' | 'total_budget_exceeded';
  redactedContent?: string;
  metadata?: Record<string, unknown>;
}

export interface PromptStackTelemetry {
  redactionVersion: typeof PROMPT_STACK_REDACTION_VERSION;
  promptFingerprint: string;
  stackFingerprint: string;
  /**
   * Fingerprint of just the `stable`-classified sections (#4679). Byte-identical
   * across turns whenever the cacheable prefix content is unchanged, regardless
   * of which volatile blocks (run context, research, title task, user request)
   * vary — the signal the provider prefix cache can be reused.
   */
  cacheablePrefixFingerprint: string;
  /** Number of stable sections folded into `cacheablePrefixFingerprint`. */
  cacheablePrefixSectionCount: number;
  /**
   * True only when the stable sections form the actual prefix-cacheable run:
   * they start at the first present section (no volatile preamble such as a
   * question-form `formOverride` ahead of them) and occupy a single contiguous
   * run with no volatile block wedged in. A volatile block reordered into — or
   * prepended ahead of — the stable trio flips this to false, so those turns
   * surface as not prefix-cacheable rather than as a false cache hit.
   */
  cacheablePrefixContiguous: boolean;
  rawBytes: number;
  redactedBytes: number;
  sectionCount: number;
  redactedContentBytes: number;
  redactedContentBudgetBytes: number;
  sections: PromptTelemetrySection[];
}

export interface StructuredPromptStackInput {
  type: 'open-design.prompt-stack';
  redactionVersion: typeof PROMPT_STACK_REDACTION_VERSION;
  promptFingerprint: string;
  stackFingerprint: string;
  cacheablePrefixFingerprint: string;
  cacheablePrefixSectionCount: number;
  cacheablePrefixContiguous: boolean;
  sectionCount: number;
  redactedContentBytes: number;
  redactedContentBudgetBytes: number;
  sections: Array<{
    kind: PromptTelemetrySectionKind;
    ordinal: number;
    contentMode: PromptTelemetrySection['contentMode'];
    rawBytes: number;
    redactedBytes: number;
    fingerprint: string;
    truncated: boolean;
    truncationReason?: PromptTelemetrySection['truncationReason'];
    redactedContent?: string;
    metadata?: Record<string, unknown>;
  }>;
}

interface MutablePromptTelemetrySection extends PromptTelemetrySection {
  redactedSource: string;
}

const REDACTED_CONTENT_KINDS = new Set<PromptTelemetrySectionKind>([
  'formOverride',
  'daemonSystemPrompt',
  'runtimeToolPrompt',
  'researchCommandContract',
  'runContextPrompt',
  'browserUsePromptGuard',
  'titleGenerationPrompt',
  'clientSystemPrompt',
  'echoGuard',
  'userRequest',
  'skillPrompt',
  'designSystemPrompt',
  'pluginStagePrompt',
]);

const SECTION_PRIORITY = new Map<PromptTelemetrySectionKind, number>([
  ['formOverride', 1],
  ['daemonSystemPrompt', 2],
  ['runtimeToolPrompt', 3],
  ['clientSystemPrompt', 4],
  ['skillPrompt', 5],
  ['designSystemPrompt', 5],
  ['pluginStagePrompt', 5],
  ['researchCommandContract', 6],
  ['runContextPrompt', 7],
  ['browserUsePromptGuard', 8],
  ['titleGenerationPrompt', 8],
  ['echoGuard', 8],
  ['userRequest', 9],
]);

const FILE_LOCAL_PATH =
  /(^|[\s([{"'`@])file:\/\/(?:localhost)?\/[^\s)\]}"'`,;<>]+/gi;
const POSIX_LOCAL_PATH =
  /(^|[\s([{"'`@])\/(?:Users|home|root|tmp|private\/tmp|private\/var\/folders|private\/var\/tmp|var\/folders|var\/tmp|usr\/local|opt|Volumes|mnt|media|srv|workspace|workspaces|app)\/[^\s)\]}"'`,;<>]+/g;
const WINDOWS_LOCAL_PATH =
  /(^|[\s([{"'`@])(?:[A-Za-z]:\\|\\\\)[^\s)\]}"'`,;<>]+/g;

function sha256(value: string): string {
  return `sha256:${createHash('sha256').update(value, 'utf8').digest('hex')}`;
}

function byteLength(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

function truncateUtf8(value: string, maxBytes: number): string {
  const buf = Buffer.from(value, 'utf8');
  if (buf.length <= maxBytes) return value;
  let cut = maxBytes;
  while (cut > 0 && (buf[cut]! & 0xc0) === 0x80) cut -= 1;
  return buf.subarray(0, cut).toString('utf8');
}

export function redactLocalPaths(input: string): string {
  if (!input) return input;
  return input
    .replace(FILE_LOCAL_PATH, (_match, prefix: string) => {
      return `${prefix}${PROMPT_STACK_PATH_MARKER}`;
    })
    .replace(POSIX_LOCAL_PATH, (_match, prefix: string) => {
      return `${prefix}${PROMPT_STACK_PATH_MARKER}`;
    })
    .replace(WINDOWS_LOCAL_PATH, (_match, prefix: string) => {
      return `${prefix}${PROMPT_STACK_PATH_MARKER}`;
    });
}

function redactPromptText(input: string): string {
  return redactLocalPaths(redactSecrets(input));
}

function stripRuntimeToolPromptTokens(input: string): string {
  return input
    .split(/\r?\n/)
    .filter((line) => !line.includes('OD_TOOL_TOKEN'))
    .join('\n');
}

function sanitizeSectionContent(kind: PromptTelemetrySectionKind, content: string): string {
  const structurallySafe =
    kind === 'runtimeToolPrompt' ? stripRuntimeToolPromptTokens(content) : content;
  return redactPromptText(structurallySafe);
}

function extensionFromPath(value: string): string | null {
  const ext = path.extname(value).replace(/^\./, '').toLowerCase();
  return ext || null;
}

function sizeBucket(value: number): string {
  if (value <= 0) return 'unknown';
  if (value <= 10 * KIB) return '0-10KiB';
  if (value <= 100 * KIB) return '10-100KiB';
  if (value <= 1024 * KIB) return '100KiB-1MiB';
  return '1MiB+';
}

function summarizeMetadataValue(value: unknown): Record<string, unknown> {
  if (Array.isArray(value)) {
    const extensions = new Set<string>();
    const sizeBuckets = new Map<string, number>();
    const selectionKinds = new Map<string, number>();
    let knownSizeCount = 0;
    for (const item of value) {
      if (typeof item === 'string') {
        const ext = extensionFromPath(item);
        if (ext) extensions.add(ext);
        continue;
      }
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const fileLike =
        typeof obj.filePath === 'string'
          ? obj.filePath
          : typeof obj.screenshotPath === 'string'
            ? obj.screenshotPath
            : typeof obj.path === 'string'
              ? obj.path
              : typeof obj.name === 'string'
                ? obj.name
                : '';
      const ext = fileLike ? extensionFromPath(fileLike) : null;
      if (ext) extensions.add(ext);
      const size = typeof obj.size === 'number' ? obj.size : undefined;
      if (size !== undefined && Number.isFinite(size)) {
        knownSizeCount += 1;
        const bucket = sizeBucket(size);
        sizeBuckets.set(bucket, (sizeBuckets.get(bucket) ?? 0) + 1);
      }
      if (typeof obj.selectionKind === 'string') {
        selectionKinds.set(
          obj.selectionKind,
          (selectionKinds.get(obj.selectionKind) ?? 0) + 1,
        );
      }
    }
    return {
      count: value.length,
      extensions: Array.from(extensions).sort(),
      sizeBuckets: Object.fromEntries([...sizeBuckets].sort()),
      knownSizeCount,
      selectionKinds: Object.fromEntries([...selectionKinds].sort()),
    };
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    return { keyCount: keys.length, keys };
  }
  if (typeof value === 'string') {
    return {
      count: value.length > 0 ? 1 : 0,
      extensions: extensionFromPath(value) ? [extensionFromPath(value)] : [],
    };
  }
  return {};
}

function metadataFingerprintSource(
  section: PromptTelemetryInputSection,
): Record<string, unknown> {
  if (section.metadata !== undefined) {
    return summarizeMetadataValue(section.metadata);
  }
  return summarizeMetadataValue(section.content ?? '');
}

function perSectionLimit(kind: PromptTelemetrySectionKind): number {
  return kind === 'daemonSystemPrompt'
    ? DAEMON_SYSTEM_PROMPT_MAX_BYTES
    : SECTION_MAX_BYTES;
}

/**
 * Derive the cacheable-prefix signal (#4679) from the present sections in
 * composed order. Absent sections contribute no bytes to the request, so they
 * are filtered out before reasoning about order. The fingerprint covers only
 * `stable` sections so it stays byte-identical when volatile inputs change.
 *
 * `contiguous` is the actual prefix-cacheable signal: provider prompt caching
 * only reuses a byte-identical run from the very start of the request, so the
 * stable sections must (a) start at the first present section — no volatile
 * preamble such as a question-form `formOverride` may precede them — and (b)
 * form a single unbroken run (no volatile block wedged into the stable trio).
 * Either a leading volatile section or an interleaved one flips it to false so
 * those turns surface as not prefix-cacheable instead of a false cache hit.
 */
function computeCacheablePrefix(
  sections: PromptTelemetrySection[],
): { fingerprint: string; sectionCount: number; contiguous: boolean } {
  const present = sections.filter((section) => section.present);
  const stable: PromptTelemetrySection[] = [];
  const stablePositions: number[] = [];
  present.forEach((section, position) => {
    if (classifyPromptSectionCacheClass(section.kind) === 'stable') {
      stable.push(section);
      stablePositions.push(position);
    }
  });
  const contiguous =
    stablePositions.length > 0 &&
    stablePositions[0] === 0 &&
    stablePositions[stablePositions.length - 1]! - stablePositions[0]! ===
      stablePositions.length - 1;
  const fingerprintSource = stable.map((section) => ({
    kind: section.kind,
    fingerprint: section.fingerprint,
  }));
  return {
    fingerprint: sha256(JSON.stringify(fingerprintSource)),
    sectionCount: stable.length,
    contiguous,
  };
}

export function buildPromptStackTelemetry({
  composedPrompt,
  sections,
}: {
  composedPrompt: string;
  sections: PromptTelemetryInputSection[];
}): PromptStackTelemetry {
  const normalizedComposed = redactPromptText(composedPrompt);
  const rawBytes = byteLength(composedPrompt);
  const redactedBytes = byteLength(normalizedComposed);
  const built: MutablePromptTelemetrySection[] = sections.map((section, index) => {
    const rawContent = typeof section.content === 'string' ? section.content : '';
    const present =
      rawContent.length > 0 ||
      (Array.isArray(section.metadata)
        ? section.metadata.length > 0
        : section.metadata !== undefined && section.metadata !== null);
    const isContentKind = REDACTED_CONTENT_KINDS.has(section.kind);
    const canCaptureContent = isContentKind && section.captureContent !== false;
    const redacted = isContentKind
      ? sanitizeSectionContent(section.kind, rawContent)
      : JSON.stringify(metadataFingerprintSource(section));
    const metadata = isContentKind
      ? section.metadata && typeof section.metadata === 'object'
        ? summarizeMetadataValue(section.metadata)
        : undefined
      : metadataFingerprintSource(section);
    return {
      kind: section.kind,
      ordinal: index,
      present,
      contentMode: (canCaptureContent
        ? 'redacted-section-content'
        : 'metadata-only') as PromptTelemetrySection['contentMode'],
      rawBytes: byteLength(rawContent),
      redactedBytes: byteLength(redacted),
      fingerprint: sha256(redacted),
      truncated: false,
      redactedSource: redacted,
      ...(metadata && Object.keys(metadata).length > 0 ? { metadata } : {}),
    };
  });

  let remaining = TOTAL_REDACTED_CONTENT_MAX_BYTES;
  const allocationOrder = [...built]
    .filter((section) => section.present && section.contentMode === 'redacted-section-content')
    .sort((a, b) => {
      const priorityA = SECTION_PRIORITY.get(a.kind) ?? 99;
      const priorityB = SECTION_PRIORITY.get(b.kind) ?? 99;
      return priorityA - priorityB || a.ordinal - b.ordinal;
    });
  for (const section of allocationOrder) {
    if (remaining <= 0) {
      section.truncated = true;
      section.truncationReason = 'total_budget_exceeded';
      continue;
    }
    const limit = Math.min(perSectionLimit(section.kind), remaining);
    const redactedContent = truncateUtf8(section.redactedSource, limit);
    const contentBytes = byteLength(redactedContent);
    if (contentBytes > 0) section.redactedContent = redactedContent;
    remaining -= contentBytes;
    const sourceBytes = byteLength(section.redactedSource);
    if (contentBytes < sourceBytes) {
      section.truncated = true;
      section.truncationReason =
        limit < perSectionLimit(section.kind)
          ? 'total_budget_exceeded'
          : 'section_byte_limit';
    }
  }

  const outputSections: PromptTelemetrySection[] = built
    .filter((section) => section.present)
    .map(({ redactedSource: _redactedSource, ...section }) => section);
  const stackFingerprintSource = outputSections.map((section) => ({
    kind: section.kind,
    ordinal: section.ordinal,
    fingerprint: section.fingerprint,
  }));
  const redactedContentBytes = outputSections.reduce(
    (total, section) => total + byteLength(section.redactedContent ?? ''),
    0,
  );
  const cacheablePrefix = computeCacheablePrefix(outputSections);
  return {
    redactionVersion: PROMPT_STACK_REDACTION_VERSION,
    promptFingerprint: sha256(normalizedComposed),
    stackFingerprint: sha256(JSON.stringify(stackFingerprintSource)),
    cacheablePrefixFingerprint: cacheablePrefix.fingerprint,
    cacheablePrefixSectionCount: cacheablePrefix.sectionCount,
    cacheablePrefixContiguous: cacheablePrefix.contiguous,
    rawBytes,
    redactedBytes,
    sectionCount: outputSections.length,
    redactedContentBytes,
    redactedContentBudgetBytes: TOTAL_REDACTED_CONTENT_MAX_BYTES,
    sections: outputSections,
  };
}

export function promptStackWithoutContent(
  telemetry: PromptStackTelemetry,
): PromptStackTelemetry {
  return {
    ...telemetry,
    redactedContentBytes: 0,
    sections: telemetry.sections.map(({ redactedContent: _content, ...section }) => section),
  };
}

export function structuredPromptStackInput(
  telemetry: PromptStackTelemetry,
): StructuredPromptStackInput {
  return {
    type: 'open-design.prompt-stack',
    redactionVersion: telemetry.redactionVersion,
    promptFingerprint: telemetry.promptFingerprint,
    stackFingerprint: telemetry.stackFingerprint,
    cacheablePrefixFingerprint: telemetry.cacheablePrefixFingerprint,
    cacheablePrefixSectionCount: telemetry.cacheablePrefixSectionCount,
    cacheablePrefixContiguous: telemetry.cacheablePrefixContiguous,
    sectionCount: telemetry.sectionCount,
    redactedContentBytes: telemetry.redactedContentBytes,
    redactedContentBudgetBytes: telemetry.redactedContentBudgetBytes,
    sections: telemetry.sections.map((section) => ({
      kind: section.kind,
      ordinal: section.ordinal,
      contentMode: section.contentMode,
      rawBytes: section.rawBytes,
      redactedBytes: section.redactedBytes,
      fingerprint: section.fingerprint,
      truncated: section.truncated,
      ...(section.truncationReason
        ? { truncationReason: section.truncationReason }
        : {}),
      ...(section.redactedContent !== undefined
        ? { redactedContent: section.redactedContent }
        : {}),
      ...(section.metadata ? { metadata: section.metadata } : {}),
    })),
  };
}

export function buildPromptStackFlatMetadata(
  telemetry: PromptStackTelemetry,
): Record<string, unknown> {
  return {
    promptStack_redactionVersion: telemetry.redactionVersion,
    promptStack_promptFingerprint: telemetry.promptFingerprint,
    promptStack_stackFingerprint: telemetry.stackFingerprint,
    promptStack_cacheablePrefixFingerprint: telemetry.cacheablePrefixFingerprint,
    promptStack_cacheablePrefixSectionCount: telemetry.cacheablePrefixSectionCount,
    promptStack_cacheablePrefixContiguous: telemetry.cacheablePrefixContiguous,
    promptStack_sectionCount: telemetry.sectionCount,
    promptStack_redactedContentBytes: telemetry.redactedContentBytes,
    promptStack_redactedContentBudgetBytes: telemetry.redactedContentBudgetBytes,
  };
}
