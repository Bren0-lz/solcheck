import AsyncStorage from "@react-native-async-storage/async-storage";
import type { Web3MobileWallet } from "@solana-mobile/mobile-wallet-adapter-protocol-web3js";
import { Cluster, Connection, PublicKey, Transaction } from "@solana/web3.js";
import { Buffer } from "buffer";
import { solcheckApi } from "../services/api";

const STORAGE_AUTH_TOKEN_KEY = "@solcheck/mwa_auth_token";
const STORAGE_WALLET_ADDRESS_KEY = "@solcheck/wallet_address";

export const APP_IDENTITY = {
  name: "SolCheck",
  uri: "https://solcheck-mu.vercel.app",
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

async function authorizeInsideTransact(
  wallet: Web3MobileWallet,
  cachedToken: string | null
): Promise<{ publicKey: PublicKey; authToken: string }> {
  const cluster = getMobileCluster();
  const chain =
    cluster === "mainnet-beta"
      ? "solana:mainnet"
      : cluster === "testnet"
        ? "solana:testnet"
        : "solana:devnet";

  let authResult;
  if (cachedToken) {
    try {
      authResult = await wallet.authorize({
        chain,
        identity: APP_IDENTITY,
        auth_token: cachedToken,
      });
    } catch {
      authResult = await wallet.authorize({
        chain,
        identity: APP_IDENTITY,
      });
    }
  } else {
    authResult = await wallet.authorize({
      chain,
      identity: APP_IDENTITY,
    });
  }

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
  // Read storage BEFORE launching MWA foreground Activity
  const cachedToken = await AsyncStorage.getItem(STORAGE_AUTH_TOKEN_KEY).catch(
    () => null
  );
  const transact = getMwaTransact();

  const { publicKey, authToken } = await transact(
    async (wallet: Web3MobileWallet) => {
      return authorizeInsideTransact(wallet, cachedToken);
    }
  );

  const address = publicKey.toBase58();
  // Persist AFTER returning to SolCheck foreground
  await AsyncStorage.multiSet([
    [STORAGE_AUTH_TOKEN_KEY, authToken],
    [STORAGE_WALLET_ADDRESS_KEY, address],
  ]).catch(() => {});

  return { publicKey, address };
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

  // CRITICAL MWA RULE: Fetch blockhash & AsyncStorage BEFORE opening `transact(...)`!
  // Making HTTP or AsyncStorage calls INSIDE `transact` while SolCheck is backgrounded
  // behind Phantom suspends JS network I/O on Android and leaves Phantom spinning forever.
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

  const { signedTxBytes, signerAddress, authToken } = await transact(
    async (wallet: Web3MobileWallet) => {
      const { publicKey, authToken: nextToken } = await authorizeInsideTransact(
        wallet,
        cachedToken
      );

      const authorizedAddress = publicKey.toBase58();
      if (expectedSigner && authorizedAddress !== expectedSigner) {
        throw new Error(
          `WALLET_MISMATCH:${authorizedAddress}:${expectedSigner}`
        );
      }

      const tx = buildTx(publicKey);
      tx.feePayer = publicKey;
      tx.recentBlockhash = blockhashInfo.blockhash;

      // Use signTransactions (offline cryptographic signing inside Phantom) rather than
      // signAndSendTransactions so Phantom never stalls on its internal Devnet RPC.
      const signedTransactions = await wallet.signTransactions({
        transactions: [tx],
      });

      const signedTx = signedTransactions[0];
      if (!signedTx) {
        throw new Error("Wallet did not return a signed transaction.");
      }

      return {
        signedTxBytes: signedTx.serialize(),
        signerAddress: authorizedAddress,
        authToken: nextToken,
      };
    }
  );

  // Back in SolCheck foreground: persist session & broadcast via dedicated Helius RPC
  await AsyncStorage.multiSet([
    [STORAGE_AUTH_TOKEN_KEY, authToken],
    [STORAGE_WALLET_ADDRESS_KEY, signerAddress],
  ]).catch(() => {});

  const signedTxBase64 = Buffer.from(signedTxBytes).toString("base64");

  try {
    const { signature } = await solcheckApi.broadcastSignedTransaction({
      signedTxBase64,
      blockhash: blockhashInfo.blockhash,
      lastValidBlockHeight: blockhashInfo.lastValidBlockHeight,
      cluster,
    });
    return { signature, signerAddress };
  } catch (apiErr) {
    const msg = apiErr instanceof Error ? apiErr.message.toLowerCase() : "";
    if (
      msg.includes("simulation failed") ||
      msg.includes("custom program error")
    ) {
      throw apiErr;
    }
    // Direct RPC fallback only if backend relay is unreachable
    const connection = getMobileConnection();
    const signature = await connection.sendRawTransaction(signedTxBytes, {
      skipPreflight: false,
      preflightCommitment: "confirmed",
    });
    await connection
      .confirmTransaction(
        {
          signature,
          blockhash: blockhashInfo.blockhash,
          lastValidBlockHeight: blockhashInfo.lastValidBlockHeight,
        },
        "confirmed"
      )
      .catch(() => {});
    if (!signature) throw apiErr;
    return { signature, signerAddress };
  }
}
