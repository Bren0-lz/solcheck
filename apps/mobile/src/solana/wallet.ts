import AsyncStorage from "@react-native-async-storage/async-storage";
import type { Web3MobileWallet } from "@solana-mobile/mobile-wallet-adapter-protocol-web3js";
import {
  Cluster,
  Connection,
  PublicKey,
  Transaction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { Buffer } from "buffer";
import { solcheckApi } from "../services/api";

const STORAGE_AUTH_TOKEN_KEY = "@solcheck/mwa_auth_token";
const STORAGE_WALLET_ADDRESS_KEY = "@solcheck/wallet_address";

export const APP_IDENTITY = {
  name: "SolCheck",
  uri: "https://solcheck-mu.vercel.app",
  icon: "icon.png",
};

function getMwaTransact(): typeof import("@solana-mobile/mobile-wallet-adapter-protocol-web3js").transact {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require("@solana-mobile/mobile-wallet-adapter-protocol-web3js") as typeof import("@solana-mobile/mobile-wallet-adapter-protocol-web3js");
  return mod.transact;
}

export function getMobileCluster(): Cluster {
  const raw = process.env.EXPO_PUBLIC_SOLANA_CLUSTER?.trim();
  if (raw === "mainnet-beta" || raw === "testnet") {
    return raw;
  }
  return "devnet";
}

function getMwaChain(): "solana:mainnet" | "solana:testnet" | "solana:devnet" {
  const cluster = getMobileCluster();
  if (cluster === "mainnet-beta") return "solana:mainnet";
  if (cluster === "testnet") return "solana:testnet";
  return "solana:devnet";
}

export function getMobileRpcUrl(): string {
  const raw = process.env.EXPO_PUBLIC_SOLANA_RPC_URL?.trim();
  if (raw && raw.startsWith("http") && !raw.includes("<")) {
    return raw;
  }
  return "https://api.devnet.solana.com";
}

export function getMobileConnection(): Connection {
  return new Connection(getMobileRpcUrl(), "confirmed");
}

/**
 * MWA returns account.address encoded in Base64, NOT Base58.
 */
export function mwaAddressToPublicKey(base64Address: string): PublicKey {
  const bytes = Buffer.from(base64Address, "base64");
  return new PublicKey(bytes);
}

export async function getRestoredWalletAddress(): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(STORAGE_WALLET_ADDRESS_KEY);
  } catch {
    return null;
  }
}

function isStaleAuthError(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code;
  const msg = err instanceof Error ? err.message.toLowerCase() : "";
  return (
    code === -1 ||
    code === "ERROR_SESSION_CLOSED" ||
    msg.includes("authorization failed") ||
    msg.includes("auth_token") ||
    msg.includes("reauthorize") ||
    msg.includes("session dropped") ||
    msg.includes("session_closed")
  );
}

async function authorizeOnce(
  wallet: Web3MobileWallet,
  tokenToUse: string | null
): Promise<{ publicKey: PublicKey; authToken: string }> {
  const chain = getMwaChain();
  const authResult = await wallet.authorize({
    chain,
    identity: APP_IDENTITY,
    ...(tokenToUse ? { auth_token: tokenToUse } : {}),
  });

  const firstAccount = authResult.accounts[0];
  if (!firstAccount) {
    throw new Error("No Solana account returned by wallet.");
  }

  return {
    publicKey: mwaAddressToPublicKey(firstAccount.address),
    authToken: authResult.auth_token,
  };
}

export async function connectMobileWallet(): Promise<{
  publicKey: PublicKey;
  address: string;
}> {
  const cachedToken = await AsyncStorage.getItem(STORAGE_AUTH_TOKEN_KEY).catch(
    () => null
  );
  const transact = getMwaTransact();

  let result: { publicKey: PublicKey; authToken: string };
  if (cachedToken) {
    try {
      result = await transact(async (wallet: Web3MobileWallet) =>
        authorizeOnce(wallet, cachedToken)
      );
    } catch (err) {
      if (isStaleAuthError(err)) {
        await AsyncStorage.removeItem(STORAGE_AUTH_TOKEN_KEY).catch(() => {});
        result = await transact(async (wallet: Web3MobileWallet) =>
          authorizeOnce(wallet, null)
        );
      } else {
        throw err;
      }
    }
  } else {
    result = await transact(async (wallet: Web3MobileWallet) =>
      authorizeOnce(wallet, null)
    );
  }

  const address = result.publicKey.toBase58();
  await AsyncStorage.multiSet([
    [STORAGE_AUTH_TOKEN_KEY, result.authToken],
    [STORAGE_WALLET_ADDRESS_KEY, address],
  ]).catch(() => {});

  return { publicKey: result.publicKey, address };
}

export async function disconnectMobileWallet(): Promise<void> {
  const cachedToken = await AsyncStorage.getItem(STORAGE_AUTH_TOKEN_KEY).catch(
    () => null
  );
  await AsyncStorage.multiRemove([
    STORAGE_AUTH_TOKEN_KEY,
    STORAGE_WALLET_ADDRESS_KEY,
  ]).catch(() => {});

  if (cachedToken) {
    try {
      const transact = getMwaTransact();
      await transact(async (wallet: Web3MobileWallet) => {
        await wallet.deauthorize({ auth_token: cachedToken });
      });
    } catch {
      // Wallet may already have revoked the token
    }
  }
}

