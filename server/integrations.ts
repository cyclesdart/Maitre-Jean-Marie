import crypto from 'node:crypto';
import { isGeminiConfigured } from './gemini';

/**
 * LOT 8 — minimal connector architecture.
 *
 * As established by `docs/LOT8_INTEGRATIONS_SPECIFICATIONS.md` (§2-3) and confirmed again
 * during this mission, NO external integration (administration, organisme foncier, partenaire
 * institutionnel, cartographie, notification externe, service documentaire) is currently
 * confirmed with a real provider, contract or credentials. This module therefore does NOT
 * implement any real external connector. It provides:
 *   1. a provider-agnostic connector contract and in-memory registry, so the FIRST confirmed
 *      integration (e.g. an email provider once D4 is resolved) can be plugged in without
 *      inventing a parallel mechanism;
 *   2. the one connector that genuinely already exists end-to-end in this codebase (Gemini AI,
 *      LOT 4) wrapped behind that contract, purely for observability — it is not a new
 *      integration, only a status view of an existing one;
 *   3. generic, provider-agnostic primitives (webhook signature verification, replay/idempotency
 *      guard, retry backoff) that are safe to build now because they depend on no specific
 *      provider, and are ready to use the day a real webhook-emitting provider is confirmed.
 *
 * No new database table was introduced: connector status is computed on demand from
 * configuration (environment variables), exactly like the existing Gemini fallback (LOT 4) and
 * the notification/media provider gaps already documented (D4/D5/D7) — never persisted as if an
 * integration were "running" when none is.
 */

export type IntegrationCategory =
  | 'ADMINISTRATION'
  | 'LAND_REGISTRY'
  | 'INSTITUTIONAL_PARTNER'
  | 'MAPPING'
  | 'AI'
  | 'NOTIFICATION'
  | 'MEDIA_STORAGE'
  | 'DOCUMENT_SERVICE'
  | 'OTHER';

export type IntegrationAuthMethod =
  | 'API_KEY'
  | 'OAUTH2'
  | 'JWT'
  | 'CERTIFICATE'
  | 'SERVICE_ACCOUNT'
  | 'INSTITUTIONAL'
  | 'USER'
  | 'NONE';

export type IntegrationCapability = 'HEALTH_CHECK' | 'AUTHENTICATE' | 'FETCH' | 'PUSH' | 'SYNC' | 'DISCONNECT';

export type IntegrationHealthStatus = 'ACTIVE' | 'DISABLED' | 'MISSING_CONFIG' | 'ERROR';

export interface IntegrationHealth {
  status: IntegrationHealthStatus;
  checkedAt: string;
  detail?: string;
}

/**
 * Common contract every connector implements. Only the capabilities a connector actually
 * declares in `capabilities` need a corresponding method — never implement a method just to
 * satisfy the shape (LOT 8 §5).
 */
export interface IntegrationConnector {
  id: string;
  name: string;
  category: IntegrationCategory;
  authMethod: IntegrationAuthMethod;
  capabilities: IntegrationCapability[];
  /** Pure, synchronous, never touches the network: true only if required config/secrets are present. */
  isConfigured(): boolean;
  healthCheck(): Promise<IntegrationHealth>;
  authenticate?(): Promise<{ ok: boolean; error?: string }>;
  fetch?(params: Record<string, unknown>): Promise<unknown>;
  push?(params: Record<string, unknown>): Promise<unknown>;
  sync?(cursor: string | null): Promise<{ cursor: string | null; itemsProcessed: number; hasMore: boolean }>;
  disconnect?(): Promise<void>;
}

export interface IntegrationStatusSnapshot {
  id: string;
  name: string;
  category: IntegrationCategory;
  authMethod: IntegrationAuthMethod;
  capabilities: IntegrationCapability[];
  configured: boolean;
  health: IntegrationHealth;
}

class IntegrationRegistry {
  private connectors = new Map<string, IntegrationConnector>();

  register(connector: IntegrationConnector): void {
    if (this.connectors.has(connector.id)) {
      throw new Error(`Connecteur d'intégration déjà enregistré: ${connector.id}`);
    }
    this.connectors.set(connector.id, connector);
  }

  /** Test-only: allows a fresh registry state between test files without a process restart. */
  clearForTesting(): void {
    this.connectors.clear();
  }

  list(): IntegrationConnector[] {
    return Array.from(this.connectors.values());
  }

  get(id: string): IntegrationConnector | undefined {
    return this.connectors.get(id);
  }

  async statusSnapshot(): Promise<IntegrationStatusSnapshot[]> {
    const snapshots: IntegrationStatusSnapshot[] = [];
    for (const connector of this.list()) {
      const health = await connector.healthCheck();
      snapshots.push({
        id: connector.id,
        name: connector.name,
        category: connector.category,
        authMethod: connector.authMethod,
        capabilities: connector.capabilities,
        configured: connector.isConfigured(),
        health,
      });
    }
    return snapshots;
  }
}

export const integrationRegistry = new IntegrationRegistry();

/**
 * The Gemini AI integration (LOT 4) is the only real, already-implemented external integration
 * in this codebase. It is wrapped here purely for status/observability — this module never
 * calls Gemini itself, and this registration changes nothing about how `server/gemini.ts` behaves.
 */
