/**
 * Splits a command into words the way a shell would, without running one:
 * spaces separate words, 'single quotes' keep everything, "double quotes"
 * keep everything but \" and \\, and a backslash outside quotes escapes the
 * next character. Nothing else is special: no variables, globs or `;`.
 * A `{{ placeholder }}` stays whole even with spaces inside its braces, so it
 * can be filled after splitting.
 */
export function splitWords(command: string): string[] {
  const words: string[] = [];
  let word = '';
  let inWord = false;
  let quote: "'" | '"' | undefined;
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (c === '{' && command[i + 1] === '{') {
      const end = command.indexOf('}}', i + 2);
      if (end !== -1) {
        word += command.slice(i, end + 2);
        inWord = true;
        i = end + 1;
        continue;
      }
    }
    if (quote === "'") {
      if (c === "'") quote = undefined;
      else word += c;
    } else if (quote === '"') {
      if (c === '"') quote = undefined;
      else if (c === '\\' && (command[i + 1] === '"' || command[i + 1] === '\\'))
        word += command[++i];
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      inWord = true;
    } else if (c === '\\' && i + 1 < command.length) {
      word += command[++i];
      inWord = true;
    } else if (/\s/.test(c)) {
      if (inWord) words.push(word);
      word = '';
      inWord = false;
    } else {
      word += c;
      inWord = true;
    }
  }
  if (quote)
    throw new Error(`the command has an unclosed ${quote === "'" ? 'single' : 'double'} quote`);
  if (inWord) words.push(word);
  return words;
}
