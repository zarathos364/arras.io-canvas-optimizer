/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: {
      description:
          'Disallow globalThis outside the globalScope alias declaration.',
    },
    schema: [],
    messages: {
      useGlobalScope: 'Use globalScope instead of globalThis.',
    },
  },
  create(context) {
    /**
     * @param {import('eslint').Rule.Node} node
     * @return {boolean}
     */
    function isGlobalScopeAlias(node) {
      const parent = node.parent;
      return Boolean(
          parent &&
          parent.type === 'VariableDeclarator' &&
          parent.id.type === 'Identifier' &&
          parent.id.name === 'globalScope' &&
          parent.init === node);
    }

    /**
     * @param {import('eslint').Rule.Node} node
     * @return {boolean}
     */
    function isPropertyName(node) {
      const parent = node.parent;
      if (!parent) {
        return false;
      }
      return (parent.type === 'MemberExpression' &&
          parent.property === node &&
          !parent.computed) ||
        (parent.type === 'Property' &&
          parent.key === node &&
          !parent.computed &&
          !parent.shorthand);
    }

    return {
      Identifier(node) {
        if (node.name !== 'globalThis' ||
            isGlobalScopeAlias(node) ||
            isPropertyName(node)) {
          return;
        }
        context.report({node, messageId: 'useGlobalScope'});
      },
    };
  },
};
