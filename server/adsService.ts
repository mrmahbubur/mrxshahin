import {
  addLog,
  getAdById,
  listActiveAds,
  listAllAds,
  updateAdHealth,
} from './db.ts';
import { emitPublicAdsUpdated } from './events.ts';
import { validateExternalUrl } from './security.ts';
import type { AdHealthStatus, AdRecord } from './types.ts';

export async function verifySingleAdRecord(ad: AdRecord): Promise<{
  id: number;
  advertiserName: string;
  status: AdHealthStatus;
  finalStatusCode: number | null;
}> {
  try {
    validateExternalUrl(ad.targetUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const res = await fetch(ad.targetUrl, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; MRSAutoBlogBot/1.0; +https://mrxshahin.ai.studio)',
          Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
        },
      });
      if (res.url) {
        validateExternalUrl(res.url);
      }
      const nextStatus: AdHealthStatus = res.status < 500 ? 'ok' : 'error';
      await updateAdHealth(ad.id, nextStatus);
      return {
        id: ad.id,
        advertiserName: ad.advertiserName,
        status: nextStatus,
        finalStatusCode: res.status,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    await updateAdHealth(ad.id, 'error');
    console.warn(`Ad link check failed for #${ad.id} (${ad.advertiserName}):`, err);
    return {
      id: ad.id,
      advertiserName: ad.advertiserName,
      status: 'error',
      finalStatusCode: null,
    };
  }
}

export async function verifyAdById(id: number): Promise<{
  ad: AdRecord | null;
  status: AdHealthStatus;
}> {
  const existing = await getAdById(id);
  if (!existing) {
    return { ad: null, status: 'error' };
  }
  const outcome = await verifySingleAdRecord(existing);
  const updated = await getAdById(id);
  const activeAds = await listActiveAds();
  emitPublicAdsUpdated(activeAds);
  return { ad: updated, status: outcome.status };
}

export async function verifyAllActiveAds(force = false): Promise<{
  checked: number;
  verifiedOk: number;
  errors: number;
  ads: AdRecord[];
}> {
  const allAds = await listAllAds();
  const sixHoursAgo = Date.now() - 6 * 60 * 60 * 1000;
  const targets = allAds.filter((ad) => {
    if (!ad.active) return false;
    if (force) return true;
    return (
      ad.lastStatus !== 'ok' ||
      !ad.lastCheckedAt ||
      new Date(ad.lastCheckedAt).getTime() < sixHoursAgo
    );
  });

  if (targets.length === 0) {
    return { checked: 0, verifiedOk: 0, errors: 0, ads: allAds };
  }

  const results = await Promise.all(targets.map((ad) => verifySingleAdRecord(ad)));
  const verifiedOk = results.filter((r) => r.status === 'ok').length;
  const errors = results.length - verifiedOk;

  const refreshedAll = await listAllAds();
  const activeAds = refreshedAll.filter((ad) => ad.active);
  emitPublicAdsUpdated(activeAds);

  await addLog({
    level: errors > 0 ? 'warn' : 'success',
    action: 'ads_verified',
    message: `Verified ${verifiedOk}/${results.length} active affiliate ad placement(s)`,
  });

  return {
    checked: results.length,
    verifiedOk,
    errors,
    ads: refreshedAll,
  };
}

export async function broadcastActiveAds(): Promise<void> {
  try {
    const activeAds = await listActiveAds();
    emitPublicAdsUpdated(activeAds);
  } catch (err) {
    console.warn('Failed to broadcast active ads:', err);
  }
}
