import React, { useMemo, useState } from 'react';
import { SafeAreaView, ScrollView, View, Text, TextInput, Pressable, StyleSheet } from 'react-native';

export interface CommandTelemetry {
  accountEquity: number;
  availableBalance: number;
  unrealizedPnl: number;
  realizedPnl: number;
  dailyPnl: number;
  tradingMode: 'DEMO' | 'LIVE';
  emergencyStop: boolean;
  marketSource: string;
  lastUpdatedIso: string;
  isStale: boolean;
}

export function CommandScreen({
  telemetry,
  onToggleEmergencyStop,
  onSubmitDemoOrder,
}: {
  telemetry: CommandTelemetry;
  onToggleEmergencyStop: () => void;
  onSubmitDemoOrder: (params: {
    symbol: string;
    quantity: number;
    entryPrice: number;
    stopLossPrice: number;
    takeProfitPrice: number;
  }) => void;
}) {
  const [symbol, setSymbol] = useState('EUR/USD');
  const [quantity, setQuantity] = useState('1000');
  const [entryPrice, setEntryPrice] = useState('1.0850');
  const [stopLossPrice, setStopLossPrice] = useState('1.0820');
  const [takeProfitPrice, setTakeProfitPrice] = useState('1.0910');

  const riskReward = useMemo(() => {
    const entry = Number(entryPrice);
    const sl = Number(stopLossPrice);
    const tp = Number(takeProfitPrice);
    const risk = Math.abs(entry - sl);
    const reward = Math.abs(tp - entry);
    if (!Number.isFinite(risk) || risk <= 0 || !Number.isFinite(reward)) return 'N/A';
    return `1 : ${(reward / risk).toFixed(2)}`;
  }, [entryPrice, stopLossPrice, takeProfitPrice]);

  return (
    <SafeAreaView style={styles.safeArea}>
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>JP SIGMA FX</Text>
        <Text style={styles.subtitle}>
          Mode: {telemetry.tradingMode} • Feed: {telemetry.marketSource} •{' '}
          {telemetry.isStale ? 'STALE DATA' : `Updated ${telemetry.lastUpdatedIso}`}
        </Text>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Account & Risk Telemetry</Text>
          <Text style={styles.metric}>Equity: ${telemetry.accountEquity.toFixed(2)}</Text>
          <Text style={styles.metric}>Available: ${telemetry.availableBalance.toFixed(2)}</Text>
          <Text style={styles.metric}>
            Daily P&L: ${telemetry.dailyPnl.toFixed(2)} | Unrealized: ${telemetry.unrealizedPnl.toFixed(2)}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={onToggleEmergencyStop}
            style={[styles.button, telemetry.emergencyStop ? styles.dangerBtn : styles.neutralBtn]}
          >
            <Text style={styles.buttonText}>
              {telemetry.emergencyStop ? 'Emergency Stop: ACTIVE (Blocks New Orders)' : 'Activate Emergency Stop'}
            </Text>
          </Pressable>
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Order Ticket ({telemetry.tradingMode})</Text>
          <TextInput style={styles.input} value={symbol} onChangeText={setSymbol} placeholder="Symbol" />
          <TextInput
            style={styles.input}
            value={quantity}
            onChangeText={setQuantity}
            keyboardType="decimal-pad"
            placeholder="Position Size"
          />
          <TextInput
            style={styles.input}
            value={entryPrice}
            onChangeText={setEntryPrice}
            keyboardType="decimal-pad"
            placeholder="Entry Price"
          />
          <TextInput
            style={styles.input}
            value={stopLossPrice}
            onChangeText={setStopLossPrice}
            keyboardType="decimal-pad"
            placeholder="Stop-Loss"
          />
          <TextInput
            style={styles.input}
            value={takeProfitPrice}
            onChangeText={setTakeProfitPrice}
            keyboardType="decimal-pad"
            placeholder="Take-Profit"
          />
          <Text style={styles.metric}>Risk-to-Reward: {riskReward}</Text>
          <Pressable
            accessibilityRole="button"
            disabled={telemetry.emergencyStop}
            onPress={() =>
              onSubmitDemoOrder({
                symbol,
                quantity: Number(quantity),
                entryPrice: Number(entryPrice),
                stopLossPrice: Number(stopLossPrice),
                takeProfitPrice: Number(takeProfitPrice),
              })
            }
            style={[styles.button, telemetry.emergencyStop ? styles.disabledBtn : styles.primaryBtn]}
          >
            <Text style={styles.buttonText}>
              {telemetry.emergencyStop ? 'Blocked by Emergency Stop' : `Submit ${telemetry.tradingMode} Intent`}
            </Text>
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#0b0f17' },
  container: { padding: 16, gap: 14 },
  title: { color: '#f8fafc', fontSize: 22, fontWeight: '700' },
  subtitle: { color: '#94a3b8', fontSize: 12 },
  card: { backgroundColor: '#131b2e', borderRadius: 12, padding: 14, gap: 10 },
  sectionTitle: { color: '#e2e8f0', fontSize: 16, fontWeight: '600' },
  metric: { color: '#cbd5e1', fontSize: 14 },
  input: {
    backgroundColor: '#0b0f17',
    color: '#f8fafc',
    borderColor: '#334155',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  button: { paddingVertical: 12, paddingHorizontal: 14, borderRadius: 8, alignItems: 'center' },
  primaryBtn: { backgroundColor: '#2563eb' },
  dangerBtn: { backgroundColor: '#dc2626' },
  neutralBtn: { backgroundColor: '#334155' },
  disabledBtn: { backgroundColor: '#475569' },
  buttonText: { color: '#ffffff', fontWeight: '600' },
});
