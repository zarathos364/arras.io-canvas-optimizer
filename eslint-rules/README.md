# Repository ESLint rules

This folder is a local ESLint plugin organized by responsibility:

- `index.js` exposes the plugin and its `recommended` config.
- `configs/` defines scope and severity for each rule.
- `rules/` implements each rule.
- `../test/eslint/` contains the rule tests.

When adding or changing a rule, update its config, register it in `index.js`, and update its test.

## References

- [Create Plugins](https://eslint.org/docs/latest/extend/plugins)
- [Plugin Migration to Flat Config](https://eslint.org/docs/latest/extend/plugin-migration-flat-config)
- [Custom Rules](https://eslint.org/docs/latest/extend/custom-rules)
- [Custom Rule Tutorial](https://eslint.org/docs/latest/extend/custom-rule-tutorial)
