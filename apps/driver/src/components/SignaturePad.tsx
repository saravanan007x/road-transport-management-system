import React, { useRef, useState } from 'react';
import { PanResponder, Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { COLORS, RADIUS } from '../theme';

export function SignaturePad({ label, clearLabel, onChange }: { label: string; clearLabel: string; onChange: (svgPathData: string) => void }) {
  const [paths, setPaths] = useState<string[]>([]);
  const currentRef = useRef<string>('');

  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: evt => {
        const { locationX, locationY } = evt.nativeEvent;
        currentRef.current = `M${locationX.toFixed(1)},${locationY.toFixed(1)}`;
        setPaths(prev => [...prev, currentRef.current]);
      },
      onPanResponderMove: evt => {
        const { locationX, locationY } = evt.nativeEvent;
        currentRef.current += ` L${locationX.toFixed(1)},${locationY.toFixed(1)}`;
        setPaths(prev => {
          const next = [...prev.slice(0, -1), currentRef.current];
          onChange(next.join(' '));
          return next;
        });
      }
    })
  ).current;

  function clear() {
    currentRef.current = '';
    setPaths([]);
    onChange('');
  }

  return (
    <View style={styles.wrap}>
      <View style={styles.header}>
        <Text style={styles.label}>{label}</Text>
        <Pressable onPress={clear} accessibilityRole="button"><Text style={styles.clear}>{clearLabel}</Text></Pressable>
      </View>
      <View style={styles.canvas} {...responder.panHandlers}>
        <Svg width="100%" height="100%">
          {paths.map((d, i) => (
            <Path key={i} d={d} stroke={COLORS.navy} strokeWidth={2.5} fill="none" strokeLinecap="round" strokeLinejoin="round" />
          ))}
        </Svg>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginBottom: 14 },
  header: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 },
  label: { fontSize: 13, fontWeight: '600', color: COLORS.text },
  clear: { fontSize: 13, fontWeight: '700', color: COLORS.danger },
  canvas: {
    height: 140,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.sm,
    overflow: 'hidden'
  }
});
