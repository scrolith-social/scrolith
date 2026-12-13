import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { getGcoinSettingsSafe } from '../utils/gcoinSettings';
import prisma from '../utils/prismaClient';
import { recordDbDuplicateMetric } from '../utils/observability/metricsRegistry';
import { resolveAuthSessionToken } from '../services/authSession.service';
import { getTrustedClientIp } from '../utils/security/clientIdentity';
import { setSafeObjectValue } from '../utils/security/safeObjectKey';
import { isMoneyMovementEnabled } from '../config/moneyMovement';

import realtime from '../utils/realtime';
import { syncFileUsages, removeUsage } from '../utils/fileUsage';
import {
  buildSnippet,
  canUserViewPostForNotification,
  createEngagementNotification,
  extractMentionUsernames,
  filterRecipientsForNotification,
  resolveMentionedUserIds
} from '../services/engagementNotifications.service';
import {
  resolveMentionFanout,
  persistMentionRecords,
  notifyMentionRecipients,
  searchMentionUsers
} from '../services/mentions/mentions.enterprise.service';
import {
  decidePostInsightEnabled,
  queuePostInsightGeneration,
  resolvePostAiSettings
} from '../services/postAi.service';
import {
  maybeQueueScrolithaMentionReply,
  resolveMentionedUsersIncludingScrolitha
} from '../services/scrolitha/scrolitha.contextualPost';
import {
  getScrolithaPlatformUserId,
  isScrolithaUsername
} from '../services/scrolitha/scrolitha.platformIdentity';
import { emitPlatformIntelligenceEvent } from '../services/scrolitha/scrolitha.eventIntelligence';
import { processContractedEvent } from '../services/scrolitha/scrolitha.eventContracts';
import {
  assessVideoIntegrityByAttachments,
  buildVideoIntegrityUpdate,
  isVideoMonetizationBlocked
} from '../services/videoIntegrity.service';
import { checkAccountActionAllowed } from '../services/accountModeration.service';
import { getPostDashTotal, getPostDashTotals } from '../services/gcoinDonationTotals.service';
import {
  ensureTopics,
  getViewerFeedContext,
  normalizeFeedSurfaceMode,
  recordFeedIntentSignal,
  resolveTopicByParam,
  scoreCommunityPostForMode
} from '../services/opportunityGraph.service';
import { getActiveFeedRecipe } from '../services/discovery.service';
import { ENGAGEMENT_EVENT_TYPES, recordContentReach, recordEngagementSignal } from '../services/engagementMilestones';
import {
  normalizeStoredContentOfferTags,
  resolveSubmittedContentOfferTags
} from '../services/contentOfferTagging.service';
import {
  translateCommunityPostForLocale,
  upsertCommunityPostLanguageMetadata
} from '../services/contentTranslation.service';
import {
  normalizePostPresentationInput,
  serializePostPresentation
} from '../utils/postPresentation';
import {
  absolutizePublicMediaUrl,
  buildPublicFileContentUrl,
  isVideoFileStorageAvailable,
  resolvePublicApiOrigin
} from '../services/storage/videoStorageAvailability';
import { serializeProfessionalAvailability } from '../services/professionalAvailability.service';
import { serializeClientHiringStatus } from '../services/clientHiringStatus.service';

// Safe helper to retrieve the `io` instance from `req.app` without broad `as any` casts
const getAppIo = (req: Request) => {
  const app = req.app as unknown as {
    get?: (k: string) => unknown;
    locals?: Record<string, unknown>;
  } | undefined;
  if (app && typeof app.get === 'function') {
    try {
      // Prefer community namespace when available
      const community = app.get('communityIo') as { emit?: (...args: unknown[]) => void } | undefined;
      if (community) return community;
      const io = app.get('io') as { emit?: (...args: unknown[]) => void } | undefined;
      if (io) return io;
      if (app.locals?.communityIo) return app.locals.communityIo as { emit?: (...args: unknown[]) => void };
      if (app.locals?.io) return app.locals.io as { emit?: (...args: unknown[]) => void };
    } catch (e) {
      console.error('Failed to read io from app context:', e);
    }
  }
  // Fallback to global namespace if set
  if ((global as any).appCommunityIo) return (global as any).appCommunityIo;
  if ((global as any).appIo) return (global as any).appIo;
  return undefined;
};

const NOTIFICATION_BATCH_SIZE = 250;

const stripUploadsPrefix = (value?: string | null) => {
  const raw = String(value || '').trim().replace(/\\/g, '/');
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    return stripUploadsPrefix(parsed.pathname);
  } catch {}
  const normalized = raw.replace(/^\/+/, '');
  const marker = 'uploads/';
  const index = normalized.toLowerCase().indexOf(marker);
  return (index >= 0 ? normalized.slice(index + marker.length) : normalized).replace(/^\/+/, '');
};

const buildAttachmentLookup = async (fileIds: string[]) => {
  const ids = Array.from(
    new Set(
      (fileIds || [])
        .map((entry: any) => String(entry?.fileId || entry?.id || entry || '').trim())
        .filter(Boolean)
    )
  );
  if (!ids.length) return new Map<string, any>();
  const files = (await prisma.file.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      url: true,
      originalName: true,
      mimeType: true,
      thumbnailUrl: true,
      storageKey: true,
      storageProvider: true,
      width: true,
      height: true,
      duration: true,
      size: true
    }
  })) as Array<{
    id: string;
    url: string;
    originalName: string;
    mimeType: string;
    thumbnailUrl?: string | null;
    storageKey?: string | null;
    storageProvider?: string | null;
    width?: number | null;
    height?: number | null;
    duration?: number | null;
    size: number;
  }>;
  const unavailableVideoIds = new Set<string>();
  await Promise.all(
    files.map(async (file) => {
      const available = await isVideoFileStorageAvailable(file);
      if (!available) unavailableVideoIds.add(file.id);
    })
  );
  return new Map<string, (typeof files)[number] & { unavailable?: boolean; unavailableReason?: string | null }>(
    files.map((f) => [
      f.id,
      {
        ...f,
        unavailable: unavailableVideoIds.has(f.id),
        unavailableReason: unavailableVideoIds.has(f.id) ? 'storage_missing' : null
      }
    ])
  );
};

const mapAttachmentIds = (fileIds: string[], map: Map<string, any>) =>
  Array.from(
    new Set(
      (fileIds || [])
        .map((entry: any) => String(entry?.fileId || entry?.id || entry || '').trim())
        .filter(Boolean)
    )
  )
    .map((id) => {
      const file = map.get(id);
      if (!file) return null;
      const mimeType = String(file.mimeType || '').trim();
      const name = String(file.originalName || '').trim();
      const url = String(file.url || '').trim();
      const hay = `${url} ${name}`.toLowerCase();
      let type: 'image' | 'video' | 'document' = 'document';
      if (mimeType.startsWith('image/') || /\.(png|jpe?g|gif|webp|avif|svg)(?:$|[?#])/.test(hay)) {
        type = 'image';
      } else if (
        mimeType.startsWith('video/') ||
        /\.(mp4|webm|mov|m4v|ogg|avi|mkv)(?:$|[?#])/.test(hay) ||
        (mimeType === 'application/octet-stream' && /video|reel|clip|camera|record|capture|\.webm|\.mp4/i.test(hay))
      ) {
        type = 'video';
      }
      // Always expose durable content URL so Azure clients can stream/replace.
      // Do not blank URL on soft-unavailable — player + replace UX need a target.
      const apiOrigin = resolvePublicApiOrigin();
      const contentUrl = buildPublicFileContentUrl(file.id, apiOrigin);
      const directUrl = absolutizePublicMediaUrl(file.url, apiOrigin);
      const uploadsUrl = file.storageKey
        ? absolutizePublicMediaUrl(`/uploads/${String(file.storageKey).replace(/^\/+/, '')}`, apiOrigin)
        : '';
      const primary = contentUrl || directUrl || uploadsUrl || null;
      const fallback =
        [directUrl, uploadsUrl, contentUrl]
          .filter((value) => value && value !== primary)
          .map(String)[0] || null;
      return {
        id: file.id,
        fileId: file.id,
        url: primary,
        fallbackUrl: fallback,
        unavailable: Boolean(file.unavailable),
        unavailableReason: file.unavailableReason || null,
        name: file.originalName,
        mimeType: file.mimeType,
        thumbnailUrl: absolutizePublicMediaUrl(file.thumbnailUrl, apiOrigin) || undefined,
        width: file.width ?? undefined,
        height: file.height ?? undefined,
        duration: file.duration ?? undefined,
        type,
        kind: type,
        size: Number(file.size || 0)
      };
    })
    .filter(Boolean);

const resolveAttachments = async (fileIds: string[]) => {
  const ids = Array.from(new Set((fileIds || []).filter(Boolean)));
  if (!ids.length) return [];
  return mapAttachmentIds(ids, await buildAttachmentLookup(ids));
};

const normalizeAttachmentCaptions = (rawValue: unknown, attachmentIds: string[]) => {
  if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) return null;
  const allowedIds = new Set((attachmentIds || []).map((id) => String(id || '').trim()).filter(Boolean));
  const entries = Object.entries(rawValue as Record<string, unknown>)
    .map(([fileId, value]) => [String(fileId || '').trim(), String(value || '').trim().slice(0, 220)] as const)
    .filter(([fileId, caption]) => allowedIds.has(fileId) && Boolean(caption));
  if (!entries.length) return null;
  return Object.fromEntries(entries);
};

const serializePostOriginalPreview = (post: any) => {
  if (!post) return null;
  return {
    id: post.id,
    authorName:
      post.businessPage?.name ||
      post.author?.name ||
      post.author?.username ||
      'Unknown',
    authorUsername: post.author?.username || null,
    title: String(post.title || '').trim() || null,
    content: String(post.content || '').trim() || null
  };
};

const serializeContentOfferTags = (value: any) => normalizeStoredContentOfferTags(value);

type HttpError = Error & { statusCode?: number };

const httpError = (statusCode: number, message: string): HttpError => {
  const err = new Error(message) as HttpError;
  err.statusCode = statusCode;
  return err;
};

const extractAttachmentFileIds = (...inputs: unknown[]) => {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const input of inputs) {
    if (!Array.isArray(input)) continue;
    for (const entry of input) {
      const value = String((entry as any)?.id || (entry as any)?.fileId || entry || '').trim();
      if (!value || seen.has(value)) continue;
      seen.add(value);
      ids.push(value);
    }
  }
  return ids;
};

const looksLikeDirectMediaUrl = (value: string) => {
  if (!value) return false;
  const normalized = value.toLowerCase().trim();
  if (!normalized) return false;
  return (
    normalized.startsWith('http://') ||
    normalized.startsWith('https://') ||
    normalized.startsWith('/uploads/') ||
    normalized.startsWith('uploads/') ||
    normalized.includes('.png') ||
    normalized.includes('.jpg') ||
    normalized.includes('.jpeg') ||
    normalized.includes('.webp') ||
    normalized.includes('.gif') ||
    normalized.includes('.mp4') ||
    normalized.includes('.webm') ||
    normalized.includes('.mov') ||
    normalized.includes('.pdf')
  );
};

const resolveValidatedAttachmentIds = async (
  rawInputs: unknown[],
  actor: { userId: string; role?: string | null }
) => {
  const ids = extractAttachmentFileIds(...rawInputs);
  if (!ids.length) return [];

  const directUrl = ids.find((value) => looksLikeDirectMediaUrl(value));
  if (directUrl) {
    throw httpError(400, 'Attachments must reference Uploaded Files by file ID, not raw URL');
  }

  const files = await prisma.file.findMany({
    where: { id: { in: ids } },
    select: { id: true, ownerId: true }
  });
  const byId = new Map<string, { id: string; ownerId: string | null }>(
    files.map((file) => [file.id, file])
  );

  const missingIds = ids.filter((id) => !byId.has(id));
  if (missingIds.length) {
    throw httpError(400, 'One or more attachmentFileIds were not found in Uploaded Files');
  }

  const role = String(actor.role || '').toLowerCase();
  const isPrivileged = role === 'admin' || role === 'moderator';
  if (!isPrivileged) {
    const notOwned = ids.filter((id) => {
      const file = byId.get(id);
      return !file || !file.ownerId || file.ownerId !== actor.userId;
    });
    if (notOwned.length) {
      throw httpError(403, 'You can only attach files from your Uploaded Files library');
    }
  }

  return ids;
};

const buildReactionSummary = (reactions: Array<{ postId: string; type: string; _count: { _all: number } }>) => {
  const map = new Map<string, Record<string, number>>();
  reactions.forEach((r) => {
    const entry = map.get(r.postId) || {};
    setSafeObjectValue(entry, r.type, r._count?._all || 0);
    map.set(r.postId, entry);
  });
  return map;
};

const normalizeReactionCounts = (raw: Record<string, number> | null | undefined) => {
  const normalized: Record<string, number> = {};
  Object.entries(raw || {}).forEach(([key, value]) => {
    const reactionKey = String(key || '').trim().toLowerCase();
    const count = Number(value || 0);
    if (!reactionKey || !Number.isFinite(count) || count <= 0) return;
    setSafeObjectValue(normalized, reactionKey, Math.trunc(count));
  });
  return normalized;
};

const buildPostReactionPayload = (args: {
  postId: string;
  reactions: Record<string, number> | null | undefined;
  actorId?: string | null;
  reactionType?: string | null;
  userReaction?: string | null;
}) => {
  const reactions = normalizeReactionCounts(args.reactions);
  const totals = Object.values(reactions).reduce((sum, count) => sum + Math.max(0, Number(count || 0)), 0);
  const topReactions = Object.entries(reactions)
    .map(([type, count]) => ({ type, count: Number(count || 0) }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 3);

  return {
    postId: args.postId,
    reactions,
    totalReactions: totals,
    topReactions,
    actorId: args.actorId || null,
    reactionType: args.reactionType || null,
    userReaction: args.userReaction || null,
    updatedAt: new Date().toISOString()
  };
};

const buildCommentCounts = (counts: Array<{ postId: string; _count: { _all: number } }>) => {
  const map = new Map<string, number>();
  counts.forEach((c) => map.set(c.postId, c._count?._all || 0));
  return map;
};

const emitPostMetricsUpdated = async (
  io: { emit?: (...args: unknown[]) => void } | undefined,
  postId: string,
  metric: string
) => {
  const payload: any = { postId, metric };
  try {
    const [post, commentsCount] = await Promise.all([
      prisma.communityPost.findUnique({
        where: { id: postId },
        select: {
          likesCount: true,
          sharesCount: true,
          repostsCount: true,
          viewsCount: true
        }
      }),
      prisma.communityPostComment.count({ where: { postId, status: 'active' } })
    ]);
    if (post) {
      payload.interactions = {
        likes: Number(post.likesCount || 0),
        comments: Number(commentsCount || 0),
        shares: Number(post.sharesCount || 0),
        reposts: Number(post.repostsCount || 0),
        views: Number(post.viewsCount || 0)
      };
    }
  } catch (error) {
    console.warn('[community.emitPostMetricsUpdated] failed to resolve counts', error);
  }

  try {
    io?.emit('community:post_metrics_updated', payload);
  } catch (error) {
    console.error('Socket emit error (post_metrics_updated):', error);
  }
  try {
    realtime.emitToPost(postId, 'community:post_metrics_updated', payload);
  } catch (error) {}
};

const normalizeTag = (value: unknown) =>
  String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^[#]+/, '')
    .replace(/[^a-z0-9_]/g, '');

const extractHashtags = (value: unknown) => {
  const content = String(value || '');
  const matches = content.match(/(^|[^#\w])#([a-zA-Z0-9_]{2,40})/g) || [];
  const tags = matches
    .map((entry) => {
      const m = /#([a-zA-Z0-9_]{2,40})/.exec(entry);
      return normalizeTag(m?.[1] || '');
    })
    .filter(Boolean);
  return Array.from(new Set(tags));
};

const collectPostTags = (post: { tags?: string[] | null; content?: string | null }) => {
  const fromArray = Array.isArray(post.tags) ? post.tags.map((tag) => normalizeTag(tag)).filter(Boolean) : [];
  const fromContent = extractHashtags(post.content || '');
  return Array.from(new Set([...fromArray, ...fromContent]));
};

const MAX_PINNED_HIGHLIGHTED_POSTS = 3;

const isPrivilegedUser = (user?: { role?: string }) =>
  user?.role === 'ADMIN' || user?.role === 'MODERATOR';

const normalizeCommentPolicy = (value: unknown) => {
  if (value === undefined || value === null) return undefined;
  const policy = String(value).toLowerCase().trim();
  const allowed = new Set(['everyone', 'followers', 'following', 'mutuals', 'none']);
  if (!allowed.has(policy)) return null;
  return policy;
};

const hasUserBlockRelation = async (a: string | undefined, b: string | undefined) => {
  const first = String(a || '').trim();
  const second = String(b || '').trim();
  if (!first || !second || first === second) return false;
  const row = await prisma.userBlock.findFirst({
    where: {
      OR: [
        { blockerId: first, blockedId: second },
        { blockerId: second, blockedId: first }
      ]
    },
    select: { id: true }
  });
  return Boolean(row);
};

const getBlockedAuthorIdsForViewer = async (viewerId: string | undefined) => {
  const normalizedViewerId = String(viewerId || '').trim();
  if (!normalizedViewerId) return [] as string[];
  const blocks = await prisma.userBlock.findMany({
    where: {
      OR: [{ blockerId: normalizedViewerId }, { blockedId: normalizedViewerId }]
    },
    select: { blockerId: true, blockedId: true }
  });
  const excluded = new Set<string>();
  blocks.forEach((row) => {
    if (row.blockerId === normalizedViewerId && row.blockedId) excluded.add(row.blockedId);
    if (row.blockedId === normalizedViewerId && row.blockerId) excluded.add(row.blockerId);
  });
  return Array.from(excluded);
};

const filterMentionTargetsForActor = async (actorId: string, candidateUserIds: string[]) => {
  const actor = String(actorId || '').trim();
  const uniqueCandidates = Array.from(new Set((candidateUserIds || []).map((id) => String(id || '').trim()).filter(Boolean)));
  if (!actor || !uniqueCandidates.length) return [];
  const blocks = await prisma.userBlock.findMany({
    where: {
      OR: [
        { blockerId: actor, blockedId: { in: uniqueCandidates } },
        { blockedId: actor, blockerId: { in: uniqueCandidates } }
      ]
    },
    select: { blockerId: true, blockedId: true }
  });
  const blockedSet = new Set<string>();
  blocks.forEach((row) => {
    if (row.blockerId === actor && row.blockedId) blockedSet.add(row.blockedId);
    if (row.blockedId === actor && row.blockerId) blockedSet.add(row.blockerId);
  });
  return uniqueCandidates.filter((id) => !blockedSet.has(id));
};

const canUserCommentOnPost = async (
  post: { authorId: string; commentPolicy?: string | null },
  userId: string | undefined,
  userRole?: string
) => {
  if (!userId) return false;
  if (post.authorId === userId) return true;
  if (userRole === 'ADMIN' || userRole === 'MODERATOR') return true;
  if (await hasUserBlockRelation(post.authorId, userId)) return false;

  const policy = (post.commentPolicy || 'everyone').toLowerCase();
  if (policy === 'everyone') return true;
  if (policy === 'none') return false;

  const [isFollower, isFollowing] = await Promise.all([
    prisma.userFollow.findUnique({
      where: {
        followerId_followeeId: { followerId: userId, followeeId: post.authorId }
      }
    }),
    prisma.userFollow.findUnique({
      where: {
        followerId_followeeId: { followerId: post.authorId, followeeId: userId }
      }
    })
  ]);

  if (policy === 'followers') return !!isFollower;
  if (policy === 'following') return !!isFollowing;
  if (policy === 'mutuals') return !!isFollower && !!isFollowing;
  return true;
};

const parseCookieHeader = (cookieHeader?: string) => {
  const jar: Record<string, string> = {};
  if (!cookieHeader) return jar;
  cookieHeader.split(';').forEach((part) => {
    const [rawKey, ...rest] = part.trim().split('=');
    if (!rawKey) return;
    const key = rawKey.trim();
    if (!key) return;
    const value = rest.join('=').trim();
    try {
      setSafeObjectValue(jar, key, decodeURIComponent(value));
    } catch {
      setSafeObjectValue(jar, key, value);
    }
  });
  return jar;
};

const resolveOptionalUserFromRequest = async (req: Request): Promise<{ id: string; role?: string } | null> => {
  if (req.user?.id) {
    return { id: req.user.id, role: req.user.role };
  }

  let authHeader = req.headers.authorization as string | undefined;
  if (!authHeader) {
    const cookies = parseCookieHeader(req.headers.cookie as string | undefined);
    const cookieToken = cookies['Scrolith_token'] || cookies['token'];
    if (cookieToken) authHeader = `Bearer ${cookieToken}`;
  }

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }

  const token = authHeader.split(' ')[1];
  if (!token) return null;

  try {
    const auth = await resolveAuthSessionToken(token);
    if (!auth || auth.user.isActive === false) return null;
    return { id: auth.user.id, role: auth.user.role };
  } catch {
    return null;
  }
};

const resolveBusinessAvatarUrl = (logoFileId?: string | null, displayName?: string | null) => {
  const raw = String(logoFileId || '').trim();
  if (!raw) {
    return `https://ui-avatars.com/api/?name=${encodeURIComponent(displayName || 'Business')}`;
  }
  if (raw.startsWith('http://') || raw.startsWith('https://') || raw.startsWith('/')) {
    return raw;
  }
  if (raw.startsWith('disk:')) {
    return `/uploads/${raw.slice('disk:'.length).replace(/^\/+/, '')}`;
  }
  // Bare File ids must resolve to the public content endpoint (not ui-avatars).
  // ui-avatars is reserved for true missing logos only.
  if (/^[a-z0-9_-]{12,}$/i.test(raw) || /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(raw)) {
    return `/api/files/content/${encodeURIComponent(raw)}`;
  }
  return `https://ui-avatars.com/api/?name=${encodeURIComponent(displayName || 'Business')}`;
};

const isKycVerifiedStatus = (status?: string | null) => {
  const normalized = String(status || '').trim().toLowerCase();
  return normalized === 'verified' || normalized === 'approved';
};

const buildPostAuthorPayload = (author: {
  id: string;
  name: string | null;
  username?: string | null;
  avatar: string | null;
  isVerified?: boolean | null;
  kycStatus?: string | null;
  freelancerPlanActive?: boolean | null;
  employerPlanActive?: boolean | null;
  professionalAvailability?: any;
  clientHiringStatus?: any;
}, businessPage?: {
  id: string;
  name: string;
  handle: string;
  slug: string;
  logoFileId: string | null;
} | null) => {
  if (businessPage) {
    return {
      id: businessPage.id,
      username: businessPage.handle || businessPage.slug || '',
      displayName: businessPage.name || 'Business page',
      avatarUrl: resolveBusinessAvatarUrl(businessPage.logoFileId, businessPage.name),
      type: 'business' as const,
      businessSlug: businessPage.slug || null,
      isVerified: false,
      isPro: false
    };
  }

  const displayName = author.name || 'Community member';
  const availability = serializeProfessionalAvailability(author.professionalAvailability, { publicOnly: true });
  const hiring = serializeClientHiringStatus(author.clientHiringStatus, { publicOnly: true });
  return {
    id: author.id,
    username: author.username || null,
    displayName,
    avatarUrl: author.avatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(displayName)}`,
    type: 'user' as const,
    businessSlug: null,
    isVerified: Boolean(author.isVerified || isKycVerifiedStatus(author.kycStatus)),
    isPro: Boolean(author.freelancerPlanActive || author.employerPlanActive),
    availability,
    hiring,
    availableForHire: Boolean(availability),
    weAreHiring: Boolean(hiring)
  };
};

const publicProfileFlags = (author: any) => ({
  availability: author?.availability ?? null,
  hiring: author?.hiring ?? null,
  availableForHire: Boolean(author?.availableForHire),
  weAreHiring: Boolean(author?.weAreHiring)
});

const resolvePostAuthorIdentity = (
  post: { authorId: string; businessPageId?: string | null },
  author: { id: string; type: 'user' | 'business' }
) => {
  const isBusinessAuthor = author.type === 'business' && Boolean(post.businessPageId);
  return {
    authorId: isBusinessAuthor ? author.id : post.authorId,
    authorUserId: post.authorId
  };
};

const buildPostTranslationMetadata = (post: {
  sourceLanguage?: string | null;
  sourceLanguageConfidence?: number | null;
  languageDetectionStatus?: string | null;
  isMixedLanguage?: boolean | null;
  detectedLanguageCodes?: string[] | null;
  languageManuallySet?: boolean | null;
  contentHash?: string | null;
  translationVersion?: string | null;
}) => ({
  sourceLanguage: String(post?.sourceLanguage || '').trim() || null,
  sourceLanguageConfidence:
    typeof post?.sourceLanguageConfidence === 'number' && Number.isFinite(post.sourceLanguageConfidence)
      ? post.sourceLanguageConfidence
      : null,
  languageDetectionStatus: String(post?.languageDetectionStatus || '').trim() || null,
  isMixedLanguage: Boolean(post?.isMixedLanguage),
  detectedLanguageCodes: Array.isArray(post?.detectedLanguageCodes) ? post.detectedLanguageCodes : [],
  languageManuallySet: Boolean(post?.languageManuallySet),
  contentHash: String(post?.contentHash || '').trim() || null,
  translationVersion: String(post?.translationVersion || '').trim() || null
});

const resolveFollowLookupForPosts = async (
  posts: Array<{ authorId: string; businessPageId?: string | null }>,
  viewerId?: string
) => {
  const followingUserIds = new Set<string>();
  const followingPageIds = new Set<string>();

  if (!viewerId || !posts.length) {
    return { followingUserIds, followingPageIds };
  }

  const userAuthorIds = Array.from(
    new Set(posts.filter((post) => !post.businessPageId).map((post) => post.authorId).filter(Boolean))
  );
  const businessPageIds = Array.from(
    new Set(posts.map((post) => String(post.businessPageId || '').trim()).filter(Boolean))
  );

  const [userFollows, pageFollows] = await Promise.all([
    userAuthorIds.length
      ? prisma.userFollow.findMany({
          where: { followerId: viewerId, followeeId: { in: userAuthorIds } },
          select: { followeeId: true }
        })
      : Promise.resolve([]),
    businessPageIds.length
      ? prisma.communityBusinessPageFollower.findMany({
          where: { userId: viewerId, pageId: { in: businessPageIds } },
          select: { pageId: true }
        })
      : Promise.resolve([])
  ]);

  userFollows.forEach((entry) => followingUserIds.add(entry.followeeId));
  pageFollows.forEach((entry) => followingPageIds.add(entry.pageId));

  return { followingUserIds, followingPageIds };
};

const communityPostAuthorSelect = {
  id: true,
  name: true,
  avatar: true,
  role: true,
  username: true,
  isVerified: true,
  kycStatus: true,
  freelancerPlanActive: true,
  employerPlanActive: true,
  professionalAvailability: true,
  clientHiringStatus: true
};

const communityBusinessPageSelect = {
  id: true,
  ownerId: true,
  name: true,
  handle: true,
  slug: true,
  logoFileId: true
};

const communityClubSelect = {
  id: true,
  name: true,
  slug: true,
  visibility: true,
  ownerId: true
};

const communityPostFeedSelect: any = {
  id: true,
  authorId: true,
  title: true,
  content: true,
  // Facebook-style text backgrounds — must be selected for list/feed serialization.
  presentation: true,
  sourceLanguage: true,
  sourceLanguageConfidence: true,
  languageDetectionStatus: true,
  isMixedLanguage: true,
  detectedLanguageCodes: true,
  languageManuallySet: true,
  contentHash: true,
  translationVersion: true,
  attachments: true,
  attachmentCaptions: true,
  offerTags: true,
  tags: true,
  mentions: true,
  topic: true,
  location: true,
  visibility: true,
  graphicWarning: true,
  commentPolicy: true,
  repostsEnabled: true,
  originalPostId: true,
  businessPageId: true,
  clubId: true,
  viewsCount: true,
  likesCount: true,
  sharesCount: true,
  repostsCount: true,
  status: true,
  isPinned: true,
  isHighlighted: true,
  isAIEnhanced: true,
  aiInsightEnabled: true,
  aiInsightGenerated: true,
  aiInsightText: true,
  aiScore: true,
  videoIntegrityStatus: true,
  videoIntegrityMatchMethod: true,
  videoIntegrityMatchScore: true,
  videoMonetizationBlocked: true,
  createdAt: true,
  updatedAt: true,
  author: {
    select: communityPostAuthorSelect
  },
  businessPage: {
    select: communityBusinessPageSelect
  },
  club: {
    select: communityClubSelect
  },
  originalPost: {
    select: {
      id: true,
      title: true,
      content: true,
      author: {
        select: {
          name: true,
          username: true
        }
      },
      businessPage: {
        select: {
          name: true
        }
      }
    }
  }
};

const normalizeCommunityClubVisibility = (value: unknown) =>
  String(value || '').trim().toLowerCase() === 'private' ? 'private' : 'public';

const normalizeCommunityClubPostPermission = (value: unknown) => {
  const normalized = String(value || '').trim().toLowerCase();
  if (normalized === 'admins') return 'admins';
  if (normalized === 'everyone') return 'everyone';
  return 'members';
};

// Get all threads
export const getThreads = async (req: Request, res: Response) => {
  try {
    const { category, limit = 50, offset = 0 } = req.query;

    const where: any = {
      status: { not: 'LOCKED' } // Don't show locked threads by default unless admin
    };

    if (category) {
      const categoryRecord = await prisma.category.findFirst({
        where: { slug: category as string },
        select: { id: true }
      });
      if (categoryRecord) {
        where.categoryId = categoryRecord.id;
      }
    }

    const threads = await prisma.forumThread.findMany({
      where,
      include: {
        user: {
          select: {
            id: true,
            name: true,
            avatar: true,
            role: true
          }
        },
        category: {
          select: {
            id: true,
            name: true,
            slug: true
          }
        },
        _count: {
          select: {
            comments: true,
            likes: true
          }
        }
      },
      orderBy: [
        { isPinned: 'desc' },
        { createdAt: 'desc' }
      ],
      take: Number(limit),
      skip: Number(offset)
    });

    // Transform to match frontend types
    const transformed = threads.map(thread => ({
      id: thread.id,
      categoryId: thread.categoryId || '',
      categoryName: thread.category?.name || 'General',
      userId: thread.userId,
      userName: thread.user.name || 'Anonymous',
      userAvatar: thread.user.avatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(thread.user.name || 'User')}`,
      title: thread.title,
      content: thread.content,
      status: thread.status.toLowerCase(),
      views: thread.views,
      repliesCount: thread._count.comments,
      upvotes: thread._count.likes,
      isPinned: thread.isPinned,
      isLocked: thread.isLocked,
      createdAt: thread.createdAt.toISOString(),
      tags: thread.tags,
      interactions: {
        likes: thread._count.likes,
        comments: thread._count.comments,
        reposts: 0,
        shares: 0
      },
      userState: {
        liked: false, // Will be set if user is authenticated
        reposted: false
      }
    }));

    return res.json(transformed);
  } catch (error: any) {
    console.error('Get threads error:', error);
    return res.status(500).json({ error: error.message });
  }
};

// Get thread by ID
export const getThreadById = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    const thread = await prisma.forumThread.findUnique({
      where: { id },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            avatar: true,
            role: true
          }
        },
        category: {
          select: {
            id: true,
            name: true,
            slug: true
          }
        },
        _count: {
          select: {
            comments: true,
            likes: true
          }
        }
      }
    });
    if (!thread) {
      return res.status(404).json({ error: 'Thread not found' });
    }

    // Check if user liked this thread
    let isLiked = false;
    if (req.user?.id) {
      const like = await prisma.forumLike.findFirst({
        where: {
          userId: req.user.id,
          threadId: id,
          commentId: null
        },
        select: { id: true }
      });
      isLiked = !!like;
    }

    // Transform to match frontend types
    const transformed = {
      id: thread.id,
      categoryId: thread.categoryId || '',
      categoryName: thread.category?.name || 'General',
      userId: thread.userId,
      userName: thread.user.name || 'Anonymous',
      userAvatar: thread.user.avatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(thread.user.name || 'User')}`,
      title: thread.title,
      content: thread.content,
      status: thread.status.toLowerCase(),
      views: thread.views,
      repliesCount: thread._count.comments,
      upvotes: thread._count.likes,
      isPinned: thread.isPinned,
      isLocked: thread.isLocked,
      createdAt: thread.createdAt.toISOString(),
      tags: thread.tags,
      interactions: {
        likes: thread._count.likes,
        comments: thread._count.comments,
        reposts: 0,
        shares: 0
      },
      userState: {
        liked: isLiked,
        reposted: false
      }
    };

    return res.json(transformed);
  } catch (error: any) {
    console.error('Get thread by ID error:', error);
    return res.status(500).json({ error: error.message });
  }
};

// Create thread
export const createThread = async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const { title, content, categoryId, tags } = req.body;

    if (!title || !content) {
      return res.status(400).json({ error: 'Title and content are required' });
    }

    const thread = await prisma.forumThread.create({
      data: {
        userId,
        title,
        content,
        categoryId: categoryId || null,
        tags: tags || [],
        status: 'OPEN'
      },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            avatar: true
          }
        },
        category: {
          select: {
            id: true,
            name: true
          }
        }
      }
    });

    const io = getAppIo(req);

    const payload = {
      id: thread.id,
      categoryId: thread.categoryId || '',
      categoryName: thread.category?.name || 'General',
      userId: thread.userId,
      userName: thread.user.name || 'Anonymous',
      userAvatar: thread.user.avatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(thread.user.name || 'User')}`,
      title: thread.title,
      content: thread.content,
      status: thread.status.toLowerCase(),
      views: 0,
      repliesCount: 0,
      upvotes: 0,
      isPinned: false,
      isLocked: false,
      createdAt: thread.createdAt.toISOString(),
      tags: thread.tags,
      interactions: {
        likes: 0,
        comments: 0,
        reposts: 0,
        shares: 0
      },
      userState: {
        liked: false,
        reposted: false
      }
    };

    try {
      io?.emit('community:thread_created', { thread: payload });
    } catch (e) {
      console.error('Socket emit error (thread_created):', e);
    }
    try { realtime.emitToUser(payload.userId, 'community:thread_created', { thread: payload }); } catch(e) {}

    return res.json({ success: true, data: payload });
  } catch (error: any) {
    console.error('Create thread error:', error);
    return res.status(500).json({ error: error.message });
  }
};

