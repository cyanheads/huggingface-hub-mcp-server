/**
 * @fileoverview Asks the Hub about the accounts and repositories a search was given by name. A search matches a name only as it is spelled, so a check tells a wrong name from one that has nothing. It explains or corrects a search and never fails one.
 * @module mcp-server/tools/name-checks
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { getHubService, hasReason } from '@/services/huggingface-hub/hub-service.js';
import { isNamespace } from '@/services/huggingface-hub/identifiers.js';
import type { NameCheck, RepoType, SearchPage } from '@/services/huggingface-hub/types.js';
import { isLastAndEmpty, type NameChecks } from './notices.js';
import { LATE_READ_BUDGET_MS, readOptional } from './optional-read.js';

/** One check. It is `unchecked` when the Hub does not answer it in time. */
async function check(
  sent: string,
  read: (ctx: Context) => Promise<NameCheck>,
  ctx: Context,
  isFatal?: (error: unknown) => boolean,
): Promise<NameCheck> {
  const result = await readOptional((signal) => read({ ...ctx, signal }), ctx.signal, {
    budgetMs: LATE_READ_BUDGET_MS,
    ...(isFatal && { isFatal }),
  });
  return result ?? { status: 'unchecked', sent };
}

/**
 * Checks `base_model` before a search. For a former or re-cased ID the search takes the `current` one, which most models are linked to.
 *
 * @throws {McpError} `rate_limited`, which the search itself would meet next.
 */
export const resolveBaseModel = (id: string, ctx: Context): Promise<NameCheck> =>
  check(
    id,
    (scope) => getHubService().checkRepoId({ type: 'model', id }, scope),
    ctx,
    (error) => hasReason(error, 'rate_limited'),
  );

/**
 * Checks the names of a search that matched nothing, all at once. Any other page needs no explanation, and then nothing is asked.
 *
 * @param names - The values as they were sent. An author that cannot name an account is left out of the result.
 */
export async function checkNames(
  names: Readonly<Partial<Record<Exclude<keyof NameChecks, 'base_model'>, string | undefined>>>,
  { cursor, page }: { cursor: string | undefined; page: SearchPage<unknown> },
  ctx: Context,
): Promise<NameChecks> {
  if (cursor !== undefined || !isLastAndEmpty(page)) return {};
  const service = getHubService();
  const checkRepo = (type: RepoType, id: string | undefined) =>
    id === undefined
      ? undefined
      : check(id, (scope) => service.checkRepoId({ type, id }, scope), ctx);
  const { author } = names;
  const [account, trainedOn, usesDataset, usesModel] = await Promise.all([
    author !== undefined && isNamespace(author)
      ? check(author, (scope) => service.checkAccount(author, scope), ctx)
      : undefined,
    checkRepo('dataset', names.trained_on_dataset),
    checkRepo('dataset', names.uses_dataset),
    checkRepo('model', names.uses_model),
  ]);
  return {
    author: account,
    trained_on_dataset: trainedOn,
    uses_dataset: usesDataset,
    uses_model: usesModel,
  };
}
