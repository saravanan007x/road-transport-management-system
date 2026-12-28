import React, { useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { t } from '../i18n';
import { PickedPhoto } from '../offline/uploads';
import { useDriverStore } from '../store/useDriverStore';
import { COLORS } from '../theme';
import { PrimaryButton } from './Ui';

/** Takes or chooses one photo. The gallery uses Android's photo picker, which needs no permission to see other photos. */
export function PhotoField({ photo, onChange }: { photo: PickedPhoto | null; onChange: (photo: PickedPhoto | null) => void }) {
  const language = useDriverStore(s => s.language);
  const [error, setError] = useState('');

  async function pick(camera: boolean) {
    setError('');
    try {
      if (camera && !(await ImagePicker.requestCameraPermissionsAsync()).granted) return setError(t(language, 'cameraDenied'));
      const options: ImagePicker.ImagePickerOptions = { quality: 0.7, mediaTypes: ['images'] };
      const res = camera ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
      const a = res.canceled ? null : res.assets[0];
      if (!a) return;
      const mimeType = a.mimeType || 'image/jpeg';
      if (!['image/jpeg', 'image/png'].includes(mimeType)) return setError(t(language, 'photoTypeRefused'));
      onChange({ uri: a.uri, fileName: a.fileName || `photo-${Date.now()}.${mimeType === 'image/png' ? 'png' : 'jpg'}`, mimeType });
    } catch {
      setError(t(language, 'cameraFailed'));
    }
  }

  return (
    <View style={{ marginBottom: 14 }}>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {photo ? <Image source={{ uri: photo.uri }} style={styles.preview} resizeMode="contain" accessibilityLabel={t(language, 'photoSelected')} /> : null}
      <PrimaryButton label={t(language, 'podTakePhoto')} variant="secondary" onPress={() => void pick(true)} />
      <PrimaryButton label={t(language, 'podChooseGallery')} variant="secondary" onPress={() => void pick(false)} />
      {photo ? <PrimaryButton label={t(language, 'photoRemove')} variant="secondary" onPress={() => onChange(null)} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  preview: { height: 200, borderRadius: 8, backgroundColor: COLORS.bg, marginBottom: 6 },
  error: { color: COLORS.danger, fontSize: 13, fontWeight: '600', marginBottom: 6 }
});
