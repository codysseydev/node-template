import { globSync, readFileSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';
import { expect, it } from 'vitest';

type GuardRow = {
  id: string;
  files: string[];
  /** Globs where the rule itself allows the match. */
  except?: string[];
  pattern: RegExp;
  /** Returns the allowlist key of a violation, or null when the match is fine. Default: the file path. */
  judge?: (match: RegExpExecArray, file: string) => string | null;
  allowlist: { key: string; reason: string }[];
  fix: string;
};

const ROOT = join(import.meta.dirname, '..');
const SOURCE = ['src/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'];

// Strings, templates and comments. The lookbehinds keep `://` and an escaped `/` in a regex literal
// from opening a comment.
const TOKEN =
  /(['"])(?:\\.|(?!\1)[^\\\n])*\1|`(?:\\[\s\S]|[^\\`])*`|(?<!\\)\/\*[\s\S]*?\*\/|(?<![:\\])\/\/.*/g;

/** Blanks the comments of a code file and lists its quoted strings. Any other file is plain text. */
function readSource(file: string): { text: string; quoted: [number, number][] } {
  const raw = readFileSync(join(ROOT, file), 'utf8');
  const quoted: [number, number][] = [];
  if (!/\.[cm]?[jt]sx?$/.test(file)) return { text: raw, quoted };
  const text = raw.replace(TOKEN, (token, quote: string | undefined, start: number) => {
    if (quote !== undefined) quoted.push([start, start + token.length]);
    return token.startsWith('/') ? token.replace(/[^\n]/g, ' ') : token;
  });
  return { text, quoted };
}

/** Matches a specifier after `from`, `import`, `import(` or `require(`. `specifier` is regex source. */
const importOf = (specifier: string): RegExp =>
  new RegExp(
    String.raw`\b(?:from|import|(?:import|require|getBuiltinModule)\s*\()\s*(['"\x60])(?<specifier>${specifier})\1`,
  );

/** The module a specifier points into, and the path inside that module. */
function moduleOf(specifier: string, file: string): { module: string; inside: string } | null {
  const path = specifier.startsWith('.') ? `${posix.dirname(file)}/${specifier}` : specifier;
  const [, module, inside = ''] =
    /(?:^|[/#@~])modules\/([^/]+(?=\/)|[^/.]+$)\/?(.*)$/.exec(posix.normalize(path)) ?? [];
  return module === undefined ? null : { module, inside };
}

/** The regular files that match. A glob such as `Dockerfile*` also matches a folder, and a folder cannot be read. */
const listFiles = (patterns: string[], exclude: string[] = []): string[] =>
  globSync(patterns, { cwd: ROOT, exclude })
    .filter((path) => statSync(join(ROOT, path), { throwIfNoEntry: false })?.isFile() === true)
    .sort();

const rowIds: string[] = [];

function guardRow({ id, files, except = [], pattern, judge, allowlist, fix }: GuardRow): void {
  rowIds.push(id);
  it(`${id} finds no violation`, () => {
    const problems: string[] = [];
    const suppressed = new Set<string>();
    const everyMatch = new RegExp(pattern, `${pattern.flags.replace('g', '')}g`);
    if (rowIds.filter((other) => other === id).length > 1) {
      problems.push(`${id} is the id of more than one row. Give each row its own id.`);
    }
    if (listFiles(files).length === 0) {
      problems.push(`${id} scans no file: ${files.join(', ')} matches nothing in ${ROOT}`);
    }
    for (const path of listFiles(files, except)) {
      const file = path.replaceAll('\\', '/');
      const { text, quoted } = readSource(file);
      for (const match of text.matchAll(everyMatch)) {
        if (quoted.some(([start, end]) => match.index > start && match.index < end)) continue;
        const key = judge ? judge(match, file) : file;
        if (key === null) continue;
        if (allowlist.some((entry) => entry.key === key)) {
          suppressed.add(key);
          continue;
        }
        const line = text.slice(0, match.index).split('\n').length;
        const violation = `${id} ${file}:${line} ${match[0].replace(/\s+/g, ' ')}`.trim();
        const entry = key === file ? '' : ` (key: ${key})`;
        problems.push(`${violation}${entry}\n  Fix: ${fix}`);
      }
    }
    for (const { key, reason } of allowlist) {
      if (reason.trim() === '') problems.push(`${id} allowlist entry "${key}" has no reason.`);
      if (!suppressed.has(key)) {
        problems.push(
          `${id} allowlist entry "${key}" (${reason}) matches no violation: delete the entry.`,
        );
      }
    }
    expect(problems.join('\n')).toBe('');
  });
}

guardRow({
  id: 'NARCH-001',
  files: SOURCE,
  pattern: /^/,
  judge: (_match, file) => {
    if (!/^src\/modules\/.+\.(?:http|consumer|cli|controller|handler)\.\w+$/.test(file))
      return null;
    const folder = posix.dirname(file);
    const handlers = globSync('*', { cwd: join(ROOT, folder) }).filter((name) =>
      /\.handler\.\w+$/.test(name),
    );
    return handlers.length === 1 ? null : folder;
  },
  allowlist: [],
  fix: 'Give each use case its own folder with its entry file and one handler file.',
});

const TYPE_FOLDERS = [
  'commands',
  'common',
  'constants',
  'consumers',
  'controllers',
  'dtos?',
  'enums',
  'errors',
  'events',
  'exceptions',
  'handlers',
  'helpers',
  'infrastructure',
  'interfaces',
  'lib',
  'listeners',
  'mappers',
  'middlewares?',
  'models',
  'presentation',
  'queries',
  'routes',
  'schemas',
  'services',
  'types',
  'use-cases',
  'utils?',
  'validators',
];

guardRow({
  id: 'NARCH-002',
  files: SOURCE,
  pattern: /^/,
  judge: (_match, file) =>
    new RegExp(
      `^src/modules/[^/]+/(?:(?!tests/)[^/]+/)*?(?:${TYPE_FOLDERS.join('|')})(?=/)`,
      'i',
    ).exec(file)?.[0] ?? null,
  allowlist: [],
  fix: 'Move each file to the slice that uses it, or to a folder named for the domain concept.',
});

guardRow({
  id: 'NISO-002',
  files: SOURCE,
  except: ['src/app.ts'],
  pattern: importOf('[^\'"`\\s]+'),
  judge: (match, file) => {
    const target = moduleOf(match.groups?.specifier ?? '', file);
    const importer = moduleOf(file, file)?.module ?? file;
    if (target === null || target.module === importer) return null;
    return /^(?:(?:index|contracts)(?:\.\w+)?)?$/.test(target.inside)
      ? null
      : `${importer} -> ${target.module}`;
  },
  allowlist: [],
  fix: "Import from the other module's index or contracts file. Export a facade from index, and from contracts a class or type that other code needs while it loads, such as an event or error class.",
});

const DECLARATION =
  /^[ \t]*(?:export\s+default\b|(?:export\s+)?(?:declare\s+)?(?:(?:abstract\s+|async\s+)?(?:class|function|const|let|var|enum|interface|namespace)\b|type\s+[\w$]+\s*[=<]))/;

guardRow({
  id: 'NISO-007',
  files: SOURCE,
  pattern: new RegExp(`${importOf('[^\'"`\\s]+').source}|${DECLARATION.source}`, 'm'),
  judge: (match, file) => {
    if (!/^src\/modules\/[^/]+\/index\.\w+$/.test(file)) return null;
    const target = moduleOf(match.groups?.specifier ?? '', file);
    const own = target !== null && target.module === moduleOf(file, file)?.module;
    return own && /^[^/]+\.(?:facade|module)(?:\.\w+)?$/.test(target.inside) ? null : file;
  },
  allowlist: [],
  fix: 'Export only the facade, and in a Nest app the module class. Export an event, an error, a value set or a type from contracts.ts.',
});

guardRow({
  id: 'NISO-009',
  files: SOURCE,
  pattern: importOf('[^\'"`\\s]+'),
  judge: (match, file) => {
    if (!/^src\/modules\/[^/]+\/contracts\.\w+$/.test(file)) return null;
    const target = moduleOf(match.groups?.specifier ?? '', file);
    if (target === null) return null;
    const entry = /^(?:index(?:\.\w+)?|(?:.*\/)?[^/]*\.(?:facade|module)(?:\.\w+)?)?$/;
    return entry.test(target.inside) ? file : null;
  },
  allowlist: [],
  fix: "Import from the file that declares it, or from the other module's contracts file. Move a class out of an index, facade or module file into its own file first.",
});

guardRow({
  id: 'NARCH-011',
  files: SOURCE,
  pattern: importOf('[^\'"`\\s]+'),
  judge: (match, file) =>
    /^src\/(?:shared|config)\//.test(file) && moduleOf(match.groups?.specifier ?? '', file) !== null
      ? file
      : null,
  allowlist: [],
  fix: 'Move the code into the module it belongs to, or pass the value in from src/app.ts.',
});

const INLINE_TYPE = /type\s+[\w$]+(?:\s+as\s+[\w$]+)?/.source;

guardRow({
  id: 'NISO-015',
  files: SOURCE,
  pattern: new RegExp(
    String.raw`\bexport\s*\{\s*${INLINE_TYPE}(?:\s*,\s*${INLINE_TYPE})*\s*(?:,\s*)?\}\s*from\b`,
  ),
  allowlist: [],
  fix: 'Write export type { X } from, which tsc erases.',
});

const LOOKUP =
  /\b[\w$]*(?:container|injector|locator|moduleRef)(?:\s*\(\s*\))?\s*[?!]?\s*\.\s*(?:get|getAsync|resolve|resolveAsync|make)\s*[(<]/;
const GLOBAL_WRITE =
  /(?<!\btypeof\s)\bglobalThis\b(?:\s+as\s+[^()]{1,200}\))?(?:\s*\??\.\s*[\w$]+|\s*\[[^\]]{1,200}\])+\s*(?:\?\?|\|\||&&|[-+*/])?=(?![=>])/;

guardRow({
  id: 'NISO-012',
  files: SOURCE,
  except: ['src/**/tests/**', 'src/**/*.{test,spec}.*'],
  pattern: new RegExp(`${LOOKUP.source}|${GLOBAL_WRITE.source}`, 'i'),
  allowlist: [],
  fix: 'Take the dependency in the constructor and pass it in from src/app.ts.',
});

const SHARED_CLASSES = [
  'Pool',
  'Client',
  'Connection',
  'DataSource',
  'Repository',
  'Service',
  'Handler',
  'Facade',
  'Gateway',
  'Publisher',
  'Logger',
  'Cache',
  'Emitter',
  'Queue',
];
const TOP_LEVEL_CONST = /^(?:export\s+)?const\s+[\w$]+\s*(?::(?:=>|[^=;]){1,300})?=\s*/.source;
const TYPE_ARGUMENTS = /(?:<(?:[^;()]|\([^()]{0,200}\)\s*=>){1,300}?>)?/.source;

guardRow({
  id: 'NISO-013',
  files: SOURCE,
  except: ['src/**/tests/**', 'src/**/*.{test,spec}.*'],
  pattern: new RegExp(
    [
      String.raw`\bstatic\s+(?:\w+\s+){0,3}getInstance\b`,
      String.raw`^(?:export\s+)?(?:let|var)\s`,
      String.raw`${TOP_LEVEL_CONST}new\s+(?:Map|Set|WeakMap|WeakSet)\s*${TYPE_ARGUMENTS}\s*\(\s*\)`,
      String.raw`(?:${TOP_LEVEL_CONST}|^export\s+default\s+|^)(?:await\s+)?new\s+[\w$.]*(?:${SHARED_CLASSES.join('|')})\b`,
    ].join('|'),
    'm',
  ),
  allowlist: [],
  fix: 'Build the instance in buildApp in src/app.ts and pass it to the constructor of each class that uses it.',
});

const ENV_READ = /\bprocess\s*!?(?:\s*\??\.\s*env\b|\s*(?:\?\.\s*)?\[\s*['"`]env['"`])/;
const ENV_DESTRUCTURED =
  /\{(?:[^{}]|\{[^{}]*\}){0,200}\benv\b(?:[^{}]|\{[^{}]*\}){0,200}\}\s*(?:=|from)\s*(?:(?:await\s+import|require)\s*\(\s*)?['"]?(?:node:|globalThis\.)?process\b(?!-)/;

guardRow({
  id: 'NISO-014',
  files: SOURCE,
  except: ['src/config/**', 'src/**/tests/**', 'src/**/*.{test,spec}.*'],
  pattern: new RegExp(`${ENV_READ.source}|${ENV_DESTRUCTURED.source}`),
  allowlist: [],
  fix: 'Read the variable in src/config/ and pass the typed value to this code.',
});

const DATABASE_PACKAGES = [
  'typeorm',
  'drizzle-orm',
  '@prisma/client',
  '@prisma/orm-[\\w-]+',
  'kysely',
  'knex',
  'objection',
  'sequelize',
  'sequelize-typescript',
  'mongoose',
  '@mikro-orm/(?:core|decorators|sql|knex|postgresql|mysql|mariadb|sqlite|libsql|mssql|mongodb)',
  'pg',
  'postgres',
  'mysql2',
  'better-sqlite3',
  'node:sqlite',
  'mongodb',
];
const PERSISTENCE_FILES = ['src/**/persistence/**'];

guardRow({
  id: 'NPERS-001',
  files: SOURCE,
  except: PERSISTENCE_FILES,
  pattern: importOf(`(?:${DATABASE_PACKAGES.join('|')})(?:/[^'"\`]*)?`),
  allowlist: [],
  fix: 'Move the query into a persistence/ folder and call its repository contract from here.',
});

guardRow({
  id: 'NPERS-002',
  files: SOURCE,
  except: [...PERSISTENCE_FILES, 'src/app.ts', 'src/app.module.ts', 'src/modules/*/*.module.*'],
  pattern: importOf('(?:[^\'"`]*[/#@~])?persistence(?:/[^\'"`]*)?'),
  allowlist: [],
  fix: 'Import the repository contract, and build the class from persistence/ in the file that wires the app (in a Nest app, the module file).',
});

const ENTRY_FILES = ['src/main.ts'];

guardRow({
  id: 'NREL-007',
  files: ['package.json', 'Dockerfile*', 'Procfile', '*.{yml,yaml}', ...SOURCE],
  pattern:
    /['"`]?--unhandled[-_]rejections[-=\s'"`,\\]+(?:warn|none)\b|(?:\bprocess\s*\??)?\.\s*(?:on|once|addListener|prependListener|prependOnceListener)\s*\(\s*(['"`])(?<event>uncaughtException|unhandledRejection)\1/,
  judge: (match, file) =>
    ENTRY_FILES.includes(file) && match.groups?.event === 'uncaughtException' ? null : file,
  allowlist: [],
  fix: 'Remove the flag or the listener, so that Node exits with code 1. To log the error first, register one uncaughtException listener in the entry file of the process (a file in ENTRY_FILES, such as src/main.ts) that writes the line and calls process.exit(1).',
});

guardRow({
  id: 'NTEST-001',
  files: [...SOURCE, 'test/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'],
  pattern: importOf('node:test(?:/[^\'"`]*)?'),
  allowlist: [],
  fix: 'Import describe, it, expect and vi from vitest.',
});

guardRow({
  id: 'NTOOL-005',
  files: [...SOURCE, '{test,scripts}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}', '*.{ts,mts}'],
  pattern: importOf('(?:\\.{1,2}/|#)[^\'"`]*\\.(?:js|mjs|cjs|jsx)'),
  allowlist: [],
  fix: 'Name the file that exists: ./total.ts, not ./total.js.',
});

guardRow({
  id: 'NTOOL-009',
  files: ['package.json'],
  pattern:
    /^(?![\s\S]*"packageManager"\s*:\s*"pnpm@\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+sha\d+\.[\da-f]+)?")|"packageManager"\s*:\s*[{[]/,
  allowlist: [],
  fix: 'Set "packageManager" to one exact version, for example "pnpm@12.31.0", and remove devEngines.packageManager.',
});

const START_FILES = [
  'package.json',
  'Dockerfile{,.*}',
  '{docker-,}compose*.{yml,yaml}',
  'scripts/**/*.{sh,ts,mts,cts,js,mjs,cjs}',
];

guardRow({
  id: 'NSEC-004',
  files: START_FILES,
  // The lookbehind skips a `#` comment of a shell, YAML or Docker file.
  pattern:
    /(?<!(?:^|\s)#.*)--(?:inspect(?:[-_](?:brk|wait))?=["'\\]*|(?:inspect|debug)[-_]port(?:=["'\\]*|["',\s]+))(?!(?:\d+|(?:localhost|127\.0\.0\.1|\[::1\])(?::[^\s"'`\\,]*)?)(?![^\s"'`\\,;&|)]))[^\s"'`\\,]+/,
  allowlist: [],
  fix: 'Remove the host from the flag, so that the inspector listens on 127.0.0.1. A production command has no --inspect flag at all.',
});

guardRow({
  id: 'NSEC-007',
  files: [...START_FILES, ...SOURCE],
  pattern:
    /(?<!(?:^|\s)#.*)--insecure[-_]http[-_]parser\b|(?:(["'])insecureHTTPParser\1|\binsecureHTTPParser)\]?\s*(?::|=(?![=>]))(?!\s*(?:false|boolean)\b)|(?:(["'])httpValidation\2|\bhttpValidation)\]?\s*(?::|=(?![=>]))\s*["'`]insecure["'`]/,
  allowlist: [],
  fix: 'Remove the option or the flag. Fix the peer that sends the bad headers, or talk to it from a separate process.',
});

guardRow({
  id: 'NSEC-021',
  files: [...START_FILES, 'pnpm-workspace.yaml'],
  // In order: a setting that must not be true, one that must not be false, an age of 0, a flag without a value.
  pattern:
    /(?<!(?:^|\s)#.*)(?:(?:^["']?|\bpnpm_config_|--(?:config\.)?)(?:(?:dangerously[-_]?allow[-_]?all[-_]?builds|trust[-_]?lockfile)["']?(?:\s*[:=]\s*|\s+)["'\\]*true\b|(?:strict[-_]?dep[-_]?builds|block[-_]?exotic[-_]?subdeps|minimum[-_]?release[-_]?age[-_]?strict)["']?(?:\s*[:=]\s*|\s+)["'\\]*false\b|minimum[-_]?release[-_]?age["']?(?:\s*[:=]\s*|["',\s]+)["'\\]*0+(?![\w.]))|--(?:config\.)?(?:dangerously-?allow-?all-?builds|trust-?lockfile)(?![-\w=.]))/im,
  allowlist: [],
  fix: 'Delete the setting. Allow one install script with allowBuilds, and one urgent version with minimumReleaseAgeExclude.',
});

const TEST_FILE = /^src\/modules\/[^/]+\/(?:.*\/)?(?:tests\/.*|[^/]*\.(?:test|spec)\.[^/]*)$/;
// `import type x from` is erased. `import type from` and `import type, { x } from` import a value named `type`.
const ERASED = String.raw`(?!\s*type\b(?!\s*,|\s+from\s*['"]))`;
const VALUE_IMPORT = new RegExp(
  String.raw`(?:(?<!\btypeof\s+)\b(?:import|require)\s*\(\s*` +
    String.raw`|\bimport\b${ERASED}(?:[\w$\s{},*]*?\bfrom\b)?\s*` +
    String.raw`|\bexport\b${ERASED}\s*(?:\{[^{}]*\}|\*(?:\s*as\s+[\w$]+)?)\s*from\s*)` +
    String.raw`(['"\x60])(?<specifier>[^'"\x60\s]+)\1`,
);

guardRow({
  id: 'NTEST-006',
  files: SOURCE,
  pattern: VALUE_IMPORT,
  judge: (match, file) => {
    if (!TEST_FILE.test(file)) return null;
    const target = moduleOf(match.groups?.specifier ?? '', file);
    if (target === null || target.module === moduleOf(file, file)?.module) return null;
    return /^contracts(?:\.\w+)?$/.test(target.inside) ? null : file;
  },
  allowlist: [],
  fix: 'Fake the other module and write `import type` for its facade type. Import an event or error class from its contracts file. Move a test that runs two modules to the root test/ folder.',
});
