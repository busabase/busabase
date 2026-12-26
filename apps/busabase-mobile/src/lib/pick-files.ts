import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import { Platform } from "react-native";
import type { PickedFile } from "./attachment-upload";

/**
 * The size of the file that will really be sent. The photo picker reports the
 * original's size but hands over a re-compressed copy, and the server refuses
 * an upload whose size is not the one announced.
 */
const sizeOf = (uri: string, reported: number | null | undefined): number =>
  (Platform.OS === "web" ? null : new File(uri).size) || (reported ?? 0);

/** Pick one photo from the library; `null` when the reader backs out. */
export const pickPhoto = async (quality: number): Promise<PickedFile | null> => {
  const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality });
  const asset = result.canceled ? null : result.assets[0];
  if (!asset) return null;
  return {
    uri: asset.uri,
    name: asset.fileName ?? `image-${asset.assetId ?? "upload"}.jpg`,
    mimeType: asset.mimeType ?? "image/jpeg",
    size: sizeOf(asset.uri, asset.fileSize),
  };
};

/** Pick one file from the device; `null` when the reader backs out. */
export const pickDocument = async (type?: string | string[]): Promise<PickedFile | null> => {
  const result = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, type });
  const asset = result.canceled ? null : result.assets[0];
  if (!asset) return null;
  return {
    uri: asset.uri,
    name: asset.name,
    mimeType: asset.mimeType ?? "application/octet-stream",
    size: sizeOf(asset.uri, asset.size),
  };
};
