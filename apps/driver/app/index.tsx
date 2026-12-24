import React from 'react';
import { Redirect } from 'expo-router';
import { useDriverStore } from '../src/store/useDriverStore';

export default function IndexRedirect() {
  const authenticated = useDriverStore(s => s.authenticated);
  return <Redirect href={authenticated ? '/(tabs)' : '/(auth)/login'} />;
}
