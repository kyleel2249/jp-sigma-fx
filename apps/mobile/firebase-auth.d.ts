// Firebase JS SDK 12.5.x omits this React Native runtime export from its declarations.
// The function is present in the React Native bundle and documented by Firebase.
import 'firebase/auth';

declare module 'firebase/auth' {
  export function getReactNativePersistence(storage: typeof import('@react-native-async-storage/async-storage').default): any;
}
