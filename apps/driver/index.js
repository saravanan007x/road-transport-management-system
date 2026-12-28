// App entry. The GPS task must be defined whenever the JS bundle loads: Android can start the app
// headlessly to deliver locations, and Expo Router does not load route modules in that case.
import 'expo-router/entry';
import './src/services/locationService';
