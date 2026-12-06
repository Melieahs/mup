/**
 * Exit codes and the single error type used across every mup layer.
 *
 * Source of truth: docs/cli-spec.md section 1.4 (verbatim table) and
 * docs/p0-architecture.md sections 3/6. Command implementations return plain
 * data; any command failure is expressed by throwing MupError. main.ts renders
 * it once (human three-part message / --json envelope) and maps .code to the
 * process exit code.
 */

/** Exit code constants (cli-spec.md section 1.4). */
export const EXIT = {
  /** success, including "nothing to do" */
  OK: 0,
  /** generic runtime error */
  RUNTIME: 1,
  /** usage error: unknown command/flag, missing or extra arguments */
  USAGE: 2,
  /** package / repo / installation not found */
  NOT_FOUND: 3,
  /** download, unpack or SHA-256 verification failure */
  VERIFY: 4,
  /** cancelled by the user, or permission denied */
  CANCELLED: 5,
  /** another mup instance holds the state lock */
  LOCKED: 6,
  /** unsupported operation (pkg, arch/os mismatch, ...) */
  UNSUPPORTED: 7,
  /** partial success in a multi-package / multi-repo operation */
  PARTIAL: 10,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export interface MupErrorOptions {
  /** reason: why the problem happened */
  reason?: string;
  /** hint: what the user can do next */
  hint?: string;
}

/**
 * Carrier for every expected mup failure. message is the problem statement;
 * NF10 requires problem / reason / hint, reason and hint are optional.
 */
export class MupError extends Error {
  readonly code: ExitCode;
  readonly reason?: string;
  readonly hint?: string;

  constructor(code: ExitCode, message: string, opts: MupErrorOptions = {}) {
    super(message);
    this.name = 'MupError';
    this.code = code;
    this.reason = opts.reason;
    this.hint = opts.hint;
    // Keep instanceof working when compiled down / across realms.
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** Narrowing helper for catch blocks. */
export function isMupError(value: unknown): value is MupError {
  return value instanceof MupError;
}
