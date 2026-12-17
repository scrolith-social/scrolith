jest.mock('../../../utils/prismaClient', () => ({ __esModule: true, default: { $transaction: jest.fn() } }));

import prisma from '../../../utils/prismaClient';
import { createKycUploadObjectId, reserveKycUpload } from '../kyc.upload-idempotency.service';

const tx = {
  $queryRawUnsafe: jest.fn(),
  kYCDocument: {
    findFirst: jest.fn(),
    create: jest.fn(),
    updateMany: jest.fn(),
    findUnique: jest.fn()
  }
};

const baseInput = {
  userId: 'synthetic-user',
  documentType: 'identity-document',
  requestId: '123e4567-e89b-42d3-a456-426614174000',
  fingerprint: 'a'.repeat(64),
  contentType: 'application/pdf',
  sizeBytes: 64,
  sanitizedFilename: 'synthetic-document.pdf'
};

describe('KYC upload reservation idempotency', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.$transaction as jest.Mock).mockImplementation((callback: any) => callback(tx));
    tx.kYCDocument.findFirst.mockResolvedValue(null);
    tx.kYCDocument.create.mockImplementation(async ({ data }: any) => ({ ...data, id: 'synthetic-kyc-id', updatedAt: new Date() }));
    tx.kYCDocument.updateMany.mockResolvedValue({ count: 1 });
    tx.kYCDocument.findUnique.mockImplementation(async ({ where }: any) => ({
      id: where.id,
      updatedAt: tx.kYCDocument.updateMany.mock.calls.at(-1)?.[0]?.data?.updatedAt
    }));
  });

  test('creates one hashed private reservation and uses a transaction-scoped advisory lock', async () => {
    const result = await reserveKycUpload(baseInput);
    expect(tx.$queryRawUnsafe).toHaveBeenCalledWith(
      'WITH acquired AS MATERIALIZED (SELECT pg_advisory_xact_lock(hashtextextended($1, 0))) SELECT 1 AS locked FROM acquired',
      expect.stringContaining('synthetic-user')
    );
    expect(result.document).toMatchObject({
      id: 'synthetic-kyc-id', status: 'uploading', visibility: 'PRIVATE',
      fileUrl: '', sha256: baseInput.fingerprint, quarantineStatus: 'UNKNOWN'
    });
    expect(result.document.fileId).toBe(`kycobj_${createKycUploadObjectId(baseInput.userId, baseInput.requestId)}`);
    expect(result.document.fileId).not.toContain(baseInput.requestId);
    expect(result.document.objectKey).toMatch(/^kyc\/clean\/[a-f0-9]{32}-[a-f0-9]{64}$/);
    expect(result.document.quarantineObjectKey).toMatch(/^kyc\/quarantine\/[a-f0-9]{32}-[a-f0-9]{64}$/);
  });

  test('replays a completed clean row and rejects reuse for different content or type', async () => {
    const objectId = createKycUploadObjectId(baseInput.userId, baseInput.requestId);
    const expectedCleanKey = `kyc/clean/${objectId}-${baseInput.fingerprint}`;
    const completed = {
      id: 'synthetic-kyc-id', type: baseInput.documentType, fileId: `kycobj_${objectId}`,
      status: 'pending', scanStatus: 'CLEAN', quarantineStatus: 'CLEAN',
      objectKey: expectedCleanKey, visibility: 'PRIVATE', updatedAt: new Date()
    };
    tx.kYCDocument.findFirst.mockResolvedValue(completed);
    const replay = await reserveKycUpload(baseInput);
    expect(replay.replay).toBe(true);
    expect(tx.kYCDocument.create).not.toHaveBeenCalled();

    await expect(reserveKycUpload({ ...baseInput, fingerprint: 'b'.repeat(64) }))
      .rejects.toMatchObject({ code: 'UPLOAD_IDEMPOTENCY_CONFLICT', status: 409 });
    await expect(reserveKycUpload({ ...baseInput, documentType: 'address-document' }))
      .rejects.toMatchObject({ code: 'UPLOAD_IDEMPOTENCY_CONFLICT', status: 409 });
  });

  test('rejects active retries and uses compare-and-set for stale reservations', async () => {
    const recent = new Date();
    tx.kYCDocument.findFirst.mockResolvedValue({
      id: 'synthetic-kyc-id', type: baseInput.documentType, fileId: `kycobj_${createKycUploadObjectId(baseInput.userId, baseInput.requestId)}`,
      status: 'uploading', updatedAt: recent, sha256: baseInput.fingerprint, objectKey: 'kyc/clean/recoverable',
      quarantineObjectKey: 'kyc/quarantine/recoverable'
    });
    await expect(reserveKycUpload(baseInput)).rejects.toMatchObject({ code: 'UPLOAD_IN_PROGRESS', status: 409 });
    expect(tx.kYCDocument.updateMany).not.toHaveBeenCalled();

    const stale = new Date(Date.now() - 10 * 60_000);
    tx.kYCDocument.findFirst.mockResolvedValue({
      id: 'synthetic-kyc-id', type: baseInput.documentType, fileId: `kycobj_${createKycUploadObjectId(baseInput.userId, baseInput.requestId)}`,
      status: 'rejected', rejectionReason: 'UPLOAD_RETRYABLE', updatedAt: stale, sha256: baseInput.fingerprint,
      objectKey: 'kyc/clean/recoverable', quarantineObjectKey: 'kyc/quarantine/recoverable'
    });
    tx.kYCDocument.findUnique.mockImplementation(async ({ where }: any) => ({
      id: where.id,
      updatedAt: tx.kYCDocument.updateMany.mock.calls.at(-1)?.[0]?.data?.updatedAt
    }));
    const retry = await reserveKycUpload(baseInput);
    expect(tx.kYCDocument.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'synthetic-kyc-id', updatedAt: stale, status: 'rejected' })
    }));
    expect(retry.recoveredObjectKeys).toEqual(['kyc/quarantine/recoverable', 'kyc/clean/recoverable']);
    expect(retry.replay).toBe(false);

    tx.kYCDocument.findFirst.mockResolvedValue({
      id: 'synthetic-kyc-id', type: baseInput.documentType, fileId: `kycobj_${createKycUploadObjectId(baseInput.userId, baseInput.requestId)}`,
      status: 'rejected', rejectionReason: 'UPLOAD_RETRYABLE', updatedAt: stale, sha256: baseInput.fingerprint
    });
    tx.kYCDocument.updateMany.mockResolvedValue({ count: 0 });
    await expect(reserveKycUpload(baseInput)).rejects.toMatchObject({ code: 'UPLOAD_IN_PROGRESS', status: 409 });
  });
});
