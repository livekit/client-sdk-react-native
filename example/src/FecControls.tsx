import { useState } from 'react';
import { Button, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '@react-navigation/native';
import {
  getPublishFecProtection,
  setPublishFecProtection,
  useConnectionState,
  useLocalParticipant,
  type FecProtection,
} from '@livekit/react-native';
import type { LocalVideoTrack } from 'livekit-client';

const describeProtection = (protection: FecProtection) =>
  'level' in protection
    ? `${protection.mode}/${protection.level}`
    : protection.mode;

/**
 * Shows the connection state and the FlexFEC protection of the camera track,
 * and sets the protection. Used by the end-to-end tests in `e2e/`.
 */
export const FecControls = () => {
  const { colors } = useTheme();
  const connectionState = useConnectionState();
  const { cameraTrack } = useLocalParticipant();
  const [applied, setApplied] = useState('none');

  const track = cameraTrack?.videoTrack as LocalVideoTrack | undefined;

  const apply = async (protection: FecProtection) => {
    if (!track) {
      setApplied('no-track');
      return;
    }
    setApplied('pending');
    try {
      await setPublishFecProtection(track, protection);
      setApplied(describeProtection(getPublishFecProtection(track)));
    } catch (error) {
      setApplied(`error: ${String(error)}`);
    }
  };

  return (
    <View style={styles.container}>
      <Text testID="room-state" style={{ color: colors.text }}>
        {connectionState}
      </Text>
      <Text testID="camera-published" style={{ color: colors.text }}>
        {track ? 'camera-published' : 'camera-unpublished'}
      </Text>
      <Text testID="fec-applied" style={{ color: colors.text }}>
        {applied}
      </Text>
      <Button
        testID="fec-set-minimum-medium"
        title="FEC minimum/medium"
        onPress={() => apply({ mode: 'minimum', level: 'medium' })}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    width: '100%',
    alignItems: 'center',
  },
});
