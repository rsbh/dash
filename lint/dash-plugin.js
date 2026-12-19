/**
 * Local lint plugin for dash, which bun lint loads through .oxlintrc.json.
 *
 * no-literal-colors: color props (`color`, `borderColor`, `backgroundColor`,
 * …) must come from the theme (`useTheme()`), not from string literals, so
 * every theme applies everywhere. src/theme/ is exempt (see .oxlintrc.json).
 */

const COLOR_PROP = /^(color|backgroundColor|border(Top|Bottom|Left|Right)?Color)$/;

/** String literals an expression can evaluate to: 'red', cond ? 'red' : x, x ?? 'red', `red`. */
function literals(node) {
  if (!node) return [];
  switch (node.type) {
    case 'Literal':
      return typeof node.value === 'string' ? [node] : [];
    case 'TemplateLiteral':
      return node.expressions.length === 0 ? [node] : [];
    case 'ConditionalExpression':
      return [...literals(node.consequent), ...literals(node.alternate)];
    case 'LogicalExpression':
      return [...literals(node.left), ...literals(node.right)];
    case 'JSXExpressionContainer':
      return literals(node.expression);
    default:
      return [];
  }
}

const noLiteralColors = {
  meta: {
    type: 'problem',
    docs: { description: 'Use theme tokens instead of literal colors' },
    messages: {
      literal:
        'Use a theme token (useTheme().color.…) instead of the literal color {{value}} in `{{prop}}`.',
    },
  },
  create(context) {
    return {
      JSXAttribute(node) {
        const prop = node.name?.name;
        if (typeof prop !== 'string' || !COLOR_PROP.test(prop)) return;
        for (const literal of literals(node.value)) {
          const value =
            literal.type === 'Literal' ? literal.value : literal.quasis[0]?.value.cooked;
          context.report({
            node: literal,
            messageId: 'literal',
            data: { prop, value: JSON.stringify(value) },
          });
        }
      },
    };
  },
};

export default {
  meta: { name: 'dash' },
  rules: { 'no-literal-colors': noLiteralColors },
};
