import { randomUUID } from 'crypto';
import prisma from '../../utils/prismaClient';
import { scanBufferWithClamAv } from './kyc.clamav.service';
import { writeKycAuditEvent, createKycCorrelationId } from './kyc.audit.service';
import { normalizeKycImage } from './kyc.image.service';
import {
  uploadKycObject,
  promoteKycObject,
  sha256Hex,
  buildKycObjectKey,
  deleteKycObject
} from './kyc.storage.service';
import {
  createKycUploadObjectId,
  ownsKycUploadLease,
  reserveKycUpload,
  updateKycUploadWithLease,
  validateKycUploadRequestId
} from './kyc.upload-idempotency.service';
import { validateKycUploadBuffer, KycValidationError } from './kyc.validation.service';
import {
  KYC_AUDIT_ACTIONS,
  KYC_PURPOSE,
  KYC_STORAGE_CLASS_PRIVATE,
  KYC_VISIBILITY_PRIVATE
} from './kyc.constants';

export type ProcessKycUploadInput = {
  userId: string;
  documentType: string;
  buffer: Buffer;
  claimedMime?: string | null;
  originalName?: string | null;
  uploadRequestId?: string | null;
  correlationId?: string | null;
};

/**
 * Full secure KYC upload pipeline:
 * validate → malware scan → quarantine clean bytes → normalize → promote clean → persist private doc row.
 * Never returns a public URL.
 */
