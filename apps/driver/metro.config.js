const { getDefaultConfig } = require('expo/metro-config');

// Expo SDK 52+ detects the npm workspace root and configures watchFolders and module resolution itself.
module.exports = getDefaultConfig(__dirname);