// Get comments for a thread
export const getComments = async (req: Request, res: Response) => {
  try {
    const { threadId } = req.query;

    if (!threadId) {
      return res.status(400).json({ error: 'threadId is required' });
    }

    const comments = await prisma.forumComment.findMany({
      where: { threadId: threadId as string },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            avatar: true,
            role: true
          }
        },
        _count: {
          select: {
            replies: true,
            commentLikes: true
          }
        }
      },
      orderBy: { createdAt: 'asc' }
    });

    // Check which comments user liked
    const userId = req.user?.id;
    const likedCommentIds = userId ? await prisma.forumLike.findMany({
      where: {
        userId,
        commentId: { in: comments.map(c => c.id) }
      },
      select: { commentId: true }
    }).then(likes => new Set(likes.map(l => l.commentId).filter(Boolean))) : new Set();

    // Transform and build reply tree
    const commentMap = new Map();
    const rootComments: any[] = [];

    comments.forEach(comment => {
      const transformed = {
        id: comment.id,
        thread_id: comment.threadId,
        threadId: comment.threadId,
        parent_id: comment.parentId,
        parentId: comment.parentId,
        user_id: comment.userId,
        userId: comment.userId,
        user_name: comment.user.name || 'Anonymous',
        userName: comment.user.name || 'Anonymous',
        user_avatar: comment.user.avatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(comment.user.name || 'User')}`,
        userAvatar: comment.user.avatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(comment.user.name || 'User')}`,
        user_role: comment.user.role,
        userRole: comment.user.role,
        content: comment.content,
        created_at: comment.createdAt.toISOString(),
        createdAt: comment.createdAt.toISOString(),
        likes: comment._count.commentLikes,
        is_liked: likedCommentIds.has(comment.id),
        isLiked: likedCommentIds.has(comment.id),
        replies: []
      };

      commentMap.set(comment.id, transformed);

      if (!comment.parentId) {
        rootComments.push(transformed);
      } else {
        const parent = commentMap.get(comment.parentId);
        if (parent) {
          parent.replies.push(transformed);
        }
      }
    });

    return res.json(rootComments);
  } catch (error: any) {
    console.error('Get comments error:', error);
    return res.status(500).json({ error: error.message });
  }
};

// Post comment
export const postComment = async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const { threadId, content, parentId } = req.body;

    if (!threadId || !content) {
      return res.status(400).json({ error: 'threadId and content are required' });
    }

    // Verify thread exists
    const thread = await prisma.forumThread.findUnique({
      where: { id: threadId }
    });

    if (!thread) {
      return res.status(404).json({ error: 'Thread not found' });
    }

    if (thread.isLocked) {
      return res.status(403).json({ error: 'Thread is locked' });
    }

    const comment = await prisma.forumComment.create({
      data: {
        threadId,
        userId,
        content,
        parentId: parentId || null
      },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            avatar: true,
            role: true
          }
        }
      }
    });

    const io = getAppIo(req);

    const payload = {
      id: comment.id,
      thread_id: comment.threadId,
      threadId: comment.threadId,
      parent_id: comment.parentId,
      parentId: comment.parentId,
      user_id: comment.userId,
      userId: comment.userId,
      user_name: comment.user.name || 'Anonymous',
      userName: comment.user.name || 'Anonymous',
      user_avatar: comment.user.avatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(comment.user.name || 'User')}`,
      userAvatar: comment.user.avatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(comment.user.name || 'User')}`,
      user_role: comment.user.role,
      userRole: comment.user.role,
      content: comment.content,
      created_at: comment.createdAt.toISOString(),
      createdAt: comment.createdAt.toISOString(),
      likes: 0,
      is_liked: false,
      isLiked: false,
      replies: []
    };

    try {
      io?.emit('community:comment_created', { comment: payload });
    } catch (e) {
      console.error('Socket emit error (comment_created):', e);
    }
    try { realtime.emitToUser(payload.userId, 'community:comment_created', { comment: payload }); } catch(e) {}
    try { realtime.emitToPost(payload.threadId, 'community:comment_created', { comment: payload }); } catch(e) {}

    return res.json({ success: true, data: payload });
  } catch (error: any) {
    console.error('Post comment error:', error);
    return res.status(500).json({ error: error.message });
  }
};

// Toggle like
export const toggleLike = async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const { id, type } = req.body;

    if (type === 'thread') {
      // Find existing like
      const existing = await prisma.forumLike.findFirst({
        where: {
          userId,
          threadId: id,
          commentId: null
        }
      });

      if (existing) {
        await prisma.forumLike.delete({ where: { id: existing.id } });
        const io = getAppIo(req);
        try { io?.emit('community:like_toggled', { id, type: 'thread', userId, liked: false }); } catch (e) { console.error('Socket emit error (like_toggled):', e); }
        try { realtime.emitToUser(userId, 'community:like_toggled', { id, type: 'thread', userId, liked: false }); } catch (e) {}
        return res.json({ success: true, data: { liked: false } });
      } else {
        await prisma.forumLike.create({ data: { userId, threadId: id } });
        const io = getAppIo(req);
        try { io?.emit('community:like_toggled', { id, type: 'thread', userId, liked: true }); } catch (e) { console.error('Socket emit error (like_toggled):', e); }
        try { realtime.emitToUser(userId, 'community:like_toggled', { id, type: 'thread', userId, liked: true }); } catch (e) {}
        return res.json({ success: true, data: { liked: true } });
      }
    } else if (type === 'comment') {
      // Find existing like
      const existing = await prisma.forumLike.findFirst({
        where: {
          userId,
          commentId: id,
          threadId: null
        }
      });

      if (existing) {
        await prisma.forumLike.delete({ where: { id: existing.id } });
        const io = getAppIo(req);
        try { io?.emit('community:like_toggled', { id, type: 'comment', userId, liked: false }); } catch (e) { console.error('Socket emit error (like_toggled):', e); }
        try { realtime.emitToUser(userId, 'community:like_toggled', { id, type: 'comment', userId, liked: false }); } catch (e) {}
        return res.json({ success: true, data: { liked: false } });
      } else {
        await prisma.forumLike.create({ data: { userId, commentId: id } });
        const io = (req.app as any).get('io');
        try { io?.emit('community:like_toggled', { id, type: 'comment', userId, liked: true }); } catch (e) { console.error('Socket emit error (like_toggled):', e); }
        try { realtime.emitToUser(userId, 'community:like_toggled', { id, type: 'comment', userId, liked: true }); } catch (e) {}
        return res.json({ success: true, data: { liked: true } });
      }
    }

    return res.status(400).json({ error: 'Invalid type' });
  } catch (error: any) {
    console.error('Toggle like error:', error);
    return res.status(500).json({ error: error.message });
  }
};

// Toggle thread pin (admin/moderator only)
export const toggleThreadPin = async (req: Request, res: Response) => {
  try {
    if (req.user?.role !== 'ADMIN' && req.user?.role !== 'MODERATOR') {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const { id } = req.params;
    const { isPinned } = req.body;

    const thread = await prisma.forumThread.update({
      where: { id },
      data: { isPinned: isPinned !== undefined ? isPinned : true }
    });

    try {
      const io = getAppIo(req);
      io?.emit('community:thread_pinned', { id, isPinned: thread.isPinned });
    } catch (e) {
      console.error('Socket emit error (thread_pinned):', e);
    }

    return res.json({ success: true, data: { isPinned: thread.isPinned } });
  } catch (error: any) {
    console.error('Toggle thread pin error:', error);
    return res.status(500).json({ error: error.message });
  }
};

// Toggle thread lock (admin/moderator only)
export const toggleThreadLock = async (req: Request, res: Response) => {
  try {
    if (req.user?.role !== 'ADMIN' && req.user?.role !== 'MODERATOR') {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const { id } = req.params;
    const { isLocked } = req.body;

    const thread = await prisma.forumThread.update({
      where: { id },
      data: { 
        isLocked: isLocked !== undefined ? isLocked : true,
        status: isLocked !== undefined && isLocked ? 'LOCKED' : 'OPEN'
      }
    });

    try {
      const io = getAppIo(req);
      io?.emit('community:thread_locked', { id, isLocked: thread.isLocked, status: thread.status });
    } catch (e) {
      console.error('Socket emit error (thread_locked):', e);
    }

    return res.json({ success: true, data: { isLocked: thread.isLocked } });
  } catch (error: any) {
    console.error('Toggle thread lock error:', error);
    return res.status(500).json({ error: error.message });
  }
};

// Delete thread (admin/moderator or owner)
export const deleteThread = async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const { id } = req.params;

    const thread = await prisma.forumThread.findUnique({
      where: { id }
    });

    if (!thread) {
      return res.status(404).json({ error: 'Thread not found' });
    }

    // Check permissions
    if (thread.userId !== userId && req.user?.role !== 'ADMIN' && req.user?.role !== 'MODERATOR') {
      return res.status(403).json({ error: 'Forbidden' });
    }

    await prisma.forumThread.delete({ where: { id } });

    try {
      const io = getAppIo(req);
      io?.emit('community:thread_deleted', { id });
    } catch (e) {
      console.error('Socket emit error (thread_deleted):', e);
    }

    return res.json({ success: true });
  } catch (error: any) {
    console.error('Delete thread error:', error);
    return res.status(500).json({ error: error.message });
  }
};

