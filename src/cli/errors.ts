export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_USAGE = 2;

/** An expected failure. The router prints `message` (or JSON) and exits with `exitCode`. */
export class CliError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly exitCode: number = EXIT_ERROR,
  ) {
    super(message);
    this.name = 'CliError';
  }
}

/** A mistake in how the command was called: exit code 2, usage shown. */
export class UsageError extends CliError {
  constructor(
    message: string,
    readonly hint?: string,
    code = 'usage',
  ) {
    super(code, message, EXIT_USAGE);
    this.name = 'UsageError';
  }
}
