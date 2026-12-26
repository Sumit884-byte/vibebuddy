import React, { useState } from "react";
import { Pressable, SafeAreaView, StyleSheet, Text, TextInput, View } from "react-native";

export default function App() {
  const [mode, setMode] = useState<"lan" | "byok">("lan");
  const [wsUrl, setWsUrl] = useState("ws://192.168.1.42:8765/ws");
  const [handsFree, setHandsFree] = useState(false);

  return (
    <SafeAreaView style={styles.container}>
      <Text style={styles.title}>VibeBuddy</Text>
      <Text style={styles.subtitle}>
        {mode === "lan"
          ? "LAN Companion -> local vibebuddy.py (--host 0.0.0.0)"
          : "Standalone BYOK mode (keys stored on device only)"}
      </Text>
      <View style={styles.row}>
        <Pressable
          style={[styles.tab, mode === "lan" && styles.tabActive]}
          onPress={() => setMode("lan")}
        >
          <Text style={mode === "lan" ? styles.tabTextActive : styles.tabText}>LAN Mode</Text>
        </Pressable>
        <Pressable
          style={[styles.tab, mode === "byok" && styles.tabActive]}
          onPress={() => setMode("byok")}
        >
          <Text style={mode === "byok" ? styles.tabTextActive : styles.tabText}>BYOK Mode</Text>
        </Pressable>
      </View>
      {mode === "lan" && (
        <TextInput
          style={styles.input}
          value={wsUrl}
          onChangeText={setWsUrl}
          autoCapitalize="none"
          placeholder="ws://<computer-ip>:8765/ws"
        />
      )}
      <Pressable style={styles.ptt} onPress={() => setHandsFree((v) => !v)}>
        <Text style={styles.pttText}>{handsFree ? "Hands-free active" : "Push to talk"}</Text>
      </Pressable>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: "center", padding: 24, backgroundColor: "#0a0a0a" },
  title: { fontSize: 30, fontWeight: "700", color: "#fafafa", textAlign: "center" },
  subtitle: { fontSize: 13, color: "#a1a1aa", textAlign: "center", marginTop: 6, marginBottom: 20 },
  row: { flexDirection: "row", gap: 8, marginBottom: 16 },
  tab: { flex: 1, paddingVertical: 10, borderRadius: 8, backgroundColor: "#27272a", alignItems: "center" },
  tabActive: { backgroundColor: "#fafafa" },
  tabText: { color: "#e4e4e7", fontWeight: "600" },
  tabTextActive: { color: "#09090b", fontWeight: "600" },
  input: { borderWidth: 1, borderColor: "#3f3f46", borderRadius: 8, padding: 12, color: "#fafafa", marginBottom: 16 },
  ptt: { paddingVertical: 14, borderRadius: 10, backgroundColor: "#2563eb", alignItems: "center" },
  pttText: { color: "#ffffff", fontWeight: "600" },
});