// Delete comment (admin/moderator or owner)
export const deleteComment = async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const { id } = req.params;

    const comment = await prisma.forumComment.findUnique({
      where: { id }
    });

    if (!comment) {
      return res.status(404).json({ error: 'Comment not found' });
    }

    // Check permissions
    if (comment.userId !== userId && req.user?.role !== 'ADMIN' && req.user?.role !== 'MODERATOR') {
      return res.status(403).json({ error: 'Forbidden' });
    }

    await prisma.forumComment.delete({ where: { id } });

    try {
      const io = getAppIo(req);
      io?.emit('community:comment_deleted', { id });
    } catch (e) {
      console.error('Socket emit error (comment_deleted):', e);
    }

    return res.json({ success: true });
  } catch (error: any) {
    console.error('Delete comment error:', error);
    return res.status(500).json({ error: error.message });
  }
};

// ------- Post metric endpoints & earning engine -------
// Default earning rule fallbacks
const DEFAULT_RULES = {
  viewsUnit: 10000,
  likesUnit: 100,
  repostsUnit: 50,
  sharesUnit: 200,
  coinPerViewsUnit: 1,
  coinPerLikesUnit: 1,
  coinPerRepostsUnit: 1,
  coinPerSharesUnit: 1,
  adminFeePercent: 0.10
};

const dayKey = (d = new Date()) => d.toISOString().slice(0,10);

const buildEventKey = (postId: string, eventType: string, actorId?: string, sessionHash?: string) => {
  const actorPart = actorId || (sessionHash ? `s:${sessionHash}` : 'anon');
  return `${postId}:${eventType}:${actorPart}:${dayKey()}`;
};

const getAdminRevenueUserId = async () => {
  const admin = await prisma.user.findFirst({ where: { role: 'ADMIN' } });
  return admin ? admin.id : null;
};

const tryCreateEarningEvent = async (data: { postId:string, actorId?:string, eventType:string, eventKey:string }) => {
  try {
    const result = await prisma.gcoinEarningEvent.createMany({
      data: {
      postId: data.postId,
      actorId: data.actorId || null,
      eventType: data.eventType,
      eventKey: data.eventKey,
      value: 0,
      credited: false
      },
      skipDuplicates: true
    });
    if (result.count === 0) {
      recordDbDuplicateMetric({ model: 'gcoin_earning_event', constraint: 'event_key' });
      return { created: false, duplicate: true };
    }

    const ev = await prisma.gcoinEarningEvent.findUnique({ where: { eventKey: data.eventKey } });
    if (!ev) return { created: false, error: new Error('earning_event_not_found_after_insert') };
    // Actor velocity check (per-minute) to catch bots/spammy activity
    try {
      if (data.actorId) {
        const oneMinuteAgo = new Date(Date.now() - 60 * 1000);
        const recentCount = await prisma.gcoinEarningEvent.count({ where: { actorId: data.actorId, createdAt: { gt: oneMinuteAgo } } });
        // thresholds (tunable)
        const thresholds: any = { view: 200, like: 30, share: 50, repost: 40 };
        const limit = thresholds[data.eventType] ?? 100;
        if (recentCount > limit) {
          // rate limited actor — increment fraud score on wallet for later admin review
          try {
            await prisma.gcoinWallet.updateMany({ where: { userId: data.actorId }, data: { fraudScore: { increment: 1 } } as any });
          } catch(e) {
            console.error('Wallet fraud increment error:', e);
          }
          // notify actor about temporary rate limit
          try {
            await prisma.notification.create({ data: {
              userId: data.actorId,
              actorId: null,
              type: 'gcoin_rate_limited',
              title: 'Action rate limited',
              body: `Your recent activity was temporarily rate limited for anti-fraud checks.`,
              meta: { postId: data.postId, eventType: data.eventType, recentCount }
            }});
          } catch(e) {
            // don't block
          }
          console.warn('Actor velocity detected', data.actorId, recentCount);
          return { created: false, error: new Error('rate_limited') };
        }
      }
    } catch (err) {
      console.error('Fraud check error:', err);
    }

    return { created: true, event: ev };
  } catch (err: any) {
    // Unique constraint => duplicate event (idempotent)
    return { created: false, error: err };
  }
};

export const processThresholds = async (postId: string, io: any) => {
  // Engagement remains available while the pilot money gate is off, but
  // threshold-triggered Gcoin awards and their ledger writes do not.
  if (!isMoneyMovementEnabled()) return;

  // Fetch post counts
  const post = await prisma.communityPost.findUnique({ where: { id: postId } });
  if (!post) return;
  if (isVideoMonetizationBlocked(post)) return;

  // Read admin-configurable rules from GcoinSettings or fallback
  const s = await getGcoinSettingsSafe();
  const ss: any = s;
  const rules = ss ? {
    viewsUnit: ss.viewsUnit ?? DEFAULT_RULES.viewsUnit,
    likesUnit: ss.likesUnit ?? DEFAULT_RULES.likesUnit,
    repostsUnit: ss.repostsUnit ?? DEFAULT_RULES.repostsUnit,
    sharesUnit: ss.sharesUnit ?? DEFAULT_RULES.sharesUnit,
    coinPerViewsUnit: ss.coinPerViewsUnit ?? DEFAULT_RULES.coinPerViewsUnit,
    coinPerLikesUnit: ss.coinPerLikesUnit ?? DEFAULT_RULES.coinPerLikesUnit,
    coinPerRepostsUnit: ss.coinPerRepostsUnit ?? DEFAULT_RULES.coinPerRepostsUnit,
    coinPerSharesUnit: ss.coinPerSharesUnit ?? DEFAULT_RULES.coinPerSharesUnit,
    adminFeePercent: ss.adminFeePercent ?? DEFAULT_RULES.adminFeePercent
  } : DEFAULT_RULES;

  // For each metric compute awardable coins
  const checks: Array<{type:string, count:number, unit:number, coinPerUnit:number}> = [
    { type: 'view', count: post.viewsCount, unit: rules.viewsUnit, coinPerUnit: rules.coinPerViewsUnit },
    { type: 'like', count: post.likesCount, unit: rules.likesUnit, coinPerUnit: rules.coinPerLikesUnit },
    { type: 'repost', count: post.repostsCount, unit: rules.repostsUnit, coinPerUnit: rules.coinPerRepostsUnit },
    { type: 'share', count: post.sharesCount, unit: rules.sharesUnit, coinPerUnit: rules.coinPerSharesUnit }
  ];

  for (const chk of checks) {
    if (!chk.unit || chk.unit <= 0) continue;
    const alreadyAwarded = await prisma.gcoinEarningEvent.count({ where: { postId, eventType: `${chk.type}_award`, credited: true } });
    const awardableUnits = Math.floor(chk.count / chk.unit) - alreadyAwarded;
    if (awardableUnits > 0) {
      const totalCoins = awardableUnits * chk.coinPerUnit;
      const adminShare = Number((totalCoins * rules.adminFeePercent).toFixed(8));
      const creatorShare = Number((totalCoins - adminShare).toFixed(8));

      // determine post author
      const author = await prisma.user.findUnique({ where: { id: post.authorId } });
      if (!author) continue;

      // determine admin revenue user
      const adminUserId = await getAdminRevenueUserId();

      // FRAUD CHECK: spike detection for the post (events burst)
      let postSuspicious = false;
      try {
        const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);
        const recentPostEvents = await prisma.gcoinEarningEvent.count({ where: { postId, createdAt: { gt: tenMinutesAgo } } });
        // if more than X events in last 10 minutes, mark suspicious
        if (recentPostEvents > 500) postSuspicious = true;
      } catch (err) {
        console.error('Post spike check error:', err);
      }

      if (postSuspicious) {
        // Create pending award events (not credited) and notify admins for manual review
        await prisma.$transaction(async (tx) => {
          await tx.gcoinEarningEvent.create({ data: { postId, actorId: null, eventType: `${chk.type}_award_pending`, eventKey: `${postId}:${chk.type}:pending:${Date.now()}`, value: totalCoins, credited: false } });
          await tx.notification.create({ data: {
            userId: (await tx.user.findFirst({ where: { role: 'ADMIN' } }))?.id || '',
            actorId: null,
            type: 'gcoin_pending_award',
            title: 'Pending Gcoin award for review',
            body: `Post ${postId} has ${awardableUnits} ${chk.type} unit(s) pending award totaling ${totalCoins} Gcoin due to suspicious activity.`,
            meta: { postId, metric: chk.type, awardableUnits, totalCoins }
          }});
        });
        try { io?.emit('community:gcoin_award_pending', { postId, metric: chk.type, awardableUnits, totalCoins }); } catch(e){}
        try { realtime.emitToPost(postId, 'community:gcoin_award_pending', { postId, metric: chk.type, awardableUnits, totalCoins }); } catch(e){}
        continue;
      }

      await prisma.$transaction(async (tx) => {
        // credit creator wallet
        const authorWallet = await tx.gcoinWallet.findUnique({ where: { userId: author.id } });
        if (!authorWallet) {
          await tx.gcoinWallet.create({ data: { userId: author.id, recipientId: `GC-${Date.now().toString().slice(-8)}` } });
        }
        if (creatorShare > 0) {
          await tx.gcoinWallet.update({ where: { userId: author.id }, data: { balance: { increment: creatorShare }, lifetimeEarned: { increment: creatorShare } } });
          await tx.gcoinTransaction.create({ data: { userId: author.id, amount: creatorShare, type: 'reward', source: 'earning_engine', reason: `${chk.type}_threshold_award`, status: 'completed' } });
        }

        // credit admin revenue wallet if present
        if (adminUserId && adminShare > 0) {
          const adminWallet = await tx.gcoinWallet.findUnique({ where: { userId: adminUserId } });
          if (!adminWallet) {
            await tx.gcoinWallet.create({ data: { userId: adminUserId, recipientId: `GC-${Date.now().toString().slice(-6)}` } });
          }
          await tx.gcoinWallet.update({ where: { userId: adminUserId }, data: { balance: { increment: adminShare } } });
          await tx.gcoinTransaction.create({ data: { userId: adminUserId, amount: adminShare, type: 'admin_fee', source: 'earning_engine', reason: `${chk.type}_threshold_fee`, status: 'completed' } });
        }

        // create a credited earning event record for this award
        await tx.gcoinEarningEvent.create({ data: { postId, actorId: null, eventType: `${chk.type}_award`, eventKey: `${postId}:${chk.type}:award:${Date.now()}`, value: totalCoins, credited: true } });

        // Mirror the gcoin movements into the generic ledger for accounting and reporting
        await tx.transaction.create({ data: {
          userId: post.authorId,
          amount: creatorShare,
          type: 'DEPOSIT',
          status: 'COMPLETED',
          description: `${chk.type} threshold reward for post ${postId}`,
          metadata: { community: true, subtype: 'GCOIN_EARN', postId, metric: chk.type, units: awardableUnits }
        } });
        if (adminUserId && adminShare > 0) {
          await tx.transaction.create({ data: {
            userId: adminUserId,
            amount: adminShare,
            type: 'FEE',
            status: 'COMPLETED',
            description: `Admin fee for ${chk.type} reward on post ${postId}`,
            metadata: { community: true, subtype: 'GCOIN_FEE', postId, metric: chk.type }
          } });
        }
      });

      try {
        io?.emit('community:gcoin_earned', { postId, authorId: post.authorId, metric: chk.type, totalCoins, creatorShare, adminShare });
      } catch(e) { console.error('Socket emit error (gcoin_earned):', e); }
      try { realtime.emitToPost(postId, 'community:gcoin_earned', { postId, authorId: post.authorId, metric: chk.type, totalCoins, creatorShare, adminShare }); } catch(e) {}
    }
  }
};

const runThresholdsAfterEngagement = async (postId: string, io: any) => {
  if (process.env.NODE_ENV === 'test' || process.env.APP_RUNTIME === 'test') {
    await processThresholds(postId, io);
    return;
  }
  void processThresholds(postId, io).catch(e => console.error('Threshold processing error:', e));
};

export const postView = async (req: Request, res: Response) => {
  try {
    const postId = req.params.id;
    const actorId = req.user?.id;
    const io = getAppIo(req);
    const sessionHash = req.body?.sessionHash || req.header('X-Session-Hash') || undefined;
    const eventKey = buildEventKey(postId, 'view', actorId, sessionHash);

    const created = await tryCreateEarningEvent({ postId, actorId, eventType: 'view', eventKey });
    if (!created.created) return res.json({ success: true, duplicate: true });

    // increment view count
    const updatedPost = await prisma.communityPost.update({
      where: { id: postId },
      data: { viewsCount: { increment: 1 } as any } as any,
      select: { authorId: true, viewsCount: true }
    });

    void recordEngagementSignal({
      sourceEventId: `post-impression:${eventKey}`,
      eventType: ENGAGEMENT_EVENT_TYPES.POST_IMPRESSION,
      entityType: 'community_post',
      entityId: postId,
      ownerId: String(updatedPost.authorId),
      actorId: actorId || null,
      aggregateCount: Number(updatedPost.viewsCount || 0),
      metadata: { source: 'community.postView' }
    }).catch(error => console.error('Post impression milestone error:', error));

    void recordContentReach({
      sourceEventId: `content-reach:${eventKey}`,
      entityType: 'community_post',
      entityId: postId,
      ownerId: String(updatedPost.authorId),
      actorId: actorId || null,
      aggregateCount: Number(updatedPost.viewsCount || 0),
      metadata: { source: 'community.postView' }
    }).catch(error => console.error('Content reach milestone error:', error));

    await emitPostMetricsUpdated(io, postId, 'view');

    // Production keeps threshold accounting off the response path; tests await it for deterministic teardown.
    await runThresholdsAfterEngagement(postId, io);

    return res.json({ success: true });
  } catch (error: any) {
    console.error('postView error:', error);
    return res.status(500).json({ error: error.message });
  }
};

export const postShare = async (req: Request, res: Response) => {
  try {
    const postId = req.params.id;
    const actorId = req.user?.id;
    const io = getAppIo(req);
    const platform = req.body?.platform || 'external';
    const sessionHash = req.body?.sessionHash || req.header('X-Session-Hash') || undefined;
    const eventKey = buildEventKey(postId, 'share', actorId, sessionHash) + `:${platform}`;

    const created = await tryCreateEarningEvent({ postId, actorId, eventType: 'share', eventKey });
    if (!created.created) return res.json({ success: true, duplicate: true });

    await prisma.communityPost.update({ where: { id: postId }, data: { sharesCount: { increment: 1 } as any } as any });

    await emitPostMetricsUpdated(io, postId, 'share');

    await runThresholdsAfterEngagement(postId, io);

    return res.json({ success: true });
  } catch (error: any) {
    console.error('postShare error:', error);
    return res.status(500).json({ error: error.message });
  }
};

export const postRepost = async (req: Request, res: Response) => {
  try {
    const postId = req.params.id;
    const actorId = req.user?.id;
    const io = getAppIo(req);
    const sessionHash = req.body?.sessionHash || req.header('X-Session-Hash') || undefined;
    if (actorId) {
      const moderationGate = await checkAccountActionAllowed(actorId, 'post', req.user?.role);
      if (!moderationGate.allowed) {
        return res.status(403).json({ error: moderationGate.message || 'Your account is restricted from posting.' });
      }
    }
    const originalPost = await prisma.communityPost.findUnique({
      where: { id: postId },
      select: {
        id: true,
        authorId: true,
        title: true,
        content: true,
        status: true,
        repostsEnabled: true,
        author: {
          select: {
            name: true,
            username: true
          }
        },
        businessPage: {
          select: {
            name: true
          }
        }
      }
    });
    if (!originalPost || originalPost.status === 'deleted') {
      return res.status(404).json({ error: 'Post not found' });
    }
    if (originalPost.repostsEnabled === false) {
      return res.status(403).json({ error: 'Reposts are disabled for this post' });
    }
    if (actorId && await hasUserBlockRelation(actorId, originalPost.authorId)) {
      return res.status(403).json({ error: 'Interaction is not allowed for this post' });
    }
    const eventKey = buildEventKey(postId, 'repost', actorId, sessionHash);

    const created = await tryCreateEarningEvent({ postId, actorId, eventType: 'repost', eventKey });
    if (!created.created) return res.json({ success: true, duplicate: true });

    await prisma.communityPost.update({ where: { id: postId }, data: { repostsCount: { increment: 1 } as any } as any });

    await emitPostMetricsUpdated(io, postId, 'repost');

    let wrapperPost: any = null;
    if (actorId && req.body?.createWrapper !== false) {
      try {
        const wrapperAttachmentIds = await resolveValidatedAttachmentIds(
          [req.body?.attachmentFileIds, req.body?.attachments],
          { userId: actorId, role: req.user?.role }
        );
        wrapperPost = await prisma.communityPost.create({
          data: {
            authorId: actorId,
            content: String(req.body?.content || '').trim() || '',
            title: req.body?.title || null,
            attachments: wrapperAttachmentIds,
            visibility: req.body?.visibility || 'public',
            originalPostId: postId,
            status: 'active'
          },
          include: {
            author: {
              select: {
                id: true,
                name: true,
                avatar: true,
                role: true,
                username: true,
                isVerified: true,
                kycStatus: true,
                freelancerPlanActive: true,
                employerPlanActive: true,
                professionalAvailability: true,
                clientHiringStatus: true,
                gcoinWallet: {
                  select: {
                    recipientId: true
                  }
                }
              }
            },
            originalPost: {
              select: {
                id: true,
                title: true,
                content: true,
                author: {
                  select: {
                    name: true,
                    username: true
                  }
                },
                businessPage: {
                  select: {
                    name: true
                  }
                }
              }
            }
          }
        });
        try { await syncFileUsages('community_post', wrapperPost.id, wrapperAttachmentIds, 'Community Post Media'); } catch (e) {}
        try {
          const translationUpdated = await upsertCommunityPostLanguageMetadata(wrapperPost.id, wrapperPost.title, wrapperPost.content);
          if (translationUpdated) {
            (wrapperPost as any).sourceLanguage = translationUpdated.sourceLanguage;
            (wrapperPost as any).sourceLanguageConfidence = translationUpdated.sourceLanguageConfidence;
            (wrapperPost as any).contentHash = translationUpdated.contentHash;
            (wrapperPost as any).translationVersion = translationUpdated.translationVersion;
          }
        } catch (error) {
          console.warn('[community.postRepost] wrapper language metadata update failed', error);
        }
        const wrapperAuthor = buildPostAuthorPayload(wrapperPost.author as any, null);
        const wrapperIdentity = resolvePostAuthorIdentity(
          { authorId: wrapperPost.authorId, businessPageId: wrapperPost.businessPageId },
          wrapperAuthor
        );
        const wrapperPayload = {
          id: wrapperPost.id,
          authorId: wrapperIdentity.authorId,
          authorUserId: wrapperIdentity.authorUserId,
          authorName: wrapperAuthor.displayName,
          authorUsername: wrapperAuthor.username,
          authorAvatar: wrapperAuthor.avatarUrl,
          authorRecipientId: wrapperPost.author?.gcoinWallet?.recipientId || null,
          author: {
            id: wrapperAuthor.id,
            username: wrapperAuthor.username,
            displayName: wrapperAuthor.displayName,
            avatarUrl: wrapperAuthor.avatarUrl,
            type: wrapperAuthor.type,
            businessSlug: wrapperAuthor.businessSlug,
            isVerified: wrapperAuthor.isVerified,
            isPro: wrapperAuthor.isPro,
            ...publicProfileFlags(wrapperAuthor)
          },
          viewer: {
            isFollowingAuthor: false
          },
          title: wrapperPost.title,
          content: wrapperPost.content,
          ...buildPostTranslationMetadata(wrapperPost),
          ...serializePostPresentation(wrapperPost),
          attachmentFileIds: wrapperAttachmentIds,
          attachments: await resolveAttachments(wrapperAttachmentIds),
          tags: wrapperPost.tags || [],
          mentions: wrapperPost.mentions || [],
          topic: wrapperPost.topic || null,
          location: wrapperPost.location || null,
          visibility: wrapperPost.visibility || 'public',
          graphicWarning: Boolean(wrapperPost.graphicWarning),
          commentPolicy: wrapperPost.commentPolicy || 'everyone',
          repostsEnabled: wrapperPost.repostsEnabled !== false,
          businessPage: null,
          viewsCount: wrapperPost.viewsCount || 0,
          likesCount: wrapperPost.likesCount || 0,
          sharesCount: wrapperPost.sharesCount || 0,
          repostsCount: wrapperPost.repostsCount || 0,
          status: wrapperPost.status,
          isPinned: wrapperPost.isPinned,
          isHighlighted: wrapperPost.isHighlighted,
          isAIEnhanced: Boolean(wrapperPost.isAIEnhanced),
          dashGcoinTotal: 0,
          aiInsightEnabled: Boolean(wrapperPost.aiInsightEnabled),
          aiInsightGenerated: Boolean(wrapperPost.aiInsightGenerated),
          aiInsightText: wrapperPost.aiInsightText || null,
          aiScore: wrapperPost.aiScore ?? null,
          videoIntegrityStatus: wrapperPost.videoIntegrityStatus || 'clear',
          videoIntegrityMatchMethod: wrapperPost.videoIntegrityMatchMethod || null,
          videoIntegrityMatchScore:
            typeof wrapperPost.videoIntegrityMatchScore === 'number' ? wrapperPost.videoIntegrityMatchScore : null,
          videoMonetizationBlocked: Boolean(wrapperPost.videoMonetizationBlocked),
          offerTags: serializeContentOfferTags(wrapperPost.offerTags),
          originalPostId: wrapperPost.originalPostId || null,
          originalPost: serializePostOriginalPreview(wrapperPost.originalPost),
          createdAt: wrapperPost.createdAt.toISOString(),
          updatedAt: wrapperPost.updatedAt.toISOString(),
          interactions: {
            views: wrapperPost.viewsCount || 0,
            likes: wrapperPost.likesCount || 0,
            shares: wrapperPost.sharesCount || 0,
            reposts: wrapperPost.repostsCount || 0,
            comments: 0,
            reactions: {},
            dashGcoinTotal: 0
          },
          userState: {
            liked: false,
            reposted: false,
            reaction: null
          }
        };
        try { io?.emit('community:post_created', { post: wrapperPayload }); } catch (e) {}
        try { realtime.emitToPost(wrapperPost.id, 'community:post_created', { post: wrapperPayload }); } catch (e) {}
        wrapperPost = wrapperPayload;
      } catch (e) {
        console.warn('Failed to create repost wrapper', e);
      }
    }

    await runThresholdsAfterEngagement(postId, io);

    if (actorId && originalPost.authorId !== actorId) {
      try {
        const actor = await prisma.user.findUnique({
          where: { id: actorId },
          select: { id: true, name: true, username: true }
        });
        const actorName = actor?.name || actor?.username || 'Someone';
        await createEngagementNotification({
          recipientId: originalPost.authorId,
          actorId,
          type: 'repost',
          title: 'Reposted',
          message: `${actorName} reposted your post.`,
          actionUrl: `/post/${postId}`,
          metadata: {
            postId,
            actorId,
            postAuthorId: originalPost.authorId
          },
          dedupeWindowMinutes: 60,
          dedupeMetaKeys: ['postId', 'actorId']
        });
      } catch (notifyError) {
        console.warn('[community.postRepost] notification failed', notifyError);
      }
    }

    return res.json({ success: true, data: { repostPost: wrapperPost } });
  } catch (error: any) {
    console.error('postRepost error:', error);
    return res.status(500).json({ error: error.message });
  }
};

