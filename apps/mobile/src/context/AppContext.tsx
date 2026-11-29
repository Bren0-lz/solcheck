import AsyncStorage from "@react-native-async-storage/async-storage";
import { PublicKey } from "@solana/web3.js";
import { Audio } from "expo-av";
import * as FileSystem from "expo-file-system";
import * as Speech from "expo-speech";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { DICTIONARIES, Dictionary } from "../i18n";
import { solcheckApi } from "../services/api";
import { formatWalletOrRpcError } from "../solana/errors";
import {
  connectMobileWallet,
  disconnectMobileWallet,
  getMobileCluster,
  getRestoredWalletAddress,
} from "../solana/wallet";
import {
  AnalyzeResponse,
  AppLang,
  HistoryResponse,
  ScanResponse,
} from "../types/api";

const STORAGE_LANG_KEY = "@solcheck/preferred_lang";
const DEFAULT_DEMO_WALLET = "8TKsaw8oz9J9oJqugDpJb8rYCNLLrudFgCo6EyYorsXw";

export type VoiceEngineMode = "elevenlabs" | "device";

interface AppContextValue {
  lang: AppLang;
  t: Dictionary;
  setLang: (next: AppLang) => Promise<void>;
  walletAddress: string | null;
  isWatchOnly: boolean;
  connecting: boolean;
  connect: () => Promise<void>;
  watchWallet: (customAddress?: string) => Promise<void>;
  disconnect: () => Promise<void>;
  scanData: ScanResponse | null;
  isScanning: boolean;
  refreshScan: (addressOverride?: string) => Promise<ScanResponse | null>;
  analysis: AnalyzeResponse | null;
  isAnalyzing: boolean;
  refreshAnalysis: (opts?: {
    scanOverride?: ScanResponse;
    langOverride?: AppLang;
    forceRefreshFirecrawl?: boolean;
    userQuestion?: string;
  }) => Promise<void>;
  history: HistoryResponse | null;
  isLoadingHistory: boolean;
  refreshHistory: (addressOverride?: string) => Promise<void>;
  isPlayingAudio: boolean;
  isLoadingAudio: boolean;
  voiceMode: VoiceEngineMode;
  toggleVoiceBriefing: () => Promise<void>;
  stopVoiceBriefing: () => Promise<void>;
  lastError: string | null;
  clearError: () => void;
}

const AppContext = createContext<AppContextValue | null>(null);

