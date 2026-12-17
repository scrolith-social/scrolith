import { randomUUID } from 'crypto';
import prisma from '../../utils/prismaClient';
import { KycValidationError } from './kyc.validation.service';
import { sha256Hex, buildKycObjectKey } from './kyc.storage.service';

export const KYC_UPLOAD_LEASE_MS = 5 * 60 * 1000;

export type KycUploadReservation = {
  document: any;
  leaseUpdatedAt: Date;
  recoveredObjectKeys: string[];
  replay: boolean;
};

export const validateKycUploadRequestId = (value: unknown): string => {
  const requestId = String(value || '').trim().toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId)) {
    throw new KycValidationError('A valid upload retry identifier is required.', 'UPLOAD_REQUEST_ID_INVALID', 400);
  }
  return requestId;
};

export const createKycUploadObjectId = (userId: string, requestId: string) =>
  sha256Hex(Buffer.from(userId + '\0' + requestId, 'utf8')).slice(0, 32);

const nextVersion = (previous?: Date | null) =>
  new Date(Math.max(Date.now(), (previous?.getTime() || 0) + 1));

const completeReplay = (document: any, expectedCleanKey: string) =>
  document.status === 'pending' &&
  document.scanStatus === 'CLEAN' &&
  document.quarantineStatus === 'CLEAN' &&
  document.objectKey === expectedCleanKey &&
  document.visibility === 'PRIVATE';

const assertSameRequest = (document: any, fingerprint: string, documentType: string, expectedCleanKey: string) => {
  const complete = completeReplay(document, expectedCleanKey);
  const storedFingerprint = String(document.sha256 || '');
  if (String(document.type || '') !== documentType || (!complete && storedFingerprint !== fingerprint)) {
    throw new KycValidationError(
      'This upload retry identifier was already used for different file content or document type.',
      'UPLOAD_IDEMPOTENCY_CONFLICT',
      409
    );
  }
  return complete;
};

/**
 * Reserve one private document row per authenticated user/retry identifier. The
 * short transaction-scoped advisory lock serializes reservations and is released
 * before scanner or Blob work. Existing fields carry retry state; no migration.
 */