export const processKycSecureUpload = async (input: ProcessKycUploadInput) => {
  const correlationId = input.correlationId || createKycCorrelationId();
  const documentType = String(input.documentType || '').trim();
  if (!documentType) throw new KycValidationError('document type is required', 'TYPE_REQUIRED');
  const uploadRequestId = validateKycUploadRequestId(input.uploadRequestId || randomUUID());

  await writeKycAuditEvent({
    actorType: 'USER', actorId: input.userId, actorUserId: input.userId,
    action: KYC_AUDIT_ACTIONS.UPLOAD_INITIATED, correlationId,
    metadata: { documentType, bytes: input.buffer?.length || 0 }
  });

  let validated;
  try {
    validated = validateKycUploadBuffer({ buffer: input.buffer, claimedMime: input.claimedMime, originalName: input.originalName });
  } catch (error: any) {
    await writeKycAuditEvent({
      actorType: 'USER', actorId: input.userId, actorUserId: input.userId,
      action: KYC_AUDIT_ACTIONS.UPLOAD_VALIDATION_FAILED,
      reasonCode: error?.code || 'VALIDATION_FAILED', correlationId,
      metadata: { documentType, errorCode: error?.code || 'VALIDATION_FAILED' }
    });
    throw error;
  }

  await writeKycAuditEvent({
    actorType: 'SYSTEM', action: KYC_AUDIT_ACTIONS.MALWARE_SCAN_STARTED, correlationId,
    metadata: { documentType, engine: 'clamav', bytes: validated.sizeBytes }
  });
  const scan = await scanBufferWithClamAv(input.buffer);
  const clamMode = String(process.env.CLAMAV_MODE || process.env.KYC_CLAMAV_MODE || '').toLowerCase();
  const failOpenConfigured = process.env.NODE_ENV !== 'production' && (
    clamMode === 'fail_open' || clamMode === 'defer' ||
    String(process.env.KYC_CLAMAV_FAIL_OPEN || process.env.CLAMAV_FAIL_OPEN || '').toLowerCase() === 'true'
  );
  if (scan.unavailable || scan.rawStatus === 'ERROR' || scan.rawStatus === 'UNAVAILABLE') {
    if (!failOpenConfigured) {
      await writeKycAuditEvent({
        actorType: 'SYSTEM', action: KYC_AUDIT_ACTIONS.SCAN_FAILED,
        reasonCode: 'SCANNER_UNAVAILABLE', resultingState: 'SCAN_FAILED', correlationId,
        metadata: { documentType, errorCode: 'SCANNER_UNAVAILABLE', engine: scan.engine }
      });
      throw new KycValidationError('Malware scanner unavailable. KYC upload cannot be accepted.', 'SCANNER_UNAVAILABLE', 503);
    }
    // Explicitly development-only; production still fails closed before any write.
    await writeKycAuditEvent({
      actorType: 'SYSTEM', action: KYC_AUDIT_ACTIONS.SCAN_FAILED,
      reasonCode: 'SCANNER_UNAVAILABLE_FAIL_OPEN', resultingState: 'CLEAN_DEFERRED', correlationId,
      metadata: { documentType, errorCode: 'SCANNER_UNAVAILABLE_FAIL_OPEN', engine: scan.engine }
    });
    (scan as any).clean = true;
    (scan as any).infected = false;
    (scan as any).unavailable = false;
    (scan as any).rawStatus = 'CLEAN';
    (scan as any).engine = String(scan.engine || 'clamav') + '-deferred';
  }
  if (scan.infected || !scan.clean) {
    await writeKycAuditEvent({
      actorType: 'SYSTEM', action: KYC_AUDIT_ACTIONS.MALWARE_DETECTED,
      reasonCode: 'MALWARE_DETECTED', resultingState: 'INFECTED', correlationId,
      metadata: { documentType, engine: scan.engine, errorCode: String(scan.signature || 'INFECTED').slice(0, 40) }
    });
    throw new KycValidationError('File failed security scanning', 'MALWARE_DETECTED', 422);
  }

  const fingerprint = sha256Hex(input.buffer);
  const reservation = await reserveKycUpload({
    userId: input.userId, documentType, requestId: uploadRequestId, fingerprint,
    contentType: validated.mime, sizeBytes: validated.sizeBytes,
    sanitizedFilename: validated.sanitizedFilename
  });
  const documentId = String(reservation.document.id);
  if (reservation.replay) return toSecureUploadResponse(reservation.document, correlationId, true);

  const objectId = createKycUploadObjectId(input.userId, uploadRequestId);
  const objectSuffix = objectId + '-' + fingerprint;
  const quarantineKey = buildKycObjectKey('quarantine', objectSuffix);
  const cleanKey = buildKycObjectKey('clean', objectSuffix);
  let leaseUpdatedAt = reservation.leaseUpdatedAt;
  let finalBuffer = input.buffer;
  let finalMime = validated.mime;
  let width: number | null = null;
  let height: number | null = null;
  let metadataStripped = false;

  try {
    // A previous attempt may have reached Blob Storage before its response was lost.
    // Delete its recorded deterministic keys before reusing them.
    for (const key of reservation.recoveredObjectKeys) await deleteKycObject(key);

    // Record both destinations before writing, so a timeout or process crash leaves
    // enough durable state for the next same-key retry to clean up safely.
    leaseUpdatedAt = await updateKycUploadWithLease({
      documentId, leaseUpdatedAt,
      data: { quarantineObjectKey: quarantineKey, objectKey: cleanKey, fileUrl: '' }
    });
    const quarantine = await uploadKycObject({
      namespace: 'quarantine', buffer: input.buffer, contentType: validated.mime, objectId: objectSuffix
    });
    leaseUpdatedAt = await updateKycUploadWithLease({
      documentId, leaseUpdatedAt,
      data: { quarantineStatus: 'QUARANTINED', scanStatus: 'CLEAN', sha256: quarantine.sha256 }
    });
    await writeKycAuditEvent({
      documentId, actorType: 'SYSTEM', action: KYC_AUDIT_ACTIONS.FILE_QUARANTINED,
      resultingState: 'QUARANTINED', correlationId,
      metadata: { documentId, documentType, sizeBytes: validated.sizeBytes, contentType: validated.mime, sha256Prefix: quarantine.sha256.slice(0, 12) }
    });
    await writeKycAuditEvent({
      documentId, actorType: 'SYSTEM', action: KYC_AUDIT_ACTIONS.MALWARE_SCAN_COMPLETED,
      resultingState: 'CLEAN_SCAN', correlationId,
      metadata: { documentId, engine: scan.engine, scanStatus: 'CLEAN' }
    });

    // Images are normalized to strip EXIF; PDFs remain private without re-encode.
    if (validated.mime.startsWith('image/')) {
      const normalized = await normalizeKycImage(input.buffer, validated.mime);
      finalBuffer = normalized.buffer;
      finalMime = normalized.contentType;
      width = normalized.width;
      height = normalized.height;
      metadataStripped = true;
      await writeKycAuditEvent({
        documentId, actorType: 'SYSTEM', action: KYC_AUDIT_ACTIONS.FILE_NORMALIZED, correlationId,
        metadata: { documentId, metadataStripped: true, width, height, contentType: finalMime }
      });
    }

    const clean = await promoteKycObject({
      quarantineKey, buffer: finalBuffer, contentType: finalMime, cleanObjectId: objectSuffix
    });
    const finalSha = sha256Hex(finalBuffer);
    await writeKycAuditEvent({
      documentId, actorType: 'SYSTEM', action: KYC_AUDIT_ACTIONS.FILE_PROMOTED_CLEAN,
      resultingState: 'CLEAN', correlationId,
      metadata: { documentId, contentType: finalMime, sizeBytes: finalBuffer.length, sha256Prefix: finalSha.slice(0, 12), metadataStripped }
    });

    await updateKycUploadWithLease({
      documentId, leaseUpdatedAt,
      data: {
        status: 'pending', quarantineStatus: 'CLEAN', scanStatus: 'CLEAN',
        scanEngine: scan.engine, scanDefinitionVersion: scan.definitionVersion || null,
        scannedAt: new Date(), objectKey: clean.objectKey, quarantineObjectKey: null,
        promotedAt: new Date(), normalizedAt: metadataStripped ? new Date() : null,
        metadataStripped, contentType: finalMime, sizeBytes: BigInt(finalBuffer.length),
        sha256: finalSha, width: width ?? undefined, height: height ?? undefined,
        visibility: KYC_VISIBILITY_PRIVATE, storageClass: KYC_STORAGE_CLASS_PRIVATE,
        fileUrl: ''
      }
    });
    const completed = await prisma.kYCDocument.findUnique({ where: { id: documentId } });
    if (!completed) throw new KycValidationError('Completed upload could not be reloaded.', 'UPLOAD_PERSISTENCE_FAILED', 503);
    return toSecureUploadResponse(completed, correlationId, false);
  } catch (error) {
    // An expired/stolen lease is never allowed to delete or finalize another attempt.
    let ownsLease = false;
    try { ownsLease = await ownsKycUploadLease(documentId, leaseUpdatedAt); } catch { /* DB outage: recorded keys remain recoverable */ }
    if (ownsLease) {
      let cleanupComplete = true;
      for (const key of [cleanKey, quarantineKey]) {
        try { await deleteKycObject(key); } catch { cleanupComplete = false; }
      }
      await updateKycUploadWithLease({
        documentId, leaseUpdatedAt,
        data: {
          status: 'rejected', rejectionReason: 'UPLOAD_RETRYABLE',
          ...(cleanupComplete ? { objectKey: null, quarantineObjectKey: null } : {})
        }
      }).catch(() => undefined);
    }
    throw error;
  }
};

