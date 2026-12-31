const path = require('path');
const {getDefaultConfig, mergeConfig} = require('@react-native/metro-config');

const localServerPath = path.resolve(__dirname, '../vega-local-server');

const config = {
  watchFolders: [localServerPath],
  resolver: {
    unstable_enableSymlinks: true,
    nodeModulesPaths: [path.resolve(__dirname, 'node_modules')],
  },
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