export const reserveKycUpload = async (input: {
  userId: string;
  documentType: string;
  requestId: string;
  fingerprint: string;
  contentType: string;
  sizeBytes: number;
  sanitizedFilename: string;
}): Promise<KycUploadReservation> => {
  const requestId = validateKycUploadRequestId(input.requestId);
  const objectId = createKycUploadObjectId(input.userId, requestId);
  const fileId = 'kycobj_' + objectId;
  // Fingerprint in the private object path permits replay validation after image normalization.
  const objectSuffix = objectId + '-' + input.fingerprint;
  const quarantineKey = buildKycObjectKey('quarantine', objectSuffix);
  const cleanKey = buildKycObjectKey('clean', objectSuffix);
  const now = new Date();
  const leaseCutoff = new Date(now.getTime() - KYC_UPLOAD_LEASE_MS);
  const lockKey = 'scrolith:kyc-upload:' + input.userId + ':' + objectId;

  return prisma.$transaction(async (tx: any) => {
    // Prisma raw queries must return a supported scalar/record. The lock function
    // returns PostgreSQL void, so select a scalar from a materialized CTE after
    // acquiring it; the transaction-scoped lock still protects the reservation.
    await tx.$queryRawUnsafe(
      'WITH acquired AS MATERIALIZED (SELECT pg_advisory_xact_lock(hashtextextended($1, 0))) SELECT 1 AS locked FROM acquired',
      lockKey
    );
    const existing = await tx.kYCDocument.findFirst({ where: { userId: input.userId, fileId } });
    if (!existing) {
      const document = await tx.kYCDocument.create({
        data: {
          userId: input.userId,
          type: input.documentType,
          fileId,
          fileUrl: '',
          status: 'uploading',
          purpose: 'kyc',
          storageClass: 'KYC_PRIVATE',
          objectKey: cleanKey,
          quarantineObjectKey: quarantineKey,
          quarantineStatus: 'UNKNOWN',
          scanStatus: 'CLEAN',
          contentType: input.contentType,
          sizeBytes: BigInt(input.sizeBytes),
          originalFilenameSanitized: input.sanitizedFilename,
          sha256: input.fingerprint,
          visibility: 'PRIVATE',
          metadataStripped: false
        }
      });
      return { document, leaseUpdatedAt: document.updatedAt, recoveredObjectKeys: [], replay: false };
    }

    if (assertSameRequest(existing, input.fingerprint, input.documentType, cleanKey)) {
      return { document: existing, leaseUpdatedAt: existing.updatedAt, recoveredObjectKeys: [], replay: true };
    }
    const active = existing.status === 'uploading' && existing.updatedAt && existing.updatedAt > leaseCutoff;
    if (active) {
      throw new KycValidationError('This upload is still being processed. Retry the same file shortly.', 'UPLOAD_IN_PROGRESS', 409);
    }
    const retryable = existing.status === 'rejected' && existing.rejectionReason === 'UPLOAD_RETRYABLE';
    const expired = existing.status === 'uploading' && existing.updatedAt && existing.updatedAt <= leaseCutoff;
    if (!retryable && !expired) {
      throw new KycValidationError('The prior upload state cannot be safely retried.', 'UPLOAD_STATE_CONFLICT', 409);
    }

    const recoveredObjectKeys = [existing.quarantineObjectKey, existing.objectKey]
      .map((key: unknown) => String(key || '').trim())
      .filter((key: string) => key.startsWith('kyc/'));
    const leaseUpdatedAt = nextVersion(existing.updatedAt);
    const claim = await tx.kYCDocument.updateMany({
      where: { id: existing.id, updatedAt: existing.updatedAt, status: existing.status },
      data: {
        status: 'uploading', rejectionReason: null, objectKey: cleanKey,
        quarantineObjectKey: quarantineKey, quarantineStatus: 'UNKNOWN', scanStatus: 'CLEAN',
        sha256: input.fingerprint, contentType: input.contentType,
        sizeBytes: BigInt(input.sizeBytes), originalFilenameSanitized: input.sanitizedFilename,
        updatedAt: leaseUpdatedAt
      }
    });
    if (claim.count !== 1) {
      throw new KycValidationError('Upload state changed; retry the same file shortly.', 'UPLOAD_IN_PROGRESS', 409);
    }
    const document = await tx.kYCDocument.findUnique({ where: { id: existing.id } });
    if (!document || document.updatedAt.getTime() !== leaseUpdatedAt.getTime()) {
      throw new KycValidationError('Upload reservation could not be confirmed.', 'UPLOAD_RESERVATION_FAILED', 503);
    }
    return { document, leaseUpdatedAt, recoveredObjectKeys, replay: false };
  });
};

export const updateKycUploadWithLease = async (input: {
  documentId: string;
  leaseUpdatedAt: Date;
  data: Record<string, unknown>;
}) => {
  const updatedAt = nextVersion(input.leaseUpdatedAt);
  const result = await prisma.kYCDocument.updateMany({
    where: { id: input.documentId, status: 'uploading', updatedAt: input.leaseUpdatedAt },
    data: { ...input.data, updatedAt } as any
  });
  if (result.count !== 1) {
    throw new KycValidationError('Upload attempt expired; retry the same file.', 'UPLOAD_LEASE_EXPIRED', 409);
  }
  return updatedAt;
};

export const ownsKycUploadLease = async (documentId: string, leaseUpdatedAt: Date) => {
  const current = await prisma.kYCDocument.findUnique({
    where: { id: documentId }, select: { status: true, updatedAt: true }
  });
  return current?.status === 'uploading' && current.updatedAt?.getTime() === leaseUpdatedAt.getTime();
};
