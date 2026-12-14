/**
 * The programs dash uses to open a link and to copy text, per platform. Pure,
 * so the choice is tested without running anything.
 */
export type Command = { bin: string; args: string[] };

/** Only web links open: a widget never hands the opener a file or an app URL. */
export function isWebUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

export function openCommand(url: string, platform: string): Command {
  if (platform === 'darwin') return { bin: 'open', args: [url] };
  if (platform === 'linux') return { bin: 'xdg-open', args: [url] };
  throw new Error(`Opening links is not supported on ${platform}`);
}

/** The text goes to the program's standard input. */
export function copyCommand(platform: string): Command {
  if (platform === 'darwin') return { bin: 'pbcopy', args: [] };
  if (platform === 'linux') return { bin: 'xclip', args: ['-selection', 'clipboard'] };
  throw new Error(`Copying is not supported on ${platform}`);
}
