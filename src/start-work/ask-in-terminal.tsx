import { render } from 'ink';
import { DEFAULT_THEME, builtinThemes } from '../theme/builtins.js';
import { ThemeProvider } from '../theme/context.js';
import { StartWorkDialog, type DialogRequest } from './dialog.js';

type Requested<T> = (resolve: (value: T) => void) => DialogRequest;

/**
 * Shows the start-work dialog in the terminal (on stderr, so stdout stays
 * free for --json) and resolves with the answer.
 */
export function askInTerminal<T>(make: Requested<T>, monochrome: boolean): Promise<T> {
  return new Promise((resolve) => {
    let instance: ReturnType<typeof render> | undefined = undefined;
    const request = make((value) => {
      instance?.unmount();
      resolve(value);
    });
    instance = render(
      <ThemeProvider
        name={DEFAULT_THEME}
        theme={builtinThemes.get(DEFAULT_THEME)!}
        monochrome={monochrome}
      >
        <StartWorkDialog request={request} width={process.stderr.columns || 80} />
      </ThemeProvider>,
      { stdout: process.stderr, exitOnCtrlC: true },
    );
  });
}
