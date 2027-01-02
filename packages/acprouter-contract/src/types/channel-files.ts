import { z } from "zod";

export const CHANNEL_FILE_LIMITS = {
  version: 1,
  maxFiles: 10,
  maxFileBytes: 20 * 1024 * 1024,
  maxTotalBytes: 50 * 1024 * 1024,
  chunkBytes: 256 * 1024,
} as const;

export const CHANNEL_FILE_METHODS = {
  begin: "_buda/channel_files/begin",
  write: "_buda/channel_files/write",
  commit: "_buda/channel_files/commit",
  read: "_buda/channel_files/read",
  release: "_buda/channel_files/release",
} as const;

export const ChannelFilesCapabilitySchema = z.object({
  version: z.literal(1),
  maxFiles: z.number().int().min(1).max(CHANNEL_FILE_LIMITS.maxFiles),
  maxFileBytes: z.number().int().min(1).max(CHANNEL_FILE_LIMITS.maxFileBytes),
  maxTotalBytes: z.number().int().min(1).max(CHANNEL_FILE_LIMITS.maxTotalBytes),
  chunkBytes: z.number().int().min(1).max(CHANNEL_FILE_LIMITS.chunkBytes),
});
export type ChannelFilesCapability = z.infer<typeof ChannelFilesCapabilitySchema>;

const id = z.string().min(1).max(256);
const fileId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const transferId = z.string().uuid();
const scope = { sessionId: id, turnId: id, transferId };

export const ChannelFileManifestItemSchema = z.object({
  fileId,
  name: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(255),
  sizeBytes: z.number().int().min(0).max(CHANNEL_FILE_LIMITS.maxFileBytes),
  sha256: hash,
});
export type ChannelFileManifestItem = z.infer<typeof ChannelFileManifestItemSchema>;

export const BeginChannelFilesInputSchema = z.object({
  sessionId: id,
  turnId: id,
  files: z.array(ChannelFileManifestItemSchema).max(CHANNEL_FILE_LIMITS.maxFiles),
});
export type BeginChannelFilesInput = z.infer<typeof BeginChannelFilesInputSchema>;

const prepared = {
  transferId,
  files: z.array(z.object({ fileId, path: z.string().min(1).max(4096) })),
  outputDirectory: z.string().min(1).max(4096),
  expiresAt: z.string().datetime(),
};
export const BeginChannelFilesOutputSchema = z.object(prepared);
export type BeginChannelFilesOutput = z.infer<typeof BeginChannelFilesOutputSchema>;

export const WriteChannelFileInputSchema = z.object({
  ...scope,
  fileId,
  offset: z.number().int().min(0).max(CHANNEL_FILE_LIMITS.maxFileBytes),
  data: z.string().max(Math.ceil(CHANNEL_FILE_LIMITS.chunkBytes / 3) * 4),
  sha256: hash,
});
export type WriteChannelFileInput = z.infer<typeof WriteChannelFileInputSchema>;
export const WriteChannelFileOutputSchema = z.object({
  nextOffset: z.number().int().min(0).max(CHANNEL_FILE_LIMITS.maxFileBytes),
});

export const ChannelFilesScopeSchema = z.object(scope);
export type ChannelFilesScope = z.infer<typeof ChannelFilesScopeSchema>;
export const CommitChannelFilesOutputSchema = z.object({ ...prepared, ready: z.literal(true) });
export type CommitChannelFilesOutput = z.infer<typeof CommitChannelFilesOutputSchema>;

export const ReadChannelFileInputSchema = z.object({
  ...scope,
  path: z.string().min(1).max(4096),
  offset: z.number().int().min(0).max(CHANNEL_FILE_LIMITS.maxFileBytes),
  length: z.number().int().min(1).max(CHANNEL_FILE_LIMITS.chunkBytes),
});
export type ReadChannelFileInput = z.infer<typeof ReadChannelFileInputSchema>;
export const ReadChannelFileOutputSchema = z.object({
  fileId,
  name: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(255),
  sizeBytes: z.number().int().min(0).max(CHANNEL_FILE_LIMITS.maxFileBytes),
  sha256: hash,
  data: z.string().max(Math.ceil(CHANNEL_FILE_LIMITS.chunkBytes / 3) * 4),
  offset: z.number().int().min(0).max(CHANNEL_FILE_LIMITS.maxFileBytes),
  eof: z.boolean(),
});
export type ReadChannelFileOutput = z.infer<typeof ReadChannelFileOutputSchema>;
export const ReleaseChannelFilesOutputSchema = z.object({ released: z.literal(true) });

/** Native prompt metadata binding, only sent after a successful complete commit. */
export const ChannelFilesPromptBindingSchema = z.object({ turnId: id, transferId });
export type ChannelFilesPromptBinding = z.infer<typeof ChannelFilesPromptBindingSchema>;
