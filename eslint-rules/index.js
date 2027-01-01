import noComputedInlineHookConfig
  from './configs/no-computed-inline-hook.js';
import noGlobalThisConfig from './configs/no-global-this.js';
import noComputedInlineHook from './rules/no-computed-inline-hook.js';
import noGlobalThis from './rules/no-global-this.js';

const plugin = {
  meta: {
    name: 'eslint-plugin-local',
    version: '0.0.1',
    namespace: 'local',
  },
  /** @type {!Record<string, *>} */
  configs: {},
  rules: {
    'no-computed-inline-hook': noComputedInlineHook,
    'no-global-this': noGlobalThis,
  },
};

plugin.configs.recommended = [
  {
    plugins: {local: plugin},
    ...noComputedInlineHookConfig,
  },
  noGlobalThisConfig,
];

export default plugin;
