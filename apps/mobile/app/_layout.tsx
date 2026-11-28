import "../src/polyfills";

import { Tabs } from "expo-router";
import { StatusBar } from "expo-status-bar";
import * as SystemUI from "expo-system-ui";
import { Activity, Clock, Sparkles, Vault } from "lucide-react-native";
import React, { Component, useEffect } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { AppProvider, useSolCheck } from "../src/context/AppContext";
import { COLORS } from "../src/theme";

class RootErrorBoundary extends Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <View style={ebStyles.container}>
          <Text style={ebStyles.title}>SolCheck Diagnostic</Text>
          <ScrollView style={ebStyles.box}>
            <Text style={ebStyles.msg}>{this.state.error.message}</Text>
            <Text style={ebStyles.stack}>{this.state.error.stack}</Text>
          </ScrollView>
        </View>
      );
    }
    return this.props.children;
  }
}

const ebStyles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.bgPrimary,
    padding: 24,
    paddingTop: 64,
    gap: 12,
  },
  title: {
    color: COLORS.red,
    fontSize: 18,
    fontWeight: "800",
  },
  box: {
    flex: 1,
    backgroundColor: COLORS.bgCard,
    borderRadius: 12,
    padding: 14,
  },
  msg: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: "700",
    marginBottom: 10,
  },
  stack: {
    color: COLORS.textMuted,
    fontSize: 11,
  },
});

function SolCheckTabs() {
  const { t } = useSolCheck();

  useEffect(() => {
    SystemUI.setBackgroundColorAsync(COLORS.bgPrimary).catch(() => {});
  }, []);

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarStyle: {
          backgroundColor: COLORS.bgCard,
          borderTopColor: COLORS.borderSubtle,
          borderTopWidth: 1,
          height: 62,
          paddingBottom: 8,
          paddingTop: 6,
        },
        tabBarActiveTintColor: COLORS.solanaGreen,
        tabBarInactiveTintColor: COLORS.textMuted,
        tabBarLabelStyle: {
          fontSize: 11,
          fontWeight: "600",
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: t.tabs.xray,
          tabBarIcon: ({ color, size }) => (
            <Activity size={size} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="advisor"
        options={{
          title: t.tabs.advisor,
          tabBarIcon: ({ color, size }) => (
            <Sparkles size={size} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="vault"
        options={{
          title: t.tabs.vault,
          tabBarIcon: ({ color, size }) => <Vault size={size} color={color} />,
        }}
      />
      <Tabs.Screen
        name="history"
        options={{
          title: t.tabs.history,
          tabBarIcon: ({ color, size }) => <Clock size={size} color={color} />,
        }}
      />
    </Tabs>
  );
}

export default function RootLayout() {
  return (
    <RootErrorBoundary>
      <AppProvider>
        <StatusBar style="light" backgroundColor={COLORS.bgPrimary} />
        <SolCheckTabs />
      </AppProvider>
    </RootErrorBoundary>
  );
}