export async function signAndSendMobileTransaction(
  buildTx: (signer: PublicKey) => Transaction,
  expectedSigner?: string | null
): Promise<{ signature: string; signerAddress: string }> {
  const cluster =
    getMobileCluster() === "mainnet-beta" ? "mainnet-beta" : "devnet";

  // Pre-fetch cached token & blockhash BEFORE launching Phantom foreground Activity
  const [cachedToken, blockhashInfo] = await Promise.all([
    AsyncStorage.getItem(STORAGE_AUTH_TOKEN_KEY).catch(() => null),
    solcheckApi.getLatestBlockhash(cluster).catch(async () => {
      const conn = getMobileConnection();
      const latest = await conn.getLatestBlockhash("confirmed");
      return {
        blockhash: latest.blockhash,
        lastValidBlockHeight: latest.lastValidBlockHeight,
        minContextSlot: 0,
      };
    }),
  ]);

  const transact = getMwaTransact();
  let reachedSigningStep = false;

  async function runSigningSession(tokenToUse: string | null): Promise<{
    signature?: string;
    signedTxBytes?: Uint8Array;
    signerAddress: string;
    authToken: string;
  }> {
    return transact(async (wallet: Web3MobileWallet) => {
      const { publicKey, authToken } = await authorizeOnce(wallet, tokenToUse);
      reachedSigningStep = true;

      const authorizedAddress = publicKey.toBase58();
      if (expectedSigner && authorizedAddress !== expectedSigner) {
        throw new Error(
          `WALLET_MISMATCH:${authorizedAddress}:${expectedSigner}`
        );
      }

      const legacyTx = buildTx(publicKey);
      const v0Message = new TransactionMessage({
        payerKey: publicKey,
        recentBlockhash: blockhashInfo.blockhash,
        instructions: legacyTx.instructions,
      }).compileToV0Message();
      const versionedTx = new VersionedTransaction(v0Message);

      try {
        // MWA 2.0 Mandatory Method: Phantom signs & broadcasts natively on active network
        const signatures = await wallet.signAndSendTransactions({
          transactions: [versionedTx],
          ...(blockhashInfo.minContextSlot > 0
            ? { minContextSlot: blockhashInfo.minContextSlot }
            : {}),
        });
        const sig = signatures[0];
        if (!sig) {
          throw new Error("Wallet did not return a transaction signature.");
        }
        return {
          signature: sig,
          signerAddress: authorizedAddress,
          authToken,
        };
      } catch (sendErr) {
        const errCode = (sendErr as { code?: unknown })?.code;
        const errMsg =
          sendErr instanceof Error ? sendErr.message.toLowerCase() : "";
        if (
          errCode === -4 ||
          errMsg.includes("not_submitted") ||
          errMsg.includes("failed to send")
        ) {
          const signedTxs = await wallet.signTransactions({
            transactions: [versionedTx],
          });
          const signed = signedTxs[0];
          if (!signed) throw sendErr;
          return {
            signedTxBytes: signed.serialize(),
            signerAddress: authorizedAddress,
            authToken,
          };
        }
        throw sendErr;
      }
    });
  }

  let sessionResult;
  if (cachedToken) {
    try {
      sessionResult = await runSigningSession(cachedToken);
    } catch (firstErr) {
      if (!reachedSigningStep && isStaleAuthError(firstErr)) {
        await AsyncStorage.removeItem(STORAGE_AUTH_TOKEN_KEY).catch(() => {});
        sessionResult = await runSigningSession(null);
      } else {
        throw firstErr;
      }
    }
  } else {
    sessionResult = await runSigningSession(null);
  }

  const { signature: walletSig, signedTxBytes, signerAddress, authToken } =
    sessionResult;

  await AsyncStorage.multiSet([
    [STORAGE_AUTH_TOKEN_KEY, authToken],
    [STORAGE_WALLET_ADDRESS_KEY, signerAddress],
  ]).catch(() => {});

  if (walletSig) {
    // Wait briefly for confirmation on Devnet so the subsequent refreshScan sees updated balances
    const conn = getMobileConnection();
    await conn
      .confirmTransaction(
        {
          signature: walletSig,
          blockhash: blockhashInfo.blockhash,
          lastValidBlockHeight: blockhashInfo.lastValidBlockHeight,
        },
        "confirmed"
      )
      .catch(() => {});
    return { signature: walletSig, signerAddress };
  }

  if (!signedTxBytes) {
    throw new Error("Transaction was neither sent nor signed by wallet.");
  }

  const signedTxBase64 = Buffer.from(signedTxBytes).toString("base64");
  const { signature } = await solcheckApi.broadcastSignedTransaction({
    signedTxBase64,
    blockhash: blockhashInfo.blockhash,
    lastValidBlockHeight: blockhashInfo.lastValidBlockHeight,
    cluster,
  });
  return { signature, signerAddress };
}
