/**
 * Command registry: implemented commands plus recognized-but-unsupported
 * commands (exit 7 with an explicit hint, never silently missing). Help output
 * only lists implemented commands (purge was promoted from "planned for P2").
 */

import type { CommandSpec } from './types.js';
import { runAutoremove } from './commands/autoremove.js';
import { runClean } from './commands/clean.js';
import { runDoctor } from './commands/doctor.js';
import { runHelp } from './commands/help.js';
import { runHold, runUnhold } from './commands/hold.js';
import { runInstall } from './commands/install.js';
import { runList } from './commands/list.js';
import { runPurge } from './commands/purge.js';
import { runRemove } from './commands/remove.js';
import { runRepo } from './commands/repo.js';
import { runSearch } from './commands/search.js';
import { runShow } from './commands/show.js';
import { runUpdate } from './commands/update.js';
import { runUpgrade } from './commands/upgrade.js';
import { runVersion } from './commands/version.js';

const UNSUPPORTED: CommandSpec[] = [
  ['contribute', 'Contribute a package manifest back to a repository', 'permanently out of scope'],
  ['converter', 'Convert upstream sources into mup manifests', 'permanently out of scope'],
].map(([name, summary, phase]) => ({
  name,
  summary,
  usage: 'mup ' + name,
  help: '',
  options: [],
  positional: { min: 0, max: null, label: '' },
  implemented: false,
  unsupportedReason:
    name === 'contribute' || name === 'converter'
      ? name + ' is not part of mup: only the CLI and native manifests are shipped'
      : name + ' is not implemented in P0 (planned for ' + phase + ')',
}));

