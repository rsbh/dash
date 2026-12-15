/** Text files bundled as strings: `import text from './x.tmpl' with { type: 'text' }`. */
declare module '*.tmpl' {
  const text: string;
  export default text;
}