export const postLike = async (req: Request, res: Response) => {
  try {
    const postId = req.params.id;
    const actorId = req.user?.id;
    const io = getAppIo(req);
    if (!actorId) return res.status(401).json({ error: 'Unauthorized' });
    const moderationGate = await checkAccountActionAllowed(actorId, 'react', req.user?.role);
    if (!moderationGate.allowed) {
      return res.status(403).json({ error: moderationGate.message || 'Your account is restricted from reacting.' });
    }
    const post = await prisma.communityPost.findUnique({
      where: { id: postId },
      select: { id: true, authorId: true, status: true }
    });
    if (!post || post.status === 'deleted') return res.status(404).json({ error: 'Post not found' });
    if (await hasUserBlockRelation(actorId, post.authorId)) {
      return res.status(403).json({ error: 'Interaction is not allowed for this post' });
    }

    const eventKey = buildEventKey(postId, 'like', actorId);
    const activated = await prisma.$transaction(async (tx) => {
      const existing = await tx.gcoinEarningEvent.findUnique({ where: { eventKey } });
      if (existing) {
        if (existing.eventType !== 'like' || existing.reactionActive) return false;
        const reactivated = await tx.gcoinEarningEvent.updateMany({
          where: { id: existing.id, reactionActive: false },
          data: { reactionActive: true }
        });
        if (reactivated.count !== 1) return false;
      } else {
        const inserted = await tx.gcoinEarningEvent.createMany({
          data: { postId, actorId, eventType: 'like', eventKey, value: 0, credited: false },
          skipDuplicates: true
        });
        if (inserted.count !== 1) return false;
      }

      await tx.communityPost.update({ where: { id: postId }, data: { likesCount: { increment: 1 } } });
      return true;
    });
    if (!activated) return res.json({ success: true, duplicate: true });

    await emitPostMetricsUpdated(io, postId, 'like');

    await runThresholdsAfterEngagement(postId, io);

    return res.json({ success: true });
  } catch (error: any) {
    console.error('postLike error:', error);
    return res.status(500).json({ error: error.message });
  }
};

export const postUnlike = async (req: Request, res: Response) => {
  try {
    const postId = req.params.id;
    const actorId = req.user?.id;
    const io = getAppIo(req);
    if (!actorId) return res.status(401).json({ error: 'Unauthorized' });

    const eventKey = buildEventKey(postId, 'like', actorId);
    await prisma.$transaction(async (tx) => {
      const event = await tx.gcoinEarningEvent.findUnique({ where: { eventKey } });
      if (!event || event.eventType !== 'like' || !event.reactionActive) return;

      const reversedAt = new Date();
      const reversed = await tx.gcoinEarningEvent.updateMany({
        where: { id: event.id, reactionActive: true },
        data: { reactionActive: false, reversedAt, reversalCount: { increment: 1 } }
      });
      if (reversed.count !== 1) return;

      const decremented = await tx.communityPost.updateMany({
        where: { id: postId, likesCount: { gt: 0 } },
        data: { likesCount: { decrement: 1 } }
      });
      if (decremented.count !== 1) throw new Error('Like counter is inconsistent; unlike was rolled back');
    });

    await emitPostMetricsUpdated(io, postId, 'unlike');

    return res.json({ success: true });
  } catch (error: any) {
    console.error('postUnlike error:', error);
    return res.status(500).json({ error: error.message });
  }
};

// ========== CommunityPost CRUD Endpoints ==========

// Get all community posts (feed)
export const getPosts = async (req: Request, res: Response) => {
  try {
    const {
      limit = 50,
      offset = 0,
      status = 'active',
      clubId: clubIdRaw,
      businessPageId: businessPageIdRaw,
      businessPageSlug: businessPageSlugRaw,
      authorId: authorIdRaw,
      mine: mineRaw
    } = req.query as any;
    const take = Math.max(1, Math.min(100, Number.parseInt(String(limit || '50'), 10) || 50));
    const skip = Math.max(0, Number.parseInt(String(offset || '0'), 10) || 0);
    const viewer = await resolveOptionalUserFromRequest(req);
    const userId = viewer?.id;
    const blockedAuthorIds = await getBlockedAuthorIdsForViewer(userId);

    const where: any = {
      status: status as string
    };

    // Owner inventory: ?mine=1 or authorId=<self|other> (self can list private; others only public).
    const wantsMine =
      String(mineRaw || '').trim() === '1' ||
      String(mineRaw || '').toLowerCase() === 'true' ||
      String(mineRaw || '').toLowerCase() === 'yes';
    const requestedAuthorId = String(authorIdRaw || '').trim();
    if (wantsMine) {
      if (!userId) {
        return res.status(401).json({ success: false, error: 'Unauthorized' });
      }
      where.authorId = userId;
    } else if (requestedAuthorId) {
      where.authorId = requestedAuthorId;
      if (!userId || requestedAuthorId !== userId) {
        where.visibility = 'public';
      }
    }

    const clubId = String(clubIdRaw || '').trim();
    if (clubId) {
      const club = await prisma.communityClub.findFirst({
        where: { OR: [{ id: clubId }, { slug: clubId }], status: 'active' as any },
        select: { id: true, ownerId: true, visibility: true }
      });
      if (!club) {
        return res.json({ success: true, data: [] });
      }

      const membership = userId
        ? await prisma.clubMembership.findUnique({
            where: { clubId_userId: { clubId: club.id, userId } },
            select: { role: true, status: true }
          })
        : null;
      const canViewPrivateClub =
        normalizeCommunityClubVisibility(club.visibility) !== 'private' ||
        String(membership?.status || '').toLowerCase() === 'active' ||
        club.ownerId === userId ||
        String(viewer?.role || '').toLowerCase() === 'admin';
      if (!canViewPrivateClub) {
        return res.status(403).json({ success: false, error: 'This private group is only visible to members.' });
      }
      where.clubId = club.id;
    }

    const businessPageId = String(businessPageIdRaw || '').trim();
    const businessPageSlug = String(businessPageSlugRaw || '').trim().toLowerCase();
    if (!clubId && businessPageId) {
      where.businessPageId = businessPageId;
    } else if (!clubId && businessPageSlug) {
      const page = await prisma.communityBusinessPage.findFirst({
        where: { slug: businessPageSlug },
        select: { id: true, status: true }
      });
      if (!page || String(page.status || '').toLowerCase() !== 'active') {
        return res.json({ success: true, data: [] });
      }
      where.businessPageId = page.id;
    }

    if (blockedAuthorIds.length) {
      if (where.authorId && typeof where.authorId === 'string') {
        // Specific author filter already applied — skip blocked notIn overwrite.
        if (blockedAuthorIds.includes(where.authorId) && where.authorId !== userId) {
          return res.json({ success: true, data: [] });
        }
      } else {
        where.authorId = { notIn: blockedAuthorIds };
      }
    }

    if (userId && !wantsMine) {
      // Per-viewer hide: excluded from list/feed responses, but still accessible directly by ID.
      // Owner inventory (mine=1) includes posts the author may have self-hidden from feed.
      where.hiddenBy = { none: { userId } };
    }

    const posts = await prisma.communityPost.findMany({
      where,
      select: communityPostFeedSelect,
      orderBy: [
        { isPinned: 'desc' },
        { createdAt: 'desc' }
      ],
      take,
      skip
    });

    const postIds = posts.map((p) => p.id);
    const attachmentMap = await buildAttachmentLookup(
      posts.flatMap((post: any) => (Array.isArray(post.attachments) ? post.attachments : []))
    );
    const [reactionRows, commentRows, userReactions, userFeedbackRows, dashTotals] = await Promise.all([
      prisma.communityPostReaction.groupBy({
        by: ['postId', 'type'],
        where: { postId: { in: postIds } },
        _count: { _all: true }
      }),
      prisma.communityPostComment.groupBy({
        by: ['postId'],
        where: { postId: { in: postIds }, status: 'active' },
        _count: { _all: true }
      }),
      userId
        ? prisma.communityPostReaction.findMany({
            where: { postId: { in: postIds }, userId },
            select: { postId: true, type: true }
          })
        : Promise.resolve([]),
      userId
        ? prisma.communityPostFeedback.findMany({
            where: { postId: { in: postIds }, userId },
            select: { postId: true, signal: true, updatedAt: true }
          })
        : Promise.resolve([]),
      getPostDashTotals(postIds)
    ]);

    const reactionMap = buildReactionSummary(reactionRows);
    const commentMap = buildCommentCounts(commentRows);
    const userReactionMap = new Map(userReactions.map((r) => [r.postId, r.type]));
    const userFeedbackMap = new Map(
      (userFeedbackRows as any[]).map((row) => [
        row.postId,
        {
          signal: String(row.signal || '').trim().toUpperCase() || null,
          updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null
        }
      ])
    );
    const { followingUserIds, followingPageIds } = await resolveFollowLookupForPosts(posts, userId);

    // Check which posts user liked (if authenticated)
    let likedPostIds = new Set<string>();
    if (userId) {
      const likes = await prisma.gcoinEarningEvent.findMany({
        where: {
          actorId: userId,
          eventType: 'like',
          postId: { in: posts.map(p => p.id) }
        },
        select: { postId: true }
      });
      likedPostIds = new Set(likes.map(l => l.postId));
    }

    const transformed = await Promise.all(posts.map(async (post) => {
      const author = buildPostAuthorPayload(post.author as any, post.businessPage as any);
      const authorIdentity = resolvePostAuthorIdentity(
        { authorId: post.authorId, businessPageId: post.businessPageId },
        author
      );
      const isFollowingAuthor = author.type === 'business'
        ? followingPageIds.has(String(post.businessPageId || ''))
        : followingUserIds.has(post.authorId);

      return {
        id: post.id,
        authorId: authorIdentity.authorId,
        authorUserId: authorIdentity.authorUserId,
        authorName: author.displayName,
        authorUsername: author.username,
        authorAvatar: author.avatarUrl,
        author: {
          id: author.id,
          username: author.username,
          displayName: author.displayName,
          avatarUrl: author.avatarUrl,
          type: author.type,
          businessSlug: author.businessSlug,
          isVerified: author.isVerified,
          isPro: author.isPro,
          ...publicProfileFlags(author)
        },
        club: post.club ? {
          id: post.club.id,
          name: post.club.name,
          slug: post.club.slug,
          visibility: normalizeCommunityClubVisibility(post.club.visibility)
        } : null,
        viewer: {
          isFollowingAuthor
        },
        title: post.title,
        content: post.content,
        ...buildPostTranslationMetadata(post),
        ...serializePostPresentation(post),
        attachmentFileIds: post.attachments || [],
        attachments: mapAttachmentIds(post.attachments || [], attachmentMap),
        attachmentCaptions:
          post.attachmentCaptions && typeof post.attachmentCaptions === 'object' && !Array.isArray(post.attachmentCaptions)
            ? post.attachmentCaptions
            : {},
        tags: post.tags || [],
        mentions: post.mentions || [],
        topic: post.topic || null,
        location: post.location || null,
        visibility: post.visibility || 'public',
        graphicWarning: Boolean(post.graphicWarning),
        commentPolicy: post.commentPolicy || 'everyone',
        repostsEnabled: post.repostsEnabled !== false,
        businessPage: post.businessPage ? {
          id: post.businessPage.id,
          name: post.businessPage.name,
          handle: post.businessPage.handle,
          slug: post.businessPage.slug,
          logoFileId: post.businessPage.logoFileId || null
        } : null,
        viewsCount: post.viewsCount,
        likesCount: post.likesCount,
        sharesCount: post.sharesCount,
        repostsCount: post.repostsCount,
        status: post.status,
        isPinned: post.isPinned,
        isHighlighted: post.isHighlighted,
        isAIEnhanced: Boolean(post.isAIEnhanced),
        dashGcoinTotal: dashTotals.get(post.id) || 0,
        aiInsightEnabled: Boolean(post.aiInsightEnabled),
        aiInsightGenerated: Boolean(post.aiInsightGenerated),
        aiInsightText: post.aiInsightText || null,
        aiScore: post.aiScore ?? null,
        videoIntegrityStatus: post.videoIntegrityStatus || 'clear',
        videoIntegrityMatchMethod: post.videoIntegrityMatchMethod || null,
        videoIntegrityMatchScore:
          typeof post.videoIntegrityMatchScore === 'number' ? post.videoIntegrityMatchScore : null,
        videoMonetizationBlocked: Boolean(post.videoMonetizationBlocked),
        offerTags: serializeContentOfferTags(post.offerTags),
        originalPostId: post.originalPostId || null,
        originalPost: serializePostOriginalPreview(post.originalPost),
        createdAt: post.createdAt.toISOString(),
        updatedAt: post.updatedAt.toISOString(),
        interactions: {
          views: post.viewsCount,
          likes: post.likesCount,
          shares: post.sharesCount,
          reposts: post.repostsCount,
          comments: commentMap.get(post.id) || 0,
          reactions: reactionMap.get(post.id) || {},
          dashGcoinTotal: dashTotals.get(post.id) || 0
        },
        userState: {
          liked: likedPostIds.has(post.id),
          reposted: false,
          reaction: userReactionMap.get(post.id) || null,
          interestSignal: userFeedbackMap.get(post.id)?.signal || null,
          interestUpdatedAt: userFeedbackMap.get(post.id)?.updatedAt || null
        }
      };
    }));

    return res.json({ success: true, data: transformed });
  } catch (error: any) {
    console.error('Get posts error:', error);
    return res.status(500).json({ error: error.message });
  }
};