const toSecureUploadResponse = (document: any, correlationId: string, replayed: boolean) => ({
  documentId: String(document.id),
  type: String(document.type),
  status: String(document.status || 'pending'),
  quarantineStatus: document.quarantineStatus || null,
  scanStatus: document.scanStatus || null,
  contentType: document.contentType || null,
  sizeBytes: Number(document.sizeBytes || 0),
  metadataStripped: Boolean(document.metadataStripped),
  width: document.width ?? null,
  height: document.height ?? null,
  correlationId,
  replayed
  // intentionally no fileUrl, objectKey, upload retry key, or signed URL
});

/**
 * Validate a document id for attachment to a submission owned by userId.
 */
export const assertAttachableKycDocument = async (params: {
  documentId: string;
  userId: string;
  allowedTypes?: Set<string>;
}) => {
  const doc = await prisma.kYCDocument.findUnique({ where: { id: params.documentId } });
  if (!doc || doc.deletedAt) {
    throw new KycValidationError('Document not found', 'DOCUMENT_NOT_FOUND', 404);
  }
  if (doc.userId !== params.userId) {
    throw new KycValidationError('Document does not belong to the authenticated user', 'DOCUMENT_OWNERSHIP', 403);
  }
  if (doc.purpose !== KYC_PURPOSE) {
    throw new KycValidationError('Document is not a KYC upload', 'DOCUMENT_PURPOSE', 400);
  }
  if (String(doc.visibility || '').toUpperCase() !== 'PRIVATE') {
    throw new KycValidationError('Document is not private', 'DOCUMENT_NOT_PRIVATE', 400);
  }
  if (doc.storageClass !== KYC_STORAGE_CLASS_PRIVATE) {
    throw new KycValidationError('Legacy public media cannot be attached to KYC', 'DOCUMENT_LEGACY_MEDIA', 400);
  }
  if (doc.quarantineStatus !== 'CLEAN' || doc.scanStatus !== 'CLEAN') {
    throw new KycValidationError('Document has not passed security scanning', 'DOCUMENT_NOT_CLEAN', 400);
  }
  if (!doc.objectKey || !String(doc.objectKey).startsWith('kyc/clean/')) {
    throw new KycValidationError('Document is not in the clean KYC namespace', 'DOCUMENT_NOT_PROMOTED', 400);
  }
  if (doc.submissionId) {
    // Allow re-use when the prior submission is terminal (rejected / needs updates) or missing.
    // Blocks only when still linked to an active pending/under-review submission.
    try {
      const prior = await prisma.kYCSubmission.findUnique({
        where: { id: doc.submissionId },
        select: { id: true, status: true, userId: true }
      });
      const status = String(prior?.status || '').toUpperCase();
      const terminal = !prior || ['REJECTED', 'REQUIRES_UPDATES', 'APPROVED'].includes(status);
      const owned = !prior || prior.userId === params.userId;
      if (terminal && owned) {
        await prisma.kYCDocument.update({
          where: { id: doc.id },
          data: { submissionId: null }
        });
        (doc as any).submissionId = null;
      } else if (!terminal) {
        throw new KycValidationError(
          'Document is already attached to an active submission',
          'DOCUMENT_ALREADY_ATTACHED',
          400
        );
      } else {
        throw new KycValidationError('Document is already attached to a submission', 'DOCUMENT_ALREADY_ATTACHED', 400);
      }
    } catch (error: any) {
      if (error instanceof KycValidationError) throw error;
      throw new KycValidationError('Document is already attached to a submission', 'DOCUMENT_ALREADY_ATTACHED', 400);
    }
  }
  if (params.allowedTypes && params.allowedTypes.size > 0 && !params.allowedTypes.has(doc.type)) {
    throw new KycValidationError('Document type is not allowed', 'DOCUMENT_TYPE_NOT_ALLOWED', 400);
  }
  return doc;
};
