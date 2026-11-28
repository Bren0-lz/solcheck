const path = require("path");
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);

const defaultResolveRequest = config.resolver.resolveRequest;

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (
    moduleName === "@solana-mobile/mobile-wallet-adapter-protocol/encoding"
  ) {
    const filePath = path.resolve(
      __dirname,
      "node_modules/@solana-mobile/mobile-wallet-adapter-protocol/lib/cjs/encoding.native.js"
    );
    return {
      filePath,
      type: "sourceFile",
    };
  }

  if (defaultResolveRequest) {
    return defaultResolveRequest(context, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
