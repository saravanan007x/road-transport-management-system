import React from 'react';
import { Tabs } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useDriverStore } from '../../src/store/useDriverStore';
import { t } from '../../src/i18n';
import { COLORS } from '../../src/theme';

export default function TabsLayout() {
  const language = useDriverStore(s => s.language);
  // Recent Android versions draw the app behind the gesture bar, which would cover the labels
  const { bottom } = useSafeAreaInsets();
  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: COLORS.navy },
        headerTintColor: '#FFFFFF',
        headerTitleStyle: { fontWeight: '700' },
        tabBarActiveTintColor: COLORS.navy,
        tabBarInactiveTintColor: COLORS.textLight,
        tabBarLabelStyle: { fontSize: 10 },
        tabBarStyle: { height: 62 + bottom, paddingBottom: 8 + bottom, paddingTop: 6 }
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: t(language, 'tabHome'),
          tabBarIcon: ({ color, size }) => <Ionicons name="home-outline" color={color} size={size} />
        }}
      />
      <Tabs.Screen
        name="trips"
        options={{
          title: t(language, 'tabTrips'),
          tabBarIcon: ({ color, size }) => <Ionicons name="navigate-outline" color={color} size={size} />
        }}
      />
      <Tabs.Screen
        name="expenses"
        options={{
          title: t(language, 'tabExpenses'),
          tabBarIcon: ({ color, size }) => <Ionicons name="receipt-outline" color={color} size={size} />
        }}
      />
      <Tabs.Screen
        name="notifications"
        options={{
          title: t(language, 'tabNotifications'),
          tabBarIcon: ({ color, size }) => <Ionicons name="notifications-outline" color={color} size={size} />
        }}
      />
      <Tabs.Screen
        name="profile"
        options={{
          title: t(language, 'tabProfile'),
          tabBarIcon: ({ color, size }) => <Ionicons name="person-outline" color={color} size={size} />
        }}
      />
    </Tabs>
  );
}
