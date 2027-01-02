/**
 * @fileoverview Zod schemas for Hugging Face Hub responses. Only the fields that identify a row are required; unknown keys are dropped, and a null reads as absent. `cardData` is author-written YAML of any shape, so it passes through unread for `normalize.ts` to interpret.
 * @module services/huggingface-hub/schemas
 */

import { z } from '@cyanheads/mcp-ts-core';
import { isRecord } from '@cyanheads/mcp-ts-core/utils';

/** An optional field whose null reads as absent. */
export const maybe = <T extends z.ZodType>(schema: T) =>
  schema.nullish().transform((value) => value ?? undefined);

/** `false`, or the approval mode: `auto` or `manual`. */
const GatedSchema = maybe(z.union([z.literal(false), z.string()]));

const NamedRepoSchema = z.object({ id: z.string() });

const BaseModelsSchema = z.object({
  relation: maybe(z.string()),
  models: maybe(z.array(NamedRepoSchema)),
});

const NonEmptyTextSchema = z.string().refine((value) => value.trim() !== '');

/** Ignore unusable pins without losing the record or score. Keep a supplied ref verbatim. */
export const RevisionSchema = maybe(NonEmptyTextSchema).catch(undefined);

/** One mounted volume of a Space. Drops unknown keys such as `configuredByUserId`. */
const SpaceVolumeSchema = z.object({
  type: NonEmptyTextSchema,
  source: NonEmptyTextSchema,
  mountPath: NonEmptyTextSchema,
  readOnly: maybe(z.boolean()).catch(undefined),
  revision: RevisionSchema,
});
export type HubSpaceVolume = z.infer<typeof SpaceVolumeSchema>;

const RuntimeSchema = z.object({
  stage: maybe(z.string()),
  sha: RevisionSchema,
  errorMessage: maybe(z.string()).catch(undefined),
  volumes: maybe(
    z
      .array(SpaceVolumeSchema.optional().catch(undefined))
      .transform((entries) => entries.filter((entry) => entry !== undefined)),
  ).catch(undefined),
  hardware: maybe(z.object({ requested: maybe(z.string()) })),
  domains: maybe(z.array(z.object({ domain: maybe(z.string()) }))),
  // Null says that the Space never sleeps, which is not the same as nothing said. A value of another kind says nothing, and must not cost the record.
  gcTimeout: z.number().nullish().catch(undefined),
  replicas: maybe(
    z.object({ requested: maybe(z.union([z.number(), z.literal('auto')])).catch(undefined) }),
  ).catch(undefined),
});

/** A detail of an entry, absent when it is not text. */
const ProviderDetailSchema = maybe(z.string()).catch(undefined);

/**
 * The hosted APIs that serve a model: an object keyed by provider on a record, an array whose entries hold `provider` on a search row. Both read as the array. A list with an entry that names no provider is undefined as a whole, since it would otherwise look complete. Nothing in it fails the model.
 */
const InferenceProvidersSchema = z
  .preprocess(
    (mapping) =>
      isRecord(mapping)
        ? Object.entries(mapping).map(
            ([provider, entry]) => isRecord(entry) && { ...entry, provider },
          )
        : mapping,
    maybe(
      z.array(
        z.object({
          provider: z.string(),
          providerId: ProviderDetailSchema,
          status: ProviderDetailSchema,
          task: ProviderDetailSchema,
          adapter: ProviderDetailSchema,
        }),
      ),
    ),
  )
  .catch(undefined);
export type HubInferenceProviders = z.infer<typeof InferenceProvidersSchema>;

/** Fields a search row and a record share, whatever the repository type. */
const RepoBaseSchema = z.object({
  id: z.string(),
  private: maybe(z.boolean()),
  likes: maybe(z.number()),
  trendingScore: maybe(z.number()),
  createdAt: maybe(z.string()),
  lastModified: maybe(z.string()),
  tags: maybe(z.array(z.string())),
});

const DownloadsShape = {
  gated: GatedSchema,
  downloads: maybe(z.number()),
  downloadsAllTime: maybe(z.number()),
};

/** `.optional()` matters: a bare `z.unknown()` rejects a missing key, and a repository without a README has no `cardData`. */
const CardDataSchema = z.unknown().optional();

const RecordShape = {
  disabled: maybe(z.boolean()),
  sha: RevisionSchema,
  usedStorage: maybe(z.number()),
  cardData: CardDataSchema,
};