// Get community feed with cursor pagination + visibility scope
export const getFeed = async (req: Request, res: Response) => {
  try {
    const { limit = 20, cursor, scope = 'public', topic, topicId, topicSlug, region, mode } = req.query as any;
    const take = Math.max(1, Math.min(50, Number.parseInt(String(limit || '20'), 10) || 20));
    const viewer = await resolveOptionalUserFromRequest(req);
    const userId = viewer?.id;
    const feedMode = normalizeFeedSurfaceMode(mode, scope === 'following' ? 'following' : 'for_you');
    const feedRecipe = await getActiveFeedRecipe(feedMode);
    const blockedAuthorIds = await getBlockedAuthorIdsForViewer(userId);
    const baseWhere: any = { status: 'active' };
    let resolvedTopic = String(topic || '').trim();
    if (!resolvedTopic && (topicId || topicSlug)) {
      const topicRow = await resolveTopicByParam(topicId || topicSlug);
      resolvedTopic = String(topicRow?.label || topicRow?.slug || '').trim();
    }
    if (blockedAuthorIds.length) {
      baseWhere.authorId = { notIn: blockedAuthorIds };
    }
    if (scope === 'following' || feedMode === 'following') {
      if (!userId) return res.status(401).json({ success: false, error: 'Unauthorized' });
      const [followingUsers, followingPages] = await Promise.all([
        prisma.userFollow.findMany({ where: { followerId: userId }, select: { followeeId: true } }),
        prisma.communityBusinessPageFollower.findMany({ where: { userId }, select: { pageId: true } })
      ]);
      const followeeIds = followingUsers
        .map((f) => f.followeeId)
        .filter((followeeId) => !blockedAuthorIds.includes(followeeId));
      const pageIds = followingPages.map((f) => f.pageId);
      baseWhere.OR = [
        { authorId: userId },
        ...(followeeIds.length ? [{ authorId: { in: followeeIds }, visibility: { in: ['public', 'friends', 'network'] } }] : []),
        ...(pageIds.length ? [{ businessPageId: { in: pageIds }, visibility: { in: ['public', 'friends', 'network'] } }] : [])
      ];
    } else {
      baseWhere.visibility = 'public';
      const filters: any[] = [];
      if (resolvedTopic) {
        filters.push({
          OR: [
            { topic: { equals: String(resolvedTopic), mode: 'insensitive' } },
            { tags: { has: String(resolvedTopic) } }
          ]
        });
      }
      if (region) {
        filters.push({ location: { contains: String(region), mode: 'insensitive' } });
      }
      if (filters.length) baseWhere.AND = filters;
    }

    if (cursor) {
      baseWhere.createdAt = { lt: new Date(cursor) };
    }

    if (userId) {
      // Per-viewer hide: excluded from feed responses, but still accessible directly by ID.
      baseWhere.hiddenBy = { none: { userId } };
    }

    const queryTakeMultiplier = Math.max(
      1,
      Math.min(8, Number(feedRecipe?.queryTakeMultiplier || (feedMode === 'following' ? 1 : 4)) || 1)
    );
    const queryTakeCap = Math.max(
      take,
      Math.min(200, Number(feedRecipe?.queryTakeCap || (feedMode === 'following' ? 50 : 120)) || 120)
    );
    const queryTake = Math.min(Math.max(take * queryTakeMultiplier, take), queryTakeCap);
    const posts = await prisma.communityPost.findMany({
      where: baseWhere,
      select: communityPostFeedSelect,
      orderBy: [{ isPinned: 'desc' }, { createdAt: 'desc' }],
      take: queryTake
    });

    const postIds = posts.map((p) => p.id);
    const attachmentMap = await buildAttachmentLookup(
      posts.flatMap((post: any) => (Array.isArray(post.attachments) ? post.attachments : []))
    );
    const [reactionRows, commentRows, userReactions, userFeedbackRows, dashTotals, pipelineRows, viewerProfile, feedContext] = await Promise.all([
      prisma.communityPostReaction.groupBy({
        by: ['postId', 'type'],
        where: { postId: { in: postIds } },
        _count: { _all: true }
      }),
      prisma.communityPostComment.groupBy({
        by: ['postId'],
        where: { postId: { in: postIds }, status: 'active' },
        _count: { _all: true }
      }),
      userId
        ? prisma.communityPostReaction.findMany({
            where: { postId: { in: postIds }, userId },
            select: { postId: true, type: true }
          })
        : Promise.resolve([]),
      userId
        ? prisma.communityPostFeedback.findMany({
            where: { postId: { in: postIds }, userId },
            select: { postId: true, signal: true, updatedAt: true }
          })
        : Promise.resolve([]),
      getPostDashTotals(postIds),
      userId
        ? prisma.savedPipelineItem.findMany({
            where: { userId, entityType: 'POST', entityId: { in: postIds } },
            select: { entityId: true }
          })
        : Promise.resolve([]),
      userId
        ? prisma.user.findUnique({
            where: { id: userId },
            select: {
              country: true,
              profile: {
                select: {
                  location: true
                }
              }
            }
          })
        : Promise.resolve(null),
      getViewerFeedContext(userId)
    ]);

    const reactionMap = buildReactionSummary(reactionRows);
    const commentMap = buildCommentCounts(commentRows);
    const userReactionMap = new Map(userReactions.map((r) => [r.postId, r.type]));
    const userFeedbackMap = new Map(
      (userFeedbackRows as any[]).map((row) => [
        row.postId,
        {
          signal: String(row.signal || '').trim().toUpperCase() || null,
          updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null
        }
      ])
    );
    const { followingUserIds, followingPageIds } = await resolveFollowLookupForPosts(posts, userId);
    const pipelineSavedIds = new Set(pipelineRows.map((row) => String(row.entityId)));
    const viewerRegion = String(
      viewerProfile?.profile?.location || viewerProfile?.country || region || ''
    ).trim();

    const transformed = await Promise.all(posts.map(async (post) => {
      const author = buildPostAuthorPayload(post.author as any, post.businessPage as any);
      const authorIdentity = resolvePostAuthorIdentity(
        { authorId: post.authorId, businessPageId: post.businessPageId },
        author
      );
      const isFollowingAuthor = author.type === 'business'
        ? followingPageIds.has(String(post.businessPageId || ''))
        : followingUserIds.has(post.authorId);
      const ranking = scoreCommunityPostForMode({
        post: {
          id: post.id,
          authorId: post.authorId,
          businessPageId: post.businessPageId,
          title: post.title,
          content: post.content,
          topic: post.topic,
          tags: post.tags,
          location: post.location,
          isPinned: post.isPinned,
          isHighlighted: post.isHighlighted,
          viewsCount: post.viewsCount,
          likesCount: post.likesCount,
          sharesCount: post.sharesCount,
          repostsCount: post.repostsCount,
          createdAt: post.createdAt
        },
        mode: feedMode,
        context: feedContext,
        requestedTopic: resolvedTopic,
        requestedRegion: region,
        viewerRegion,
        recipe: feedRecipe
      });
      const topicSummary = Array.from(new Set([String(post.topic || '').trim(), ...((post.tags || []).map((entry: string) => String(entry || '').trim()))].filter(Boolean)));

      return {
        id: post.id,
        authorId: authorIdentity.authorId,
        authorUserId: authorIdentity.authorUserId,
        authorName: author.displayName,
        authorUsername: author.username,
        authorAvatar: author.avatarUrl,
        author: {
          id: author.id,
          username: author.username,
          displayName: author.displayName,
          avatarUrl: author.avatarUrl,
          type: author.type,
          businessSlug: author.businessSlug,
          isVerified: author.isVerified,
          isPro: author.isPro,
          ...publicProfileFlags(author)
        },
        viewer: {
          isFollowingAuthor
        },
        title: post.title,
        content: post.content,
        ...buildPostTranslationMetadata(post),
        ...serializePostPresentation(post),
        attachmentFileIds: post.attachments || [],
        attachments: mapAttachmentIds(post.attachments || [], attachmentMap),
        attachmentCaptions:
          post.attachmentCaptions && typeof post.attachmentCaptions === 'object' && !Array.isArray(post.attachmentCaptions)
            ? post.attachmentCaptions
            : {},
        tags: post.tags || [],
        mentions: post.mentions || [],
        topic: post.topic || null,
        topicSummary,
        location: post.location || null,
        visibility: post.visibility || 'public',
        graphicWarning: Boolean(post.graphicWarning),
        commentPolicy: post.commentPolicy || 'everyone',
        repostsEnabled: post.repostsEnabled !== false,
        businessPage: post.businessPage ? {
          id: post.businessPage.id,
          name: post.businessPage.name,
          handle: post.businessPage.handle,
          slug: post.businessPage.slug,
          logoFileId: post.businessPage.logoFileId || null
        } : null,
        viewsCount: post.viewsCount,
        likesCount: post.likesCount,
        sharesCount: post.sharesCount,
        repostsCount: post.repostsCount,
        status: post.status,
        isPinned: post.isPinned,
        isHighlighted: post.isHighlighted,
        isAIEnhanced: Boolean(post.isAIEnhanced),
        dashGcoinTotal: dashTotals.get(post.id) || 0,
        aiInsightEnabled: Boolean(post.aiInsightEnabled),
        aiInsightGenerated: Boolean(post.aiInsightGenerated),
        aiInsightText: post.aiInsightText || null,
        aiScore: post.aiScore ?? null,
        videoIntegrityStatus: post.videoIntegrityStatus || 'clear',
        videoIntegrityMatchMethod: post.videoIntegrityMatchMethod || null,
        videoIntegrityMatchScore:
          typeof post.videoIntegrityMatchScore === 'number' ? post.videoIntegrityMatchScore : null,
        videoMonetizationBlocked: Boolean(post.videoMonetizationBlocked),
        offerTags: serializeContentOfferTags(post.offerTags),
        originalPostId: post.originalPostId || null,
        originalPost: serializePostOriginalPreview(post.originalPost),
        createdAt: post.createdAt.toISOString(),
        updatedAt: post.updatedAt.toISOString(),
        interactions: {
          views: post.viewsCount,
          likes: post.likesCount,
          shares: post.sharesCount,
          reposts: post.repostsCount,
          comments: commentMap.get(post.id) || 0,
          reactions: reactionMap.get(post.id) || {},
          dashGcoinTotal: dashTotals.get(post.id) || 0
        },
        userState: {
          liked: false,
          reposted: false,
          reaction: userReactionMap.get(post.id) || null,
          interestSignal: userFeedbackMap.get(post.id)?.signal || null,
          interestUpdatedAt: userFeedbackMap.get(post.id)?.updatedAt || null
        },
        ranking: {
          mode: feedMode,
          recipeKey: feedRecipe?.key || null,
          score: ranking.score,
          primaryReason: ranking.reasons[0] || 'Recommended from community activity.',
          reasons: ranking.reasons
        },
        pipelineState: {
          saved: pipelineSavedIds.has(String(post.id))
        }
      };
    }));

    const items =
      feedMode === 'following'
        ? transformed
        : [...transformed]
            .sort((a: any, b: any) => {
              const pinDelta = Number(Boolean(b.isPinned)) - Number(Boolean(a.isPinned));
              if (pinDelta !== 0) return pinDelta;
              const highlightDelta = Number(Boolean(b.isHighlighted)) - Number(Boolean(a.isHighlighted));
              if (highlightDelta !== 0) return highlightDelta;
              const scoreDelta = Number(b.ranking?.score || 0) - Number(a.ranking?.score || 0);
              if (scoreDelta !== 0) return scoreDelta;
              return new Date(String(b.createdAt || 0)).getTime() - new Date(String(a.createdAt || 0)).getTime();
            })
            .slice(0, take);

    // Cursor must track the ranked page boundary, not the raw over-fetch tail.
    // Using the oldest returned item lets the next page re-enter the previous over-fetch
    // window so mid-ranked posts are not permanently skipped (clients already dedupe by id).
    const returnedCreatedAtMs = items
      .map((item: any) => new Date(String(item?.createdAt || '')).getTime())
      .filter((value: number) => Number.isFinite(value));
    const oldestReturnedMs = returnedCreatedAtMs.length ? Math.min(...returnedCreatedAtMs) : null;
    const nextCursor =
      items.length && oldestReturnedMs != null ? new Date(oldestReturnedMs).toISOString() : null;
    // More content may exist when we filled a full page and still had DB candidates.
    const hasMore = Boolean(nextCursor) && (items.length >= take || posts.length > items.length);

    return res.json({
      success: true,
      data: { items, nextCursor: hasMore ? nextCursor : null, hasMore, mode: feedMode, scope }
    });
  } catch (error: any) {
    console.error('Get feed error:', error);
    return res.status(500).json({ success: false, error: error.message || 'Failed to load feed' });
  }
};

export const postFeedIntent = async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }

    const entityType = String(req.body?.entityType || 'POST').trim() || 'POST';
    const entityId = String(req.body?.entityId || '').trim();
    const signal = String(req.body?.signal || '').trim();
    const surface = String(req.body?.surface || 'member_home').trim() || 'member_home';
    const weight = Number(req.body?.weight);
    const meta = req.body?.meta && typeof req.body.meta === 'object' ? req.body.meta : undefined;

    if (!entityId || !signal) {
      return res.status(400).json({ success: false, error: 'entityId and signal are required' });
    }

    await recordFeedIntentSignal({
      userId,
      entityType,
      entityId,
      signal,
      surface,
      weight: Number.isFinite(weight) ? weight : undefined,
      meta
    });

    return res.json({ success: true, data: { recorded: true } });
  } catch (error: any) {
    console.error('Post feed intent error:', error);
    return res.status(500).json({ success: false, error: error.message || 'Failed to record feed intent' });
  }
};

// Get single post by ID
export const getPostById = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const viewer = await resolveOptionalUserFromRequest(req);
    const userId = viewer?.id;

    const post = await prisma.communityPost.findUnique({
      where: { id },
      include: {
        author: {
          select: {
            id: true,
            name: true,
            avatar: true,
            role: true,
            username: true,
            isVerified: true,
            kycStatus: true,
            freelancerPlanActive: true,
            employerPlanActive: true,
            professionalAvailability: true,
            clientHiringStatus: true,
            gcoinWallet: {
              select: {
                recipientId: true
              }
            }
          }
        },
        businessPage: {
          select: {
            id: true,
            ownerId: true,
            name: true,
            handle: true,
            slug: true,
            logoFileId: true
          }
        },
        club: {
          select: {
            id: true,
            name: true,
            slug: true,
            visibility: true,
            ownerId: true
          }
        },
        originalPost: {
          select: {
            id: true,
            title: true,
            content: true,
            author: {
              select: {
                name: true,
                username: true
              }
            },
            businessPage: {
              select: {
                name: true
              }
            }
          }
        },
        _count: {
          select: {
            earningEvents: true
          }
        }
      }
    });

    if (!post) {
      return res.status(404).json({ error: 'Post not found' });
    }
    if (post.club) {
      const membership = userId
        ? await prisma.clubMembership.findUnique({
            where: { clubId_userId: { clubId: post.club.id, userId } },
            select: { status: true, role: true }
          })
        : null;
      const canViewPrivateClubPost =
        normalizeCommunityClubVisibility(post.club.visibility) !== 'private' ||
        String(membership?.status || '').toLowerCase() === 'active' ||
        post.club.ownerId === userId ||
        String(viewer?.role || '').toLowerCase() === 'admin';
      if (!canViewPrivateClubPost) {
        return res.status(404).json({ error: 'Post not found' });
      }
    }
    if (userId && await hasUserBlockRelation(userId, post.authorId)) {
      return res.status(404).json({ error: 'Post not found' });
    }

    // Check if user liked this post
    let isLiked = false;
    if (userId) {
      const like = await prisma.gcoinEarningEvent.findFirst({
        where: {
          actorId: userId,
          eventType: 'like',
          postId: id
        }
      });
      isLiked = !!like;
    }

    const [reactionRows, commentRows, userReaction, dashGcoinTotal] = await Promise.all([
      prisma.communityPostReaction.groupBy({
        by: ['postId', 'type'],
        where: { postId: id },
        _count: { _all: true }
      }),
      prisma.communityPostComment.groupBy({
        by: ['postId'],
        where: { postId: id, status: 'active' },
        _count: { _all: true }
      }),
      userId ? prisma.communityPostReaction.findFirst({ where: { postId: id, userId } }) : Promise.resolve(null),
      getPostDashTotal(id)
    ]);
    const reactionMap = buildReactionSummary(reactionRows as any);
    const commentMap = buildCommentCounts(commentRows as any);
    const author = buildPostAuthorPayload(post.author as any, post.businessPage as any);

    let isFollowingAuthor = false;
    if (userId) {
      if (author.type === 'business' && post.businessPageId) {
        const pageFollow = await prisma.communityBusinessPageFollower.findFirst({
          where: { userId, pageId: post.businessPageId },
          select: { id: true }
        });
        isFollowingAuthor = Boolean(pageFollow);
      } else if (post.authorId !== userId) {
        const follow = await prisma.userFollow.findUnique({
          where: {
            followerId_followeeId: {
              followerId: userId,
              followeeId: post.authorId
            }
          },
          select: { id: true }
        });
        isFollowingAuthor = Boolean(follow);
      }
    }

    const transformed = {
      id: post.id,
      authorId: resolvePostAuthorIdentity(
        { authorId: post.authorId, businessPageId: post.businessPageId },
        author
      ).authorId,
      authorUserId: post.authorId,
      authorName: author.displayName,
      authorUsername: author.username,
      authorAvatar: author.avatarUrl,
      authorRecipientId: post.author.gcoinWallet?.recipientId || null,
      author: {
        id: author.id,
        username: author.username,
        displayName: author.displayName,
        avatarUrl: author.avatarUrl,
        type: author.type,
        businessSlug: author.businessSlug,
        isVerified: author.isVerified,
        isPro: author.isPro,
        ...publicProfileFlags(author)
      },
      viewer: {
        isFollowingAuthor
      },
      title: post.title,
      content: post.content,
      ...buildPostTranslationMetadata(post),
      ...serializePostPresentation(post),
      attachmentFileIds: post.attachments || [],
      attachments: await resolveAttachments(post.attachments || []),
      attachmentCaptions:
        post.attachmentCaptions && typeof post.attachmentCaptions === 'object' && !Array.isArray(post.attachmentCaptions)
          ? post.attachmentCaptions
          : {},
      tags: post.tags || [],
      mentions: post.mentions || [],
      topic: post.topic || null,
      location: post.location || null,
      visibility: post.visibility || 'public',
      graphicWarning: Boolean(post.graphicWarning),
      commentPolicy: post.commentPolicy || 'everyone',
      repostsEnabled: post.repostsEnabled !== false,
      businessPage: post.businessPage ? {
        id: post.businessPage.id,
        name: post.businessPage.name,
        handle: post.businessPage.handle,
        slug: post.businessPage.slug,
        logoFileId: post.businessPage.logoFileId || null
      } : null,
      club: post.club ? {
        id: post.club.id,
        name: post.club.name,
        slug: post.club.slug,
        visibility: normalizeCommunityClubVisibility(post.club.visibility)
      } : null,
      viewsCount: post.viewsCount,
      likesCount: post.likesCount,
      sharesCount: post.sharesCount,
      repostsCount: post.repostsCount,
      status: post.status,
      isPinned: post.isPinned,
      isHighlighted: post.isHighlighted,
      isAIEnhanced: Boolean(post.isAIEnhanced),
      dashGcoinTotal,
      aiInsightEnabled: Boolean(post.aiInsightEnabled),
      aiInsightGenerated: Boolean(post.aiInsightGenerated),
      aiInsightText: post.aiInsightText || null,
      aiScore: post.aiScore ?? null,
      videoIntegrityStatus: post.videoIntegrityStatus || 'clear',
      videoIntegrityMatchMethod: post.videoIntegrityMatchMethod || null,
      videoIntegrityMatchScore:
        typeof post.videoIntegrityMatchScore === 'number' ? post.videoIntegrityMatchScore : null,
      videoMonetizationBlocked: Boolean(post.videoMonetizationBlocked),
      offerTags: serializeContentOfferTags(post.offerTags),
      originalPostId: post.originalPostId || null,
      originalPost: serializePostOriginalPreview(post.originalPost),
      createdAt: post.createdAt.toISOString(),
      updatedAt: post.updatedAt.toISOString(),
      interactions: {
        views: post.viewsCount,
        likes: post.likesCount,
        shares: post.sharesCount,
        reposts: post.repostsCount,
        comments: commentMap.get(post.id) || 0,
        reactions: reactionMap.get(post.id) || {},
        dashGcoinTotal
      },
      userState: {
        liked: isLiked,
        reposted: false,
        reaction: userReaction?.type || null
      }
    };

    return res.json({ success: true, data: transformed });
  } catch (error: any) {
    console.error('Get post by ID error:', error);
    return res.status(500).json({ error: error.message });
  }
};

export const getCommunityTags = async (req: Request, res: Response) => {
  try {
    const q = normalizeTag(req.query?.q);
    const limitRaw = Number(req.query?.limit || 25);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(100, Math.trunc(limitRaw))) : 25;

    const posts = await prisma.communityPost.findMany({
      where: { status: 'active' },
      select: { tags: true, content: true },
      take: 1000
    });

    const counts = new Map<string, number>();
    posts.forEach((post) => {
      collectPostTags(post).forEach((tag) => {
        if (q && !tag.includes(q)) return;
        counts.set(tag, (counts.get(tag) || 0) + 1);
      });
    });

    const data = Array.from(counts.entries())
      .map(([slug, count]) => ({ slug, name: slug, count }))
      .sort((a, b) => b.count - a.count || a.slug.localeCompare(b.slug))
      .slice(0, limit);

    return res.json({ success: true, data });
  } catch (error: any) {
    console.error('Get community tags error:', error);
    return res.status(500).json({ success: false, error: error.message || 'Failed to load tags' });
  }
};

export const getCommunityTrendingTags = async (req: Request, res: Response) => {
  try {
    const limitRaw = Number(req.query?.limit || 12);
    const daysRaw = Number(req.query?.days || 7);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(50, Math.trunc(limitRaw))) : 12;
    const days = Number.isFinite(daysRaw) ? Math.max(1, Math.min(30, Math.trunc(daysRaw))) : 7;
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const posts = await prisma.communityPost.findMany({
      where: { status: 'active', createdAt: { gte: since } },
      select: {
        tags: true,
        content: true,
        viewsCount: true,
        likesCount: true,
        sharesCount: true,
        repostsCount: true
      },
      take: 1500
    });

    const stats = new Map<string, { postsCount: number; viewsCount: number; engagementCount: number }>();
    posts.forEach((post) => {
      const postTags = collectPostTags(post);
      const views = Number(post.viewsCount || 0);
      const engagement = Number(post.likesCount || 0) + Number(post.sharesCount || 0) + Number(post.repostsCount || 0);
      postTags.forEach((tag) => {
        const current = stats.get(tag) || { postsCount: 0, viewsCount: 0, engagementCount: 0 };
        current.postsCount += 1;
        current.viewsCount += views;
        current.engagementCount += engagement;
        stats.set(tag, current);
      });
    });

    const data = Array.from(stats.entries())
      .map(([slug, value]) => {
        const score = value.viewsCount * 0.2 + value.engagementCount * 1.0 + value.postsCount * 0.5;
        return {
          slug,
          name: slug,
          postsCount: value.postsCount,
          viewsCount: value.viewsCount,
          engagementCount: value.engagementCount,
          score: Number(score.toFixed(2))
        };
      })
      .sort((a, b) => b.score - a.score || b.engagementCount - a.engagementCount)
      .slice(0, limit);

    return res.json({ success: true, data });
  } catch (error: any) {
    console.error('Get community trending tags error:', error);
    return res.status(500).json({ success: false, error: error.message || 'Failed to load trending tags' });
  }
};

export const getUserMentions = async (req: Request, res: Response) => {
  try {
    const actorId = req.user?.id;
    if (!actorId) return res.status(401).json({ success: false, error: 'Unauthorized' });

    const qRaw = String(req.query.q || '').trim();
    const q = qRaw.replace(/^@+/, '');
    if (!q) return res.json({ success: true, data: [] });

    const clubId = String(req.query.clubId || req.query.communityId || '').trim() || null;
    const limitRaw = Number(req.query.limit || 12);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(30, Math.trunc(limitRaw))) : 12;

    // Phase 20.2.4: ranked autocomplete (followers, community members, specials).
    const data = await searchMentionUsers({
      actorId,
      query: q,
      clubId,
      limit
    });

    return res.json({ success: true, data });
  } catch (error: any) {
    console.error('Get user mentions error:', error);
    return res.status(500).json({ success: false, error: error.message || 'Failed to search users' });
  }
};

export const getCommunityPostsByTag = async (req: Request, res: Response) => {
  try {
    const slug = normalizeTag(req.params?.slug);
    if (!slug) return res.status(400).json({ success: false, error: 'Invalid tag slug' });

    const limitRaw = Number(req.query?.limit || 20);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(100, Math.trunc(limitRaw))) : 20;

    const posts = await prisma.communityPost.findMany({
      where: {
        status: 'active',
        OR: [
          { tags: { has: slug } },
          { tags: { has: slug.toLowerCase() } },
          { tags: { has: slug.toUpperCase() } }
        ]
      },
      include: {
        author: {
          select: {
            id: true,
            name: true,
            avatar: true,
            role: true,
            username: true,
            isVerified: true,
            kycStatus: true,
            freelancerPlanActive: true,
            employerPlanActive: true,
            professionalAvailability: true,
            clientHiringStatus: true
          }
        },
        businessPage: {
          select: {
            id: true,
            ownerId: true,
            name: true,
            handle: true,
            slug: true,
            logoFileId: true
          }
        }
      },
      orderBy: [{ isPinned: 'desc' }, { createdAt: 'desc' }],
      take: limit
    });

    const filtered = posts.filter((post) => collectPostTags(post).includes(slug));
    const data = await Promise.all(
      filtered.map(async (post) => {
        const author = buildPostAuthorPayload(post.author as any, post.businessPage as any);
        const authorIdentity = resolvePostAuthorIdentity(
          { authorId: post.authorId, businessPageId: post.businessPageId },
          author
        );
        return {
          id: post.id,
          authorId: authorIdentity.authorId,
          authorUserId: authorIdentity.authorUserId,
          authorName: author.displayName,
          authorUsername: author.username,
          authorAvatar: author.avatarUrl,
          author: {
            id: author.id,
            username: author.username,
            displayName: author.displayName,
            avatarUrl: author.avatarUrl,
            type: author.type,
            businessSlug: author.businessSlug,
            isVerified: author.isVerified,
            isPro: author.isPro,
            ...publicProfileFlags(author)
          },
          viewer: {
            isFollowingAuthor: false
          },
          title: post.title,
          content: post.content,
          ...buildPostTranslationMetadata(post),
          ...serializePostPresentation(post),
          attachmentFileIds: post.attachments || [],
          attachments: await resolveAttachments(post.attachments || []),
          attachmentCaptions:
            post.attachmentCaptions && typeof post.attachmentCaptions === 'object' && !Array.isArray(post.attachmentCaptions)
              ? post.attachmentCaptions
              : {},
          tags: post.tags || [],
          mentions: post.mentions || [],
          topic: post.topic || null,
          location: post.location || null,
          visibility: post.visibility || 'public',
          graphicWarning: Boolean(post.graphicWarning),
          commentPolicy: post.commentPolicy || 'everyone',
          viewsCount: post.viewsCount,
          likesCount: post.likesCount,
          sharesCount: post.sharesCount,
          repostsCount: post.repostsCount,
          status: post.status,
          isPinned: post.isPinned,
          isHighlighted: post.isHighlighted,
          isAIEnhanced: Boolean(post.isAIEnhanced),
          aiInsightEnabled: Boolean(post.aiInsightEnabled),
          aiInsightGenerated: Boolean(post.aiInsightGenerated),
          aiInsightText: post.aiInsightText || null,
          aiScore: post.aiScore ?? null,
          videoIntegrityStatus: post.videoIntegrityStatus || 'clear',
          videoIntegrityMatchMethod: post.videoIntegrityMatchMethod || null,
          videoIntegrityMatchScore:
            typeof post.videoIntegrityMatchScore === 'number' ? post.videoIntegrityMatchScore : null,
          videoMonetizationBlocked: Boolean(post.videoMonetizationBlocked),
          createdAt: post.createdAt.toISOString(),
          updatedAt: post.updatedAt.toISOString()
        };
      })
    );

    return res.json({ success: true, data: { tag: slug, items: data } });
  } catch (error: any) {
    console.error('Get community posts by tag error:', error);
    return res.status(500).json({ success: false, error: error.message || 'Failed to load posts for tag' });
  }
};