const geminiConnector: IntegrationConnector = {
  id: 'gemini-ai',
  name: 'Google Gemini (analyse documentaire, RAG)',
  category: 'AI',
  authMethod: 'API_KEY',
  capabilities: ['HEALTH_CHECK'],
  isConfigured: () => isGeminiConfigured(),
  healthCheck: async () => ({
    status: isGeminiConfigured() ? 'ACTIVE' : 'MISSING_CONFIG',
    checkedAt: new Date().toISOString(),
    detail: isGeminiConfigured()
      ? undefined
      : 'GEMINI_API_KEY absente — fonctionnement en mode de repli local (LOT 4), aucune dégradation du produit.',
  }),
};
integrationRegistry.register(geminiConnector);

// ---------------------------------------------------------------------------
// Secrets handling — never log or return a raw secret value (LOT 8 §6).
// ---------------------------------------------------------------------------

export function readIntegrationSecret(envVarName: string): string | null {
  const raw = process.env[envVarName];
  if (!raw || !raw.trim()) return null;
  return raw.trim();
}

/** Safe-to-log/display representation: never reveals enough of the secret to reconstruct it. */
export function redactIntegrationSecret(secret: string | null): string {
  if (!secret) return '(absent)';
  if (secret.length <= 4) return '****';
  return `${secret.slice(0, 2)}***${secret.slice(-2)}`;
}

// ---------------------------------------------------------------------------
// Webhook security primitives — generic, provider-agnostic. Not wired to any route: no
// webhook-emitting provider is confirmed yet (LOT 8 §15). Ready to use for the first one.
// ---------------------------------------------------------------------------

/**
 * Verifies an HMAC-SHA256 webhook signature using a timing-safe comparison. Returns false
 * (never throws) on any malformed input — a malicious or malformed payload must fail safely,
 * not crash the receiving route.
 */
export function verifyWebhookSignatureHmacSha256(
  rawBody: string,
  signatureHeader: string | null | undefined,
  secret: string
): boolean {
  if (!signatureHeader || !secret) return false;
  try {
    const expected = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
    const expectedBuf = Buffer.from(expected, 'hex');
    const receivedBuf = Buffer.from(signatureHeader.trim(), 'hex');
    if (expectedBuf.length !== receivedBuf.length) return false;
    return crypto.timingSafeEqual(expectedBuf, receivedBuf);
  } catch {
    return false;
  }
}

/** Rejects webhook payloads whose claimed timestamp is outside the freshness window (replay defense). */
export function isWebhookTimestampFresh(
  timestampSeconds: number,
  toleranceSeconds = 300,
  nowSeconds = Math.floor(Date.now() / 1000)
): boolean {
  if (!Number.isFinite(timestampSeconds)) return false;
  return Math.abs(nowSeconds - timestampSeconds) <= toleranceSeconds;
}

/**
 * Idempotency/replay guard for externally-triggered operations. A real connector backs this
 * with durable storage (e.g. a dedicated column, following the `notifications.dedup_key`
 * pattern already in place — LOT 5); `InMemoryIdempotencyStore` below is a reference
 * implementation for tests and for connectors that do not yet persist state.
 */
export interface IdempotencyStore {
  hasSeen(key: string): Promise<boolean>;
  markSeen(key: string): Promise<void>;
}

export class InMemoryIdempotencyStore implements IdempotencyStore {
  private seen = new Set<string>();
  async hasSeen(key: string): Promise<boolean> {
    return this.seen.has(key);
  }
  async markSeen(key: string): Promise<void> {
    this.seen.add(key);
  }
}

/** Returns true (and records the key) only the first time a given key is observed. */
export async function claimIdempotencyKey(store: IdempotencyStore, key: string): Promise<boolean> {
  if (await store.hasSeen(key)) return false;
  await store.markSeen(key);
  return true;
}

// ---------------------------------------------------------------------------
// Resilience — retry backoff math only (LOT 8 §16). Durable retry queues already exist
// (`server/storageOutbox.ts`); this is the reusable formula, not a second outbox system.
// ---------------------------------------------------------------------------

export function computeIntegrationBackoffMs(attempt: number, baseMs = 1000, maxMs = 60_000): number {
  const safeAttempt = Math.max(1, Math.trunc(attempt));
  const exponential = baseMs * Math.pow(2, safeAttempt - 1);
  const capped = Math.min(maxMs, exponential);
  const jitter = Math.floor(Math.random() * 0.2 * capped);
  return Math.round(capped + jitter);
}

// ---------------------------------------------------------------------------
// Prepared abstractions (types only — LOT 8 §10, §13, §14). No implementation, no provider
// chosen, nothing registered: these exist only so a confirmed decision (D4/D5/D7/D10) can be
// implemented against a stable shape instead of being designed from scratch under pressure.
// ---------------------------------------------------------------------------

/** Prepared for D4/D5 (email/SMS provider) — the internal notification socle (LOT 5) is unaffected either way. */
export interface NotificationChannelProvider {
  channel: 'EMAIL' | 'SMS' | 'PUSH';
  send(params: { to: string; subject?: string; body: string; dedupKey?: string }): Promise<{ ok: boolean; error?: string }>;
  healthCheck(): Promise<IntegrationHealth>;
}

/** Prepared for D7 (video storage provider) — `media_videos.storage_backend`/`storage_key` already exist unused. */
export interface MediaStorageProvider {
  upload(params: { buffer: Buffer; contentType: string; key: string }): Promise<{ storageKey: string }>;
  delete(storageKey: string): Promise<void>;
  getPlaybackUrl(storageKey: string): Promise<string>;
  healthCheck(): Promise<IntegrationHealth>;
}

/** Prepared for D10 (visual mapping provider) — `byCommune` tabular data (LOT 7) already exists to feed it. */
export interface MappingProvider {
  geocodeCommune(communeName: string): Promise<{ lat: number; lng: number } | null>;
  healthCheck(): Promise<IntegrationHealth>;
}
