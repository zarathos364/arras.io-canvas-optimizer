/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: {
      description:
          'Disallow assigning inline functions to computed properties.',
    },
    schema: [],
    messages: {
      extractNamedHookFactory:
          'Extract a named hook factory instead of assigning an inline function to a computed property.',
    },
  },
  create(context) {
    return {
      AssignmentExpression(node) {
        if (node.left.type !== 'MemberExpression' ||
            !node.left.computed ||
            node.right.type !== 'FunctionExpression') {
          return;
        }
        context.report({node, messageId: 'extractNamedHookFactory'});
      },
    };
  },
};