export const getPostTranslation = async (req: Request, res: Response) => {
  try {
    const postId = String(req.params.id || '').trim();
    if (!postId) {
      return res.status(400).json({ success: false, error: 'Post ID is required' });
    }

    const viewer = await resolveOptionalUserFromRequest(req);
    const userId = viewer?.id;
    const post = await prisma.communityPost.findUnique({
      where: { id: postId },
      select: { id: true, authorId: true, status: true }
    });

    if (!post || post.status === 'deleted') {
      return res.status(404).json({ success: false, error: 'Post not found' });
    }
    if (userId && (await hasUserBlockRelation(userId, post.authorId))) {
      return res.status(404).json({ success: false, error: 'Post not found' });
    }

    const requestedLocale =
      String(req.query.targetLocale || req.query.locale || req.header('x-scrolith-locale') || '').trim() ||
      String(req.header('accept-language') || '').split(',')[0].trim() ||
      'en';

    const translation = await translateCommunityPostForLocale(postId, requestedLocale);
    return res.json({ success: true, data: translation });
  } catch (error: any) {
    console.error('Get post translation error:', error);
    const message = String(error?.message || 'Failed to translate post');
    const normalized = message.toLowerCase();
    const status =
      normalized.includes('not found')
        ? 404
        : normalized.includes('disabled')
          ? 409
          : normalized.includes('not configured')
            ? 503
            : 500;
    return res.status(status).json({ success: false, error: message });
  }
};

// Create community post
export const createPost = async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const moderationGate = await checkAccountActionAllowed(userId, 'post', req.user?.role);
    if (!moderationGate.allowed) {
      return res.status(403).json({ error: moderationGate.message || 'Your account is restricted from posting.' });
    }

    const {
      title,
      content,
      attachments,
      attachmentFileIds,
      status = 'active',
      tags,
      mentions,
      visibility,
      graphicWarning,
      businessPageId,
      clubId: clubIdRaw,
      originalPostId,
      offerTags,
      topic,
      location,
      commentPolicy,
      isAIEnhanced,
      aiInsightEnabled,
      attachmentCaptions
    } = req.body;

    const normalizedTitle = String(title || '').trim();
    const normalizedContent = String(content || '').trim();
    const normalizedTags = Array.from(
      new Set([
        ...(Array.isArray(tags) ? tags.map((tag: any) => normalizeTag(tag)).filter(Boolean) : []),
        ...extractHashtags(normalizedContent)
      ])
    );

    const normalizedPolicy = normalizeCommentPolicy(commentPolicy);
    if (commentPolicy !== undefined && !normalizedPolicy) {
      return res.status(400).json({ error: 'Invalid comment policy' });
    }

    const explicitMentionUserIds = Array.isArray(mentions)
      ? mentions.map((value: any) => String(value || '').trim()).filter(Boolean)
      : [];
    const explicitMentionUsers = explicitMentionUserIds.length
      ? await prisma.user.findMany({
          where: { id: { in: explicitMentionUserIds } },
          select: { id: true }
        })
      : [];
    const mentionedUsersByUsername = await resolveMentionedUserIds(extractMentionUsernames(normalizedContent));
    const rawMentionUserIds = Array.from(
      new Set([...explicitMentionUsers.map((user) => user.id), ...mentionedUsersByUsername.map((user) => user.id)])
    ).filter((mentionedUserId) => mentionedUserId !== userId);
    const normalizedMentionUserIds = await filterMentionTargetsForActor(userId, rawMentionUserIds);

    let resolvedBusinessPageId: string | null = businessPageId || null;
    let resolvedClubId: string | null = String(clubIdRaw || '').trim() || null;
    if (resolvedBusinessPageId) {
      const page = await prisma.communityBusinessPage.findUnique({ where: { id: resolvedBusinessPageId } });
      if (!page) return res.status(404).json({ error: 'Business page not found' });
      if (String(page.status || 'active').toLowerCase() !== 'active') {
        return res.status(403).json({ error: 'Only active business pages can publish posts' });
      }
      const isOwner = page.ownerId === userId;
      if (!isOwner && req.user?.role !== 'ADMIN') {
        return res.status(403).json({ error: 'Not authorized to post for this page' });
      }
    }

    let resolvedClubVisibility: 'public' | 'private' | null = null;
    if (resolvedClubId) {
      const club = await prisma.communityClub.findFirst({
        where: { OR: [{ id: resolvedClubId }, { slug: resolvedClubId }], status: 'active' as any },
        select: {
          id: true,
          ownerId: true,
          visibility: true,
          joinMode: true,
          postPermission: true
        }
      });
      if (!club) return res.status(404).json({ error: 'Group not found' });
      resolvedClubId = club.id;
      resolvedClubVisibility = normalizeCommunityClubVisibility(club.visibility);
      const membership = await prisma.clubMembership.findUnique({
        where: { clubId_userId: { clubId: club.id, userId } },
        select: { role: true, status: true }
      });
      const isManager =
        String(req.user?.role || '').toLowerCase() === 'admin' ||
        club.ownerId === userId ||
        ['owner', 'moderator'].includes(String(membership?.role || '').toLowerCase());
      const isActiveMember = String(membership?.status || '').toLowerCase() === 'active';
      if (resolvedClubVisibility === 'private' && !isActiveMember && !isManager) {
        return res.status(403).json({ error: 'You must join this private group before posting.' });
      }
      const postPermission = normalizeCommunityClubPostPermission(club.postPermission);
      if (postPermission === 'admins' && !isManager) {
        return res.status(403).json({ error: 'Only group admins or moderators can post in this group.' });
      }
      if (postPermission === 'members' && !isActiveMember && !isManager) {
        return res.status(403).json({ error: 'Only approved group members can post in this group.' });
      }
    }

    const normalizedOfferTags = await resolveSubmittedContentOfferTags(
      offerTags ?? req.body?.offer_tags,
      {
        actorUserId: userId,
        actorRole: req.user?.role,
        contentType: 'post',
        businessPageId: resolvedBusinessPageId
      }
    );

    const normalizedAttachmentIds = await resolveValidatedAttachmentIds(
      [attachmentFileIds, attachments],
      { userId, role: req.user?.role }
    );
    const normalizedAttachmentCaptions = normalizeAttachmentCaptions(attachmentCaptions, normalizedAttachmentIds);
    let videoIntegrity;
    try {
      videoIntegrity = await assessVideoIntegrityByAttachments(normalizedAttachmentIds, userId);
    } catch (integrityError) {
      // Never block post create on integrity pipeline failures (e.g. remote media not on local disk).
      console.warn('[community.createPost] video integrity assessment failed', integrityError);
      videoIntegrity = {
        fingerprint: null,
        status: 'clear' as const,
        monetizationBlocked: false,
        matchedContentId: null,
        matchedOwnerId: null,
        reason: null,
        matchMethod: null,
        matchScore: null
      };
    }

    const postAiSettings = await resolvePostAiSettings();
    const explicitInsightPreference = typeof aiInsightEnabled === 'boolean' ? aiInsightEnabled : undefined;
    const shouldEnableAiInsight = decidePostInsightEnabled({
      explicitEnabled: explicitInsightPreference,
      settings: postAiSettings
    });

    if (!normalizedTitle && !normalizedContent && !normalizedAttachmentIds.length) {
      return res.status(400).json({ error: 'Add text or at least one attachment' });
    }

    // No hard word/character cap on post body — Text column supports long-form posts.
    const presentationNormalized = normalizePostPresentationInput(req.body, {
      hasAttachments: normalizedAttachmentIds.length > 0
    });

    const post = await prisma.communityPost.create({
      data: {
        authorId: userId,
        title: normalizedTitle || null,
        content: normalizedContent,
        attachments: normalizedAttachmentIds,
        attachmentCaptions: normalizedAttachmentCaptions,
        offerTags: normalizedOfferTags.length ? normalizedOfferTags : null,
        ...(presentationNormalized !== undefined
          ? { presentation: presentationNormalized }
          : {}),
        tags: normalizedTags,
        mentions: normalizedMentionUserIds,
        topic: topic || null,
        location: location || null,
        visibility: visibility || (resolvedClubVisibility === 'private' ? 'private' : 'public'),
        graphicWarning: Boolean(graphicWarning),
        commentPolicy: normalizedPolicy || 'everyone',
        isAIEnhanced: Boolean(isAIEnhanced),
        aiInsightEnabled: shouldEnableAiInsight,
        aiInsightGenerated: false,
        aiInsightText: null,
        ...buildVideoIntegrityUpdate(videoIntegrity),
        businessPageId: resolvedBusinessPageId,
        clubId: resolvedClubId,
        originalPostId: originalPostId || null,
        status: status
      },
      include: {
        author: {
          select: {
            id: true,
            name: true,
            avatar: true,
            role: true,
            username: true,
            isVerified: true,
            kycStatus: true,
            freelancerPlanActive: true,
            employerPlanActive: true,
            professionalAvailability: true,
            clientHiringStatus: true,
            gcoinWallet: {
              select: {
                recipientId: true
              }
            }
          }
        },
        businessPage: {
          select: {
            id: true,
            name: true,
            handle: true,
            slug: true,
            logoFileId: true
          }
        },
        club: {
          select: {
            id: true,
            name: true,
            slug: true,
            visibility: true,
            ownerId: true
          }
        },
        originalPost: {
          select: {
            id: true,
            title: true,
            content: true,
            author: {
              select: {
                name: true,
                username: true
              }
            },
            businessPage: {
              select: {
                name: true
              }
            }
          }
        }
      }
    });

    try {
      await syncFileUsages('community_post', post.id, post.attachments || [], 'Community Post Media');
    } catch (e) {}
    try {
      const translationUpdated = await upsertCommunityPostLanguageMetadata(post.id, post.title, post.content);
      if (translationUpdated) {
        (post as any).sourceLanguage = translationUpdated.sourceLanguage;
        (post as any).sourceLanguageConfidence = translationUpdated.sourceLanguageConfidence;
        (post as any).contentHash = translationUpdated.contentHash;
        (post as any).translationVersion = translationUpdated.translationVersion;
      }
    } catch (error) {
      console.warn('[community.createPost] language metadata update failed', error);
    }

    const io = getAppIo(req);
    const author = buildPostAuthorPayload(post.author as any, post.businessPage as any);
    const authorIdentity = resolvePostAuthorIdentity(
      { authorId: post.authorId, businessPageId: post.businessPageId },
      author
    );

    const payload = {
      id: post.id,
      authorId: authorIdentity.authorId,
      authorUserId: authorIdentity.authorUserId,
      authorName: author.displayName,
      authorUsername: author.username,
      authorAvatar: author.avatarUrl,
      authorRecipientId: post.author.gcoinWallet?.recipientId || null,
      author: {
        id: author.id,
        username: author.username,
        displayName: author.displayName,
        avatarUrl: author.avatarUrl,
        type: author.type,
        businessSlug: author.businessSlug,
        isVerified: author.isVerified,
        isPro: author.isPro,
        ...publicProfileFlags(author)
      },
      club: post.club
        ? {
            id: post.club.id,
            name: post.club.name,
            slug: post.club.slug,
            visibility: normalizeCommunityClubVisibility(post.club.visibility)
          }
        : null,
      viewer: {
        isFollowingAuthor: false
      },
      title: post.title,
      content: post.content,
      ...buildPostTranslationMetadata(post),
      ...serializePostPresentation(post),
      attachmentFileIds: post.attachments || [],
      attachments: await resolveAttachments(post.attachments || []),
      attachmentCaptions:
        post.attachmentCaptions && typeof post.attachmentCaptions === 'object' && !Array.isArray(post.attachmentCaptions)
          ? post.attachmentCaptions
          : {},
      tags: post.tags || [],
      mentions: post.mentions || [],
      topic: post.topic || null,
      location: post.location || null,
      visibility: post.visibility || 'public',
      graphicWarning: Boolean((post as any).graphicWarning),
      commentPolicy: post.commentPolicy || 'everyone',
      repostsEnabled: post.repostsEnabled !== false,
      businessPage: post.businessPage
        ? {
            id: post.businessPage.id,
            name: post.businessPage.name,
            handle: post.businessPage.handle,
            slug: post.businessPage.slug,
            logoFileId: post.businessPage.logoFileId || null
          }
        : null,
      viewsCount: 0,
      likesCount: 0,
      sharesCount: 0,
      repostsCount: 0,
      status: post.status,
      isPinned: post.isPinned,
      isHighlighted: post.isHighlighted,
      isAIEnhanced: Boolean(post.isAIEnhanced),
      dashGcoinTotal: 0,
      aiInsightEnabled: Boolean(post.aiInsightEnabled),
      aiInsightGenerated: Boolean(post.aiInsightGenerated),
      aiInsightText: post.aiInsightText || null,
      aiScore: post.aiScore ?? null,
      videoIntegrityStatus: post.videoIntegrityStatus || 'clear',
      videoIntegrityMatchMethod: post.videoIntegrityMatchMethod || null,
      videoIntegrityMatchScore:
        typeof post.videoIntegrityMatchScore === 'number' ? post.videoIntegrityMatchScore : null,
      videoMonetizationBlocked: Boolean(post.videoMonetizationBlocked),
      offerTags: serializeContentOfferTags(post.offerTags),
      originalPostId: post.originalPostId || null,
      originalPost: serializePostOriginalPreview(post.originalPost),
      createdAt: post.createdAt.toISOString(),
      updatedAt: post.updatedAt.toISOString(),
      interactions: {
        views: 0,
        likes: 0,
        shares: 0,
        reposts: 0,
        dashGcoinTotal: 0
      },
      userState: {
        liked: false,
        reposted: false
      }
    };

    try {
      io?.emit('community:post_created', { post: payload });
    } catch (e) {
      console.error('Socket emit error (post_created):', e);
    }
    try { realtime.emitToPost(post.id, 'community:post_created', { post: payload }); } catch (e) {}
    try {
      processContractedEvent(
        {
          type: 'post.created',
          postId: post.id,
          entityType: 'post',
          entityId: post.id,
          actorId: userId
        },
        { producer: 'community.createPost' }
      );
    } catch (e) {
      try {
        emitPlatformIntelligenceEvent({
          type: 'post.created',
          postId: post.id,
          entityType: 'post',
          entityId: post.id,
          actorId: userId
        });
      } catch {}
    }

    if (shouldEnableAiInsight) {
      queuePostInsightGeneration({
        postId: post.id,
        app: req.app,
        actor: {
          id: userId,
          role: req.user?.role || 'user',
          scope:
            req.user?.role === 'ADMIN' || req.user?.role === 'MODERATOR'
              ? 'admin'
              : 'user',
          isAdmin: req.user?.role === 'ADMIN',
          ipAddress: getTrustedClientIp(req) || null,
          userAgent: req.headers['user-agent']?.toString() || null
        }
      });
    }

    try {
      const actorName = author.displayName || 'Someone';
      const postSnippet = buildSnippet(post.title || post.content || '', 100);

      if (normalizedMentionUserIds.length) {
        const mentionedRecipientIds = await filterRecipientsForNotification('mention_post', normalizedMentionUserIds);
        for (const mentionedUserId of mentionedRecipientIds) {
          const canView = await canUserViewPostForNotification(
            {
              authorId: post.authorId,
              visibility: post.visibility,
              mentions: post.mentions
            },
            mentionedUserId
          );
          if (!canView) continue;

          await createEngagementNotification({
            recipientId: mentionedUserId,
            actorId: userId,
            type: 'mention_post',
            title: 'You were mentioned',
            message: `${actorName} mentioned you in a post.`,
            actionUrl: `/post/${post.id}?mention=${encodeURIComponent(mentionedUserId)}`,
            metadata: {
              postId: post.id,
              commentId: null,
              actorId: userId,
              mentionedUserId,
              snippet: postSnippet
            },
            skipRecipientChecks: true
          });
        }
      }

      if ((post.status || 'active') === 'active') {
        const targetType = post.businessPageId ? 'page' : 'user';
        const targetId = post.businessPageId ? post.businessPageId : userId;

        // Default: followers of the author/page receive post notifications unless they've explicitly muted.
        const followerIds =
          targetType === 'page'
            ? (
                await prisma.communityBusinessPageFollower.findMany({
                  where: { pageId: targetId },
                  select: { userId: true }
                })
              )
                .map((row) => row.userId)
                .filter((id): id is string => Boolean(id))
            : (
                await prisma.userFollow.findMany({
                  where: { followeeId: userId },
                  select: { followerId: true }
                })
              )
                .map((follow) => follow.followerId)
                .filter((id): id is string => Boolean(id));

        const followerSet = new Set<string>(followerIds.filter((id) => id !== userId));

        // Per-target overrides (enabled=true means explicit opt-in, enabled=false means explicit mute).
        const prefs = await prisma.communityNotificationSubscription.findMany({
          where: { targetType, targetId },
          select: { userId: true, enabled: true }
        });
        const prefEnabledByUserId = new Map<string, boolean>(
          prefs.map((row) => [row.userId, row.enabled !== false])
        );

        const recipientSet = new Set<string>();

        // Followers default to enabled unless they explicitly muted.
        followerSet.forEach((followerId) => {
          const enabled = prefEnabledByUserId.get(followerId);
          if (enabled === false) return;
          recipientSet.add(followerId);
        });

        // Explicit opt-ins (even if not following).
        prefs.forEach((row) => {
          if (!row.userId || row.userId === userId) return;
          if (row.enabled === false) return;
          recipientSet.add(row.userId);
        });

        const visibility = String(post.visibility || 'public').toLowerCase();
        const mentionSet = new Set((Array.isArray(post.mentions) ? post.mentions : []).map((id) => String(id)));
        const canView = (recipientId: string) => {
          if (!recipientId || recipientId === userId) return false;
          if (visibility === 'public' || visibility === 'network') return true;
          if (visibility === 'private') return false;
          if (visibility === 'custom') return mentionSet.has(recipientId);
          // Default fallback: followers-only visibility for all other values.
          return followerSet.has(recipientId);
        };

        const candidateRecipientIds = Array.from(recipientSet).filter(canView);
        const recipientIds = await filterRecipientsForNotification('followed_new_post', candidateRecipientIds);
        const message = postSnippet ? `${actorName} posted: "${postSnippet}"` : `${actorName} posted a new update.`;

        for (let i = 0; i < recipientIds.length; i += NOTIFICATION_BATCH_SIZE) {
          const batch = recipientIds.slice(i, i + NOTIFICATION_BATCH_SIZE);
          await Promise.all(
            batch.map((recipientId) =>
              createEngagementNotification({
                recipientId,
                actorId: userId,
                type: 'followed_new_post',
                title: 'New post',
                message,
                actionUrl: `/post/${post.id}`,
                metadata: {
                  postId: post.id,
                  authorId: userId,
                  businessPageId: post.businessPageId || null,
                  targetType,
                  targetId,
                  snippet: postSnippet
                },
                dedupeWindowMinutes: 30,
                dedupeMetaKeys: ['targetType', 'targetId'],
                skipRecipientChecks: true
              })
            )
          );
        }
      }
    } catch (notifyError) {
      console.warn('[community.createPost] notification fanout failed', notifyError);
    }

    void ensureTopics([topic, ...normalizedTags], 'community_post').catch((topicError) => {
      console.warn('[community.createPost] ensureTopics failed', topicError);
    });

    return res.json({ success: true, data: payload });
  } catch (error: any) {
    console.error('Create post error:', error);
    const status = Number(error?.statusCode || 500);
    return res.status(status).json({ error: error?.message || 'Failed to create post' });
  }
};

