const path = require('path');
const ForkTsCheckerWebpackPlugin = require('fork-ts-checker-webpack-plugin');

module.exports = (options) => {
  // Replace Nest's ForkTsCheckerWebpackPlugin with one that has higher memoryLimit
  // to prevent OOM (RpcExitError: Process exited [SIGKILL]) during watch builds
  const plugins = (options.plugins || []).filter(
    (p) => p?.constructor?.name !== 'ForkTsCheckerWebpackPlugin'
  );
  plugins.push(
    new ForkTsCheckerWebpackPlugin({
      typescript: {
        configFile: path.resolve(__dirname, 'tsconfig.json'),
        memoryLimit: 8192,
      },
    })
  );

  return {
    ...options,
    plugins,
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
