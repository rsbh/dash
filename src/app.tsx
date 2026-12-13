import { Box, Text, useApp, useInput, useWindowSize } from 'ink';
import { Footer, type KeyHint } from './components/footer.js';
import { Header } from './components/header.js';

const HINTS: readonly KeyHint[] = [{ key: 'q', label: 'quit' }];

/** Fallbacks for streams that do not report a size (tests, some pipes). */
const DEFAULT_COLUMNS = 80;
const DEFAULT_ROWS = 24;

export function App({ version }: { version: string }) {
  const { exit } = useApp();
  const size = useWindowSize();
  const columns = size.columns || DEFAULT_COLUMNS;
  const rows = size.rows || DEFAULT_ROWS;

  useInput((input, key) => {
    if (input === 'q' || key.escape) exit();
  });

  return (
    <Box flexDirection="column" width={columns} height={rows}>
      <Header version={version} width={columns} />
      <Box flexGrow={1} flexDirection="column" justifyContent="center" alignItems="center">
        <Text>Welcome to dash.</Text>
        <Text dimColor>Widgets will appear here.</Text>
      </Box>
      <Footer hints={HINTS} width={columns} />
    </Box>
  );
}