// Update community post
export const updatePost = async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const { id } = req.params;
    const {
      title,
      content,
      attachments,
      attachmentFileIds,
      status,
      tags,
      mentions,
      visibility,
      graphicWarning,
      topic,
      location,
      commentPolicy,
      repostsEnabled,
      offerTags,
      isPinned,
      isHighlighted,
      isAIEnhanced,
      aiInsightEnabled,
      regenerateAiInsight,
      attachmentCaptions
    } = req.body;

    const post = await prisma.communityPost.findUnique({
      where: { id }
    });

    if (!post) {
      return res.status(404).json({ error: 'Post not found' });
    }

    // Check permissions: owner or admin/moderator
    if (post.authorId !== userId && req.user?.role !== 'ADMIN' && req.user?.role !== 'MODERATOR') {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const updateData: any = {};
    if (title !== undefined) updateData.title = title;
    if (content !== undefined) updateData.content = content.trim();
    const attachmentsProvided = attachments !== undefined || attachmentFileIds !== undefined;
    if (attachmentsProvided) {
      updateData.attachments = await resolveValidatedAttachmentIds(
        [attachmentFileIds, attachments],
        { userId, role: req.user?.role }
      );
      updateData.attachmentCaptions = normalizeAttachmentCaptions(
        attachmentCaptions ?? post.attachmentCaptions,
        updateData.attachments
      );
      Object.assign(updateData, buildVideoIntegrityUpdate(await assessVideoIntegrityByAttachments(updateData.attachments, userId)));
    } else if (attachmentCaptions !== undefined) {
      updateData.attachmentCaptions = normalizeAttachmentCaptions(attachmentCaptions, post.attachments || []);
    }
    const nextAttachmentCount = Array.isArray(updateData.attachments)
      ? updateData.attachments.length
      : Array.isArray(post.attachments)
        ? post.attachments.length
        : 0;
    const presentationUpdate = normalizePostPresentationInput(req.body, {
      hasAttachments: nextAttachmentCount > 0
    });
    if (presentationUpdate !== undefined) {
      updateData.presentation = presentationUpdate;
    }
    const nextContent =
      updateData.content !== undefined ? String(updateData.content || '') : String(post.content || '');
    const aiRelevantContentChanged = updateData.title !== undefined || updateData.content !== undefined;

    if (tags !== undefined || updateData.content !== undefined) {
      const explicit = tags !== undefined
        ? (Array.isArray(tags) ? tags : [])
        : (Array.isArray(post.tags) ? post.tags : []);
      updateData.tags = Array.from(
        new Set([
          ...explicit.map((tag: any) => normalizeTag(tag)).filter(Boolean),
          ...extractHashtags(nextContent)
        ])
      );
    }

    if (mentions !== undefined || updateData.content !== undefined) {
      const explicitMentionIds = Array.isArray(mentions)
        ? mentions.map((value: any) => String(value || '').trim()).filter(Boolean)
        : (Array.isArray(post.mentions) ? post.mentions.map((value) => String(value || '').trim()).filter(Boolean) : []);

      const explicitMentionUsers = explicitMentionIds.length
        ? await prisma.user.findMany({
            where: { id: { in: explicitMentionIds } },
            select: { id: true }
          })
        : [];

      const mentionedUsersByUsername = await resolveMentionedUserIds(extractMentionUsernames(nextContent));

      const rawMentionUserIds = Array.from(
        new Set([
          ...explicitMentionUsers.map((user) => user.id),
          ...mentionedUsersByUsername.map((user) => user.id)
        ])
      ).filter((mentionedUserId) => mentionedUserId && mentionedUserId !== userId);

      updateData.mentions = await filterMentionTargetsForActor(userId, rawMentionUserIds);
    }
    if (visibility !== undefined) updateData.visibility = visibility;
    if (graphicWarning !== undefined) updateData.graphicWarning = Boolean(graphicWarning);
    if (topic !== undefined) updateData.topic = topic;
    if (location !== undefined) updateData.location = location;
    if (commentPolicy !== undefined) {
      const normalizedPolicy = normalizeCommentPolicy(commentPolicy);
      if (!normalizedPolicy) {
        return res.status(400).json({ error: 'Invalid comment policy' });
      }
      updateData.commentPolicy = normalizedPolicy;
    }
    if (offerTags !== undefined || req.body?.offer_tags !== undefined) {
      const normalizedOfferTags = await resolveSubmittedContentOfferTags(
        offerTags ?? req.body?.offer_tags,
        {
          actorUserId: userId,
          actorRole: req.user?.role,
          contentType: 'post',
          businessPageId: post.businessPageId
        }
      );
      updateData.offerTags = normalizedOfferTags.length ? normalizedOfferTags : null;
    }
    if (repostsEnabled !== undefined) {
      updateData.repostsEnabled = Boolean(repostsEnabled);
    }
    if (isPinned !== undefined) {
      const pinValue = Boolean(isPinned);
      if (pinValue && !post.isPinned) {
        const pinnedCount = await prisma.communityPost.count({
          where: {
            authorId: post.authorId,
            status: 'active',
            isPinned: true,
            NOT: { id }
          }
        });
        if (pinnedCount >= MAX_PINNED_HIGHLIGHTED_POSTS) {
          return res.status(400).json({ error: 'You can pin a maximum of 3 posts' });
        }
      }
      updateData.isPinned = pinValue;
    }
    if (isHighlighted !== undefined) {
      const highlightValue = Boolean(isHighlighted);
      if (highlightValue && !post.isHighlighted) {
        const highlightedCount = await prisma.communityPost.count({
          where: {
            authorId: post.authorId,
            status: 'active',
            isHighlighted: true,
            NOT: { id }
          }
        });
        if (highlightedCount >= MAX_PINNED_HIGHLIGHTED_POSTS) {
          return res.status(400).json({ error: 'You can highlight a maximum of 3 posts' });
        }
      }
      updateData.isHighlighted = highlightValue;
    }
    if (isAIEnhanced !== undefined) {
      updateData.isAIEnhanced = Boolean(isAIEnhanced);
    }
    if (status !== undefined && (req.user?.role === 'ADMIN' || req.user?.role === 'MODERATOR')) {
      updateData.status = status;
    }

    const isPrivileged = req.user?.role === 'ADMIN' || req.user?.role === 'MODERATOR';
    let shouldQueueAiInsight = false;
    if (aiInsightEnabled !== undefined) {
      const nextAiInsightEnabled = Boolean(aiInsightEnabled);
      updateData.aiInsightEnabled = nextAiInsightEnabled;
      if (nextAiInsightEnabled) {
        if (!post.aiInsightEnabled || aiRelevantContentChanged || !post.aiInsightGenerated) {
          shouldQueueAiInsight = true;
          updateData.aiInsightGenerated = false;
          updateData.aiInsightText = null;
          updateData.aiScore = null;
        }
      } else if (post.aiInsightEnabled || post.aiInsightGenerated || post.aiInsightText || post.aiScore !== null) {
        updateData.aiInsightGenerated = false;
        updateData.aiInsightText = null;
        updateData.aiScore = null;
      }
    } else if (aiRelevantContentChanged && post.aiInsightEnabled) {
      shouldQueueAiInsight = true;
      updateData.aiInsightGenerated = false;
      updateData.aiInsightText = null;
      updateData.aiScore = null;
    }
    if (Boolean(regenerateAiInsight) && isPrivileged) {
      shouldQueueAiInsight = true;
      updateData.aiInsightGenerated = false;
      updateData.aiInsightText = null;
      updateData.aiScore = null;
    }

    const updated = await prisma.communityPost.update({
      where: { id },
      data: updateData,
      include: {
        author: {
          select: {
            id: true,
            name: true,
            avatar: true,
            role: true,
            username: true,
            isVerified: true,
            kycStatus: true,
            freelancerPlanActive: true,
            employerPlanActive: true,
            professionalAvailability: true,
            clientHiringStatus: true,
            gcoinWallet: {
              select: {
                recipientId: true
              }
            }
          }
        },
        businessPage: {
          select: {
            id: true,
            ownerId: true,
            name: true,
            handle: true,
            slug: true,
            logoFileId: true
          }
        },
        originalPost: {
          select: {
            id: true,
            title: true,
            content: true,
            author: {
              select: {
                name: true,
                username: true
              }
            },
            businessPage: {
              select: {
                name: true
              }
            }
          }
        }
      }
    });

    if (attachmentsProvided) {
      try { await syncFileUsages('community_post', updated.id, updated.attachments || [], 'Community Post Media'); } catch (e) {}
    }
    try {
      const translationUpdated = await upsertCommunityPostLanguageMetadata(updated.id, updated.title, updated.content);
      if (translationUpdated) {
        (updated as any).sourceLanguage = translationUpdated.sourceLanguage;
        (updated as any).sourceLanguageConfidence = translationUpdated.sourceLanguageConfidence;
        (updated as any).contentHash = translationUpdated.contentHash;
        (updated as any).translationVersion = translationUpdated.translationVersion;
      }
    } catch (error) {
      console.warn('[community.updatePost] language metadata update failed', error);
    }

    const io = getAppIo(req);
    const author = buildPostAuthorPayload(updated.author as any, updated.businessPage as any);
    const authorIdentity = resolvePostAuthorIdentity(
      { authorId: updated.authorId, businessPageId: updated.businessPageId },
      author
    );
    const dashGcoinTotal = await getPostDashTotal(updated.id);

    const payload = {
      id: updated.id,
      authorId: authorIdentity.authorId,
      authorUserId: authorIdentity.authorUserId,
      authorName: author.displayName,
      authorUsername: author.username,
      authorAvatar: author.avatarUrl,
      authorRecipientId: updated.author.gcoinWallet?.recipientId || null,
      author: {
        id: author.id,
        username: author.username,
        displayName: author.displayName,
        avatarUrl: author.avatarUrl,
        type: author.type,
        businessSlug: author.businessSlug,
        isVerified: author.isVerified,
        isPro: author.isPro,
        ...publicProfileFlags(author)
      },
      viewer: {
        isFollowingAuthor: false
      },
      title: updated.title,
      content: updated.content,
      ...buildPostTranslationMetadata(updated),
      ...serializePostPresentation(updated),
      attachmentFileIds: updated.attachments || [],
      attachments: await resolveAttachments(updated.attachments || []),
      attachmentCaptions:
        updated.attachmentCaptions && typeof updated.attachmentCaptions === 'object' && !Array.isArray(updated.attachmentCaptions)
          ? updated.attachmentCaptions
          : {},
      tags: updated.tags || [],
      mentions: updated.mentions || [],
      topic: updated.topic || null,
      location: updated.location || null,
      visibility: updated.visibility || 'public',
      graphicWarning: Boolean(updated.graphicWarning),
      commentPolicy: updated.commentPolicy || 'everyone',
      repostsEnabled: updated.repostsEnabled !== false,
      businessPage: updated.businessPage ? {
        id: updated.businessPage.id,
        name: updated.businessPage.name,
        handle: updated.businessPage.handle,
        slug: updated.businessPage.slug,
        logoFileId: updated.businessPage.logoFileId || null
      } : null,
      viewsCount: updated.viewsCount,
      likesCount: updated.likesCount,
      sharesCount: updated.sharesCount,
      repostsCount: updated.repostsCount,
      status: updated.status,
      isPinned: updated.isPinned,
      isHighlighted: updated.isHighlighted,
      isAIEnhanced: Boolean(updated.isAIEnhanced),
      dashGcoinTotal,
      aiInsightEnabled: Boolean(updated.aiInsightEnabled),
      aiInsightGenerated: Boolean(updated.aiInsightGenerated),
      aiInsightText: updated.aiInsightText || null,
      aiScore: updated.aiScore ?? null,
      videoIntegrityStatus: updated.videoIntegrityStatus || 'clear',
      videoIntegrityMatchMethod: updated.videoIntegrityMatchMethod || null,
      videoIntegrityMatchScore:
        typeof updated.videoIntegrityMatchScore === 'number' ? updated.videoIntegrityMatchScore : null,
      videoMonetizationBlocked: Boolean(updated.videoMonetizationBlocked),
      offerTags: serializeContentOfferTags(updated.offerTags),
      originalPostId: updated.originalPostId || null,
      originalPost: serializePostOriginalPreview(updated.originalPost),
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
      interactions: {
        views: updated.viewsCount,
        likes: updated.likesCount,
        shares: updated.sharesCount,
        reposts: updated.repostsCount,
        dashGcoinTotal
      },
      userState: {
        liked: false,
        reposted: false
      }
    };

    if (updateData.content !== undefined || updateData.mentions !== undefined) {
      try {
        const mentionedUsersByUsername = await resolveMentionedUserIds(
          extractMentionUsernames(String(updated.content || ''))
        );
        const explicitMentionIds = Array.isArray(updated.mentions)
          ? updated.mentions.map((entry) => String(entry || '').trim()).filter(Boolean)
          : [];
        const rawMentionUserIds = Array.from(
          new Set([
            ...explicitMentionIds,
            ...mentionedUsersByUsername.map((entry) => String(entry.id || '').trim())
          ])
        ).filter((id) => id && id !== userId);
        const normalizedMentionUserIds = await filterMentionTargetsForActor(userId, rawMentionUserIds);

        const mentionRecipients = await filterRecipientsForNotification('mention_post', normalizedMentionUserIds);
        const snippet = buildSnippet(updated.title || updated.content || '', 100);
        for (const recipientId of mentionRecipients) {
          const canView = await canUserViewPostForNotification(
            {
              authorId: updated.authorId,
              visibility: updated.visibility,
              mentions: updated.mentions || []
            },
            recipientId
          );
          if (!canView) continue;
          await createEngagementNotification({
            recipientId,
            actorId: userId,
            type: 'mention_post',
            title: 'You were mentioned',
            message: `${author.displayName || 'Someone'} mentioned you in a post.`,
            actionUrl: `/post/${updated.id}?mention=${encodeURIComponent(recipientId)}`,
            metadata: {
              postId: updated.id,
              commentId: null,
              actorId: userId,
              mentionedUserId: recipientId,
              snippet
            },
            dedupeWindowMinutes: 10,
            dedupeMetaKeys: ['postId', 'mentionedUserId']
          });
        }
      } catch (notifyError) {
        console.warn('[community.updatePost] mention notification failed', notifyError);
      }
    }

    try {
      io?.emit('community:post_updated', { post: payload });
    } catch (e) {
      console.error('Socket emit error (post_updated):', e);
    }
    try { realtime.emitToPost(updated.id, 'community:post_updated', { post: payload }); } catch (e) {}

    if (updated.aiInsightEnabled && (shouldQueueAiInsight || !updated.aiInsightGenerated)) {
      queuePostInsightGeneration({
        postId: updated.id,
        app: req.app,
        force: Boolean(regenerateAiInsight),
        actor: {
          id: userId,
          role: req.user?.role || 'user',
          scope: isPrivileged ? 'admin' : 'user',
          isAdmin: req.user?.role === 'ADMIN',
          ipAddress: getTrustedClientIp(req) || null,
          userAgent: req.headers['user-agent']?.toString() || null
        }
      });
    }

    void ensureTopics(
      [
        updateData.topic !== undefined ? updateData.topic : updated.topic,
        ...(Array.isArray(updateData.tags) ? updateData.tags : Array.isArray(updated.tags) ? updated.tags : [])
      ],
      'community_post'
    ).catch((topicError) => {
      console.warn('[community.updatePost] ensureTopics failed', topicError);
    });

    return res.json({ success: true, data: payload });
  } catch (error: any) {
    console.error('Update post error:', error);
    const status = Number(error?.statusCode || 500);
    return res.status(status).json({ error: error?.message || 'Failed to update post' });
  }
};

// Delete community post
export const deletePost = async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const { id } = req.params;

    const post = await prisma.communityPost.findUnique({
      where: { id }
    });

    if (!post) {
      return res.status(404).json({ error: 'Post not found' });
    }

    // Check permissions: owner or admin/moderator
    if (post.authorId !== userId && req.user?.role !== 'ADMIN' && req.user?.role !== 'MODERATOR') {
      return res.status(403).json({ error: 'Forbidden' });
    }

    // Soft delete: set status to 'deleted' instead of actually deleting
    await prisma.communityPost.update({
      where: { id },
      data: { status: 'deleted', isPinned: false, isHighlighted: false }
    });
    try { await removeUsage('community_post', id); } catch (e) {}

    const io = getAppIo(req);

    try {
      io?.emit('community:post_deleted', { postId: id });
    } catch (e) {
      console.error('Socket emit error (post_deleted):', e);
    }
    try { realtime.emitToPost(id, 'community:post_deleted', { postId: id }); } catch (e) {}

    return res.json({ success: true });
  } catch (error: any) {
    console.error('Delete post error:', error);
    return res.status(500).json({ error: error.message });
  }
};

// Create a reaction on a community post
export const createPostReaction = async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ success: false, error: 'Unauthorized' });
    const moderationGate = await checkAccountActionAllowed(userId, 'react', req.user?.role);
    if (!moderationGate.allowed) {
      return res.status(403).json({ success: false, error: moderationGate.message || 'Your account is restricted from reacting.' });
    }
    const postId = req.params.id;
    const type = (req.body?.type || '').toString().trim().toLowerCase();
    if (!postId || !type) return res.status(400).json({ success: false, error: 'Missing reaction type' });
    try {
      const cfg = await prisma.appSetting.findUnique({ where: { scope: 'community_reactions' } });
      const data = (cfg?.data as any) || {};
      const reactions = data?.reactions || data?.allowed || [];
      if (Array.isArray(reactions) && reactions.length) {
        const enabled = reactions.find((r: any) => {
          const key = String(r?.key || r?.id || r?.type || '').trim().toLowerCase();
          return key === type && r?.enabled !== false;
        });
        if (!enabled) return res.status(400).json({ success: false, error: 'Reaction type not allowed' });
      }
    } catch (e) {}

    const post = await prisma.communityPost.findUnique({
      where: { id: postId },
      select: { id: true, authorId: true, title: true, content: true, status: true }
    });
    if (!post || post.status === 'deleted') {
      return res.status(404).json({ success: false, error: 'Post not found' });
    }
    if (await hasUserBlockRelation(userId, post.authorId)) {
      return res.status(403).json({ success: false, error: 'Interaction is not allowed for this post' });
    }

    let isSameReaction = false;
    await prisma.$transaction(async (tx) => {
      const existingRows = await tx.communityPostReaction.findMany({
        where: { postId, userId },
        orderBy: { createdAt: 'asc' },
        select: { id: true, type: true }
      });

      const [primary, ...duplicates] = existingRows;
      if (duplicates.length) {
        await tx.communityPostReaction.deleteMany({
          where: { id: { in: duplicates.map((row) => row.id) } }
        });
      }

      isSameReaction = primary?.type === type;
      if (!primary) {
        await tx.communityPostReaction.create({ data: { postId, userId, type } });
      } else if (!isSameReaction) {
        await tx.communityPostReaction.update({
          where: { id: primary.id },
          data: { type }
        });
      }
    });

    const reactionRows = await prisma.communityPostReaction.groupBy({
      by: ['postId', 'type'],
      where: { postId },
      _count: { _all: true }
    });

    const reactions = buildReactionSummary(reactionRows as any).get(postId) || {};
    const payload = buildPostReactionPayload({
      postId,
      reactions,
      actorId: userId,
      reactionType: isSameReaction ? null : type,
      userReaction: type
    });

    const io = getAppIo(req);
    try { io?.emit('community:post_reaction_updated', payload); } catch (e) {}
    try { realtime.emitToPost(postId, 'community:post_reaction_updated', payload); } catch (e) {}

    if (!isSameReaction && post.authorId !== userId) {
      try {
        const actor = await prisma.user.findUnique({
          where: { id: userId },
          select: { id: true, name: true, username: true }
        });
        const actorName = actor?.name || actor?.username || 'Someone';
        await createEngagementNotification({
          recipientId: post.authorId,
           actorId: userId,
           type: 'reaction_on_post',
           title: 'New reaction',
           message: `${actorName} reacted ${type} to your post.`,
           actionUrl: `/post/${postId}`,
           metadata: {
             postId,
             actorId: userId,
             postAuthorId: post.authorId,
            reactionType: type
          },
          dedupeWindowMinutes: 20,
          dedupeMetaKeys: ['postId', 'actorId']
        });
      } catch (notifyError) {
        console.warn('[community.createPostReaction] notification failed', notifyError);
      }
    }

    return res.json({ success: true, data: payload });
  } catch (error: any) {
    console.error('Create post reaction error:', error);
    return res.status(500).json({ success: false, error: error.message || 'Failed to react' });
  }
};

export const deletePostReaction = async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ success: false, error: 'Unauthorized' });
    const postId = req.params.id;
    await prisma.communityPostReaction.deleteMany({ where: { postId, userId } });
    const reactionRows = await prisma.communityPostReaction.groupBy({
      by: ['postId', 'type'],
      where: { postId },
      _count: { _all: true }
    });
    const reactions = buildReactionSummary(reactionRows as any).get(postId) || {};
    const payload = buildPostReactionPayload({
      postId,
      reactions,
      actorId: userId,
      reactionType: null,
      userReaction: null
    });
    const io = getAppIo(req);
    try { io?.emit('community:post_reaction_updated', payload); } catch (e) {}
    try { realtime.emitToPost(postId, 'community:post_reaction_updated', payload); } catch (e) {}
    return res.json({ success: true, data: payload });
  } catch (error: any) {
    console.error('Delete post reaction error:', error);
    return res.status(500).json({ success: false, error: error.message || 'Failed to remove reaction' });
  }
};

