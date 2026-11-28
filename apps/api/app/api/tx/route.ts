import { NextRequest } from "next/server";
import { jsonWithCors, optionsCors } from "@/lib/cors";
import { getConnection } from "@/lib/solana";
import { SolanaCluster } from "@/lib/types";

export async function OPTIONS() {
  return optionsCors();
}

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const cluster: SolanaCluster =
      searchParams.get("cluster") === "mainnet-beta"
        ? "mainnet-beta"
        : "devnet";

    const connection = getConnection(cluster);
    const { context, value } =
      await connection.getLatestBlockhashAndContext("confirmed");

    return jsonWithCors({
      blockhash: value.blockhash,
      lastValidBlockHeight: value.lastValidBlockHeight,
      minContextSlot: context.slot,
      cluster,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to fetch latest blockhash.";
    console.error("[GET /api/tx] Error:", err);
    return jsonWithCors({ error: message }, 500);
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      signedTxBase64?: string;
      blockhash?: string;
      lastValidBlockHeight?: number;
      cluster?: SolanaCluster;
    };

    if (!body.signedTxBase64) {
      return jsonWithCors({ error: "Missing signedTxBase64." }, 400);
    }

    const cluster: SolanaCluster =
      body.cluster === "mainnet-beta" ? "mainnet-beta" : "devnet";
    const connection = getConnection(cluster);
    const rawTx = Buffer.from(body.signedTxBase64, "base64");

    const signature = await connection.sendRawTransaction(rawTx, {
      skipPreflight: false,
      preflightCommitment: "confirmed",
      maxRetries: 3,
    });

    if (body.blockhash && body.lastValidBlockHeight) {
      await connection.confirmTransaction(
        {
          signature,
          blockhash: body.blockhash,
          lastValidBlockHeight: body.lastValidBlockHeight,
        },
        "confirmed"
      );
    }

    return jsonWithCors({
      signature,
      explorerUrl: `https://explorer.solana.com/tx/${signature}${
        cluster === "devnet" ? "?cluster=devnet" : ""
      }`,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to broadcast transaction.";
    console.error("[POST /api/tx] Error:", err);
    const isSimulationError =
      message.toLowerCase().includes("simulation failed") ||
      message.toLowerCase().includes("custom program error") ||
      message.toLowerCase().includes("blockhash not found");
    return jsonWithCors({ error: message }, isSimulationError ? 422 : 500);
  }
}
