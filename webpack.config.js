const path = require('path');

module.exports = (options) => {
  return {
    ...options,
    resolve: {
      ...options.resolve,
      alias: {
        '@': path.resolve(__dirname, 'src'),
      },
    },
    // Ensure routes.json is included
    module: {
      ...options.module,
      rules: [
        ...options.module.rules,
        {
          test: /\.json$/,
          type: 'json',
        },
      ],
    },
  };
};