export const COMMAND_SPECS: CommandSpec[] = [
  {
    name: 'version',
    summary: 'Print mup, Node and data directory versions',
    usage: 'mup version',
    help: 'Prints the mup version, the Node.js version and the absolute data directory ($MUP_ROOT or ~/.mup). Does not create anything.',
    options: [],
    positional: { min: 0, max: 0, label: '' },
    implemented: true,
    run: runVersion,
  },
  {
    name: 'help',
    summary: 'Show help for a command',
    usage: 'mup help [command]',
    help: 'Without a command prints the overview; with a command prints its usage and options.',
    options: [],
    positional: { min: 0, max: 1, label: '一个命令名' },
    implemented: true,
    run: runHelp,
  },
  {
    name: 'update',
    summary: 'Index configured repositories',
    usage: 'mup update [repo...] [--force]',
    help: 'Reads every enabled native source, validates its manifests (V1-V9) and rebuilds the merged index. Repositories keep their last good copy when a source fails.',
    options: [
      { name: 'force', value: 'none', description: 'Re-sync even if the repository looks unchanged' },
    ],
    positional: { min: 0, max: null, label: '仓库名' },
    implemented: true,
    run: runUpdate,
  },
  {
    name: 'install',
    summary: 'Install packages',
    usage: 'mup install <pkg>... [--repo <name>] [--dry-run] [-y]',
    help: 'Installs packages from the merged index. Downloads are verified with SHA-256; --dry-run prints the plan without touching the disk.',
    options: [
      { name: 'repo', value: 'required', description: 'Resolve the package from this repository only' },
      { name: 'force', value: 'none', description: 'Reinstall (not supported in P0 -> exit 7)' },
    ],
    positional: { min: 1, max: null, label: '至少 1 个包名' },
    implemented: true,
    run: runInstall,
  },
  {
    name: 'remove',
    summary: 'Remove installed packages',
    usage: 'mup remove <pkg>... [--dry-run] [-y]',
    help: 'Deletes the installed .app bundles and their records. User data is never touched. Confirmation is required unless -y/--json.',
    options: [],
    positional: { min: 1, max: null, label: '至少 1 个包名' },
    implemented: true,
    run: runRemove,
  },
  {
    name: 'purge',
    summary: 'Remove packages including their declared user data',
    usage: 'mup purge <pkg>... [--dry-run] [--keep-user-data] [-y]',
    help:
      'Removes the .app bundles exactly like "mup remove", then cleans the user data the manifest declares ' +
      '(purge.paths, uninstall.paths and the per-bundle Library locations). Data is moved to ~/.Trash by default; ' +
      'purge.trash=false deletes it. Every path is checked before the confirmation prompt, and -y/--json skip the prompt.',
    options: [
      { name: 'keep-user-data', value: 'none', description: 'Only remove the app bundle and keep the declared user data' },
    ],
    positional: { min: 1, max: null, label: '至少 1 个包名' },
    implemented: true,
    run: runPurge,
  },
  {
    name: 'upgrade',
    summary: 'Upgrade installed packages',
    usage: 'mup upgrade [pkg...] [--repo <name>] [--no-backup] [--allow-signature-change] [--dry-run] [-y]',
    help: 'Replaces installed packages with the index version, newest index first. Every package is backed up to $MUP_ROOT/backups/<id>/<version> before the replace (--no-backup skips it); a failed replace restores the backup and the installed record. Held packages, self-updating applications (update.strategy: self) and disabled updates are skipped and explained. A change of the code-signing Team ID blocks that package unless --allow-signature-change is passed.',
    options: [
      { name: 'repo', value: 'required', description: 'Resolve packages from this repository only' },
      { name: 'no-backup', value: 'none', description: 'Upgrade without keeping a backup of the old bundle' },
      { name: 'allow-signature-change', value: 'none', description: 'Allow an upgrade that changes the code-signing Team ID' },
    ],
    positional: { min: 0, max: null, label: '包名' },
    implemented: true,
    run: runUpgrade,
  },
  {
    name: 'hold',
    summary: 'Hold a package at its current version',
    usage: 'mup hold <pkg>...',
    help: 'Marks installed packages as held in installed.json so "mup upgrade" skips them. Holding an already held package succeeds without changes.',
    options: [],
    positional: { min: 1, max: null, label: '至少 1 个包名' },
    implemented: true,
    run: runHold,
  },
  {
    name: 'unhold',
    summary: 'Release a held package',
    usage: 'mup unhold <pkg>...',
    help: 'Clears the held flag so "mup upgrade" may upgrade the package again. Releasing a package that is not held succeeds without changes.',
    options: [],
    positional: { min: 1, max: null, label: '至少 1 个包名' },
    implemented: true,
    run: runUnhold,
  },
  {
    name: 'clean',
    summary: 'Clean the artifact cache',
    usage: 'mup clean [--dry-run] [-y]',
    help: 'Deletes every downloaded artifact from $MUP_ROOT/cache and reports the freed space. The cache directory itself stays; the index and installed.json are not touched. Asks for confirmation unless -y/--json.',
    options: [],
    positional: { min: 0, max: 0, label: '' },
    implemented: true,
    run: runClean,
  },
  {
    name: 'autoremove',
    summary: 'Remove obsolete backups and cached artifacts',
    usage: 'mup autoremove [--dry-run] [-y]',
    help: 'Deletes backups that no longer match the installed version and cache files whose package/version is not installed, then reports the freed space. Asks for confirmation unless -y/--json.',
    options: [],
    positional: { min: 0, max: 0, label: '' },
    implemented: true,
    run: runAutoremove,
  },
  {
    name: 'doctor',
    summary: 'Check the mup installation for problems',
    usage: 'mup doctor',
    help:
      'Checks the data directory, config.json, every configured source, the state lock, free disk space, ' +
      'the macOS tools, installed.json against the bundles on disk, and the artifact cache size. Prints one ' +
      '[PASS]/[WARN]/[FAIL] line per check and a summary; exits 1 when any check fails. Read-only except for ' +
      'creating a missing data directory.',
    options: [],
    positional: { min: 0, max: 0, label: '' },
    implemented: true,
    run: runDoctor,
  },
  {
    name: 'list',
    summary: 'List installed packages',
    usage: 'mup list [--json]',
    help: 'Lists installed packages with status installed/missing, plus orphaned .app bundles found directly in install.dir.',
    options: [
      { name: 'upgradable', value: 'none', description: 'List only packages with a newer version in the index' },
    ],
    positional: { min: 0, max: 0, label: '' },
    implemented: true,
    run: runList,
  },
  {
    name: 'show',
    summary: 'Show package details',
    usage: 'mup show <package> [--repo <name>]',
    help: 'Prints manifest details, all sources carrying the package, and the installed record (if any).',
    options: [
      { name: 'repo', value: 'required', description: 'Look the package up in this repository only' },
    ],
    positional: { min: 1, max: 1, label: '1 个包名' },
    implemented: true,
    run: runShow,
  },
  {
    name: 'search',
    summary: 'Search the package index',
    usage: 'mup search [keyword...]',
    help: 'Case-insensitive substring match on id, name and description. Multiple keywords are AND-ed.',
    options: [],
    positional: { min: 0, max: null, label: '关键词' },
    implemented: true,
    run: runSearch,
  },
  {
    name: 'repo',
    summary: 'Manage repositories (add, list, remove)',
    usage: 'mup repo <add|list|remove> [options]',
    help: 'repo add <url> [--name <name>]          Register an https native source; the name is derived from the URL.\nrepo add <name> --path <dir>             Register a local native source (absolute directory or file:// URL).\nrepo list                                     Show configured repositories.\nrepo remove <name>                            Remove a repository and its synced copy.',
    options: [
      { name: 'path', alias: 'p', value: 'required', description: 'Source to add: an https:// URL, an absolute directory or a file:// URL' },
      { name: 'name', alias: 'n', value: 'required', description: 'Repository name (default: derived from the URL)' },
      { name: 'priority', value: 'required', description: 'Source priority (higher wins), default 100' },
    ],
    positional: { min: 1, max: null, label: '子命令（add / list / remove）' },
    implemented: true,
    run: runRepo,
  },
  ...UNSUPPORTED,
];

export const REGISTRY: Map<string, CommandSpec> = new Map(COMMAND_SPECS.map((spec) => [spec.name, spec]));