export const createPostComment = async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ success: false, error: 'Unauthorized' });
    const moderationGate = await checkAccountActionAllowed(userId, 'comment', req.user?.role);
    if (!moderationGate.allowed) {
      return res.status(403).json({ success: false, error: moderationGate.message || 'Your account is restricted from commenting.' });
    }
    const postId = req.params.id;
    const { content, parentId, attachments, attachmentFileIds } = req.body || {};
    const normalizedAttachmentIds = await resolveValidatedAttachmentIds(
      [attachmentFileIds, attachments],
      { userId, role: req.user?.role }
    );
    const normalizedContent = String(content || '').trim();
    if (!postId || (!normalizedContent && !normalizedAttachmentIds.length)) {
      return res.status(400).json({ success: false, error: 'Content or attachmentFileIds required' });
    }

    const post = await prisma.communityPost.findUnique({
      where: { id: postId },
      select: {
        id: true,
        authorId: true,
        commentPolicy: true,
        status: true,
        visibility: true,
        mentions: true,
        clubId: true
      }
    });
    if (!post || post.status === 'deleted') {
      return res.status(404).json({ success: false, error: 'Post not found' });
    }

    const canComment = await canUserCommentOnPost(post, userId, req.user?.role);
    if (!canComment) {
      return res.status(403).json({ success: false, error: 'Comments are restricted for this post' });
    }

    if (parentId) {
      const parent = await prisma.communityPostComment.findUnique({
        where: { id: parentId },
        select: { id: true, postId: true, status: true }
      });
      if (!parent || parent.postId !== postId) {
        return res.status(400).json({ success: false, error: 'Invalid parent comment' });
      }
      if (parent.status === 'deleted') {
        return res.status(400).json({ success: false, error: 'Cannot reply to a deleted comment' });
      }
    }

    const commentContent = normalizedContent;
    // Ensure @Scrolitha resolves to the platform identity when mentioned.
    const mentionedUsersByUsername = await resolveMentionedUsersIncludingScrolitha(commentContent);
    const scrolithaUserId = await getScrolithaPlatformUserId().catch(() => null);
    const rawMentionedUserIds: string[] = Array.from(
      new Set(
        mentionedUsersByUsername
          .map((user) => String(user.id || '').trim())
          .filter(
            (mentionedUserId) =>
              mentionedUserId &&
              mentionedUserId !== userId &&
              // Never send "you were mentioned" notifications to the AI identity.
              mentionedUserId !== scrolithaUserId
          )
      )
    );
    const mentionedUserIds = await filterMentionTargetsForActor(userId, rawMentionedUserIds);

    // Phase 20.2.4: enterprise fan-out for @everyone / @moderators / @admins (+ persist).
    const enterpriseResolved = await resolveMentionFanout({
      authorId: userId,
      content: commentContent,
      postId,
      clubId: post.clubId || null,
      isPostAuthor: post.authorId === userId
    });
    const enterpriseRecipientIds = Array.from(
      new Set(
        enterpriseResolved
          .filter((r) => r.kind !== 'SCROLITHA' && r.kind !== 'USER')
          .flatMap((r) => r.recipientIds)
      )
    );
    const mergedMentionUserIds = Array.from(new Set([...mentionedUserIds, ...enterpriseRecipientIds]));

    const comment = await prisma.communityPostComment.create({
      data: {
        postId,
        authorId: userId,
        parentId: parentId || null,
        content: commentContent,
        attachments: normalizedAttachmentIds
      },
      include: {
        author: {
          select: {
            id: true,
            name: true,
            avatar: true,
            username: true,
            isVerified: true,
            professionalAvailability: true,
            clientHiringStatus: true
          }
        }
      }
    });

    if (comment.attachments?.length) {
      try { await syncFileUsages('community_post_comment', comment.id, comment.attachments || [], 'Community Post Comment Media'); } catch (e) {}
    }

    const commentAvailability = serializeProfessionalAvailability(comment.author?.professionalAvailability, { publicOnly: true });
    const commentHiring = serializeClientHiringStatus(comment.author?.clientHiringStatus, { publicOnly: true });
    const payload = {
      id: comment.id,
      postId: comment.postId,
      parentId: comment.parentId,
      userId: comment.authorId,
      userName: comment.author?.name || 'Anonymous',
      userUsername: comment.author?.username || null,
      userAvatar: comment.author?.avatar || null,
      author: {
        id: comment.author?.id || comment.authorId,
        name: comment.author?.name || 'Anonymous',
        username: comment.author?.username || null,
        avatar: comment.author?.avatar || null,
        isVerified: Boolean(comment.author?.isVerified),
        isScrolitha: isScrolithaUsername(comment.author?.username),
        availability: commentAvailability,
        hiring: commentHiring,
        availableForHire: Boolean(commentAvailability),
        weAreHiring: Boolean(commentHiring)
      },
      content: comment.content,
      attachmentFileIds: comment.attachments || [],
      attachments: await resolveAttachments(comment.attachments || []),
      status: comment.status,
      deletedAt: comment.deletedAt ? comment.deletedAt.toISOString() : null,
      likesCount: 0,
      likedByMe: false,
      canEdit: true,
      canDelete: true,
      createdAt: comment.createdAt.toISOString(),
      updatedAt: comment.updatedAt.toISOString(),
      scrolithaPending: Boolean(
        scrolithaUserId &&
          comment.authorId !== scrolithaUserId &&
          extractMentionUsernames(commentContent).some((u) => isScrolithaUsername(u))
      )
    };

    const io = getAppIo(req);
    try { io?.emit('community:post_comment_created', { comment: payload, postId }); } catch (e) {}
    try { realtime.emitToPost(postId, 'community:post_comment_created', { comment: payload, postId }); } catch (e) {}
    try {
      processContractedEvent(
        {
          type: parentId ? 'comment.reply' : 'comment.created',
          postId,
          entityType: 'comment',
          entityId: comment.id,
          actorId: userId,
          metadata: { parentId: parentId || null }
        },
        { producer: 'community.createPostComment' }
      );
      if (payload.scrolithaPending) {
        processContractedEvent(
          {
            type: 'mention.created',
            postId,
            entityType: 'comment',
            entityId: comment.id,
            actorId: userId
          },
          { producer: 'community.scrolithaMention' }
        );
      }
    } catch (e) {
      try {
        emitPlatformIntelligenceEvent({
          type: parentId ? 'comment.reply' : 'comment.created',
          postId,
          entityType: 'comment',
          entityId: comment.id,
          actorId: userId,
          metadata: { parentId: parentId || null }
        });
      } catch {}
    }

    try {
      const actor = await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, name: true, username: true }
      });
      const actorName = actor?.name || actor?.username || 'Someone';
      const snippet = buildSnippet(comment.content || '', 100);
      const actionUrl = `/post/${postId}?comment=${comment.id}`;

      if (post.authorId && post.authorId !== userId && post.authorId !== scrolithaUserId) {
        await createEngagementNotification({
          recipientId: post.authorId,
          actorId: userId,
          type: 'comment_on_post',
          title: 'New comment',
          message: `${actorName} commented on your post.`,
          actionUrl,
          metadata: {
            postId,
            commentId: comment.id,
            actorId: userId,
            postAuthorId: post.authorId,
            snippet
          }
        });
      }

      // Phase 20.2.4: persist + notify enterprise mentions (includes USER + collectives).
      const mentionRecords = await persistMentionRecords({
        authorId: userId,
        sourceType: 'COMMENT',
        sourceId: comment.id,
        postId,
        commentId: comment.id,
        clubId: post.clubId || null,
        resolved: enterpriseResolved
      });

      // USER mentions from legacy path + collective expansion (deduped).
      const userResolved = enterpriseResolved.filter((r) => r.kind === 'USER' || r.kind === 'EVERYONE' || r.kind === 'MODERATORS' || r.kind === 'ADMINS');
      // Ensure classic username resolves are included even if enterprise resolve missed inactive edge.
      const extraUserTargets = mergedMentionUserIds
        .filter((id) => !userResolved.some((r) => r.recipientIds.includes(id)))
        .map((id) => ({
          kind: 'USER' as const,
          rawToken: '@user',
          targetUserId: id,
          recipientIds: [id]
        }));
      await notifyMentionRecipients({
        authorId: userId,
        actorName,
        post: {
          id: postId,
          authorId: post.authorId,
          visibility: post.visibility,
          mentions: post.mentions
        },
        commentId: comment.id,
        content: commentContent,
        resolved: [...userResolved, ...extraUserTargets],
        mentionRecords
      });
    } catch (notifyError) {
      console.warn('[community.createPostComment] notification fanout failed', notifyError);
    }

    // Non-blocking: @Scrolitha / @AI mention triggers contextual AI reply after user comment is already saved.
    try {
      maybeQueueScrolithaMentionReply({
        postId,
        commentId: comment.id,
        content: commentContent,
        authorId: userId,
        parentId: parentId || null,
        io
      });
    } catch (scrolithaQueueError) {
      console.warn('[community.createPostComment] scrolitha queue failed', scrolithaQueueError);
    }

    return res.json({ success: true, data: payload });
  } catch (error: any) {
    console.error('Create post comment error:', error);
    const status = Number(error?.statusCode || 500);
    return res.status(status).json({ success: false, error: error?.message || 'Failed to comment' });
  }
};

export const getPostComments = async (req: Request, res: Response) => {
  try {
    const viewer = await resolveOptionalUserFromRequest(req);
    const userId = viewer?.id;
    const postId = req.params.id;
    const { limit = 20, cursor } = req.query as any;

    const post = await prisma.communityPost.findUnique({
      where: { id: postId },
      select: { id: true, status: true, authorId: true }
    });
    if (!post || post.status === 'deleted') {
      return res.status(404).json({ success: false, error: 'Post not found' });
    }
    if (userId && await hasUserBlockRelation(userId, post.authorId)) {
      return res.status(404).json({ success: false, error: 'Post not found' });
    }

    const query: any = {
      where: { postId, parentId: null },
      orderBy: { createdAt: 'asc' },
      take: Number(limit),
      include: {
        author: {
          select: {
            id: true,
            name: true,
            avatar: true,
            username: true,
            isVerified: true,
            professionalAvailability: true,
            clientHiringStatus: true
          }
        },
        replies: {
          where: { postId },
          orderBy: { createdAt: 'asc' },
          include: {
            author: {
              select: {
                id: true,
                name: true,
                avatar: true,
                username: true,
                isVerified: true,
                professionalAvailability: true,
                clientHiringStatus: true
              }
            }
          }
        }
      }
    };

    if (cursor) {
      query.cursor = { id: String(cursor) };
      query.skip = 1;
    }

    const comments = await prisma.communityPostComment.findMany(query);
    const allComments = comments.flatMap((c) => [c, ...(c.replies || [])]);
    const commentIds = allComments.map((c) => c.id);
    const scrolithaUserIdForList = await getScrolithaPlatformUserId().catch(() => null);

    const [likeCounts, likedByMe] = await Promise.all([
      commentIds.length
        ? prisma.communityPostCommentLike.groupBy({
            by: ['commentId'],
            where: { commentId: { in: commentIds } },
            _count: { _all: true }
          })
        : Promise.resolve([]),
      userId && commentIds.length
        ? prisma.communityPostCommentLike.findMany({
            where: { commentId: { in: commentIds }, userId },
            select: { commentId: true }
          })
        : Promise.resolve([])
    ]);

    const likeCountMap = new Map(likeCounts.map((c) => [c.commentId, c._count?._all || 0]));
    const likedSet = new Set(likedByMe.map((c) => c.commentId));

    const buildPayload = async (comment: any) => {
      const isDeleted = comment.status === 'deleted';
      const isScrolitha =
        Boolean(scrolithaUserIdForList && comment.authorId === scrolithaUserIdForList) ||
        isScrolithaUsername(comment.author?.username);
      const commentAvailability = serializeProfessionalAvailability(comment.author?.professionalAvailability, { publicOnly: true });
      const commentHiring = serializeClientHiringStatus(comment.author?.clientHiringStatus, { publicOnly: true });
      return {
        id: comment.id,
        postId: comment.postId,
        parentId: comment.parentId,
        userId: comment.authorId,
        userName: comment.author?.name || 'Anonymous',
        userUsername: comment.author?.username || null,
        userAvatar: comment.author?.avatar || null,
        author: {
          id: comment.author?.id || comment.authorId,
          name: comment.author?.name || 'Anonymous',
          username: comment.author?.username || null,
          avatar: comment.author?.avatar || null,
          isVerified: Boolean(comment.author?.isVerified) || isScrolitha,
          isScrolitha,
          availability: commentAvailability,
          hiring: commentHiring,
          availableForHire: Boolean(commentAvailability),
          weAreHiring: Boolean(commentHiring)
        },
        content: isDeleted ? '' : comment.content,
        attachmentFileIds: isDeleted ? [] : (comment.attachments || []),
        attachments: isDeleted ? [] : await resolveAttachments(comment.attachments || []),
        status: comment.status,
        deletedAt: comment.deletedAt ? comment.deletedAt.toISOString() : null,
        createdAt: comment.createdAt.toISOString(),
        updatedAt: comment.updatedAt.toISOString(),
        likesCount: likeCountMap.get(comment.id) || 0,
        likedByMe: likedSet.has(comment.id),
        canEdit: !isScrolitha && !!userId && (comment.authorId === userId || isPrivilegedUser(req.user)),
        canDelete: !isScrolitha && !!userId && (comment.authorId === userId || isPrivilegedUser(req.user)),
        isScrolitha,
        isAiGenerated: isScrolitha,
        systemLabel: isScrolitha ? 'AI assistant' : undefined,
        disclosure: isScrolitha
          ? 'This response was generated by Scrolitha, Scrolith’s AI assistant. Verify important claims independently.'
          : undefined
      };
    };

    const items = await Promise.all(
      comments.map(async (comment) => {
        if (userId && await hasUserBlockRelation(userId, comment.authorId)) return null;
        const replies = await Promise.all((comment.replies || []).map(async (reply) => {
          if (userId && await hasUserBlockRelation(userId, reply.authorId)) return null;
          return buildPayload(reply);
        }));
        return {
          ...(await buildPayload(comment)),
          replies: replies.filter(Boolean)
        };
      })
    );

    const filteredItems = items.filter(Boolean);
    const nextCursor = filteredItems.length ? (filteredItems[filteredItems.length - 1] as any).id : null;
    return res.json({ success: true, data: { items: filteredItems, nextCursor } });
  } catch (error: any) {
    console.error('Get post comments error:', error);
    return res.status(500).json({ success: false, error: error.message || 'Failed to load comments' });
  }
};

export const updatePostComment = async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ success: false, error: 'Unauthorized' });
    const { id } = req.params;
    const { content, attachments, attachmentFileIds } = req.body || {};

    const comment = await prisma.communityPostComment.findUnique({
      where: { id },
      include: { author: { select: { id: true, name: true, avatar: true } } }
    });
    if (!comment) return res.status(404).json({ success: false, error: 'Comment not found' });
    if (comment.status === 'deleted') {
      return res.status(400).json({ success: false, error: 'Cannot edit a deleted comment' });
    }
    if (comment.authorId !== userId && !isPrivilegedUser(req.user)) {
      return res.status(403).json({ success: false, error: 'Forbidden' });
    }

    const updateData: any = {};
    if (content !== undefined) {
      const trimmed = String(content).trim();
      if (!trimmed) return res.status(400).json({ success: false, error: 'Content required' });
      updateData.content = trimmed;
    }
    const attachmentsProvided = attachments !== undefined || attachmentFileIds !== undefined;
    if (attachmentsProvided) {
      updateData.attachments = await resolveValidatedAttachmentIds(
        [attachmentFileIds, attachments],
        { userId, role: req.user?.role }
      );
    }
    if (!Object.keys(updateData).length) {
      return res.status(400).json({ success: false, error: 'Nothing to update' });
    }

    const updated = await prisma.communityPostComment.update({
      where: { id },
      data: updateData,
      include: { author: { select: { id: true, name: true, avatar: true } } }
    });

    if (attachmentsProvided) {
      try { await syncFileUsages('community_post_comment', updated.id, updated.attachments || [], 'Community Post Comment Media'); } catch (e) {}
    }

    const likesCount = await prisma.communityPostCommentLike.count({ where: { commentId: updated.id } });
    const likedByMe = !!(await prisma.communityPostCommentLike.findUnique({
      where: { commentId_userId: { commentId: updated.id, userId } }
    }));

    const payload = {
      id: updated.id,
      postId: updated.postId,
      parentId: updated.parentId,
      userId: updated.authorId,
      userName: updated.author?.name || 'Anonymous',
      userAvatar: updated.author?.avatar || null,
      content: updated.content,
      attachmentFileIds: updated.attachments || [],
      attachments: await resolveAttachments(updated.attachments || []),
      status: updated.status,
      deletedAt: updated.deletedAt ? updated.deletedAt.toISOString() : null,
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
      likesCount,
      likedByMe,
      canEdit: true,
      canDelete: true
    };

    if (updateData.content !== undefined) {
      try {
        const post = await prisma.communityPost.findUnique({
          where: { id: updated.postId },
          select: { id: true, authorId: true, visibility: true, mentions: true, status: true }
        });
        if (post && post.status !== 'deleted') {
          const mentionedUsersByUsername = await resolveMentionedUserIds(
            extractMentionUsernames(String(updated.content || ''))
          );
          const rawMentionUserIds = Array.from(
            new Set(mentionedUsersByUsername.map((entry) => String(entry.id || '').trim()))
          ).filter((id) => id && id !== userId) as string[];
          const mentionedUserIds = await filterMentionTargetsForActor(userId, rawMentionUserIds);

          const mentionRecipients = await filterRecipientsForNotification('mention_comment', mentionedUserIds);
          const snippet = buildSnippet(updated.content || '', 100);
          for (const recipientId of mentionRecipients) {
            const canView = await canUserViewPostForNotification(
              {
                authorId: post.authorId,
                visibility: post.visibility,
                mentions: Array.isArray(post.mentions) ? post.mentions.map((id) => String(id)) : []
              },
              recipientId
            );
            if (!canView) continue;
            await createEngagementNotification({
              recipientId,
              actorId: userId,
              type: 'mention_comment',
              title: 'You were mentioned',
              message: `${updated.author?.name || 'Someone'} mentioned you in a comment.`,
              actionUrl: `/post/${updated.postId}?comment=${updated.id}&mention=${encodeURIComponent(recipientId)}`,
              metadata: {
                postId: updated.postId,
                commentId: updated.id,
                actorId: userId,
                mentionedUserId: recipientId,
                snippet
              },
              dedupeWindowMinutes: 10,
              dedupeMetaKeys: ['postId', 'commentId', 'mentionedUserId']
            });
          }
        }
      } catch (notifyError) {
        console.warn('[community.updatePostComment] mention notification failed', notifyError);
      }
    }

    const io = getAppIo(req);
    try { io?.emit('community:post_comment_updated', { comment: payload, postId: updated.postId }); } catch (e) {}
    try { realtime.emitToPost(updated.postId, 'community:post_comment_updated', { comment: payload, postId: updated.postId }); } catch (e) {}

    return res.json({ success: true, data: payload });
  } catch (error: any) {
    console.error('Update post comment error:', error);
    const status = Number(error?.statusCode || 500);
    return res.status(status).json({ success: false, error: error?.message || 'Failed to update comment' });
  }
};

export const deletePostComment = async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ success: false, error: 'Unauthorized' });
    const { id } = req.params;

    const comment = await prisma.communityPostComment.findUnique({
      where: { id },
      select: { id: true, postId: true, parentId: true, authorId: true, status: true }
    });
    if (!comment) return res.status(404).json({ success: false, error: 'Comment not found' });
    if (comment.authorId !== userId && !isPrivilegedUser(req.user)) {
      return res.status(403).json({ success: false, error: 'Forbidden' });
    }
    if (comment.status === 'deleted') {
      return res.json({ success: true });
    }

    await prisma.communityPostComment.update({
      where: { id },
      data: { status: 'deleted', deletedAt: new Date(), content: '', attachments: [] }
    });
    try { await removeUsage('community_post_comment', id); } catch (e) {}

    const io = getAppIo(req);
    try { io?.emit('community:post_comment_deleted', { commentId: id, postId: comment.postId, parentId: comment.parentId }); } catch (e) {}
    try { realtime.emitToPost(comment.postId, 'community:post_comment_deleted', { commentId: id, postId: comment.postId, parentId: comment.parentId }); } catch (e) {}
    return res.json({ success: true });
  } catch (error: any) {
    console.error('Delete post comment error:', error);
    return res.status(500).json({ success: false, error: error.message || 'Failed to delete comment' });
  }
};

export const togglePostCommentLike = async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ success: false, error: 'Unauthorized' });
    const { id } = req.params;

    const comment = await prisma.communityPostComment.findUnique({
      where: { id },
      select: { id: true, postId: true, status: true, authorId: true, post: { select: { authorId: true } } }
    });
    if (!comment || comment.status === 'deleted') {
      return res.status(404).json({ success: false, error: 'Comment not found' });
    }
    const relatedAuthorIds = [comment.authorId, comment.post?.authorId].filter(Boolean) as string[];
    for (const relatedAuthorId of relatedAuthorIds) {
      if (await hasUserBlockRelation(userId, relatedAuthorId)) {
        return res.status(403).json({ success: false, error: 'Interaction is not allowed for this comment' });
      }
    }

    let liked = false;
    await prisma.$transaction(async (tx) => {
      const existingRows = await tx.communityPostCommentLike.findMany({
        where: { commentId: id, userId },
        orderBy: { createdAt: 'asc' },
        select: { id: true }
      });

      const [primary, ...duplicates] = existingRows;
      if (duplicates.length) {
        await tx.communityPostCommentLike.deleteMany({
          where: { id: { in: duplicates.map((row) => row.id) } }
        });
      }

      if (primary) {
        await tx.communityPostCommentLike.delete({
          where: { id: primary.id }
        });
      } else {
        await tx.communityPostCommentLike.create({
          data: { commentId: id, userId }
        });
        liked = true;
      }
    });

    const likesCount = await prisma.communityPostCommentLike.count({ where: { commentId: id } });

    const io = getAppIo(req);
    const payload = { commentId: id, postId: comment.postId, liked, likesCount, userId };
    try { io?.emit('community:post_comment_like_toggled', payload); } catch (e) {}
    try { realtime.emitToPost(comment.postId, 'community:post_comment_like_toggled', payload); } catch (e) {}

    return res.json({ success: true, data: payload });
  } catch (error: any) {
    console.error('Toggle post comment like error:', error);
    return res.status(500).json({ success: false, error: error.message || 'Failed to like comment' });
  }
};
