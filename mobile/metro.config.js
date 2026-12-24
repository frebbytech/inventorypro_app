const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
// expo-sqlite needs this in the browser, where the phone tests run.
config.resolver.assetExts.push("wasm");

module.exports = config;