function buildLocalFallbackScript(scan: ScanResponse, targetLang: AppLang): string {
  const emptyCount = scan.emptyAccounts.length;
  const reclaimSol = scan.totalReclaimableSol.toFixed(4);
  const balSol = scan.solBalance.toFixed(3);

  if (targetLang === "pt") {
    return emptyCount > 0
      ? `Olá! Aqui é o SolCheck. Sua carteira Solana está com nota ${scan.healthScore} de 100 e saldo de ${balSol} SOL. Encontrei ${emptyCount} contas de tokens vazias prendendo ${reclaimSol} SOL em aluguel de rede. Na aba Cofre, você pode recuperar esse valor e guardá-lo na sua meta on-chain com uma única assinatura.`
      : `Olá! Aqui é o SolCheck. Sua carteira Solana está limpa, com nota ${scan.healthScore} de 100 e saldo de ${balSol} SOL, sem nenhuma conta vazia prendendo taxas de aluguel.`;
  }

  return emptyCount > 0
    ? `Hi, this is SolCheck. Your Solana wallet scored ${scan.healthScore} out of 100 with a balance of ${balSol} SOL. You have ${emptyCount} empty token accounts locking ${reclaimSol} SOL in network rent. Head to the Vault tab to reclaim and route that SOL in one signature.`
    : `Hi, this is SolCheck. Your Solana wallet is clean, scoring ${scan.healthScore} out of 100 with ${balSol} SOL and zero empty token accounts locking rent.`;
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<AppLang>("en");
  const langRef = useRef<AppLang>("en");
  const analysisReqIdRef = useRef(0);

  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  const [isWatchOnly, setIsWatchOnly] = useState(false);
  const [connecting, setConnecting] = useState(false);

  const [scanData, setScanData] = useState<ScanResponse | null>(null);
  const [isScanning, setIsScanning] = useState(false);

  const [analysis, setAnalysis] = useState<AnalyzeResponse | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);

  const [history, setHistory] = useState<HistoryResponse | null>(null);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);

  const [isPlayingAudio, setIsPlayingAudio] = useState(false);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [voiceMode, setVoiceMode] = useState<VoiceEngineMode>("elevenlabs");
  const [lastError, setLastError] = useState<string | null>(null);

  const soundRef = useRef<Audio.Sound | null>(null);

  const stopVoiceBriefing = useCallback(async () => {
    try {
      Speech.stop();
    } catch {
      // Ignore native speech stop errors
    }
    if (soundRef.current) {
      try {
        await soundRef.current.stopAsync();
        await soundRef.current.unloadAsync();
      } catch {
        // Ignore already unloaded sound
      }
      soundRef.current = null;
    }
    setIsPlayingAudio(false);
  }, []);

  useEffect(() => {
    return () => {
      try {
        Speech.stop();
      } catch {
        // Ignore
      }
      if (soundRef.current) {
        soundRef.current.unloadAsync().catch(() => {});
      }
    };
  }, []);

  const refreshAnalysis = useCallback(
    async (opts?: {
      scanOverride?: ScanResponse;
      langOverride?: AppLang;
      forceRefreshFirecrawl?: boolean;
      userQuestion?: string;
    }) => {
      const targetScan = opts?.scanOverride ?? scanData;
      const targetLang = opts?.langOverride ?? langRef.current;
      if (!targetScan) return;

      const reqId = ++analysisReqIdRef.current;
      setIsAnalyzing(true);
      try {
        const res = await solcheckApi.analyzeWallet({
          walletAddress: targetScan.walletAddress,
          lang: targetLang,
          scanData: targetScan,
          forceRefreshFirecrawl: opts?.forceRefreshFirecrawl,
          userQuestion: opts?.userQuestion,
        });
        if (reqId === analysisReqIdRef.current && targetLang === langRef.current) {
          setAnalysis(res);
        }
      } catch (err) {
        if (reqId === analysisReqIdRef.current) {
          setLastError(
            err instanceof Error ? err.message : "AI analysis request failed."
          );
        }
      } finally {
        if (reqId === analysisReqIdRef.current) {
          setIsAnalyzing(false);
        }
      }
    },
    [scanData]
  );

  const refreshHistory = useCallback(
    async (addressOverride?: string) => {
      const addr = addressOverride ?? walletAddress;
      if (!addr) return;
      setIsLoadingHistory(true);
      try {
        const res = await solcheckApi.getHistory(addr);
        setHistory(res);
      } catch (err) {
        console.warn("[History] Failed to fetch:", err);
      } finally {
        setIsLoadingHistory(false);
      }
    },
    [walletAddress]
  );

  const refreshScan = useCallback(
    async (addressOverride?: string): Promise<ScanResponse | null> => {
      const addr = addressOverride ?? walletAddress;
      if (!addr) return null;

      setIsScanning(true);
      setLastError(null);
      try {
        const cluster =
          getMobileCluster() === "mainnet-beta" ? "mainnet-beta" : "devnet";
        const scanned = await solcheckApi.scanWallet({
          walletAddress: addr,
          cluster,
        });
        setScanData(scanned);

        void refreshAnalysis({
          scanOverride: scanned,
          langOverride: langRef.current,
        });
        void refreshHistory(addr);

        return scanned;
      } catch (err) {
        setLastError(
          err instanceof Error ? err.message : "Failed to scan Solana wallet."
        );
        return null;
      } finally {
        setIsScanning(false);
      }
    },
    [walletAddress, refreshAnalysis, refreshHistory]
  );

  useEffect(() => {
    let mounted = true;
    (async () => {
      const savedLang = await AsyncStorage.getItem(STORAGE_LANG_KEY);
      const initialLang: AppLang = savedLang === "pt" ? "pt" : "en";
      if (mounted) {
        langRef.current = initialLang;
        setLangState(initialLang);
      }

      const savedWallet = await getRestoredWalletAddress();
      if (mounted && savedWallet) {
        setWalletAddress(savedWallet);
        setIsWatchOnly(false);
        setIsScanning(true);
        try {
          const cluster =
            getMobileCluster() === "mainnet-beta" ? "mainnet-beta" : "devnet";
          const scanned = await solcheckApi.scanWallet({
            walletAddress: savedWallet,
            cluster,
          });
          if (!mounted) return;
          setScanData(scanned);
          const reqId = ++analysisReqIdRef.current;
          void solcheckApi
            .analyzeWallet({
              walletAddress: savedWallet,
              lang: langRef.current,
              scanData: scanned,
            })
            .then((res) => {
              if (
                mounted &&
                reqId === analysisReqIdRef.current &&
                res.lang === langRef.current
              ) {
                setAnalysis(res);
              }
            })
            .catch(() => {});
          void solcheckApi
            .getHistory(savedWallet)
            .then((res) => {
              if (mounted) setHistory(res);
            })
            .catch(() => {});
        } catch (err) {
          if (mounted) {
            setLastError(
              err instanceof Error ? err.message : "Initial scan failed."
            );
          }
        } finally {
          if (mounted) setIsScanning(false);
        }
      }
    })();

    return () => {
      mounted = false;
    };
  }, []);

  const setLang = useCallback(
    async (next: AppLang) => {
      if (next === langRef.current) return;
      langRef.current = next;
      setLangState(next);
      setAnalysis((prev) => (prev && prev.lang !== next ? null : prev));
      await stopVoiceBriefing();
      await AsyncStorage.setItem(STORAGE_LANG_KEY, next).catch(() => {});
      if (scanData) {
        await refreshAnalysis({ scanOverride: scanData, langOverride: next });
      }
    },
    [scanData, refreshAnalysis, stopVoiceBriefing]
  );

  const connect = useCallback(async () => {
    setConnecting(true);
    setLastError(null);
    try {
      const { address } = await connectMobileWallet();
      setIsWatchOnly(false);
      setWalletAddress(address);
      await refreshScan(address);
    } catch (err) {
      setLastError(formatWalletOrRpcError(err, langRef.current));
    } finally {
      setConnecting(false);
    }
  }, [refreshScan]);

  const watchWallet = useCallback(
    async (customAddress?: string) => {
      const envDemo = process.env.EXPO_PUBLIC_DEMO_WALLET?.trim();
      const fallback =
        envDemo && !envDemo.includes("<") ? envDemo : DEFAULT_DEMO_WALLET;
      const target = (customAddress?.trim() || fallback).trim();

      try {
        const valid = new PublicKey(target).toBase58();
        setLastError(null);
        setIsWatchOnly(true);
        setWalletAddress(valid);
        await refreshScan(valid);
      } catch {
        setLastError(
          langRef.current === "pt"
            ? "Endereço Solana Base58 inválido."
            : "Invalid Solana Base58 wallet address."
        );
      }
    },
    [refreshScan]
  );

  const disconnect = useCallback(async () => {
    await stopVoiceBriefing();
    if (!isWatchOnly) {
      await disconnectMobileWallet();
    }
    setIsWatchOnly(false);
    setWalletAddress(null);
    setScanData(null);
    setAnalysis(null);
    setHistory(null);
    setLastError(null);
  }, [isWatchOnly, stopVoiceBriefing]);

  const toggleVoiceBriefing = useCallback(async () => {
    if (isPlayingAudio) {
      await stopVoiceBriefing();
      return;
    }

    if (!scanData) return;

    const activeLang = langRef.current;
    setIsLoadingAudio(true);
    setLastError(null);

    let script =
      analysis && analysis.lang === activeLang ? analysis.voiceScript : "";

    if (!script) {
      try {
        const fresh = await solcheckApi.analyzeWallet({
          walletAddress: scanData.walletAddress,
          lang: activeLang,
          scanData,
        });
        if (langRef.current === activeLang) {
          setAnalysis(fresh);
        }
        script = fresh.voiceScript;
      } catch {
        script = buildLocalFallbackScript(scanData, activeLang);
      }
    }

    if (!script) {
      script = buildLocalFallbackScript(scanData, activeLang);
    }

    try {
      const briefing = await solcheckApi.getVoiceBriefing({
        text: script,
        lang: activeLang,
      });

      const baseDir =
        FileSystem.cacheDirectory || FileSystem.documentDirectory || "";
      const fileUri = `${baseDir}solcheck-briefing-${activeLang}-${Date.now()}.mp3`;
      await FileSystem.writeAsStringAsync(fileUri, briefing.audioBase64, {
        encoding: FileSystem.EncodingType.Base64,
      });

      await Audio.setAudioModeAsync({
        playsInSilentModeIOS: true,
        staysActiveInBackground: false,
        shouldDuckAndroid: true,
        playThroughEarpieceAndroid: false,
      });

      await stopVoiceBriefing();

      const { sound } = await Audio.Sound.createAsync(
        { uri: fileUri },
        { shouldPlay: true }
      );
      soundRef.current = sound;
      setVoiceMode("elevenlabs");
      setIsPlayingAudio(true);

      sound.setOnPlaybackStatusUpdate((status) => {
        if (status.isLoaded && status.didJustFinish) {
          setIsPlayingAudio(false);
          sound.unloadAsync().catch(() => {});
          FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => {});
          soundRef.current = null;
        }
      });
    } catch {
      // Seamless zero-cost fallback to Android's native neural TTS (expo-speech)
      await stopVoiceBriefing();
      setVoiceMode("device");
      setIsPlayingAudio(true);

      let selectedVoiceIdentifier: string | undefined;
      try {
        const voices = await Speech.getAvailableVoicesAsync();
        const targetPrefix = activeLang === "pt" ? "pt" : "en";
        const preferred =
          voices.find((v) =>
            v.language?.toLowerCase().startsWith(
              activeLang === "pt" ? "pt-br" : "en-us"
            )
          ) ||
          voices.find((v) =>
            v.language?.toLowerCase().startsWith(targetPrefix)
          );
        selectedVoiceIdentifier = preferred?.identifier;
      } catch {
        // Use language code directly if voice enumeration is unavailable
      }

      Speech.speak(script, {
        language: activeLang === "pt" ? "pt-BR" : "en-US",
        ...(selectedVoiceIdentifier ? { voice: selectedVoiceIdentifier } : {}),
        rate: 0.98,
        onDone: () => setIsPlayingAudio(false),
        onStopped: () => setIsPlayingAudio(false),
        onError: () => setIsPlayingAudio(false),
      });
    } finally {
      setIsLoadingAudio(false);
    }
  }, [analysis, isPlayingAudio, scanData, stopVoiceBriefing]);

  return (
    <AppContext.Provider
      value={{
        lang,
        t: DICTIONARIES[lang],
        setLang,
        walletAddress,
        isWatchOnly,
        connecting,
        connect,
        watchWallet,
        disconnect,
        scanData,
        isScanning,
        refreshScan,
        analysis,
        isAnalyzing,
        refreshAnalysis,
        history,
        isLoadingHistory,
        refreshHistory,
        isPlayingAudio,
        isLoadingAudio,
        voiceMode,
        toggleVoiceBriefing,
        stopVoiceBriefing,
        lastError,
        clearError: () => setLastError(null),
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useSolCheck(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error("useSolCheck must be used inside <AppProvider>");
  }
  return ctx;
}
