import { Buffer } from "buffer";
import { getRandomValues as expoCryptoGetRandomValues } from "expo-crypto";

global.Buffer = Buffer;

class Crypto {
  getRandomValues = expoCryptoGetRandomValues;
}

const webCrypto = typeof crypto !== "undefined" ? crypto : new Crypto();

(() => {
  const rootObj = (
    typeof globalThis !== "undefined"
      ? globalThis
      : typeof global !== "undefined"
        ? global
        : window
  ) as Record<string, unknown>;

  if (typeof rootObj.crypto === "undefined") {
    Object.defineProperty(rootObj, "crypto", {
      configurable: true,
      enumerable: true,
      get: () => webCrypto,
    });
  } else if (
    typeof (rootObj.crypto as { getRandomValues?: unknown }).getRandomValues !==
    "function"
  ) {
    (rootObj.crypto as { getRandomValues: unknown }).getRandomValues =
      expoCryptoGetRandomValues;
  }
})();
