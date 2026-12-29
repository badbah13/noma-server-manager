import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  DATA_DELETE_PROTECTED_MESSAGE,
  isSafeDataDeleteTarget,
  type AppDataDeleteFailure,
  type AppDataDeletePlan,
  type AppDataDeleteResult,
} from '@noma/shared';

/**
 * Deletes only the exact folders in a safe data delete plan. Subfolders are removed before the
 * data folder itself so one locked world file cannot hide a clear failure path. Any path that is
 * not in the plan is refused and reported; nothing outside Noma's own folders is deleted.
 */
export async function deleteNomaDataFolders(
  plan: AppDataDeletePlan,
  rmImpl: typeof fsp.rm = fsp.rm,
): Promise<AppDataDeleteResult> {
  const failed: AppDataDeleteFailure[] = [];
  const seen = new Set<string>();
  const targets = plan.targets
    .map((target) => path.resolve(target.path))
    .sort((a, b) => b.length - a.length);

  for (const target of targets) {
    const key = process.platform === 'win32' ? target.toLowerCase() : target;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!isSafeDataDeleteTarget(plan, target)) {
      failed.push({ path: target, reason: DATA_DELETE_PROTECTED_MESSAGE });
      continue;
    }
    try {
      await rmImpl(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    } catch (e) {
      failed.push({ path: target, reason: e instanceof Error ? e.message : String(e) });
    }
  }

  const ok = failed.length === 0;
  return {
    ok,
    scope: plan.scope,
    message: ok
      ? (plan.scope === 'reset' ? 'Noma app data was reset.' : 'All Noma data was deleted.')
      : 'Some Noma files could not be removed. Stop running servers or other programs that use them, then try again.',
    failed,
    restarting: false,
  };
}