/** A model as a search returns it. */
export const ModelSchema = RepoBaseSchema.extend({
  ...DownloadsShape,
  pipeline_tag: maybe(z.string()),
  library_name: maybe(z.string()),
  safetensors: maybe(
    z.object({
      total: maybe(z.number()),
      totalFileSize: maybe(z.number()),
      parameters: maybe(z.record(z.string(), z.number())),
    }),
  ),
  baseModels: maybe(BaseModelsSchema),
  inferenceProviderMapping: InferenceProvidersSchema,
});
export type HubModel = z.infer<typeof ModelSchema>;

/** A dataset as a search returns it. */
export const DatasetSchema = RepoBaseSchema.extend({
  ...DownloadsShape,
  description: maybe(z.string()),
  mainSize: maybe(z.number()),
});
export type HubDataset = z.infer<typeof DatasetSchema>;

/** A Space as a search returns it. */
export const SpaceSchema = RepoBaseSchema.extend({
  sdk: maybe(z.string()),
  runtime: maybe(RuntimeSchema),
  models: maybe(z.array(z.string())),
  datasets: maybe(z.array(z.string())),
  cardData: CardDataSchema,
});
export type HubSpace = z.infer<typeof SpaceSchema>;

export const ModelRecordSchema = ModelSchema.extend({
  ...RecordShape,
  gguf: maybe(
    z.object({
      total: maybe(z.number()),
      architecture: maybe(z.string()),
      context_length: maybe(z.number()),
    }),
  ),
  childrenModelCount: maybe(z.record(z.string(), z.number())),
});
export type HubModelRecord = z.infer<typeof ModelRecordSchema>;

export const DatasetRecordSchema = DatasetSchema.extend(RecordShape);
export type HubDatasetRecord = z.infer<typeof DatasetRecordSchema>;

export const SpaceRecordSchema = SpaceSchema.extend(RecordShape);
export type HubSpaceRecord = z.infer<typeof SpaceRecordSchema>;

const AccountCountSchema = maybe(z.number().int().min(0)).catch(undefined);

const AccountCountsShape = {
  numModels: AccountCountSchema,
  numDatasets: AccountCountSchema,
  numSpaces: AccountCountSchema,
};

/** The name and optional repository counts in an account's overview, which each kind of account has under a key of its own. */
export const OrganizationNameSchema = z.object({ name: z.string(), ...AccountCountsShape });
export const UserNameSchema = z
  .object({ user: z.string(), ...AccountCountsShape })
  .transform(({ user, ...counts }) => ({ name: user, ...counts }));
export type HubAccountOverview = z.infer<typeof OrganizationNameSchema>;

/** Both fields are required, so a changed response fails as unreadable rather than reading as a clean scan. */
export const SecurityScanSchema = z.object({
  scansDone: z.boolean(),
  filesWithIssues: z.array(z.object({ path: z.string(), level: z.string() })),
});
export type HubSecurityScan = z.infer<typeof SecurityScanSchema>;

export const TreeSchema = z.array(
  z.object({
    type: z.string(),
    path: z.string(),
    oid: maybe(z.string()),
    size: maybe(z.number()),
    lfs: maybe(z.object({ oid: maybe(z.string()) })),
    lastCommit: maybe(z.object({ id: z.string(), title: z.string(), date: z.string() })),
  }),
);
export type HubTreeEntry = z.infer<typeof TreeSchema>[number];

export const FolderSizeSchema = z.object({ size: z.number() });

const RefsOfKindSchema = maybe(
  z.array(z.object({ name: z.string(), ref: z.string(), targetCommit: z.string() })),
);

export const RefsSchema = z.object({
  branches: RefsOfKindSchema,
  tags: RefsOfKindSchema,
  converts: RefsOfKindSchema,
});
export type HubRefs = z.infer<typeof RefsSchema>;

/** One published tag value. */
export const TagSchema = z.object({
  id: z.string(),
  label: z.string(),
  subType: maybe(z.string()),
});
export type HubTag = z.infer<typeof TagSchema>;

/** The one `whoami-v2` answer that admits a token: fine-grained, with no repository or account in its scope and neither of the permissions the Hub reports apart from it. */
export const UnprivilegedTokenSchema = z.object({
  auth: z.object({
    accessToken: z.object({
      role: z.literal('fineGrained'),
      fineGrained: z.object({
        scoped: z.array(z.unknown()).max(0),
        canReadGatedRepos: z.literal(false).optional(),
        global: z.array(z.unknown()).max(0).optional(),
      }),
    }),
  }),
});
